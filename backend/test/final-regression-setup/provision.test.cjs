'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  V = require('./provision.cjs'),
  C = require('./core.cjs'),
  P = require('./credentials.cjs');
const free = {
  database_exists: false,
  role_exists: false,
  extension_available: true,
  default_version_ok: true,
  unsafe_public_create: false,
};
for (const key of Object.keys(free))
  test('inventory fails closed ' + key, () =>
    assert.throws(() => V.validateNames({ ...free, [key]: !free[key] })),
  );
test('inventory free names allowed', () =>
  assert.doesNotThrow(() => V.validateNames(free)));
test('SQL fixed names template0 and source locale, no cleanup', () => {
  for (const t of [V.DATABASE, V.ROLE, 'TEMPLATE template0', "ENCODING 'UTF8'"])
    assert.ok(V.CREATE_DATABASE.includes(t));
  assert.doesNotMatch(V.CREATE_DATABASE, /DROP|TRUNCATE|DELETE|ALTER/);
});
for (const key of Object.keys({ encoding: 'UTF8' }))
  test('reject locale drift ' + key, () =>
    assert.throws(() =>
      V.validateLocale({ ...{ encoding: 'UTF8' }, [key]: 'unexpected' }),
    ),
  );
test('valid source locale accepted', () =>
  assert.doesNotThrow(() => V.validateLocale({ encoding: 'UTF8' })));
test('SCRAM verifier SQL fixed role and minimum privilege', () => {
  const v = P.verifier('SYNTHETIC_PASSWORD_123!');
  const sql = P.roleSql(v);
  assert.ok(
    sql.startsWith(
      'CREATE ROLE ' +
        V.ROLE +
        ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    ),
  );
  assert.ok(!sql.includes('SYNTHETIC_PASSWORD'));
  assert.throws(() => P.roleSql('invalid'));
});
test('pool and automatic schema actions fixed', () => {
  for (const admin of [true, false]) {
    const o = V.options({ entities: [], rows: [] }, 'synthetic', admin);
    assert.equal(o.database, admin ? 'postgres' : V.DATABASE);
    assert.equal(o.username, admin ? 'postgres' : V.ROLE);
    assert.equal(o.extra.max, 1);
    assert.equal(o.entities.length, 0);
    assert.equal(o.migrations.length, 0);
    for (const k of [
      'synchronize',
      'migrationsRun',
      'dropSchema',
      'installExtensions',
      'logging',
    ])
      assert.equal(o[k], false);
  }
});
async function scenario(fail) {
  let active = 0,
    max = 0;
  const events = [];
  let readerCalls = 0;
  const source = (tag) => ({
    options: {},
    isInitialized: true,
    async destroy() {
      this.isInitialized = false;
    },
    createQueryRunner() {
      active++;
      max = Math.max(max, active);
      return {
        isTransactionActive: false,
        async connect() {},
        async startTransaction() {
          this.isTransactionActive = true;
        },
        async query(sql) {
          if (sql.startsWith('CREATE ROLE') && fail === 'role')
            throw Error('PRIVATE');
          if (sql === V.CREATE_DATABASE)
            assert.equal(this.isTransactionActive, false);
          if (sql === V.CREATE_DATABASE && fail === 'database')
            throw Error('PRIVATE');
          if (sql.startsWith('SELECT rolpassword')) return [{ matches: true }];
          return [];
        },
        async commitTransaction() {
          if (fail === 'commit') throw Error('PRIVATE');
          this.isTransactionActive = false;
        },
        async rollbackTransaction() {
          this.isTransactionActive = false;
        },
        async release() {
          active--;
        },
      };
    },
  });
  const reader = async (db, admin, work, event) => {
    assert.equal(
      active,
      0,
      'must release creation runner before acquiring another',
    );
    readerCalls++;
    if (fail === 'preflight' && readerCalls === 1) throw Error('PRIVATE');
    if (fail === 'admin-postcheck' && readerCalls === 2) throw Error('PRIVATE');
    if (fail === 'limited' && !admin) throw Error('PRIVATE');
    const result = await work({
      query: async (sql) =>
        sql === V.NAMES
          ? [free]
          : [
              {
                database_ok: true,
                role_ok: true,
                memberships_ok: true,
                ownership_ok: true,
                other_databases_ok: true,
              },
            ],
    });
    event('READ_ONLY_ROLLBACK_CONFIRMED');
    event('QUERY_RUNNER_RELEASED');
    return result;
  };
  const db = source('admin');
  if (fail === 'close')
    db.destroy = async () => {
      throw Error('PRIVATE');
    };
  const result = await V.run({
    db,
    password: 'SYNTHETIC_PASSWORD_123!',
    event: (name, d) => events.push({ name, ...d }),
    reader,
    guard: async () => {},
    emptyCheck: async () => {},
    limitedFactory: async () => source('limited'),
  });
  return { result, events, max, active };
}
test('success releases max1 runner before admin and limited postchecks', async () => {
  const r = await scenario();
  assert.equal(r.result.verified, true);
  assert.equal(r.result.role, 'CONFIRMED');
  assert.equal(r.result.database, 'CONFIRMED');
  assert.equal(r.max, 1);
  assert.equal(r.active, 0);
  assert.ok(r.events.some((e) => e.name === 'ROLE_COMMIT_CONFIRMED'));
  assert.ok(r.events.some((e) => e.name === 'DATABASE_CREATE_CONFIRMED'));
});
for (const fail of [
  'preflight',
  'role',
  'commit',
  'database',
  'admin-postcheck',
  'limited',
  'close',
])
  test('no success or retry after ' + fail, async () => {
    const r = await scenario(fail);
    assert.equal(r.result.verified, false);
    assert.equal(r.active, 0);
    assert.ok(!JSON.stringify(r).includes('PRIVATE'));
    if (fail === 'commit') assert.equal(r.result.role, 'UNCERTAIN');
    if (fail === 'database') {
      assert.equal(r.result.role, 'CONFIRMED');
      assert.equal(r.result.database, 'UNCERTAIN');
    }
    if (['admin-postcheck', 'limited', 'close'].includes(fail)) {
      assert.equal(r.result.role, 'CONFIRMED');
      assert.equal(r.result.database, 'CONFIRMED');
    }
  });
