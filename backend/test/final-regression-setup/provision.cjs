'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  C = require('./core.cjs'),
  P = require('./credentials.cjs');

const DATABASE = 'armonia_booking_final_regression_test',
  ROLE = 'armonia_booking_final_regression_runner';
const CREATE_DATABASE =
  "CREATE DATABASE armonia_booking_final_regression_test WITH TEMPLATE template0 OWNER armonia_booking_final_regression_runner ENCODING 'UTF8'";
const NAMES =
  "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='armonia_booking_final_regression_test') AS database_exists,EXISTS(SELECT 1 FROM pg_roles WHERE rolname='armonia_booking_final_regression_runner') AS role_exists,EXISTS(SELECT 1 FROM pg_available_extension_versions WHERE name='btree_gist' AND version='1.8' AND trusted) AS extension_available,EXISTS(SELECT 1 FROM pg_available_extensions WHERE name='btree_gist' AND default_version='1.8') AS default_version_ok,EXISTS(SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE a.grantee=0 AND a.privilege_type='CREATE') AS unsafe_public_create";
const IDENTITY =
  "SELECT current_database() AS database,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS version,version() AS build,current_schema() AS schema,current_setting('search_path') AS path,current_schemas(false)::text[] AS schemas,current_setting('transaction_read_only') AS readonly,pg_get_userbyid(d.datdba) AS owner,r.rolcanlogin,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolreplication,r.rolbypassrls,(SELECT count(*)::int FROM pg_auth_members WHERE member=r.oid) AS memberships,has_schema_privilege(current_user,'public','CREATE') AS can_create FROM pg_database d JOIN pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()";
const POSTCHECK =
  "SELECT (SELECT pg_get_userbyid(datdba)='armonia_booking_final_regression_runner' AND NOT datistemplate FROM pg_database WHERE datname='armonia_booking_final_regression_test') AS database_ok,(SELECT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND rolconfig IS NULL FROM pg_roles WHERE rolname='armonia_booking_final_regression_runner') AS role_ok,NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member OR r.oid=m.roleid WHERE r.rolname='armonia_booking_final_regression_runner') AS memberships_ok,(SELECT count(*)=1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE r.rolname='armonia_booking_final_regression_runner') AS ownership_ok,NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname<>'armonia_booking_final_regression_test' AND has_database_privilege('armonia_booking_final_regression_runner',d.oid,'CREATE')) AS other_databases_ok";
