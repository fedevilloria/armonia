'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  cp = require('node:child_process'),
  { createRequire } = require('node:module');
const ROOT = __dirname,
  REPO = 'D:/UTN/Seminario/armonia';
const CONFIG = {
  repo: REPO,
  copy: {
    host: 'localhost',
    port: 5432,
    database: 'armonia_booking_final_regression_test',
    username: 'armonia_booking_final_regression_runner',
    schema: 'public',
  },
};
const need = (ok, code) => {
    if (!ok) throw Object.assign(new Error(code), { safe: true });
  },
  hash = (x) => crypto.createHash('sha256').update(x).digest('hex'),
  same = (a, b) => JSON.stringify(a) === JSON.stringify(b),
  json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
function verify() {
  const pins = json(path.join(ROOT, 'source-pins.json'));
  const git = (...args) =>
    cp
      .execFileSync(
        'git',
        ['-c', 'safe.directory=' + REPO, '-C', REPO, ...args],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      )
      .trim();
  need(
    git('branch', '--show-current') === pins.branch &&
      git('rev-parse', 'HEAD') === pins.head &&
      pins.branch === 'integracion-clinica-back2-back3' &&
      pins.head === '988ca77abbe4a65d7c2d24485381dda64ead6c91',
    'GIT_CHANGED',
  );
  for (const [file, sha] of Object.entries(pins.files))
    need(
      file.startsWith('backend/') &&
        !file.includes('..') &&
        hash(fs.readFileSync(path.join(REPO, file))) === sha,
      'SOURCE_CHANGED',
    );
  for (const [file, sha] of Object.entries(
    json(path.join(ROOT, 'auxiliary-pins.json')),
  ))
    need(
      path.basename(file) === file &&
        hash(fs.readFileSync(path.join(ROOT, file))) === sha,
      'AUXILIARY_CHANGED',
    );
}
function project() {
  verify();
  const req = createRequire(path.join(REPO, 'backend/package.json'));
  req('reflect-metadata');
  req('ts-node').register({
    transpileOnly: true,
    skipProject: true,
    compilerOptions: {
      module: 'commonjs',
      moduleResolution: 'node',
      target: 'ES2023',
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      esModuleInterop: true,
    },
  });
  const { DataSource } = req('typeorm'),
    { databaseEntities } = require(
      path.join(REPO, 'backend/src/database/entities.ts'),
    );
  const dir = path.join(REPO, 'backend/src/migrations');
  const rows = fs
    .readdirSync(dir)
    .filter((f) => /^\d{13}-.+\.ts$/.test(f))
    .sort()
    .map((f) => {
      const name = fs
        .readFileSync(path.join(dir, f), 'utf8')
        .match(/export\s+class\s+(\w+)/)?.[1];
      need(name?.endsWith(f.slice(0, 13)), 'MIGRATION_NAME_INVALID');
      const Type = require(path.join(dir, f))[name];
      need(
        Type && new Type().transaction !== false,
        'MIGRATION_TRANSACTION_OVERRIDE',
      );
      return { name, timestamp: f.slice(0, 13), Type };
    });
  need(
    rows.length === 20 &&
      rows[19].name === 'AddAppointmentRescheduling1795132800000' &&
      databaseEntities.length === 12,
    'MIGRATIONS_OR_ENTITIES_INVALID',
  );
  const suite = require(
    path.join(
      REPO,
      'backend/test/appointments-final-regression-postgres.support.ts',
    ),
  );
  need(
    same(suite.attendanceTarget(), {
      host: 'localhost',
      port: 5432,
      database: CONFIG.copy.database,
      username: CONFIG.copy.username,
    }),
    'SUITE_TARGET_MISMATCH',
  );
  return { req, DataSource, entities: databaseEntities, rows, suite };
}
const noop = () => {},
  logger = {
    log: noop,
    logQuery: noop,
    logQueryError: noop,
    logQuerySlow: noop,
    logSchemaBuild: noop,
    logMigration: noop,
  };
