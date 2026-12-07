import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { DataSource, QueryRunner } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  target,
  requested,
  options,
  migrations,
  validateIdentity,
  Identity,
  need,
  safeFailure,
  verifyCode,
  schema19,
} from './appointments-rescheduling-postgres.support';
import { trace, first19 } from './appointments-rescheduling-probe';
import { compareUpgrade, Snapshot } from './appointments-rescheduling-audit';
import { databaseEntities } from '../src/database/entities';

describe('Rescheduling suites: offline safeguards, not PostgreSQL evidence', () => {
  it('verifies code pins and the current Git revision without connecting', () =>
    expect(() => verifyCode()).not.toThrow());
  it('loads exactly 20 actual migrations and can select the first 19', () => {
    expect(migrations()).toHaveLength(20);
    expect(migrations(19)).toHaveLength(19);
    expect(migrations()[19].name).toBe(
      'AddAppointmentRescheduling1795132800000',
    );
  });
  it.each(['Fresh', 'Upgrade', 'HttpSchema', 'Http'] as const)(
    'requires an explicit matching authorization for %s',
    (mode) => {
      expect(requested(mode, {})).toBe(false);
      expect(
        requested(mode, {
          ARMONIA_RESCHEDULING_MODE: mode,
          ARMONIA_RESCHEDULING_AUTHORIZATION: 'true',
        }),
      ).toBe(false);
      expect(
        requested(mode, {
          ARMONIA_RESCHEDULING_MODE: mode,
          ARMONIA_RESCHEDULING_AUTHORIZATION:
            'RUN_AUTHORIZED_RESCHEDULING_' + mode.toUpperCase() + '_ONCE',
        }),
      ).toBe(true);
    },
  );
  it('allows exactly three new destinations; HttpSchema is only a separate phase of Http', () => {
    expect(
      new Set(
        ['Fresh', 'Upgrade', 'Http'].map(
          (m) => target(m as 'Fresh' | 'Upgrade' | 'Http').database,
        ),
      ).size,
    ).toBe(3);
    expect(target('HttpSchema')).toEqual(target('Http'));
    expect(() => target('armonia' as 'Http')).toThrow();
  });
  it('connection options are fixed, quiet and disable all implicit schema writes', () => {
    const o = options('Http', 'offline-placeholder');
    expect(o).toMatchObject({
      type: 'postgres',
      host: 'localhost',
      port: 5432,
      database: 'armonia_booking_rescheduling_http_test',
      username: 'armonia_booking_rescheduling_http_test_runner',
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
    });
    expect((o.extra as { max: number }).max).toBe(2);
    expect(
      (
        options('Http', 'offline-placeholder', 20, true).extra as {
          max: number;
        }
      ).max,
    ).toBe(1);
  });
  it.each(['', 'bad\nvalue', 'bad\0value'])(
    'rejects invalid credentials before initialization',
    (password) => expect(() => options('Http', password)).toThrow(),
  );
  const valid: Identity = {
    ...target('Http'),
    owner: target('Http').username,
    address: '::1',
    version: '180003',
    build: 'PostgreSQL 18.3 Windows',
    schema: 'public',
    path: 'public',
    schemas: ['public'],
    readonly: 'on',
    login: true,
    superuser: false,
    createdb: false,
    createrole: false,
    replication: false,
    bypassrls: false,
    memberships: 0,
    canCreate: true,
    pid: 100,
  };
  it('accepts the local limited owner in read-only preflight', () =>
    expect(() => validateIdentity(valid, 'Http', true)).not.toThrow());
  it.each([
    ['database', 'armonia'],
    ['username', 'postgres'],
    ['owner', 'postgres'],
    ['address', '192.0.2.1'],
    ['port', 5433],
    ['version', '180002'],
    ['schema', 'other'],
    ['path', 'public,other'],
    ['schemas', ['public', 'other']],
    ['readonly', 'off'],
    ['superuser', true],
    ['createdb', true],
    ['createrole', true],
    ['replication', true],
    ['bypassrls', true],
    ['memberships', 1],
    ['canCreate', false],
  ])('rejects unsafe identity %s', (key, value) =>
    expect(() =>
      validateIdentity({ ...valid, [String(key)]: value }, 'Http', true),
    ).toThrow(),
  );
  it('redacts raw driver details and authentication failures', () =>
    expect(
      safeFailure({
        message: 'SQL password private data',
        driverError: { code: '28P01' },
        parameters: ['secret'],
      }),
    ).toEqual({ code: 'RESCHEDULING_CHECK_FAILED', sqlstate: '28P01' }));
  class MetadataSource extends DataSource {
    async inspect() {
      await this.buildMetadatas();
    }
  }
  it('checks 12 entities and rescheduling relation metadata without initialize', async () => {
    const db = new MetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      synchronize: false,
      migrationsRun: false,
      installExtensions: false,
    });
    const initialize = jest.spyOn(db, 'initialize');
    await db.inspect();
    expect(db.entityMetadatas).toHaveLength(12);
    expect(
      db.entityMetadatas
        .find((m) => m.tableName === 'appointments')
        ?.findColumnWithPropertyName('rescheduledFromId'),
    ).toBeDefined();
    expect(initialize).not.toHaveBeenCalled();
  });
  it('runs only the first 19 classes with transaction all, then restores the pending migration list', async () => {
    const instances = migrations().map((m) => new m.migration());
    const runMigrations = jest.fn(() => {
      expect(instances).toHaveLength(19);
      return Promise.resolve([]);
    });
    const db = {
      migrations: instances,
      runMigrations,
    } as unknown as DataSource;
    await first19(db);
    expect(runMigrations).toHaveBeenCalledWith({ transaction: 'all' });
    expect(instances).toHaveLength(20);
  });
  it('restores the migration list after a failed install without retrying', async () => {
    const instances = migrations().map((m) => new m.migration()),
      runMigrations = jest.fn().mockRejectedValue(new Error('controlled'));
    await expect(
      first19({
        migrations: instances,
        runMigrations,
      } as unknown as DataSource),
    ).rejects.toThrow('controlled');
    expect(instances).toHaveLength(20);
    expect(runMigrations).toHaveBeenCalledTimes(1);
  });
  function probeFixture(failCommit = false) {
    const before = {
      id: 3,
      professional_id: 42,
      patient_id: 25,
      therapeutic_process_id: 31,
      rescheduled_from_id: 1,
      status: 'RESERVED',
      updated_at: 'old',
      created_at: 'original',
      created_by_user_id: 5,
      date: '2030-01-07',
      start_time: '09:00:00',
      end_time: '09:30:00',
    };
    let row = { ...before },
      child: Record<string, unknown> | undefined;
    const query = jest.fn<Promise<unknown>, [string, unknown[]?, boolean?]>(
      (sql, parameters, structured) => {
        if (sql.startsWith('SELECT current_database'))
          return Promise.resolve([{ ...valid, readonly: 'off' }]);
        if (sql.startsWith('SELECT *'))
          return Promise.resolve(
            parameters?.[0] === 3 ? [{ ...row }] : child ? [{ ...child }] : [],
          );
        if (sql.startsWith('UPDATE')) {
          row = { ...row, status: 'RESCHEDULED', updated_at: 'new' };
          return Promise.resolve(
            structured ? { affected: 1, records: [] } : [],
          );
        }
        if (sql.startsWith('INSERT')) {
          child = {
            ...before,
            id: 77,
            status: 'RESERVED',
            rescheduled_from_id: 3,
            created_by_user_id: 7,
          };
          return Promise.resolve(
            structured ? { affected: 1, records: [{ id: 77 }] } : [{ id: 77 }],
          );
        }
        if (sql === 'COMMIT' && failCommit)
          return Promise.reject(
            Object.assign(new Error('sensitive driver message'), {
              code: '08006',
            }),
          );
        if (sql === 'ROLLBACK') {
          row = { ...before };
          child = undefined;
        }
        return Promise.resolve([]);
      },
    );
    const q = { query } as unknown as QueryRunner,
      db = { createQueryRunner: () => q } as unknown as DataSource;
    return { db, query, get: () => ({ row, child }) };
  }
  const update =
    'UPDATE "appointments" SET "status" = $1, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = $2';
  const insert =
    'INSERT INTO "appointments" ("status") VALUES ($1) RETURNING "id"';
  it.each([
    'before-update',
    'after-update',
    'before-insert',
    'after-insert',
  ] as const)(
    'observes the actual command boundary for simulated %s failure',
    async (fault) => {
      const f = probeFixture(),
        events: string[] = [],
        p = trace(
          f.db,
          'Http',
          (event) => events.push(event),
          undefined,
          fault,
        );
      const q = f.db.createQueryRunner();
      try {
        await expect(
          (async () => {
            await q.query(update, ['RESCHEDULED', 3], true);
            await q.query(insert, ['RESERVED'], true);
          })(),
        ).rejects.toThrow();
        await q.query('ROLLBACK');
        expect(p.state.commits).toBe(0);
        expect(p.state.rollbacks).toBe(1);
        expect(p.state.updates).toBe(fault === 'before-update' ? 0 : 1);
        expect(p.state.inserts).toBe(fault === 'after-insert' ? 1 : 0);
        expect(f.get().row.status).toBe('RESERVED');
        expect(f.get().child).toBeUndefined();
        expect(events).toContain('ROLLBACK_CONFIRMED');
      } finally {
        p.restore();
      }
    },
  );
  it('leaves a lost COMMIT acknowledgement uncertain even if rollback later returns', async () => {
    const f = probeFixture(true),
      p = trace(f.db, 'Http', () => {}),
      q = f.db.createQueryRunner();
    try {
      await expect(q.query('COMMIT')).rejects.toBeDefined();
      await q.query('ROLLBACK');
      expect(p.state.commitUnknown).toBe(true);
      expect(p.state.commits).toBe(0);
    } finally {
      p.restore();
    }
  });
  it('rejects SQL that could change identity during the original UPDATE', async () => {
    const f = probeFixture(),
      p = trace(f.db, 'Http', () => {});
    try {
      await expect(
        f.db
          .createQueryRunner()
          .query(
            'UPDATE "appointments" SET "patient_id"=$1 WHERE id = $2',
            [99, 3],
            true,
          ),
      ).rejects.toThrow('UNEXPECTED_UPDATE_COLUMNS');
      expect(p.state.updates).toBe(0);
    } finally {
      p.restore();
    }
  });
  function baseline(): Snapshot {
    return {
      data: { appointments: 'same' },
      counts: { appointments: 16 },
      columns: [{ table_name: 'appointments', column_name: 'id', attnum: 1 }],
      constraints: [],
      indexes: [],
      enums: [],
      extensions: [],
      sequences: {
        migrations_id_seq: { last: '19', called: true },
        appointments_id_seq: { last: '16', called: true },
      },
      history: Array.from({ length: 19 }, (_, i) => ({ id: i + 1 })),
      migrationSequence: 'migrations_id_seq',
    };
  }
  function upgraded(before: Snapshot): Snapshot {
    return {
      ...before,
      columns: [
        ...before.columns,
        {
          table_name: 'appointments',
          column_name: 'rescheduled_from_id',
          type: 'integer',
          attnotnull: false,
          default_expr: null,
        },
      ],
      constraints: [
        'UQ_appointments_rescheduled_from',
        'FK_appointments_rescheduled_from',
        'CK_appointments_rescheduled_from_not_self',
      ].map((conname) => ({ conname })),
      indexes: [{ name: 'UQ_appointments_rescheduled_from' }],
      sequences: {
        ...before.sequences,
        migrations_id_seq: { last: '20', called: true },
      },
      history: [...before.history, { id: 20 }],
    };
  }
  it('accepts only the defined additive upgrade and expected migrations sequence advance', () => {
    const before = baseline();
    expect(() => compareUpgrade(before, upgraded(before))).not.toThrow();
  });
  it.each([
    'data',
    'columns',
    'constraints',
    'indexes',
    'enums',
    'extensions',
    'sequences',
    'history',
  ] as const)('rejects preservation drift in %s', (field) => {
    const before = baseline(),
      after = upgraded(before);
    if (field === 'data') after.data = { appointments: 'changed' };
    else if (field === 'sequences')
      after.sequences = {
        ...after.sequences,
        appointments_id_seq: { last: '17', called: true },
      };
    else if (field === 'columns')
      after.columns = [
        ...after.columns,
        { table_name: 'appointments', column_name: 'unexpected' },
      ];
    else if (field === 'history')
      after.history = [{ id: 99 }, ...after.history.slice(1)];
    else after[field] = [...after[field], { unexpected: true }];
    expect(() => compareUpgrade(before, after)).toThrow();
  });
  it('keeps prior suites out of the new config and uses only dedicated entry points', () => {
    const config = readFileSync(
      join(__dirname, 'jest-appointments-rescheduling.json'),
      'utf8',
    );
    expect(config).toContain('appointments-rescheduling');
    for (const file of [
      'appointments-rescheduling-http.postgres.e2e-spec.ts',
      'appointments-rescheduling-schema.postgres.e2e-spec.ts',
    ]) {
      const code = readFileSync(join(__dirname, file), 'utf8');
      expect(code).toContain('jest.retryTimes(0)');
      expect(code).not.toMatch(
        /from ['"].*(?:app\.module|data-source)|dotenv|\.synchronize\(/,
      );
    }
  });
  it('requires namespace and error guards to fail closed', () =>
    expect(() => need(false, 'STOPPED_NO_RETRY')).toThrow('STOPPED_NO_RETRY'));
});
import {
  preflight,
  identitySql,
  validateEvidence,
} from './appointments-rescheduling-postgres.support';
import {
  seedReschedulingFixtures,
  scenarioNames,
  placement,
} from './appointments-rescheduling-fixtures';
import type { EntityManager } from 'typeorm';
describe('Preflight and fixture SQL compatibility without PostgreSQL', () => {
  const identity: Identity = {
    ...target('HttpSchema'),
    owner: target('HttpSchema').username,
    address: '::1',
    version: '180003',
    build: 'Windows PostgreSQL',
    schema: 'public',
    path: 'public',
    schemas: ['public'],
    readonly: 'on',
    login: true,
    superuser: false,
    createdb: false,
    createrole: false,
    replication: false,
    bypassrls: false,
    memberships: 0,
    canCreate: true,
    pid: 99,
  };
  function fakeSource(
    overrides: Partial<{
      others: number;
      extra_schemas: number;
      version: string;
      schema: string;
      history: boolean;
      objects: number;
      functions: number;
    }> = {},
  ) {
    const state = {
      others: 0,
      extra_schemas: 0,
      version: '1.8',
      schema: 'public',
      history: false,
      objects: 0,
      functions: 0,
      ...overrides,
    };
    const commands: string[] = [];
    const q = {
      isTransactionActive: false,
      connect: () => Promise.resolve(),
      startTransaction: () => {
        q.isTransactionActive = true;
        return Promise.resolve();
      },
      rollbackTransaction: jest.fn(() => {
        q.isTransactionActive = false;
        return Promise.resolve();
      }),
      release: jest.fn(() => Promise.resolve()),
      query: (sql: string) => {
        commands.push(sql);
        if (sql === identitySql) return Promise.resolve([identity]);
        if (sql.startsWith('SET TRANSACTION')) return Promise.resolve([]);
        if (sql.includes('AS others')) return Promise.resolve([state]);
        if (sql.includes('AS functions'))
          return Promise.resolve([
            { types: 0, functions: state.functions, extensions: 0 },
          ]);
        if (sql.includes('c.relkind IN'))
          return Promise.resolve([{ n: state.objects }]);
        return Promise.reject(new Error('UNEXPECTED_PREFLIGHT_QUERY'));
      },
    };
    return {
      source: { createQueryRunner: () => q } as unknown as DataSource,
      q,
      commands,
    };
  }
  it('uses read-only preflight and closes its transaction/runner before any write', async () => {
    const f = fakeSource();
    await preflight(f.source, 'HttpSchema', 0);
    expect(f.q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(f.q.release).toHaveBeenCalledTimes(1);
    expect(
      f.commands.some((sql) => /^(INSERT|UPDATE|CREATE|ALTER|DROP)/.test(sql)),
    ).toBe(false);
  });
  it.each([
    { others: 1 },
    { extra_schemas: 1 },
    { version: '1.7' },
    { schema: 'other' },
    { history: true },
    { objects: 1 },
    { functions: 1 },
  ])('rejects unexpected initial state %p without writing', async (state) => {
    const f = fakeSource(state);
    await expect(preflight(f.source, 'HttpSchema', 0)).rejects.toThrow();
    expect(f.q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(
      f.commands.some((sql) => /^(INSERT|UPDATE|CREATE|ALTER|DROP)/.test(sql)),
    ).toBe(false);
  });
  it.each([
    'password',
    'contrasena',
    'jwt',
    'token',
    'sql',
    'query',
    'parameters',
    'stack',
    'driverError',
    'message',
  ])('refuses sensitive receipt key %s recursively', (field) =>
    expect(() =>
      validateEvidence('CASE_FAILED', { nested: { [field]: 'sensitive' } }),
    ).toThrow(),
  );
  it('does not allow receipt details to forge run metadata', () =>
    expect(() =>
      validateEvidence('CASE_VERIFIED', { id: 'forged' }),
    ).toThrow());
  class MetadataSource extends DataSource {
    async inspect() {
      await this.buildMetadatas();
    }
  }
  it('seeds exactly 31 fictitious rows with SQL valid against real ORM column names, before the new link exists', async () => {
    const db = new MetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      synchronize: false,
      migrationsRun: false,
      installExtensions: false,
    });
    await db.inspect();
    const writes: { sql: string; parameters: unknown[] }[] = [];
    let id = 0;
    const manager = {
      query: (sql: string, parameters: unknown[] = []) => {
        if (sql.startsWith('INSERT')) {
          writes.push({ sql, parameters });
          const match = sql.match(/INSERT INTO public\.(\w+)\(([^)]+)\)/);
          need(match, 'FIXTURE_SQL_UNRECOGNIZED');
          const metadata = db.entityMetadatas.find(
            (m) => m.tableName === match[1],
          );
          need(metadata, 'FIXTURE_TABLE_UNRECOGNIZED');
          for (const column of match[2]
            .split(',')
            .map((c) => c.trim().replaceAll('"', '')))
            need(
              metadata.columns.some((c) => c.databaseName === column),
              'FIXTURE_COLUMN_UNRECOGNIZED',
            );
        }
        return Promise.resolve([{ id: ++id }]);
      },
    } as unknown as EntityManager;
    const transaction = jest.fn(
      (_level: string, work: (m: EntityManager) => Promise<unknown>) =>
        work(manager),
    );
    const fixtures = await seedReschedulingFixtures({
      transaction,
    } as unknown as DataSource);
    expect(writes).toHaveLength(31);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(Object.keys(fixtures.originals)).toHaveLength(15);
    expect(writes.some((w) => w.sql.includes('rescheduled_from_id'))).toBe(
      false,
    );
    expect(
      writes
        .filter((w) => w.sql.startsWith('INSERT INTO public.usuarios'))
        .every((w) => String(w.parameters[2]).endsWith('@example.invalid')),
    ).toBe(true);
    expect(
      new Set(
        scenarioNames.map((name) => {
          const p = placement(name);
          return `${name === 'foreign' ? 'foreign' : 'own'}-${p.date}-${p.startTime}`;
        }),
      ).size,
    ).toBe(15);
  });
});
import { close } from './appointments-rescheduling-postgres.support';
describe('Credential cleanup without PostgreSQL', () => {
  it.each([false, true])(
    'clears credential references even if destroy fails: %p',
    async (failed) => {
      const source = {
        isInitialized: true,
        options: { password: 'offline-only' },
        driver: { options: { password: 'offline-only' } },
        destroy: jest.fn(() =>
          failed ? Promise.reject(new Error('controlled')) : Promise.resolve(),
        ),
      };
      if (failed)
        await expect(close(source as unknown as DataSource)).rejects.toThrow(
          'controlled',
        );
      else await close(source as unknown as DataSource);
      expect(source.options.password).toBeUndefined();
      expect(source.driver.options.password).toBeUndefined();
    },
  );
});

