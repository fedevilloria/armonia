'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  C = require('./core.cjs'),
  P = require('./credentials.cjs'),
  V = require('./provision.cjs'),
  S = require('./stages.cjs');
const MODES = [
  'ValidateOnly',
  'InventoryReadOnly',
  'PrepareDatabase',
  'InstallBtreeGist',
  'PrepareMigrations',
  'PreflightReadOnly',
];
const WRITES = ['PrepareDatabase', 'InstallBtreeGist', 'PrepareMigrations'];
function authorize(mode, authorization, confirmation) {
  C.need(MODES.includes(mode), 'MODE_INVALID');
  C.need(confirmation === V.DATABASE, 'TARGET_CONFIRMATION_REQUIRED');
  if (WRITES.includes(mode))
    C.need(authorization === mode, 'EXPLICIT_AUTHORIZATION_REQUIRED');
}
function priorMode(mode) {
  return mode === 'PrepareDatabase'
    ? 'InventoryReadOnly'
    : mode === 'InstallBtreeGist'
      ? 'PrepareDatabase'
      : mode === 'PrepareMigrations' || mode === 'PreflightReadOnly'
        ? 'InstallBtreeGist'
        : undefined;
}
function ready(mode, r, events, exit) {
  C.need(
    exit === 0 &&
      r.verified &&
      r.closed &&
      events.at(-1)?.event === 'READY_FOR_EXIT_VERIFICATION' &&
      !events.some(
        (e) => e.event === 'RUN_FAILED' || e.event === 'CLOSE_FAILED',
      ),
    'FINAL_RESULT_NOT_VERIFIED',
  );
  if (mode === 'PrepareDatabase')
    C.need(
      r.role === 'CONFIRMED' && r.database === 'CONFIRMED',
      'PROVISION_NOT_CONFIRMED',
    );
  if (['InstallBtreeGist', 'PrepareMigrations'].includes(mode))
    C.need(r.commit === 'CONFIRMED' && r.postcheck, 'POSTCOMMIT_NOT_VERIFIED');
}
async function main() {
  const [mode = 'ValidateOnly', sub, code] = process.argv.slice(2);
  C.verify();
  C.need(MODES.includes(mode) || mode === 'Finalize', 'MODE_INVALID');
  if (mode === 'Finalize') {
    C.need(MODES.includes(sub) && sub !== 'ValidateOnly', 'MODE_INVALID');
    const r = C.json(C.evidence(sub + '.report.json')),
      events = fs
        .readFileSync(C.evidence(sub + '.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse),
      exit = Number(code);
    C.exclusive(C.evidence(sub + '.exit.json'), {
      id: r.id,
      exit,
      reportSha256: C.hash(fs.readFileSync(C.evidence(sub + '.report.json'))),
      journalSha256: C.hash(fs.readFileSync(C.evidence(sub + '.jsonl'))),
    });
    ready(sub, r, events, exit);
    C.exclusive(C.evidence(sub + '.verified.json'), {
      id: r.id,
      mode: sub,
      status: 'VERIFIED',
      exit: 0,
      reportSha256: C.hash(fs.readFileSync(C.evidence(sub + '.report.json'))),
      journalSha256: C.hash(fs.readFileSync(C.evidence(sub + '.jsonl'))),
    });
    console.log('FINAL_REGRESSION_SETUP_' + sub.toUpperCase() + '_VERIFIED');
    return;
  }
  const project = C.project();
  if (mode === 'ValidateOnly') {
    const db = new project.DataSource(
      C.options(project, C.CONFIG.copy, 'offline-unused'),
    );
    await db.buildMetadatas();
    C.need(
      db.entityMetadatas.length === 12 && db.migrations.length === 20,
      'METADATA_INVALID',
    );
    console.log(
      'FINAL_REGRESSION_SETUP_VALIDATE_ONLY_20_MIGRATIONS_12_ENTITIES_NO_CONNECTION',
    );
    return;
  }
  let admin = process.env.FINAL_REGRESSION_SETUP_ADMIN_PASSWORD,
    password = process.env.FINAL_REGRESSION_SETUP_PASSWORD,
    confirmation = process.env.FINAL_REGRESSION_SETUP_NEW_CONFIRM;
  const auth = process.env.FINAL_REGRESSION_SETUP_AUTHORIZATION,
    target = process.env.FINAL_REGRESSION_SETUP_CONFIRM;
  for (const k of [
    'FINAL_REGRESSION_SETUP_ADMIN_PASSWORD',
    'FINAL_REGRESSION_SETUP_PASSWORD',
    'FINAL_REGRESSION_SETUP_NEW_CONFIRM',
    'FINAL_REGRESSION_SETUP_AUTHORIZATION',
    'FINAL_REGRESSION_SETUP_CONFIRM',
  ])
    delete process.env[k];
  authorize(mode, auth, target);
  if (mode === 'PrepareDatabase') {
    P.validate(admin, password, confirmation);
    C.receipt('InventoryReadOnly');
  } else if (mode === 'InventoryReadOnly')
    C.need(admin && !/[\r\n\0]/.test(admin), 'ADMIN_PASSWORD_REQUIRED');
  else {
    C.need(password && !/[\r\n\0]/.test(password), 'PASSWORD_REQUIRED');
    if (mode === 'PreflightReadOnly') C.receipt('PrepareDatabase');
    C.receipt(priorMode(mode));
  }
  confirmation = undefined;
  const id = crypto.randomUUID();
  C.exclusive(C.evidence(mode + '.lock.json'), {
    id,
    mode,
    target: C.CONFIG.copy,
  });
  const event = (event, detail = {}) => {
    const fd = fs.openSync(C.evidence(mode + '.jsonl'), 'a', 0o600);
    try {
      fs.writeSync(
        fd,
        JSON.stringify({
          id,
          mode,
          event,
          at: new Date().toISOString(),
          ...detail,
        }) + '\n',
      );
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    console.log('FINAL_REGRESSION_SETUP_STAGE_' + event);
  };
  let db,
    result = { verified: false, closed: false },
    delegated = false;
  event('RUN_STARTED');
  try {
    if (['InventoryReadOnly', 'PrepareDatabase'].includes(mode)) {
      db = new project.DataSource(
        V.options(project, admin, true, mode === 'PrepareDatabase'),
      );
      admin = undefined;
      await db.initialize();
      if (mode === 'InventoryReadOnly') {
        await V.read(
          db,
          true,
          async (q) => {
            const [s] = await q.query(V.NAMES);
            V.validateNames(s);
          },
          event,
        );
        result.verified = true;
        event('NAMES_AVAILABLE');
      } else {
        delegated = true;
        result = await V.run({
          db,
          password,
          event,
          limitedFactory: async (secret) => {
            const limited = new project.DataSource(
              V.options(project, secret, false),
            );
            try {
              await limited.initialize();
              return limited;
            } catch (e) {
              await C.close(limited);
              throw e;
            }
          },
        });
      }
    } else {
      delegated = true;
      result = await S.execute(mode, password, event);
    }
  } catch (e) {
    result.verified = false;
    result.failure = C.safe(e);
    event('RUN_FAILED', result.failure);
  } finally {
    admin = undefined;
    password = undefined;
    if (!delegated) {
      try {
        await C.close(db);
        result.closed = true;
        event('CONNECTIONS_CLOSED');
      } catch (e) {
        result.verified = false;
        result.failure ??= C.safe(e);
        event('CLOSE_FAILED');
      }
    }
  }
  C.exclusive(C.evidence(mode + '.report.json'), {
    id,
    mode,
    target: C.CONFIG.copy,
    sourcePinsSha256: C.hash(
      fs.readFileSync(path.join(C.ROOT, 'source-pins.json')),
    ),
    auxiliaryPinsSha256: C.hash(
      fs.readFileSync(path.join(C.ROOT, 'auxiliary-pins.json')),
    ),
    ...result,
  });
  event(
    result.verified && result.closed
      ? 'READY_FOR_EXIT_VERIFICATION'
      : 'RUN_FAILED',
  );
  if (!result.verified || !result.closed) process.exitCode = 1;
}
if (require.main === module)
  main().catch((e) => {
    console.error(
      'FINAL_REGRESSION_SETUP_STOPPED_NO_RETRY ' + JSON.stringify(C.safe(e)),
    );
    process.exitCode = 1;
  });
module.exports = { MODES, WRITES, authorize, ready, priorMode };