function options(p, t, password, readOnly = true) {
  need(same(t, CONFIG.copy), 'TARGET_REJECTED');
  need(password && !/[\r\n\0]/.test(password), 'PASSWORD_REQUIRED');
  return {
    type: 'postgres',
    ...t,
    password,
    entities: p.entities,
    migrations: p.rows.map((r) => r.Type),
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    logger,
    extra: {
      max: 1,
      connectionTimeoutMillis: 5000,
      query_timeout: 120000,
      options:
        '-c search_path=public -c TimeZone=UTC -c lock_timeout=5000 -c statement_timeout=120000 -c idle_in_transaction_session_timeout=180000 -c default_transaction_read_only=' +
        (readOnly ? 'on' : 'off'),
    },
  };
}
function exclusive(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(value) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
const evidence = (name) =>
  path.join(
    require('node:os').tmpdir(),
    'ArmoniaFinalRegressionSetupEvidence',
    name,
  );
async function close(db) {
  if (!db) return;
  try {
    if (db.isInitialized) await db.destroy();
    else if (db.driver?.master || db.driver?.slaves?.length)
      await db.driver.disconnect();
  } finally {
    db.options.password = undefined;
    if (db.driver?.options) db.driver.options.password = undefined;
  }
}
function safe(e) {
  const state = e?.driverError?.code ?? e?.code;
  return {
    code:
      e?.safe && /^[A-Z0-9_]{3,80}$/.test(e.message)
        ? e.message
        : 'EXECUTION_FAILED',
    ...(typeof state === 'string' &&
    /^(?:00|01|02|03|08|09|0A|0B|0F|0L|0P|0Z|20|21|22|23|24|25|26|27|28|2B|2D|2F|34|38|39|3B|3D|3F|40|42|44|53|54|55|57|58|72|F0|HV|P0|XX)[0-9A-Z]{3}$/.test(
      state,
    )
      ? { sqlstate: state }
      : {}),
  };
}
function receipt(mode) {
  const r = json(evidence(mode + '.report.json')),
    v = json(evidence(mode + '.verified.json')),
    x = json(evidence(mode + '.exit.json'));
  need(
    r.mode === mode &&
      same(r.target, CONFIG.copy) &&
      r.sourcePinsSha256 ===
        hash(fs.readFileSync(path.join(ROOT, 'source-pins.json'))) &&
      r.auxiliaryPinsSha256 ===
        hash(fs.readFileSync(path.join(ROOT, 'auxiliary-pins.json'))) &&
      v.id === r.id &&
      v.mode === mode &&
      v.status === 'VERIFIED' &&
      v.exit === 0 &&
      x.exit === 0 &&
      r.verified &&
      r.closed &&
      hash(fs.readFileSync(evidence(mode + '.report.json'))) ===
        v.reportSha256 &&
      hash(fs.readFileSync(evidence(mode + '.jsonl'))) === v.journalSha256,
    'PRIOR_RECEIPT_INVALID',
  );
  const events = fs
    .readFileSync(evidence(mode + '.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse);
  need(
    events.at(-1).event === 'READY_FOR_EXIT_VERIFICATION' &&
      !events.some((e) => e.event === 'RUN_FAILED'),
    'PRIOR_JOURNAL_NOT_VERIFIED',
  );
  if (mode === 'PrepareDatabase')
    need(
      r.role === 'CONFIRMED' && r.database === 'CONFIRMED',
      'PROVISION_NOT_CONFIRMED',
    );
  if (['InstallBtreeGist', 'PrepareMigrations'].includes(mode))
    need(r.commit === 'CONFIRMED', 'COMMIT_NOT_CONFIRMED');
  return r;
}
module.exports = {
  ROOT,
  REPO,
  CONFIG,
  need,
  hash,
  same,
  json,
  verify,
  project,
  options,
  exclusive,
  evidence,
  close,
  safe,
  receipt,
};
