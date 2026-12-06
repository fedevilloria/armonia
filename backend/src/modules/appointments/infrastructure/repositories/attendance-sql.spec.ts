import { DataSource, SelectQueryBuilder, UpdateQueryBuilder } from 'typeorm';
import { databaseEntities } from '../../../../database/entities';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from './typeorm-appointment.repository';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';

class MetadataSource extends DataSource {
  async inspect() {
    await this.buildMetadatas();
  }
}

describe('Attendance SQL generation without executing PostgreSQL', () => {
  const source = new MetadataSource({
    type: 'postgres',
    schema: 'public',
    entities: databaseEntities,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    dropSchema: false,
  });
  beforeAll(async () => {
    await source.inspect();
  });
  afterEach(() => jest.restoreAllMocks());
  it('generates an owned FOR UPDATE read including the hidden process column, without joining processes', async () => {
    const runner = source.createQueryRunner();
    Object.defineProperty(runner, 'isTransactionActive', {
      value: true,
      configurable: true,
    });
    const adapter = new TypeOrmAppointmentRepository(
      runner.manager.getRepository(AppointmentOrmEntity),
    );
    let sql = '',
      parameters: unknown[] = [];
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getOne')
      .mockImplementation(function (
        this: SelectQueryBuilder<AppointmentOrmEntity>,
      ) {
        [sql, parameters] = this.getQueryAndParameters();
        return Promise.resolve(null);
      });
    try {
      await expect(
        adapter.findOwnedForAttendanceUpdate(3, 42),
      ).resolves.toBeNull();
      expect(sql).toMatch(/FOR UPDATE OF "?appointment"?/);
      expect(sql).toContain('"therapeutic_process_id"');
      expect(sql).toContain('"professional_id"');
      expect(parameters).toEqual([3, 42]);
      expect(sql).not.toMatch(/\bJOIN\b/);
    } finally {
      Object.defineProperty(runner, 'isTransactionActive', { value: false });
      await runner.release();
    }
  });
  it('generates SET for only status and updated_at, returning the server audit time', async () => {
    const runner = source.createQueryRunner();
    Object.defineProperty(runner, 'isTransactionActive', {
      value: true,
      configurable: true,
    });
    const adapter = new TypeOrmAppointmentRepository(
      runner.manager.getRepository(AppointmentOrmEntity),
    );
    const before = new Appointment(
      3,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '09:00',
      '09:30',
      AppointmentStatus.RESERVED,
      new Date('2026-10-01T10:00Z'),
      new Date('2026-10-01T10:00Z'),
      7,
      null,
    );
    const updated = new Date('2026-10-18T12:00Z');
    let sql = '',
      parameters: unknown[] = [];
    jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockImplementation(function (
        this: UpdateQueryBuilder<AppointmentOrmEntity>,
      ) {
        [sql, parameters] = this.getQueryAndParameters();
        return Promise.resolve({
          affected: 1,
          raw: [{ updated_at: updated }],
          generatedMaps: [],
        });
      });
    try {
      const result = await adapter.recordAttendanceLocked(
        before,
        AppointmentStatus.ATTENDED,
      );
      const changes = sql.split(' SET ')[1].split(' WHERE ')[0];
      expect(
        [...changes.matchAll(/"([a-z_]+)"\s*=/g)].map((m) => m[1]),
      ).toEqual(['status', 'updated_at']);
      expect(changes).toContain('CURRENT_TIMESTAMP');
      expect(sql).toContain('RETURNING "updated_at"');
      expect(parameters).toEqual(
        expect.arrayContaining([3, 42, 'RESERVED', 'ATTENDED']),
      );
      expect(result.updatedAt).toBe(updated);
      expect(result.createdAt).toBe(before.createdAt);
      expect(result.therapeuticProcessId).toBeNull();
    } finally {
      Object.defineProperty(runner, 'isTransactionActive', { value: false });
      await runner.release();
    }
  });
});
