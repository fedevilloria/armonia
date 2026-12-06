import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, QueryResult } from 'typeorm';
import type { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import {
  CASES,
  InsertClock,
  finalProbe,
  emptyState,
  verifyCase,
} from './appointments-final-regression-probe';
import {
  FINAL_REGRESSION_CASES,
  verifyAttendanceCode,
  digest,
  verifyAttendancePins,
  attendanceMigrations,
} from './appointments-final-regression-authorization';
import {
  attendanceTarget,
  validateAttendanceTarget,
  attendanceOptions,
  validateAttendanceIdentity,
  safeAttendanceError,
  attendanceRequested,
  attendancePreflight,
  type ServerIdentity,
} from './appointments-final-regression-postgres.support';
import { isFutureStart } from '../src/modules/appointments/domain/services/center-time';
import {
  verifyPreservation,
  verifySuccessfulRow,
  type Snapshot,
} from './appointments-final-regression-audit';
const row = {
  id: 1,
  professional_id: 42,
  patient_id: 25,
  therapeutic_process_id: 31,
  created_by_user_id: 7,
  rescheduled_from_id: null,
  date: '2030-01-07',
  start_time: '09:30:00',
  end_time: '10:00:00',
  status: 'RESERVED',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
const ids = {
  user: 7,
  professional: 42,
  patient: 25,
  process: 31,
  specialty: 1,
  availability: 1,
};
function harness(failCommand?: string) {
  const source = new DataSource(
    attendanceOptions(attendanceTarget(), 'synthetic-unused'),
  );
  const driver = source.driver as PostgresDriver;
  let committed: Record<string, unknown>[] = [];
  const transport = Object.assign(new EventEmitter(), {
    query: jest.fn(async (sql: string) => {
      await Promise.resolve();
      if (sql === failCommand)
        throw Object.assign(new Error('private original SQL or credential'), {
          code: '08006',
        });
      const command = sql.split(' ')[0];
      if (sql.startsWith('SELECT to_jsonb'))
        return { command: 'SELECT', rowCount: 1, rows: [{ row }] };
      if (command === 'COMMIT') committed = [row];
      if (command === 'ROLLBACK') committed = [];
      return {
        command,
        rowCount: command === 'INSERT' ? 1 : 0,
        rows: command === 'INSERT' ? [{ id: 1 }] : [],
      };
    }),
  });
  const release = jest.fn();
  jest
    .spyOn(driver, 'obtainMasterConnection')
    .mockResolvedValue([transport, release]);
  return { source, transport, release, rows: () => committed };
}
describe('Final regression preparation: no PostgreSQL transport', () => {
  it('authorizes current code and exactly three ordered cases', () => {
    expect(verifyAttendanceCode()).toMatch(/^[a-f0-9]{64}$/);
    expect(CASES).toEqual(FINAL_REGRESSION_CASES);
    expect(CASES).toHaveLength(3);
  });
  it.each(CASES)(
    'real PostgresQueryRunner preserves connect and INSERT result: %s',
    async (name) => {
      const h = harness(),
        events: string[] = [],
        clock = new InsertClock();
      const probe = finalProbe(h.source, clock, (event) => events.push(event));
      probe.begin(name);
      const q = h.source.createQueryRunner();
      expect(q).toBeInstanceOf(PostgresQueryRunner);
      expect(Object.getOwnPropertyDescriptor(q, 'connect')).toBeUndefined();
      expect(await q.connect()).toBe(h.transport);
      await q.startTransaction('READ COMMITTED');
      await expect(q.query('SELECT 1')).resolves.toEqual([]);
      expect(isFutureStart('2030-01-07', '09:30', clock.now())).toBe(true);
      const result = await q.query(
        'INSERT INTO "appointments" ("professional_id") VALUES ($1) RETURNING "id"',
        [42],
        true,
      );
      expect(result).toBeInstanceOf(QueryResult);
      expect(result.records).toEqual([{ id: 1 }]);
      expect(events.indexOf('INSERT_CONFIRMED')).toBeLessThan(
        events.indexOf('CLOCK_ADVANCED_AFTER_INSERT'),
      );
      const future = isFutureStart('2030-01-07', '09:30', clock.now());
      expect(future).toBe(name === 'FUTURE_START_AFTER_INSERT');
      if (future) await q.commitTransaction();
      else await q.rollbackTransaction();
      await q.release();
      verifyCase(name, probe.state, future ? 201 : 400, h.rows());
      expect(probe.live.size).toBe(0);
      expect(h.release).toHaveBeenCalledTimes(1);
      probe.end();
      probe.restore();
    },
  );
  it('an early HTTP 400 cannot pass without INSERT and rollback evidence', () =>
    expect(() =>
      verifyCase('EXACT_START_AFTER_INSERT', emptyState(), 400, []),
    ).toThrow('CASE_TRANSACTION_OR_HTTP_MISMATCH'));
  it.each([
    'UPDATE appointments SET status=1',
    'DELETE FROM appointments',
    'TRUNCATE appointments',
    'DROP TABLE appointments',
    'WITH changed AS (SELECT 1) SELECT 1',
  ])('refuses compensations: %s', async (sql) => {
    const h = harness(),
      p = finalProbe(h.source, new InsertClock(), () => {});
    const q = h.source.createQueryRunner();
    await expect(q.query(sql)).rejects.toThrow('FORBIDDEN_OPERATION');
    expect(h.transport.query).not.toHaveBeenCalled();
    await q.release();
    p.restore();
  });
  it.each(['COMMIT', 'ROLLBACK'])(
    'records uncertainty without revealing errors: %s',
    async (command) => {
      const h = harness(command),
        events: { event: string; detail: unknown }[] = [];
      const p = finalProbe(h.source, new InsertClock(), (event, detail) =>
        events.push({ event, detail }),
      );
      p.begin('EXACT_START_AFTER_INSERT');
      const q = h.source.createQueryRunner();
      await expect(q.query(command)).rejects.toMatchObject({
        driverError: { code: '08006' },
      });
      expect(events.some((e) => e.event === command + '_UNKNOWN')).toBe(true);
      expect(JSON.stringify(events)).not.toContain('private original');
      await q.release();
      p.end();
      p.restore();
    },
  );
  it('rejects releasing the probe while a runner remains open', async () => {
    const h = harness(),
      p = finalProbe(h.source, new InsertClock(), () => {});
    const q = h.source.createQueryRunner();
    expect(() => p.restore()).toThrow('RUNNER_NOT_RELEASED');
    await q.release();
    p.restore();
  });
  it('rejects a missing or changed successful row', () => {
    const state = {
      ...emptyState(),
      inserts: 1,
      started: 1,
      commits: 1,
      inserted: row,
    };
    expect(() =>
      verifyCase('FUTURE_START_AFTER_INSERT', state, 201, []),
    ).toThrow();
    expect(() =>
      verifyCase('FUTURE_START_AFTER_INSERT', state, 201, [
        { ...row, patient_id: 99 },
      ]),
    ).toThrow('PERSISTED_ROW_MISMATCH');
  });
  it.each([
    'professional_id',
    'patient_id',
    'therapeutic_process_id',
    'created_by_user_id',
    'rescheduled_from_id',
    'date',
    'start_time',
    'end_time',
    'status',
    'created_at',
    'updated_at',
  ])('audits full clinical and creation fields: %s', (field) => {
    verifySuccessfulRow(row, ids);
    expect(() =>
      verifySuccessfulRow({ ...row, [field]: 'unexpected' }, ids),
    ).toThrow();
  });
  it('compares every other table and allows only the consumed appointment sequence', () => {
    const before: Snapshot = {
      tables: { patients: { count: 1, sha256: 'abc' } },
      schema: 'schema',
      sequences: {
        appointments_id_seq: { last: '1', called: false },
        patients_idPaciente_seq: { last: '1', called: true },
      },
    };
    const after: Snapshot = {
      ...before,
      sequences: {
        ...before.sequences,
        appointments_id_seq: { last: '3', called: true },
      },
    };
    verifyPreservation(before, after, 3);
    expect(() =>
      verifyPreservation(before, { ...after, schema: 'wrong' }, 3),
    ).toThrow('SCHEMA_CHANGED');
    expect(() =>
      verifyPreservation(
        before,
        {
          ...after,
          tables: { ...before.tables, patients: { count: 1, sha256: 'wrong' } },
        },
        3,
      ),
    ).toThrow('OTHER_TABLE_CHANGED');
    expect(() =>
      verifyPreservation(
        before,
        {
          ...after,
          sequences: {
            ...after.sequences,
            patients_idPaciente_seq: { last: '2', called: true },
          },
        },
        3,
      ),
    ).toThrow('OTHER_SEQUENCE_CHANGED');
  });
  const identity: ServerIdentity = {
    database: attendanceTarget().database,
    username: attendanceTarget().username,
    owner: attendanceTarget().username,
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
  it('permits only the fixed target with automatic actions disabled', () => {
    expect(() =>
      validateAttendanceIdentity(identity, attendanceTarget()),
    ).not.toThrow();
    const o = attendanceOptions(attendanceTarget(), 'synthetic');
    for (const key of [
      'synchronize',
      'migrationsRun',
      'dropSchema',
      'installExtensions',
      'logging',
    ])
      expect(o).toHaveProperty(key, false);
    expect(attendanceRequested({})).toBe(false);
  });
  it.each([
    'armonia',
    'armonia_booking_attendance_test',
    'armonia_booking_attendance_v2_test',
    'armonia_booking_attendance_v3_test',
  ])('rejects other database %s', (database) =>
    expect(() =>
      validateAttendanceTarget({ ...attendanceTarget(), database }),
    ).toThrow(),
  );
  it.each([
    ['others', 1],
    ['memberships', 1],
    ['port', 5433],
    ['version', '180004'],
    ['rolsuper', true],
    ['owner', 'postgres'],
    ['readonly', 'off'],
    ['address', '8.8.8.8'],
  ])('rejects identity mismatch %s', (key, value) =>
    expect(() =>
      validateAttendanceIdentity(
        { ...identity, [key]: value },
        attendanceTarget(),
      ),
    ).toThrow(),
  );
  it('rejects changed authorization without exposing credentials', () => {
    const pins = {
      branch: 'integracion-clinica-back2-back3',
      head: '988ca77abbe4a65d7c2d24485381dda64ead6c91',
      files: { 'backend/src/test.ts': digest('before') },
    };
    expect(() =>
      verifyAttendancePins(pins, () => Buffer.from('after'), pins),
    ).toThrow('FINAL_REGRESSION_CODE_CHANGED');
    expect(safeAttendanceError(new Error('password secret SQL'))).toEqual({
      code: 'FINAL_REGRESSION_CHECK_FAILED',
    });
  });
  it('keeps historical manifests and migration/entity hashes unchanged', () => {
    const historical = JSON.parse(
      readFileSync(
        join(__dirname, 'appointments-attendance-v3-code.json'),
        'utf8',
      ),
    ) as { files: Record<string, string> };
    for (const [file, hash] of Object.entries(historical.files))
      if (
        file.startsWith('backend/src/migrations/') ||
        file.endsWith('appointment.orm-entity.ts') ||
        file.endsWith('therapeutic-process.orm-entity.ts')
      )
        expect(digest(readFileSync(join(__dirname, '../..', file)))).toBe(hash);
  });
  it('keeps exactly three real tests, STOPPED_NO_RETRY and evidence outside the repository', () => {
    const source = readFileSync(
      join(__dirname, 'appointments-final-regression.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(source).toContain('it.each(CASES)');
    expect(source).toContain("record('CASE_NOT_EXECUTED')");
    expect(source).toContain('jest.retryTimes(0)');
    expect(source).not.toMatch(/pg_sleep|(?<!\.)\bsetTimeout\(/);
    expect(source).not.toMatch(/AppModule|AppDataSource/);
    const launcher = readFileSync(
      join(__dirname, 'run-final-regression-postgres.ps1'),
      'utf8',
    );
    expect(launcher).toContain('$count -eq 3');
    expect(launcher).toContain('CASE_NOT_EXECUTED');
    expect(launcher).toContain('CreateNew');
  });
  it.each([
    'valid',
    'catalog',
    'history',
    'extension',
    'indexes',
    'business',
    'owner',
  ])(
    'actual read-only preflight rejects drift without SQL writes: %s',
    async (drift) => {
      const h = harness();
      await (
        h.source as unknown as { buildMetadatas(): Promise<void> }
      ).buildMetadatas();
      const constraintNames = [
        'EX_appointments_professional_time',
        'CK_appointments_time_order',
        'FK_appointments_therapeutic_process_identity',
        'UQ_therapeutic_process_booking_identity',
        'UQ_appointments_rescheduled_from',
        'FK_appointments_rescheduled_from',
        'CK_appointments_rescheduled_from_not_self',
      ];
      let active = false;
      const releaseSpy = jest.fn().mockResolvedValue(undefined);
      const fake = {
        connect: jest.fn().mockResolvedValue({ transport: 'synthetic' }),
        get isTransactionActive() {
          return active;
        },
        startTransaction: jest.fn().mockImplementation(() => {
          active = true;
          return Promise.resolve();
        }),
        rollbackTransaction: jest.fn().mockImplementation(() => {
          active = false;
          return Promise.resolve();
        }),
        release: releaseSpy,
        query: jest.fn((sql: string): Promise<unknown> => {
          let rows: unknown = [];
          if (sql.startsWith('SELECT current_database')) rows = [identity];
          else if (sql.includes('FROM pg_tables'))
            rows = [
              'appointments',
              'availabilities',
              'especialidades',
              'estados_proceso_terapeutico',
              'evoluciones_clinicas',
              'historias_clinicas',
              'migrations',
              'patients',
              'procesos_terapeuticos',
              'profesionales',
              'roles',
              'tipos_documento',
              'usuarios',
            ].map((tablename) => ({ tablename }));
          else if (sql.startsWith('SELECT name,timestamp'))
            rows = drift === 'history' ? [] : attendanceMigrations();
          else if (sql.startsWith('SELECT extversion'))
            rows = [
              {
                extversion: drift === 'extension' ? '1.7' : '1.8',
                schema: 'public',
              },
            ];
          else if (sql.startsWith('SELECT "idRol"'))
            rows =
              drift === 'catalog'
                ? []
                : [
                    {
                      idRol: 1,
                      nombre: 'ADMINISTRADOR',
                      descripcion: 'Administrador del sistema',
                    },
                    {
                      idRol: 2,
                      nombre: 'PROFESIONAL',
                      descripcion: 'Profesional del centro de salud',
                    },
                  ];
          else if (sql.startsWith('SELECT "idTipoDocumento"'))
            rows = [
              { idTipoDocumento: 1, descripcion: 'DNI' },
              { idTipoDocumento: 2, descripcion: 'Pasaporte' },
              { idTipoDocumento: 3, descripcion: 'C\u00e9dula de identidad' },
            ];
          else if (sql.startsWith('SELECT "idEstadoProcesoTerapeutico"'))
            rows = [
              { idEstadoProcesoTerapeutico: 1, nombre: 'Activo' },
              { idEstadoProcesoTerapeutico: 2, nombre: 'Dado de alta' },
              { idEstadoProcesoTerapeutico: 3, nombre: 'Inactivo' },
              { idEstadoProcesoTerapeutico: 4, nombre: 'Derivado' },
            ];
          else if (sql.startsWith('SELECT last_value'))
            rows = [{ last: '1', called: false }];
          else if (sql.startsWith('SELECT count(*)::int AS count'))
            rows = [{ count: drift === 'business' ? 1 : 0 }];
          else if (sql.includes(' AS relations'))
            rows = [{ relations: 0, functions: 0, triggers: 0 }];
          else if (sql.startsWith('SELECT i.indexrelid'))
            rows = drift === 'indexes' ? [{}] : [];
          else if (sql.includes('conname=ANY'))
            rows = constraintNames.map((conname) => ({ conname }));
          else if (sql.startsWith('SELECT NOT EXISTS'))
            rows = [{ valid: drift !== 'owner', can_create: true }];
          else if (sql.includes('pg_prepared_xacts')) rows = [{ prepared: 0 }];
          return Promise.resolve(rows);
        }),
      };
      const builder = h.source.driver.createSchemaBuilder();
      jest
        .spyOn(builder, 'log')
        .mockResolvedValue({ upQueries: [], downQueries: [] });
      jest
        .spyOn(h.source.driver, 'createSchemaBuilder')
        .mockReturnValue(builder);
      jest
        .spyOn(h.source, 'createQueryRunner')
        .mockReturnValue(fake as unknown as import('typeorm').QueryRunner);
      if (drift === 'valid')
        await expect(
          attendancePreflight(h.source, attendanceTarget()),
        ).resolves.toBeUndefined();
      else
        await expect(
          attendancePreflight(h.source, attendanceTarget()),
        ).rejects.toThrow();
      expect(fake.startTransaction).toHaveBeenCalledWith('REPEATABLE READ');
      expect(fake.query).toHaveBeenCalledWith('SET TRANSACTION READ ONLY');
      expect(fake.rollbackTransaction).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(
        fake.query.mock.calls.every(([sql]) =>
          /^(SELECT|SET TRANSACTION READ ONLY)/.test(sql),
        ),
      ).toBe(true);
    },
  );
});
