import { DataSource, QueryRunner } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  attendanceTarget,
  attendanceRequested,
  ATTENDANCE_V2_OPT_IN,
  attendanceOptions,
  validateAttendanceTarget,
  safeAttendanceError,
  unchangedIdentity,
} from './appointments-attendance-v2-postgres.support';
import { attendanceProbe } from './appointments-attendance-v2-probe';
import { attendanceMigrations } from './appointments-attendance-v2-authorization';

describe('Attendance runner offline safeguards (not PostgreSQL evidence)', () => {
  it('requires explicit authorization; disabled by default', () => {
    expect(attendanceRequested({})).toBe(false);
    expect(
      attendanceRequested({
        ARMONIA_BOOKING_ATTENDANCE_V2_POSTGRES: 'true',
      }),
    ).toBe(false);
    expect(
      attendanceRequested({
        ARMONIA_BOOKING_ATTENDANCE_V2_POSTGRES: ATTENDANCE_V2_OPT_IN,
      }),
    ).toBe(true);
  });
  it.each(['database', 'username', 'host', 'port'] as const)(
    'rejects altered %s',
    (key) => {
      const target = { ...attendanceTarget(), [key]: 'wrong' };
      expect(() => validateAttendanceTarget(target)).toThrow();
    },
  );
  it('rejects extra destination options', () =>
    expect(() =>
      validateAttendanceTarget({
        ...attendanceTarget(),
        url: 'unexpected',
      } as ReturnType<typeof attendanceTarget>),
    ).toThrow());
  it('fixes target and disables all schema-changing startup features', () => {
    const options = attendanceOptions(attendanceTarget(), 'offline-secret');
    expect(options).toMatchObject({
      database: 'armonia_booking_attendance_v2_test',
      username: 'armonia_booking_attendance_v2_test_runner',
      host: 'localhost',
      port: 5432,
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      migrations: [],
      logging: false,
    });
    expect((options as { extra: { max: number } }).extra.max).toBe(2);
    expect(attendanceMigrations()).toHaveLength(20);
  });
  it.each(['', 'bad\nvalue', 'bad\0value'])(
    'rejects invalid password',
    (password) =>
      expect(() => attendanceOptions(attendanceTarget(), password)).toThrow(),
  );
  it('diagnostics omit raw messages and parameters', () =>
    expect(
      safeAttendanceError({
        message: 'password secret SQL personal',
        driverError: { code: '23503' },
        parameters: ['secret'],
      }),
    ).toEqual({ code: 'ATTENDANCE_V2_CHECK_FAILED', sqlstate: '23503' }));
  it('preservation compares every other column, including unknown future columns', () => {
    const before = {
      id: 1,
      status: 'RESERVED',
      updated_at: 'old',
      patient_id: 2,
      professional_id: 3,
      therapeutic_process_id: null,
      created_at: 'original',
      created_by_user_id: 9,
      extra: 'keep',
    };
    const after = { ...before, status: 'ATTENDED', updated_at: 'new' };
    expect(unchangedIdentity(before, after)).toBe(true);
    for (const key of [
      'patient_id',
      'professional_id',
      'therapeutic_process_id',
      'created_at',
      'created_by_user_id',
      'extra',
    ])
      expect(unchangedIdentity(before, { ...after, [key]: 'changed' })).toBe(
        false,
      );
  });
  function probeFixture(failCommit = false) {
    const commands: string[] = [];
    const query = jest.fn(
      (sql: string, _params?: unknown[], structured?: boolean) => {
        commands.push(sql);
        if (sql === 'COMMIT' && failCommit)
          return Promise.reject(new Error('connection lost'));
        if (sql.startsWith('SELECT status'))
          return Promise.resolve([
            { status: 'ATTENDED', therapeutic_process_id: 4 },
          ]);
        return Promise.resolve(
          structured
            ? { affected: 1, records: [{ updated_at: new Date() }] }
            : [],
        );
      },
    );
    const q = { query } as unknown as QueryRunner;
    const source = { createQueryRunner: () => q } as unknown as DataSource;
    return { source, q, commands };
  }
  const sql =
    'UPDATE "appointments" SET "status"=$1,"updated_at"=CURRENT_TIMESTAMP WHERE id = $2 RETURNING "updated_at"';
  it('preserves structured UPDATE results and observes confirmed rollback after a controlled failure', async () => {
    const f = probeFixture(),
      probe = attendanceProbe(f.source, undefined, true);
    const q = f.source.createQueryRunner();
    try {
      await expect(q.query(sql, ['ATTENDED', 1], true)).rejects.toThrow(
        'CONTROLLED_POST_UPDATE_FAILURE',
      );
      await q.query('ROLLBACK');
      expect(probe.state).toMatchObject({
        updates: 1,
        commits: 0,
        rollbacks: 1,
        rollbackUnknown: false,
      });
      expect(f.commands.some((c) => c.startsWith('SELECT status'))).toBe(true);
    } finally {
      probe.restore();
    }
  });
  it('does not label a lost COMMIT acknowledgement as committed or rolled back', async () => {
    const f = probeFixture(true),
      probe = attendanceProbe(f.source, undefined);
    const q = f.source.createQueryRunner();
    try {
      await expect(q.query('COMMIT')).rejects.toThrow();
      expect(probe.state).toMatchObject({
        commits: 0,
        rollbacks: 0,
        commitUnknown: true,
      });
    } finally {
      probe.restore();
    }
  });
  it('records successful COMMIT only after acknowledgement', async () => {
    const f = probeFixture(),
      events: string[] = [],
      probe = attendanceProbe(f.source, undefined, false, (e) =>
        events.push(e),
      );
    try {
      await f.source.createQueryRunner().query('COMMIT');
      expect(events).toEqual(['COMMIT_STARTED', 'COMMIT_CONFIRMED']);
      expect(probe.state.commits).toBe(1);
    } finally {
      probe.restore();
    }
  });
  it('does not import application startup or migration data source', () => {
    const code = readFileSync(
      join(__dirname, 'appointments-attendance-v2.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(code).not.toMatch(
      /AppModule|AppDataSource|dotenv|runMigrations|\.synchronize\(/,
    );
    expect(code).toContain('jest.retryTimes(0)');
    expect(code).toMatch(
      /attendanceRequested\(\)\s*\?\s*describe\s*:\s*describe\.skip/,
    );
  });
});
// Identity parsing is tested without opening a driver connection.
import { validateAttendanceIdentity } from './appointments-attendance-v2-postgres.support';
describe('Attendance identity checks without PostgreSQL', () => {
  const valid = {
    ...attendanceTarget(),
    database: 'armonia_booking_attendance_v2_test',
    username: 'armonia_booking_attendance_v2_test_runner',
    owner: 'armonia_booking_attendance_v2_test_runner',
    address: '::1',
    port: 5432,
    version: '180003',
    build: 'PostgreSQL Windows',
    schema: 'public',
    path: 'public',
    schemas: ['public'],
    readonly: 'on',
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    rolcanlogin: true,
    memberships: 0,
    others: 0,
  };
  it('accepts only the limited local owner and authorized schema', () =>
    expect(() =>
      validateAttendanceIdentity(valid, attendanceTarget()),
    ).not.toThrow());
  it.each([
    ['database', 'armonia'],
    ['username', 'postgres'],
    ['owner', 'postgres'],
    ['address', '192.168.1.1'],
    ['port', 5433],
    ['version', '180002'],
    ['schema', 'other'],
    ['path', 'public, other'],
    ['schemas', ['public', 'other']],
    ['readonly', 'off'],
    ['rolsuper', true],
    ['rolcreatedb', true],
    ['rolcreaterole', true],
    ['rolreplication', true],
    ['rolbypassrls', true],
    ['rolcanlogin', false],
    ['memberships', 1],
    ['others', 1],
  ])('rejects unsafe identity %s', (key, value) =>
    expect(() =>
      validateAttendanceIdentity(
        { ...valid, [key]: value },
        attendanceTarget(),
      ),
    ).toThrow(),
  );
});
import { EntityManager } from 'typeorm';
import {
  seedAttendanceFixtures,
  Fixtures,
} from './appointments-attendance-v2-fixtures';
describe('Attendance fixture preparation without PostgreSQL', () => {
  it('prepares exactly 28 exclusive fixtures including 16 appointments in one manager', async () => {
    const writes: { sql: string; parameters: unknown[] }[] = [];
    let id = 0;
    const manager = {
      query: (sql: string, parameters: unknown[] = []) => {
        if (sql.startsWith('LOCK TABLE')) return Promise.resolve([]);
        if (sql.includes('AS empty'))
          return Promise.resolve([{ empty: true, others: 0 }]);
        if (sql.startsWith('INSERT')) writes.push({ sql, parameters });
        return Promise.resolve([{ id: ++id }]);
      },
    } as unknown as EntityManager;
    const transaction = jest.fn(
      (_isolation: string, work: (m: EntityManager) => Promise<Fixtures>) =>
        work(manager),
    );
    const fixture = await seedAttendanceFixtures({
      transaction,
    } as unknown as DataSource);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(28);
    expect(fixture.users).toHaveLength(3);
    expect(fixture.professionals).toHaveLength(2);
    expect(fixture.appointments).toHaveLength(16);
    const appointments = writes.filter((w) =>
      w.sql.includes('public.appointments'),
    );
    expect(appointments.slice(0, 6).map((a) => a.parameters[4])).toEqual([
      '09:00',
      '09:30',
      '10:00',
      '10:30',
      '11:00',
      '11:30',
    ]);
    expect(appointments[3].parameters[2]).toBeNull();
    expect(appointments[3].parameters[7]).toBeNull();
    expect(appointments[2].parameters[2]).toBe(fixture.processes[2]);
    expect(appointments[1].parameters[6]).toBe('CONFIRMED');
    expect(appointments[14].parameters[8]).toBe(fixture.appointments[7]);
    expect(appointments[15].parameters[3]).toBe('2000-01-03');
    expect(
      writes
        .filter((w) => w.sql.includes('public.usuarios'))
        .every((w) => String(w.parameters[2]).endsWith('@example.invalid')),
    ).toBe(true);
  });
});
import { databaseEntities } from '../src/database/entities';
import { AppointmentOrmEntity } from '../src/modules/appointments/infrastructure/persistence/appointment.orm-entity';
describe('Probe compatibility with actual TypeORM SQL without PostgreSQL', () => {
  class MetadataSource extends DataSource {
    async inspect() {
      await this.buildMetadatas();
    }
  }
  it('recognizes the quoted identifier and parameter order generated by the installed ORM', async () => {
    const metadata = new MetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      installExtensions: false,
    });
    await metadata.inspect();
    const [sql, parameters] = metadata
      .createQueryBuilder()
      .update(AppointmentOrmEntity)
      .set({
        status: 'ATTENDED' as AppointmentOrmEntity['status'],
        updatedAt: () => 'CURRENT_TIMESTAMP',
      })
      .where(
        'id = :id AND professional_id = :professionalId AND status = :status',
        { id: 321, professionalId: 654, status: 'RESERVED' },
      )
      .returning(['updatedAt'])
      .getQueryAndParameters();
    let readbackId: unknown;
    const q = {
      query: (text: string, values?: unknown[], structured?: boolean) => {
        if (text.startsWith('SELECT status')) {
          readbackId = values?.[0];
          return Promise.resolve([
            { status: 'ATTENDED', therapeutic_process_id: 9 },
          ]);
        }
        return Promise.resolve(
          structured
            ? { affected: 1, records: [{ updated_at: new Date() }] }
            : [],
        );
      },
    } as unknown as QueryRunner;
    const source = { createQueryRunner: () => q } as unknown as DataSource;
    const probe = attendanceProbe(source, undefined);
    try {
      await source.createQueryRunner().query(sql, parameters, true);
      expect(probe.state.updates).toBe(1);
      expect(readbackId).toBe(321);
    } finally {
      probe.restore();
    }
  });
});
describe('Attendance seed revalidation without connections', () => {
  it.each([
    { empty: false, others: 0 },
    { empty: true, others: 1 },
  ])('rejects changed seed state %p before INSERT', async (guard) => {
    const statements: string[] = [];
    const manager = {
      query: (sql: string) => {
        statements.push(sql);
        return Promise.resolve(sql.includes('AS empty') ? [guard] : []);
      },
    } as unknown as EntityManager;
    const source = {
      transaction: (
        _level: string,
        work: (m: EntityManager) => Promise<Fixtures>,
      ) => work(manager),
    } as unknown as DataSource;
    await expect(seedAttendanceFixtures(source)).rejects.toThrow(
      'SEED_STATE_CHANGED_NO_RETRY',
    );
    expect(statements.some((s) => s.startsWith('INSERT'))).toBe(false);
  });
});
