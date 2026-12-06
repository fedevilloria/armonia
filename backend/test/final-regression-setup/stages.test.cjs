'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('./stages.cjs'),
  R = require('./runner.cjs'),
  C = require('./core.cjs');
const initial = {
  history: false,
  relations: 0,
  schemas: 0,
  others: 0,
  extra_extensions: 0,
  functions: 0,
  types: 0,
  available: true,
  extension: null,
  extension_schema: null,
};
test('fresh extension stage accepts absent extension and no objects', () =>
  assert.doesNotThrow(() => S.validateInitial(initial, false)));
test('migrations require exact installed extension', () => {
  assert.doesNotThrow(() =>
    S.validateInitial(
      { ...initial, extension: '1.8', extension_schema: 'public' },
      true,
    ),
  );
  assert.throws(() => S.validateInitial(initial, true));
});
for (const [key, value] of Object.entries({
  history: true,
  relations: 1,
  schemas: 1,
  others: 1,
  extra_extensions: 1,
  functions: 1,
  types: 1,
  available: false,
  extension: '1.7',
  extension_schema: 'other',
}))
  test('reject unsafe initial ' + key, () =>
    assert.throws(() => S.validateInitial({ ...initial, [key]: value }, false)),
  );
for (const mode of R.WRITES)
  test('separate explicit authorization ' + mode, () => {
    assert.throws(() =>
      R.authorize(mode, 'other', 'armonia_booking_final_regression_test'),
    );
    assert.throws(() => R.authorize(mode, mode, 'armonia'));
    assert.doesNotThrow(() =>
      R.authorize(mode, mode, 'armonia_booking_final_regression_test'),
    );
  });
test('exact 20 history names/timestamps; no extra migrations accepted', () => {
  const p = {
    rows: Array.from({ length: 20 }, (_, i) => ({
      name: 'm' + i,
      timestamp: String(i),
    })),
  };
  S.validateHistory(p.rows, p);
  assert.throws(() => S.validateHistory(p.rows.slice(1), p));
  assert.throws(() =>
    S.validateHistory([...p.rows, { name: 'extra', timestamp: '21' }], p),
  );
});
for (const scenario of ['commit', 'commit-lost', 'rollback', 'rollback-lost'])
  test(
    'real observer preserves structured result and reports ' + scenario,
    async () => {
      const state = { commit: 'NOT_ATTEMPTED', rollback: 'NOT_ATTEMPTED' },
        events = [];
      const q = {
        query: async (sql, ...args) => {
          if (scenario.endsWith('lost')) throw Error('private');
          return args[1] === true ? { affected: 1 } : [];
        },
        release: async () => {},
      };
      const source = { createQueryRunner: () => q };
      const t = S.observe(source, state, (name) => events.push(name));
      const runner = source.createQueryRunner();
      try {
        const command = scenario.startsWith('commit') ? 'COMMIT' : 'ROLLBACK';
        if (scenario.endsWith('lost'))
          await assert.rejects(() => runner.query(command));
        else await runner.query(command);
        const key = command === 'COMMIT' ? 'commit' : 'rollback';
        assert.equal(
          state[key],
          scenario.endsWith('lost') ? 'UNKNOWN' : 'CONFIRMED',
        );
      } finally {
        await runner.release();
        t.restore();
      }
      assert.equal(t.runners.size, 0);
    },
  );
test('read-only rollback has separate event and cannot overwrite write rollback uncertainty', async () => {
  const state = { commit: 'NOT_ATTEMPTED', rollback: 'UNKNOWN' },
    events = [];
  const q = { query: async () => [], release: async () => {} };
  const source = { createQueryRunner: () => q };
  const t = S.observe(source, state, (name) => events.push(name), true);
  await source.createQueryRunner().query('ROLLBACK');
  await q.release();
  t.restore();
  assert.equal(state.rollback, 'UNKNOWN');
  assert.ok(events.includes('READ_ONLY_ROLLBACK_CONFIRMED'));
});
for (const mode of [
  'PrepareDatabase',
  'InstallBtreeGist',
  'PrepareMigrations',
  'PreflightReadOnly',
])
  test('reject premature marker ' + mode, () => {
    assert.throws(() =>
      R.ready(
        mode,
        { verified: true, closed: false },
        [{ event: 'READY_FOR_EXIT_VERIFICATION' }],
        0,
      ),
    );
    assert.throws(() =>
      R.ready(
        mode,
        { verified: true, closed: true },
        [{ event: 'READY_FOR_EXIT_VERIFICATION' }],
        1,
      ),
    );
    assert.throws(() =>
      R.ready(
        mode,
        { verified: true, closed: true },
        [{ event: 'RUN_FAILED' }],
        0,
      ),
    );
  });