function validateNames(s) {
  C.need(
    s &&
      !s.database_exists &&
      !s.role_exists &&
      s.extension_available &&
      s.default_version_ok &&
      !s.unsafe_public_create,
    'NAMES_OCCUPIED_OR_UNSAFE_PERMISSIONS',
  );
}
function validateIdentity(r, admin, readOnly = true) {
  C.need(
    r &&
      r.database === (admin ? 'postgres' : DATABASE) &&
      r.username === (admin ? 'postgres' : ROLE) &&
      r.owner === (admin ? 'postgres' : ROLE),
    'IDENTITY_DATABASE_ROLE_OWNER',
  );
  C.need(
    ['::1', '127.0.0.1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1'].includes(
      r.address,
    ) &&
      r.port === 5432 &&
      r.version === '180003' &&
      /windows/i.test(r.build),
    'IDENTITY_SERVER',
  );
  C.need(
    r.schema === 'public' &&
      r.path === 'public' &&
      (C.same(r.schemas, ['public']) || r.schemas === '{public}') &&
      r.readonly === (readOnly ? 'on' : 'off'),
    'IDENTITY_SCHEMA_READONLY',
  );
  C.need(
    r.rolcanlogin && r.memberships === 0 && r.can_create,
    'IDENTITY_PRIVILEGES',
  );
  if (admin)
    C.need(
      r.rolsuper && r.rolcreatedb && r.rolcreaterole,
      'ADMIN_PRIVILEGES_REQUIRED',
    );
  else
    C.need(
      !r.rolsuper &&
        !r.rolcreatedb &&
        !r.rolcreaterole &&
        !r.rolreplication &&
        !r.rolbypassrls,
      'LIMITED_ROLE_REQUIRED',
    );
}
function validateLocale(r) {
  C.need(r.encoding === 'UTF8', 'UTF8_REQUIRED');
}
function options(project, password, admin, write = false) {
  const o = C.options(project, C.CONFIG.copy, password, !write);
  return {
    ...o,
    entities: [],
    migrations: [],
    database: admin ? 'postgres' : DATABASE,
    username: admin ? 'postgres' : ROLE,
    extra: {
      ...o.extra,
      application_name: 'armonia_final_regression_setup',
      max: 1,
      options:
        o.extra.options + ' -c application_name=armonia_final_regression_setup',
    },
  };
}
async function read(db, admin, work, event = () => {}) {
  const q = db.createQueryRunner();
  let first, value;
  try {
    await q.connect();
    await q.startTransaction('REPEATABLE READ');
    await q.query('SET TRANSACTION READ ONLY');
    const [r] = await q.query(IDENTITY);
    validateIdentity(r, admin);
    value = await work(q);
  } catch (e) {
    first = e;
  } finally {
    try {
      if (q.isTransactionActive) {
        await q.rollbackTransaction();
        event('READ_ONLY_ROLLBACK_CONFIRMED');
      }
    } catch (e) {
      first ??= e;
    }
    try {
      await q.release();
      event('QUERY_RUNNER_RELEASED');
    } catch (e) {
      first ??= e;
    }
  }
  if (first) throw first;
  return value;
}
const LOG_VALUES = {
  log_statement: 'none',
  log_min_duration_statement: '-1',
  log_min_duration_sample: '-1',
  log_transaction_sample_rate: '0',
  log_statement_sample_rate: '0',
  log_parameter_max_length: '0',
  log_parameter_max_length_on_error: '0',
  log_min_error_statement: 'panic',
  log_min_messages: 'panic',
  debug_print_parse: 'off',
  debug_print_rewritten: 'off',
  debug_print_plan: 'off',
};
async function loggingGuard(q) {
  const [m] = await q.query(
    "SELECT current_setting('shared_preload_libraries') AS shared,current_setting('session_preload_libraries') AS session,current_setting('local_preload_libraries') AS local",
  );
  C.need(
    m && Object.values(m).every((v) => v === ''),
    'UNREVIEWED_LOGGING_MODULES',
  );
  for (const [k, v] of Object.entries(LOG_VALUES))
    await q.query('SET ' + k + " = '" + v + "'");
  const rows = await q.query(
    'SELECT name,setting FROM pg_settings WHERE name=ANY($1::text[])',
    [Object.keys(LOG_VALUES)],
  );
  C.need(
    rows.length === Object.keys(LOG_VALUES).length &&
      rows.every((r) => r.setting === LOG_VALUES[r.name]),
    'LOGGING_GUARD_FAILED',
  );
}
async function empty(q) {
  const [r] = await q.query(
    "SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')) AS schemas,(SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','S','v','m','f')) AS objects,(SELECT count(*)::int FROM pg_extension WHERE extname<>'plpgsql') AS extensions,(SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS functions,(SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype IN ('c','d','e')) AS types,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others,has_database_privilege(current_user,current_database(),'CREATE') AS create_ok,(SELECT pg_get_userbyid(nspowner)='pg_database_owner' FROM pg_namespace WHERE nspname='public') AS schema_owner_ok",
  );
  C.need(
    r &&
      [
        'schemas',
        'objects',
        'extensions',
        'functions',
        'types',
        'others',
      ].every((k) => r[k] === 0) &&
      r.create_ok &&
      r.schema_owner_ok,
    'EMPTY_COPY_POSTCHECK_FAILED',
  );
  const [locale] = await q.query(
    "SELECT pg_encoding_to_char(encoding) AS encoding,datcollate,datctype,to_jsonb(d)->>'datlocprovider' AS provider,coalesce(to_jsonb(d)->>'datlocale',to_jsonb(d)->>'daticulocale') AS locale,to_jsonb(d)->>'datcollversion' AS collation_version FROM pg_database d WHERE datname=current_database()",
  );
  validateLocale(locale);
}
async function run({
  db,
  password,
  limitedFactory,
  event = () => {},
  reader = read,
  guard = loggingGuard,
  emptyCheck = empty,
}) {
  let q,
    limited,
    first,
    phase = 'INVENTORY',
    role = 'NOT_CONFIRMED',
    database = 'NOT_CONFIRMED',
    closed = true;
  const emit = (e, d = {}) => {
    try {
      event(e, { phase, role, database, ...d });
    } catch (err) {
      first ??= err;
      throw err;
    }
  };
  const safeEmit = (e, d = {}) => {
    try {
      emit(e, d);
    } catch {}
  };
  try {
    await reader(
      db,
      true,
      async (r) => {
        const [s] = await r.query(NAMES);
        validateNames(s);
      },
      emit,
    );
    emit('PREFLIGHT_CONFIRMED');
    q = db.createQueryRunner();
    await q.connect();
    phase = 'SESSION_LOGGING';
    await guard(q);
    emit('SESSION_LOGGING_GUARD_CONFIRMED');
    phase = 'ROLE_TRANSACTION';
    await q.startTransaction();
    emit('ROLE_TRANSACTION_STARTED');
    let verifier = P.verifier(password),
      sql = P.roleSql(verifier);
    try {
      await q.query(sql);
      emit('ROLE_CREATED_UNCOMMITTED');
      const [r] = await q.query(
        "SELECT rolpassword=$1 AS matches FROM pg_authid WHERE rolname='armonia_booking_final_regression_runner'",
        [verifier],
      );
      C.need(r.matches, 'PASSWORD_ASSIGNMENT_NOT_VERIFIED');
    } finally {
      sql = undefined;
      verifier = undefined;
    }
    phase = 'ROLE_COMMIT';
    emit('ROLE_COMMIT_STARTED');
    role = 'UNCERTAIN';
    await q.commitTransaction();
    role = 'CONFIRMED';
    emit('ROLE_COMMIT_CONFIRMED');
    phase = 'DATABASE_CREATE';
    emit('DATABASE_CREATE_STARTED');
    database = 'UNCERTAIN';
    await q.query(CREATE_DATABASE);
    database = 'CONFIRMED';
    emit('DATABASE_CREATE_CONFIRMED');
    await q.release();
    q = undefined;
    emit('CREATION_RUNNER_RELEASED');
    phase = 'ADMIN_POSTCHECK';
    await reader(
      db,
      true,
      async (r) => {
        const [s] = await r.query(POSTCHECK);
        C.need(
          s && Object.values(s).every((v) => v === true),
          'ADMIN_POSTCHECK_FAILED',
        );
      },
      emit,
    );
    emit('ADMIN_POSTCHECK_CONFIRMED');
    await C.close(db);
    db = undefined;
    emit('ADMIN_CONNECTIONS_CLOSED');
    phase = 'LIMITED_POSTCHECK';
    limited = await limitedFactory(password);
    await reader(limited, false, emptyCheck, emit);
    emit('LIMITED_LOGIN_LOCALE_EMPTY_VERIFIED');
  } catch (e) {
    first ??= e;
    safeEmit('RUN_FAILED', C.safe(e));
  } finally {
    password = undefined;
    if (q) {
      try {
        if (q.isTransactionActive) {
          await q.rollbackTransaction();
          safeEmit('ROLE_ROLLBACK_CONFIRMED');
        }
      } catch (e) {
        first ??= e;
        safeEmit('ROLE_ROLLBACK_UNCONFIRMED');
      }
      try {
        await q.release();
        safeEmit('CREATION_RUNNER_RELEASED');
      } catch (e) {
        first ??= e;
        closed = false;
      }
    }
    for (const [resource, s] of [
      ['LIMITED', limited],
      ['ADMIN', db],
    ])
      try {
        await C.close(s);
        safeEmit('RESOURCE_CLOSED', { resource });
      } catch (e) {
        first ??= e;
        closed = false;
        safeEmit('CLOSE_FAILED', { resource });
      }
  }
  if (closed) safeEmit('CONNECTIONS_CLOSED');
  return {
    verified:
      !first && closed && role === 'CONFIRMED' && database === 'CONFIRMED',
    closed,
    role,
    database,
    phase,
    ...(first ? { failure: C.safe(first) } : {}),
  };
}
module.exports = {
  IDENTITY,
  DATABASE,
  ROLE,
  CREATE_DATABASE,
  NAMES,
  POSTCHECK,
  LOG_VALUES,
  validateNames,
  validateIdentity,
  validateLocale,
  options,
  read,
  loggingGuard,
  empty,
  run,
};
