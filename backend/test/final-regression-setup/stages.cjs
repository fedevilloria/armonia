'use strict';
const C = require('./core.cjs'),
  V = require('./provision.cjs');
function validateHistory(rows, project) {
  C.need(
    rows.length === 20 &&
      C.same(
        rows.map((r) => ({ name: r.name, timestamp: String(r.timestamp) })),
        project.rows.map((r) => ({ name: r.name, timestamp: r.timestamp })),
      ),
    'HISTORY20_MISMATCH',
  );
}
async function initial(q, extension) {
  const [r] = await q.query(
    "SELECT to_regclass('public.migrations') IS NOT NULL AS history,(SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','S','v','m','f')) AS relations,(SELECT count(*)::int FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')) AS schemas,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others,(SELECT extversion FROM pg_extension WHERE extname='btree_gist') AS extension,(SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='btree_gist') AS extension_schema,(SELECT count(*)::int FROM pg_extension WHERE extname NOT IN ('plpgsql','btree_gist')) AS extra_extensions,EXISTS(SELECT 1 FROM pg_available_extension_versions WHERE name='btree_gist' AND version='1.8' AND trusted) AS available,(SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e')) AS functions,(SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype IN ('c','d','e') AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass AND d.objid=t.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e')) AS types",
  );
  validateInitial(r, extension);
}
function validateInitial(r, extension) {
  C.need(
    r &&
      !r.history &&
      [
        'relations',
        'schemas',
        'others',
        'extra_extensions',
        'functions',
        'types',
      ].every((k) => r[k] === 0) &&
      r.available &&
      (extension
        ? r.extension === '1.8' && r.extension_schema === 'public'
        : r.extension === null && r.extension_schema === null),
    'INITIAL_STATE_MISMATCH',
  );
}
function observe(source, state, event, readonly = false) {
  const original = source.createQueryRunner.bind(source),
    runners = new Set();
  source.createQueryRunner = (...args) => {
    const q = original(...args),
      raw = q.query.bind(q),
      release = q.release.bind(q);
    let ro = readonly;
    runners.add(q);
    q.query = async (sql, ...parameters) => {
      const command = sql.trim().toUpperCase();
      if (command === 'SET TRANSACTION READ ONLY') ro = true;
      if (command === 'START TRANSACTION' || command === 'BEGIN') {
        ro = readonly;
        event('TRANSACTION_STARTED', { readonly: ro });
      }
      if (command === 'COMMIT' && !ro) {
        state.commit = 'UNKNOWN';
        event('COMMIT_STARTED');
      }
      if (command === 'ROLLBACK' && !ro) {
        state.rollback = 'UNKNOWN';
        event('ROLLBACK_STARTED');
      }
      try {
        const result = await raw(sql, ...parameters);
        if (command === 'COMMIT' && !ro) {
          state.commit = 'CONFIRMED';
          event('COMMIT_CONFIRMED');
        }
        if (command === 'ROLLBACK') {
          if (!ro) state.rollback = 'CONFIRMED';
          event(ro ? 'READ_ONLY_ROLLBACK_CONFIRMED' : 'ROLLBACK_CONFIRMED');
        }
        return result;
      } catch (e) {
        if (command === 'COMMIT' && !ro) event('COMMIT_UNKNOWN');
        if (command === 'ROLLBACK') event('ROLLBACK_UNKNOWN', { readonly: ro });
        throw e;
      }
    };
    q.release = async () => {
      await release();
      runners.delete(q);
      event('QUERY_RUNNER_RELEASED');
    };
    return q;
  };
  return {
    runners,
    restore() {
      source.createQueryRunner = original;
    },
  };
}
async function execute(mode, password, event) {
  const p = C.project();
  let db,
    trace,
    phase = 'CONNECT',
    first;
  const state = { commit: 'NOT_ATTEMPTED', rollback: 'NOT_ATTEMPTED' };
  let postcheck = false,
    closed = false,
    historyTableMayExist = false;
  const emit = (name, detail = {}) =>
    event(name, { phase, ...state, ...detail });
  try {
    db = new p.DataSource(
      C.options(p, C.CONFIG.copy, password, mode === 'PreflightReadOnly'),
    );
    await db.initialize();
    password = undefined;
    trace = observe(db, state, emit, mode === 'PreflightReadOnly');
    if (mode === 'PreflightReadOnly') {
      phase = 'FULL_PREFLIGHT';
      await p.suite.attendancePreflight(db, p.suite.attendanceTarget());
      emit('CURRENT_SCHEMA20_INDEPENDENTLY_VERIFIED_NO_MIGRATION_ACK_CLAIMED');
      emit('SUITE_COMPATIBILITY_VERIFIED');
      postcheck = true;
    } else {
      phase = 'INITIAL_READ_ONLY';
      await V.read(
        db,
        false,
        (q) => initial(q, mode === 'PrepareMigrations'),
        emit,
      );
      emit('PREFLIGHT_CONFIRMED');
      if (mode === 'InstallBtreeGist') {
        phase = 'EXTENSION_TRANSACTION';
        const q = db.createQueryRunner();
        try {
          await q.connect();
          await q.startTransaction('READ COMMITTED');
          const [r] = await q.query(V.IDENTITY);
          V.validateIdentity(r, false, false);
          await initial(q, false);
          await q.query(
            "CREATE EXTENSION btree_gist WITH SCHEMA public VERSION '1.8'",
          );
          emit('EXTENSION_CREATED_UNCOMMITTED');
          await q.commitTransaction();
        } finally {
          if (q.isTransactionActive) await q.rollbackTransaction();
          await q.release();
        }
        phase = 'EXTENSION_POSTCHECK';
        await V.read(db, false, (q) => initial(q, true), emit);
        postcheck = true;
        emit('BTREE_GIST_1_8_PUBLIC_VERIFIED');
      } else {
        C.need(mode === 'PrepareMigrations', 'MODE_INVALID');
        phase = 'MIGRATIONS20';
        historyTableMayExist = true;
        emit('MIGRATIONS20_STARTED_HISTORY_TABLE_MAY_EXIST');
        const executed = await db.runMigrations({ transaction: 'all' });
        C.need(
          state.commit === 'CONFIRMED' &&
            executed.length === 20 &&
            C.same(
              executed.map((r) => r.name),
              p.rows.map((r) => r.name),
            ),
          'EXACT20_COMMIT_REQUIRED',
        );
        C.need(trace.runners.size === 0, 'MIGRATION_RUNNER_NOT_RELEASED');
        phase = 'MIGRATION_POSTCHECK';
        await V.read(
          db,
          false,
          async (q) =>
            validateHistory(
              await q.query(
                'SELECT name,timestamp::text FROM public.migrations ORDER BY timestamp',
              ),
              p,
            ),
          emit,
        );
        await p.suite.attendancePreflight(db, p.suite.attendanceTarget());
        postcheck = true;
        emit('EXACT20_AND_SUITE_SCHEMA_VERIFIED');
      }
    }
  } catch (e) {
    first = e;
    emit('RUN_FAILED', C.safe(e));
  } finally {
    password = undefined;
    if (trace) {
      for (const q of [...trace.runners]) {
        try {
          if (q.isTransactionActive) await q.rollbackTransaction();
          await q.release();
        } catch (e) {
          first ??= e;
          emit('RUN_FAILED', { resource: 'QUERY_RUNNER', ...C.safe(e) });
        }
      }
      trace.restore();
    }
    try {
      await C.close(db);
      closed = true;
      emit('CONNECTIONS_CLOSED');
    } catch (e) {
      first ??= e;
      emit('CLOSE_FAILED', C.safe(e));
    }
  }
  return {
    verified:
      !first &&
      postcheck &&
      closed &&
      (mode === 'PreflightReadOnly' || state.commit === 'CONFIRMED'),
    closed,
    postcheck,
    phase,
    ...state,
    historyTableMayExist,
    ...(first ? { failure: C.safe(first) } : {}),
  };
}
module.exports = {
  initial,
  validateInitial,
  validateHistory,
  observe,
  execute,
};
