import { EventEmitter } from 'node:events';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { DataSource } from 'typeorm';
import {
  attendancePreflight,
  attendanceTarget,
  ServerIdentity,
} from './appointments-attendance-v3-postgres.support';
import { attendanceMigrations } from './appointments-attendance-v3-authorization';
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
function fake(bad: string) {
  let active = false;
  const calls: string[] = [];
  const q = {
    get isTransactionActive() {
      return active;
    },
    connect: jest.fn(() => Promise.resolve()),
    startTransaction: jest.fn(() => {
      active = true;
      return Promise.resolve();
    }),
    rollbackTransaction: jest.fn(() => {
      active = false;
      return Promise.resolve();
    }),
    release: jest.fn(() => Promise.resolve()),
    query: jest.fn((sql: string, p?: unknown[]) => {
      calls.push(sql);
      if (sql.includes('pg_prepared_xacts'))
        return [{ prepared: bad === 'prepared' ? 1 : 0 }];
      if (sql.startsWith('SET TRANSACTION')) return [];
      if (sql.startsWith('SELECT current_database'))
        return [
          {
            ...identity,
            ...(bad === 'identity'
              ? { database: 'armonia' }
              : bad === 'others'
                ? { others: 1 }
                : {}),
          },
        ];
      if (sql.includes('SELECT nspname')) return bad === 'schema' ? [{}] : [];
      if (sql.includes('NOT c.convalidated'))
        return bad === 'constraint' ? [{}] : [];
      if (sql.includes('FROM pg_tables'))
        return [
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
      if (sql.includes('ORDER BY timestamp'))
        return bad === 'history' ? [] : attendanceMigrations();
      if (sql.includes('SELECT extversion'))
        return [
          { extversion: bad === 'extension' ? '1.7' : '1.8', schema: 'public' },
        ];
      if (sql.startsWith('SELECT count(*)'))
        return [{ count: bad === 'data' ? 1 : 0 }];
      if (sql.includes('AS relations'))
        return [
          {
            relations: bad === 'extra-objects' ? 1 : 0,
            functions: 0,
            triggers: 0,
          },
        ];
      if (sql.includes('FROM pg_index')) return bad === 'index' ? [{}] : [];
      if (sql.includes('conname=ANY'))
        return (bad === 'missing-constraint' ? [] : (p?.[0] as string[])).map(
          (conname) => ({ conname }),
        );
      if (sql.includes('has_schema_privilege'))
        return [{ valid: bad !== 'owner', can_create: true }];
      throw new Error('UNEXPECTED_FAKE_QUERY');
    }),
  };
  const db = {
    createQueryRunner: () => q,
    entityMetadatas: Array.from({ length: 12 }, () => ({})),
    driver: {
      createSchemaBuilder: () => ({
        log: () =>
          Promise.resolve({
            upQueries: bad === 'diff' ? [{}] : [],
            downQueries: [],
          }),
      }),
    },
  } as unknown as DataSource;
  return { db, q, calls, release: q.release };
}
describe('Attendance preflight logic independent of authorization pins', () => {
  it('accepts simulated exact state and releases after rollback', async () => {
    const f = fake('');
    await attendancePreflight(f.db, attendanceTarget());
    expect(f.q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it.each([
    'prepared',
    'identity',
    'others',
    'schema',
    'constraint',
    'history',
    'extension',
    'data',
    'index',
    'missing-constraint',
    'owner',
    'extra-objects',
    'diff',
  ])('rejects %s without attempting writes', async (bad) => {
    const f = fake(bad);
    await expect(
      attendancePreflight(f.db, attendanceTarget()),
    ).rejects.toThrow();
    expect(f.q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(
      f.calls.some((s) =>
        /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)/.test(s),
      ),
    ).toBe(false);
  });
});

it('V3 preflight runs real PostgresQueryRunner.query with one fictitious connection and original connect contract', async () => {
  const f = fake('');
  let acquisitions = 0,
    releases = 0;
  const sent: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string, parameters?: unknown[]) => {
      sent.push(sql);
      const rows =
        sql === 'START TRANSACTION' || sql === 'ROLLBACK'
          ? []
          : await Promise.resolve(f.q.query(sql, parameters));
      return {
        rows,
        rowCount: rows.length,
        command: sql.trim().split(/\s+/)[0],
      };
    },
  });
  const previousDriver = f.db.driver;
  Object.assign(f.db, {
    subscribers: [],
    logger: { logQuery: () => {}, logQueryError: () => {} },
    options: {},
  });
  const driver = {
    connection: f.db,
    options: {},
    connectedQueryRunners: [],
    isReplicated: false,
    createSchemaBuilder: () => previousDriver.createSchemaBuilder(),
    obtainMasterConnection: () => {
      acquisitions++;
      return Promise.resolve([
        client,
        () => {
          releases++;
        },
      ]);
    },
  } as unknown as ConstructorParameters<typeof PostgresQueryRunner>[0];
  const q = new PostgresQueryRunner(driver, 'master');
  const original: unknown = Reflect.get(q, 'connect');
  Object.assign(f.db, { driver, createQueryRunner: () => q });
  expect(await q.connect()).toBe(client);
  await attendancePreflight(f.db, attendanceTarget());
  expect(Reflect.get(q, 'connect') as unknown).toBe(original);
  expect(acquisitions).toBe(1);
  expect(releases).toBe(1);
  expect(sent).toContain('SET TRANSACTION READ ONLY');
  expect(sent.filter((sql) => sql === 'ROLLBACK')).toHaveLength(1);
  expect(sent).not.toContain('COMMIT');
});