test('unrecognized errors never expose original credentials or query', () => {
  const r = C.safe({
    message: 'password PRIVATE',
    query: 'PRIVATE',
    parameters: ['PRIVATE'],
  });
  assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
test('stage runner never executes suite cases and disables all automatic schema actions', () => {
  const o = C.options({ entities: [], rows: [] }, C.CONFIG.copy, 'synthetic');
  for (const k of [
    'synchronize',
    'migrationsRun',
    'dropSchema',
    'installExtensions',
    'logging',
  ])
    assert.equal(o[k], false);
  assert.throws(() =>
    C.options(
      { entities: [], rows: [] },
      { ...C.CONFIG.copy, database: 'armonia' },
      'synthetic',
    ),
  );
});
for (const [mode, fail] of [
  ['InstallBtreeGist', null],
  ['InstallBtreeGist', 'commit'],
  ['PrepareMigrations', null],
  ['PrepareMigrations', 'postflight'],
  ['PreflightReadOnly', null],
  ['PreflightReadOnly', 'close'],
])
  test('stage flow without PostgreSQL ' + mode + '/' + fail, async () => {
    const original = C.project,
      events = [],
      sqls = [];
    let extension = mode === 'InstallBtreeGist' ? null : '1.8',
      history = false;
    const project = {
      entities: [],
      rows: Array.from({ length: 20 }, (_, i) => ({
        name: 'Migration' + i,
        timestamp: String(i),
        Type: class {},
      })),
      suite: {
        attendanceTarget: () => ({}),
        attendancePreflight: async () => {
          if (fail === 'postflight') throw Error('private');
        },
      },
    };
    class FakeSource {
      constructor(options) {
        this.options = options;
        this.driver = { options };
        this.isInitialized = false;
      }
      async initialize() {
        this.isInitialized = true;
      }
      async destroy() {
        if (fail === 'close') throw Error('private');
        this.isInitialized = false;
      }
      createQueryRunner() {
        let readonly = this.options.extra.options.includes(
          'default_transaction_read_only=on',
        );
        const q = {
          isTransactionActive: false,
          connect: async () => {},
          query: async (sql) => {
            sqls.push(sql);
            if (sql === 'SET TRANSACTION READ ONLY') readonly = true;
            if (sql === 'COMMIT' && fail === 'commit') throw Error('private');
            if (sql.startsWith('SELECT current_database'))
              return [
                {
                  database: C.CONFIG.copy.database,
                  username: C.CONFIG.copy.username,
                  owner: C.CONFIG.copy.username,
                  address: '::1',
                  port: 5432,
                  version: '180003',
                  build: 'PostgreSQL Windows',
                  schema: 'public',
                  path: 'public',
                  schemas: ['public'],
                  readonly: readonly ? 'on' : 'off',
                  rolcanlogin: true,
                  memberships: 0,
                  can_create: true,
                  rolsuper: false,
                  rolcreatedb: false,
                  rolcreaterole: false,
                  rolreplication: false,
                  rolbypassrls: false,
                },
              ];
            if (sql.startsWith('SELECT to_regclass'))
              return [
                {
                  history,
                  relations: 0,
                  schemas: 0,
                  others: 0,
                  extra_extensions: 0,
                  available: true,
                  functions: 0,
                  types: 0,
                  extension,
                  extension_schema: extension ? 'public' : null,
                },
              ];
            if (sql.startsWith('CREATE EXTENSION')) extension = '1.8';
            if (sql.startsWith('SELECT name,timestamp'))
              return project.rows.map((r) => ({
                name: r.name,
                timestamp: r.timestamp,
              }));
            return [];
          },
          startTransaction: async () => {
            q.isTransactionActive = true;
            await q.query('START TRANSACTION');
          },
          commitTransaction: async () => {
            await q.query('COMMIT');
            q.isTransactionActive = false;
          },
          rollbackTransaction: async () => {
            await q.query('ROLLBACK');
            q.isTransactionActive = false;
          },
          release: async () => {},
        };
        return q;
      }
      async runMigrations(options) {
        assert.equal(options.transaction, 'all');
        const q = this.createQueryRunner();
        try {
          history = true;
          await q.connect();
          await q.startTransaction();
          await q.commitTransaction();
          return project.rows;
        } finally {
          await q.release();
        }
      }
    }
    project.DataSource = FakeSource;
    try {
      C.project = () => project;
      const r = await S.execute(mode, 'synthetic', (name) => events.push(name));
      assert.equal(r.verified, fail === null);
      if (fail === 'commit') assert.equal(r.commit, 'UNKNOWN');
      if (fail === 'postflight') assert.equal(r.commit, 'CONFIRMED');
      if (fail === 'close') assert.equal(r.closed, false);
      assert.ok(!JSON.stringify(r).includes('private'));
      assert.ok(!sqls.some((sql) => /DROP|TRUNCATE|DELETE/.test(sql)));
      if (mode === 'InstallBtreeGist' && !fail)
        assert.equal(
          sqls.filter((sql) => sql.startsWith('CREATE EXTENSION')).length,
          1,
        );
    } finally {
      C.project = original;
    }
  });
test('final preflight supports independently installed schema without accepting external receipts', () => {
  const fs = require('node:fs'),
    R = require('./runner.cjs');
  assert.equal(R.priorMode('PreflightReadOnly'), 'InstallBtreeGist');
  const source = fs.readFileSync(__dirname + '/runner.cjs', 'utf8');
  assert.ok(!source.includes("C.receipt('PrepareMigrations')"));
  assert.ok(!source.includes('process.env.RECEIPT'));
  const stages = fs.readFileSync(__dirname + '/stages.cjs', 'utf8');
  assert.ok(
    stages.includes(
      'CURRENT_SCHEMA20_INDEPENDENTLY_VERIFIED_NO_MIGRATION_ACK_CLAIMED',
    ),
  );
});