describe('Prepared 19-migration schema without PostgreSQL', () => {
  it.each(['valid', 'extra', 'type', 'nullable', 'constraint', 'index'])(
    'checks prepared schema: %s',
    async (fault) => {
      const db = new DataSource(options('Upgrade', 'offline-unused', 19));
      await (
        db as unknown as { buildMetadatas(): Promise<void> }
      ).buildMetadatas();
      const types: Record<string, string> = {
        enum: 'USER-DEFINED',
        time: 'time without time zone',
        timestamp: 'timestamp without time zone',
        timestamptz: 'timestamp with time zone',
        varchar: 'character varying',
        bool: 'boolean',
        int4: 'integer',
      };
      const cols = db.entityMetadatas.flatMap((m) =>
        m.columns
          .filter((c) => c.databaseName !== 'rescheduled_from_id')
          .map((c) => ({
            table_name: m.tableName,
            column_name: c.databaseName,
            data_type:
              types[db.driver.normalizeType(c)] ?? db.driver.normalizeType(c),
            is_nullable: c.isNullable ? 'YES' : 'NO',
          })),
      );
      if (fault === 'extra')
        cols.push({ ...cols[0], column_name: 'unexpected' });
      if (fault === 'type') cols[0].data_type = 'unexpected';
      if (fault === 'nullable')
        cols[0].is_nullable = cols[0].is_nullable === 'YES' ? 'NO' : 'YES';
      const t = target('Upgrade');
      const identity = {
        ...t,
        owner: t.username,
        address: '::1',
        port: 5432,
        version: '180003',
        build: 'Windows',
        schema: 'public',
        path: 'public',
        schemas: ['public'],
        readonly: 'on',
        login: true,
        superuser: false,
        createdb: false,
        createrole: false,
        replication: false,
        bypassrls: false,
        memberships: 0,
        canCreate: true,
        pid: 99,
      };
      const q = {
        isTransactionActive: false,
        connect: async () => {},
        startTransaction: () => {
          q.isTransactionActive = true;
          return Promise.resolve();
        },
        rollbackTransaction: jest.fn(() => {
          q.isTransactionActive = false;
          return Promise.resolve();
        }),
        release: jest.fn(async () => {}),
        query: (sql: string) =>
          Promise.resolve().then(() => {
            if (sql === identitySql) return [identity];
            if (sql.startsWith('SET TRANSACTION')) return [];
            if (sql.includes('ORDER BY timestamp'))
              return migrations(19).map((m, i) => ({
                id: i + 1,
                name: m.name,
                timestamp: m.timestamp,
              }));
            if (sql.includes('information_schema.columns')) return cols;
            if (sql.includes('pg_constraint'))
              return Array.from({ length: 4 }, () => ({
                convalidated: fault !== 'constraint',
              }));
            if (sql.includes('pg_index'))
              return [{ n: fault === 'index' ? 1 : 0 }];
            throw new Error('UNEXPECTED_TEST_QUERY');
          }),
      };
      db.createQueryRunner = () => q as unknown as QueryRunner;
      if (fault === 'valid')
        await expect(schema19(db)).resolves.toBeUndefined();
      else await expect(schema19(db)).rejects.toThrow();
      expect(q.rollbackTransaction).toHaveBeenCalledTimes(1);
      expect(q.release).toHaveBeenCalledTimes(1);
    },
  );
  it('keeps Fresh empty and consumes already prepared schema without reinstalling', () => {
    const text = readFileSync(
      join(__dirname, 'appointments-rescheduling-schema.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(text).not.toContain('await first19(db)');
    expect(text).toContain("else if (mode === 'Fresh')");
    expect(text).toContain('await schema19(db)');
  });
});

// Execute the actual scenario callback with synthetic HTTP boundaries only.
// These regressions verify instrumentation order, not PostgreSQL behavior.
describe('BOOKING_OLD_SLOT actual callback instrumentation order (offline)', () => {
  const text = readFileSync(
    join(__dirname, 'appointments-rescheduling-http.postgres.e2e-spec.ts'),
    'utf8',
  );
  const file = ts.createSourceFile(
    'http.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const callbacks = new Map<string, ts.ArrowFunction>();
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'guarded' &&
      ts.isStringLiteral(node.arguments[0]) &&
      ts.isArrowFunction(node.arguments[1])
    )
      callbacks.set(node.arguments[0].text, node.arguments[1]);
    ts.forEachChild(node, visit);
  }
  visit(file);
  it.each([
    'BOOKING_OLD_SLOT',
    'BOOKING_WINS_TARGET',
    'RESCHEDULING_WINS_TARGET',
    'DOUBLE_RESCHEDULE',
  ])('keeps all scenario work before protective cleanup: %s', (name) => {
    const cb = callbacks.get(name);
    expect(cb).toBeDefined();
    const body = cb!.body as ts.Block;
    const index = body.statements.findIndex(ts.isTryStatement);
    expect(index).toBeGreaterThanOrEqual(0);
    const statement = body.statements[index] as ts.TryStatement;
    expect(statement.finallyBlock?.getText(file)).toContain('p.abort()');
    expect(statement.finallyBlock?.getText(file)).toContain(
      'Promise.allSettled',
    );
    expect(body.statements.slice(index + 1)).toHaveLength(0);
    if (name === 'BOOKING_OLD_SLOT') {
      const protectedText = statement.tryBlock.getText(file);
      expect(protectedText.indexOf('await success(')).toBeLessThan(
        protectedText.indexOf('await rememberBooking('),
      );
      expect(protectedText).toContain(
        "safeHttp(await book('2030-01-14', '12:30'), 409)",
      );
    }
  });
  function execution(
    fault: 'none' | 'postcommit-booking' | 'target-check' | 'reschedule',
  ) {
    const events: string[] = [];
    let aborted = false,
      committed = false;
    const p = {
      state: { transactionPids: [11, 12] },
      updated: Promise.resolve(),
      proceed: () => {
        events.push('PROCEED');
      },
      abort: jest.fn(() => {
        aborted = true;
        events.push('ABORT');
      }),
    };
    let oldBookings = 0;
    const context = {
      fixtures: { originals: { booking_race: 8 } },
      observerPid: 13,
      Promise,
      row: () => Promise.resolve({ id: 8 }),
      placement: () => ({ date: '2030-01-07', startTime: '12:30' }),
      dest: (startTime: string) => ({ date: '2030-01-14', startTime }),
      reschedule: () =>
        Promise.resolve({ status: fault === 'reschedule' ? 503 : 200 }),
      progress: () => Promise.resolve(),
      bounded: (pending: Promise<unknown>) => pending,
      success: (_id: number, response: { status: number }) => {
        if (response.status !== 200) throw new Error('RESCHEDULE_FAILED');
        committed = true;
        events.push('COMMIT_CONFIRMED');
        return Promise.resolve();
      },
      book: (date: string) => {
        if (aborted) return Promise.resolve({ status: 503 });
        if (date === '2030-01-07') {
          oldBookings++;
          events.push(
            committed ? 'BOOK_OLD_AFTER_COMMIT' : 'BOOK_OLD_BEFORE_COMMIT',
          );
          return Promise.resolve({
            status:
              oldBookings === 1
                ? 409
                : fault === 'postcommit-booking'
                  ? 503
                  : 201,
          });
        }
        events.push('CHECK_TARGET_OCCUPIED');
        return Promise.resolve({
          status: fault === 'target-check' ? 503 : 409,
        });
      },
      safeHttp: (response: { status: number }, expected: number) => {
        if (response.status !== expected)
          throw new Error('HTTP_STATUS_MISMATCH');
      },
      need: (value: unknown, code: string) => {
        if (!value) throw new Error(code);
      },
      rememberBooking: (response: { status: number }) => {
        if (response.status !== 201) throw new Error('ORDINARY_BOOKING_FAILED');
        events.push('BOOKING_VERIFIED');
        return Promise.resolve();
      },
    };
    const cb = callbacks.get('BOOKING_OLD_SLOT');
    expect(cb).toBeDefined();
    const compiled = ts.transpileModule(
      'const scenario = ' + cb!.getText(file) + '; scenario;',
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2023,
          module: ts.ModuleKind.CommonJS,
        },
      },
    ).outputText;
    const scenario = runInNewContext(compiled, context) as (
      probe: typeof p,
    ) => Promise<void>;
    return { run: () => scenario(p), p, events };
  }
  it('accepts post-COMMIT booking and target conflict before abort', async () => {
    const f = execution('none');
    await f.run();
    expect(f.events).toEqual([
      'BOOK_OLD_BEFORE_COMMIT',
      'PROCEED',
      'COMMIT_CONFIRMED',
      'BOOK_OLD_AFTER_COMMIT',
      'BOOKING_VERIFIED',
      'CHECK_TARGET_OCCUPIED',
      'ABORT',
    ]);
    expect(f.p.abort).toHaveBeenCalledTimes(1);
  });
  it.each(['postcommit-booking', 'target-check', 'reschedule'] as const)(
    'preserves real failure and protective finally for %s',
    async (fault) => {
      const f = execution(fault);
      await expect(f.run()).rejects.toThrow();
      expect(f.p.abort).toHaveBeenCalledTimes(1);
      expect(f.events.at(-1)).toBe('ABORT');
      if (fault === 'postcommit-booking')
        expect(f.events).not.toContain('CHECK_TARGET_OCCUPIED');
      if (fault === 'reschedule')
        expect(f.events).not.toContain('BOOK_OLD_AFTER_COMMIT');
    },
  );
  it('retains fail-stop and probe rejection after abort', () => {
    expect(text).toContain("if (stopped) throw new Error('STOPPED_NO_RETRY')");
    expect(text).toContain('stopped = true');
    const probe = readFileSync(
      join(__dirname, 'appointments-rescheduling-probe.ts'),
      'utf8',
    );
    expect(probe).toContain('(aborted && (ownedRead || update || insert))');
    expect(probe).toContain("throw new Error('CONTROLLED_WRITE_FAILURE')");
  });
});
