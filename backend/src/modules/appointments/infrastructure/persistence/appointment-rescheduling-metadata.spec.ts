import { DataSource, SelectQueryBuilder, UpdateQueryBuilder } from 'typeorm';
import { databaseEntities } from '../../../../database/entities';
import { AppointmentOrmEntity } from './appointment.orm-entity';
import { TypeOrmAppointmentRepository } from '../repositories/typeorm-appointment.repository';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as Status } from '../../domain/enums/appointment-status.enum';
class MetadataSource extends DataSource {
  async inspect() {
    await this.buildMetadatas();
  }
}
describe('Rescheduling metadata and generated SQL without PostgreSQL', () => {
  const source = new MetadataSource({
    type: 'postgres',
    schema: 'public',
    entities: databaseEntities,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
  });
  beforeAll(() => source.inspect());
  afterEach(() => jest.restoreAllMocks());
  it('keeps 12 entities and a single nullable self-referencing column without cascades', () => {
    expect(source.entityMetadatas).toHaveLength(12);
    const m = source.getMetadata(AppointmentOrmEntity);
    const column = m.findColumnWithPropertyName('rescheduledFromId')!;
    expect(column.databaseName).toBe('rescheduled_from_id');
    expect(source.driver.normalizeType(column)).toBe('integer');
    expect(column.isNullable).toBe(true);
    expect(
      m.columns.filter((c) => c.databaseName === 'rescheduled_from_id'),
    ).toHaveLength(1);
    const fk = m.foreignKeys.find(
      (k) => k.name === 'FK_appointments_rescheduled_from',
    )!;
    expect(fk.columnNames).toEqual(['rescheduled_from_id']);
    expect(fk.referencedColumnNames).toEqual(['id']);
    expect(fk.referencedEntityMetadata).toBe(m);
    expect(fk.onDelete).toBe('RESTRICT');
    expect(fk.onUpdate).toBe('NO ACTION');
    const relation = m.findRelationWithPropertyPath('rescheduledFrom')!;
    expect(relation.isEager).toBe(false);
    expect(relation.isCascadeInsert).toBe(false);
    expect(relation.isCascadeUpdate).toBe(false);
    expect(
      m.uniques
        .find((u) => u.name === 'UQ_appointments_rescheduled_from')!
        .columns.map((c) => c.databaseName),
    ).toEqual(['rescheduled_from_id']);
    expect(
      m.checks.find(
        (c) => c.name === 'CK_appointments_rescheduled_from_not_self',
      ),
    ).toBeDefined();
    expect(m.exclusions.map((c) => c.name)).toContain(
      'EX_appointments_professional_time',
    );
    expect(m.foreignKeys.map((c) => c.name)).toContain(
      'FK_appointments_therapeutic_process_identity',
    );
  });
  it('reads hidden process and linked original under an owned FOR UPDATE, without joining another patient', async () => {
    const q = source.createQueryRunner();
    Object.defineProperty(q, 'isTransactionActive', {
      value: true,
      configurable: true,
    });
    const repository = new TypeOrmAppointmentRepository(
      q.manager.getRepository(AppointmentOrmEntity),
    );
    let sql = '';
    let parameters: unknown[] = [];
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getOne')
      .mockImplementation(function (
        this: SelectQueryBuilder<AppointmentOrmEntity>,
      ) {
        [sql, parameters] = this.getQueryAndParameters();
        return Promise.resolve(null);
      });
    try {
      await repository.findOwnedForReschedulingUpdate(3, 42);
      expect(sql).toContain('rescheduled_from_id');
      expect(sql).toContain('therapeutic_process_id');
      expect(sql).toMatch(/FOR UPDATE/);
      expect(sql).not.toMatch(/\bJOIN\b/);
      expect(parameters).toEqual([3, 42]);
    } finally {
      Object.defineProperty(q, 'isTransactionActive', { value: false });
      await q.release();
    }
  });
  it('marks only status and updated_at while keeping previous chain and all identity', async () => {
    const q = source.createQueryRunner();
    Object.defineProperty(q, 'isTransactionActive', {
      value: true,
      configurable: true,
    });
    const repository = new TypeOrmAppointmentRepository(
      q.manager.getRepository(AppointmentOrmEntity),
    );
    const before = new Appointment(
      3,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '09:00',
      '09:30',
      Status.CONFIRMED,
      new Date('2026-10-01T10:00Z'),
      new Date('2026-10-01T10:00Z'),
      5,
      31,
      1,
    );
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
          raw: [{ updated_at: new Date('2026-10-18T12:00Z') }],
          generatedMaps: [],
        });
      });
    try {
      const result = await repository.markRescheduledLocked(before);
      const set = sql.split(' SET ')[1].split(' WHERE ')[0];
      expect([...set.matchAll(/"([a-z_]+)"\s*=/g)].map((m) => m[1])).toEqual([
        'status',
        'updated_at',
      ]);
      expect(parameters).toEqual(
        expect.arrayContaining([3, 42, Status.CONFIRMED, Status.RESCHEDULED]),
      );
      expect(result).toMatchObject({
        ...before,
        status: Status.RESCHEDULED,
        updatedAt: new Date('2026-10-18T12:00Z'),
      });
    } finally {
      Object.defineProperty(q, 'isTransactionActive', { value: false });
      await q.release();
    }
  });
});