test('PowerShell authorization hidden credentials and no automatic retry', () => {
  const s = fs.readFileSync(
    __dirname + '/run-final-regression-setup.ps1',
    'utf8',
  );
  assert.ok(s.includes('-AsSecureString'));
  assert.ok(s.includes('EXPLICIT_AUTHORIZATION_REQUIRED'));
  assert.ok(s.includes('ALREADY_ATTEMPTED_NO_RETRY'));
  assert.ok(!s.includes('Start-Sleep'));
  assert.ok(!s.includes('.env'));
  assert.ok(!s.includes('AppDataSource'));
});
test('identity rejects wrong address, port, version, role or database', () => {
  const base = {
    database: 'postgres',
    username: 'postgres',
    owner: 'postgres',
    address: '::1',
    port: 5432,
    version: '180003',
    build: 'PostgreSQL Windows',
    schema: 'public',
    path: 'public',
    schemas: ['public'],
    readonly: 'on',
    rolcanlogin: true,
    memberships: 0,
    can_create: true,
    rolsuper: true,
    rolcreatedb: true,
    rolcreaterole: true,
  };
  assert.doesNotThrow(() => V.validateIdentity(base, true));
  for (const [k, v] of [
    ['address', '192.0.2.1'],
    ['port', 5433],
    ['version', '180002'],
    ['database', 'armonia'],
    ['username', 'other'],
    ['readonly', 'off'],
  ])
    assert.throws(() => V.validateIdentity({ ...base, [k]: v }, true));
});
test('actual read control flow rolls back before releasing even on work failure', async () => {
  const calls = [],
    q = {
      isTransactionActive: false,
      async connect() {},
      async startTransaction() {
        this.isTransactionActive = true;
      },
      async query(sql) {
        if (sql === V.IDENTITY) return [];
        if (sql.startsWith('SELECT current_database'))
          return [
            {
              database: 'postgres',
              username: 'postgres',
              owner: 'postgres',
              address: '::1',
              port: 5432,
              version: '180003',
              build: 'PostgreSQL Windows',
              schema: 'public',
              path: 'public',
              schemas: ['public'],
              readonly: 'on',
              rolcanlogin: true,
              memberships: 0,
              can_create: true,
              rolsuper: true,
              rolcreatedb: true,
              rolcreaterole: true,
            },
          ];
        return [];
      },
      async rollbackTransaction() {
        calls.push('rollback');
        this.isTransactionActive = false;
      },
      async release() {
        calls.push('release');
      },
    };
  await assert.rejects(() =>
    V.read({ createQueryRunner: () => q }, true, async () => {
      throw Error('CONTROLLED');
    }),
  );
  assert.deepEqual(calls, ['rollback', 'release']);
});
test('authentication failure preserves 28P01 without secrets and OS errors are not SQLSTATE', () => {
  assert.deepEqual(
    C.safe(Object.assign(Error('private password'), { code: '28P01' })),
    { code: 'EXECUTION_FAILED', sqlstate: '28P01' },
  );
  assert.deepEqual(
    C.safe(Object.assign(Error('private path'), { code: 'EPERM' })),
    { code: 'EXECUTION_FAILED' },
  );
});
