import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm';
import { databaseEntities } from '../src/database/entities';
import { expectedHttpMigrations } from './appointments-http-postgres.support';
import {
  raceRequire,
  readRaceRows,
  validateExistingRaceRows,
  type RaceRows,
  type RaceFixture,
  type RaceSequence,
  readRaceSequences,
} from './appointments-professional-race-fixtures';

export const PROFESSIONAL_RACE_TARGET = Object.freeze({
  host: 'localhost',
  port: 5432,
  database: 'armonia_booking_professional_race_test',
  username: 'armonia_booking_professional_race_runner',
});
export const RACE_OPT_IN =
  'RUN_AUTHORIZED_PROFESSIONAL_RACE_EXISTING_FIXTURES_ONCE';
export function raceRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ARMONIA_PROFESSIONAL_RACE_POSTGRES === RACE_OPT_IN;
}
export function raceOptions(
  password: string,
  readOnly = false,
): DataSourceOptions {
  if (!password) throw new Error('Credencial exclusiva del ensayo requerida');
  return {
    type: 'postgres',
    ...PROFESSIONAL_RACE_TARGET,
    schema: 'public',
    password,
    entities: databaseEntities,
    migrations: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    logger: {
      log: () => {},
      logQuery: () => {},
      logQueryError: () => {},
      logQuerySlow: () => {},
      logSchemaBuild: () => {},
      logMigration: () => {},
    },
    extra: {
      max: 1,
      connectionTimeoutMillis: 5000,
      query_timeout: 15000,
      options:
        '-c search_path=public -c TimeZone=UTC -c statement_timeout=12000 -c lock_timeout=8000 -c idle_in_transaction_session_timeout=25000' +
        (readOnly ? ' -c default_transaction_read_only=on' : ''),
    },
  };
}
export interface RaceBaseline {
  fixtures: RaceFixture[];
  rows: RaceRows;
  sequences: RaceSequence[];
}
export async function racePreflight(source: DataSource): Promise<RaceBaseline> {
  let baseline: RaceBaseline | undefined;
  const q = source.createQueryRunner();
  try {
    await q.connect();
    await q.startTransaction('REPEATABLE READ');
    await q.query('SET TRANSACTION READ ONLY');
    const [r] = (await q.query(
      `SELECT current_database()='armonia_booking_professional_race_test' AND current_user='armonia_booking_professional_race_runner' AND pg_get_userbyid(d.datdba)=current_user AND host(inet_server_addr()) IN ('::1','127.0.0.1') AND inet_server_port()=5432 AND current_setting('server_version_num')='180003' AND current_schema()='public' AND current_setting('search_path')='public' AND current_schemas(false)=ARRAY['public']::name[] AND current_setting('transaction_read_only')='on' AND p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolreplication AND NOT p.rolbypassrls AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=p.oid) AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname!~'^pg_' AND nspname NOT IN ('public','information_schema')) AS safe FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`,
    )) as { safe: boolean }[];
    raceRequire(r?.safe === true, 'PREFLIGHT_IDENTITY_OR_CONNECTIONS');
    const history = (await q.query(
      'SELECT name,timestamp::text FROM public.migrations ORDER BY timestamp',
    )) as { name: string; timestamp: string }[];
    raceRequire(
      JSON.stringify(history) === JSON.stringify(expectedHttpMigrations()),
      'PREFLIGHT_MIGRATIONS',
    );
    const [ext] = (await q.query(
      "SELECT extversion='1.8' AND n.nspname='public' AS safe FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE extname='btree_gist'",
    )) as { safe: boolean }[];
    raceRequire(ext?.safe === true, 'PREFLIGHT_EXTENSION');
    const records = await readRaceRows(q);
    const [role] = (await q.query(
      `SELECT "idRol" AS id FROM public.roles WHERE nombre='PROFESIONAL'`,
    )) as { id: number }[];
    const [document] = (await q.query(
      `SELECT "idTipoDocumento" AS id FROM public.tipos_documento WHERE descripcion='DNI'`,
    )) as { id: number }[];
    raceRequire(role && document, 'PREFLIGHT_CATALOGS');
    baseline = {
      fixtures: validateExistingRaceRows(records, role.id, document.id),
      rows: records,
      sequences: await readRaceSequences(q),
    };
    for (const [table, count] of [
      ['roles', 2],
      ['tipos_documento', 3],
      ['estados_proceso_terapeutico', 4],
    ] as const) {
      const [row] = (await q.query(
        'SELECT count(*)::int AS count FROM public."' + table + '"',
      )) as { count: number }[];
      raceRequire(row.count === count, 'PREFLIGHT_CATALOG_COUNTS');
    }
    raceRequire(source.entityMetadatas.length === 12, 'PREFLIGHT_ENTITY_COUNT');
  } finally {
    try {
      if (q.isTransactionActive) await q.rollbackTransaction();
    } finally {
      await q.release();
    }
  }
  const sql = await source.driver.createSchemaBuilder().log();
  raceRequire(
    !sql.upQueries.length && !sql.downQueries.length,
    'PREFLIGHT_SCHEMA',
  );
  raceRequire(baseline, 'PREFLIGHT_BASELINE_MISSING');
  return baseline;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export async function verifyRaceSession(q: QueryRunner): Promise<number> {
  const [row] = (await q.query(
    `SELECT pg_backend_pid() AS pid,current_database()='armonia_booking_professional_race_test' AND current_user='armonia_booking_professional_race_runner' AND pg_get_userbyid(d.datdba)=current_user AND host(inet_server_addr()) IN ('::1','127.0.0.1') AND inet_server_port()=5432 AND current_setting('server_version_num')='180003' AND current_schema()='public' AND current_setting('search_path')='public' AND current_schemas(false)=ARRAY['public']::name[] AND p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolreplication AND NOT p.rolbypassrls AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=p.oid) AS safe FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`,
  )) as { pid: number; safe: boolean }[];
  if (row?.safe !== true || !Number.isSafeInteger(row.pid))
    raceRequire(false, 'SESSION_IDENTITY_FAILED');
  return row.pid;
}
export async function bounded<T>(promise: Promise<T>, ms = 18000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(Object.assign(new Error('RACE_TIMEOUT'), { safe: true })),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// La espera se aprueba por evidencia del servidor, nunca por el tiempo transcurrido.
export async function observeBlocking(
  observer: QueryRunner,
  waiting: number,
  blocking: number,
  allowed: number[],
  signal?: AbortSignal,
): Promise<void> {
  if (
    waiting === blocking ||
    !allowed.includes(waiting) ||
    !allowed.includes(blocking)
  )
    throw new Error('PIDs del ensayo invalidos');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    raceRequire(!signal?.aborted, 'OBSERVATION_ABORTED');
    await observer.query('SELECT pg_stat_clear_snapshot()');
    const sessions = (await observer.query(
      'SELECT pid FROM pg_stat_activity WHERE datname=current_database()',
    )) as { pid: number }[];
    if (sessions.some((row) => !allowed.includes(row.pid)))
      raceRequire(false, 'UNEXPECTED_CONNECTION');
    const [row] = (await observer.query(
      "SELECT pg_blocking_pids($1) AS blockers,EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock') AS waiting",
      [waiting],
    )) as { blockers: number[]; waiting: boolean }[];
    if (row?.waiting && row.blockers.includes(blocking)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  raceRequire(false, 'BLOCK_NOT_OBSERVED');
}
// Instrumentacion del QueryRunner REAL; no reemplaza transaction() ni el manager.
export function bookingProbe(
  source: DataSource,
  pause: boolean,
  onError: (error: unknown) => void = () => {},
) {
  const original = source.createQueryRunner.bind(
    source,
  ) as DataSource['createQueryRunner'];
  const started = deferred<number>(),
    locked = deferred<void>(),
    gate = deferred<void>(),
    failure = deferred<void>();
  const state = {
    commit: false,
    rollback: false,
    aborted: false,
    lockObserved: false,
    commitState: 'NOT_ATTEMPTED' as 'NOT_ATTEMPTED' | 'UNKNOWN' | 'CONFIRMED',
    rollbackState: 'NOT_ATTEMPTED' as 'NOT_ATTEMPTED' | 'UNKNOWN' | 'CONFIRMED',
  };
  source.createQueryRunner = (...args) => {
    const q = original(...args),
      start = q.startTransaction.bind(q) as QueryRunner['startTransaction'],
      query = q.query.bind(q) as QueryRunner['query'];
    q.startTransaction = async (...args) => {
      try {
        await start(...args);
        started.resolve(await verifyRaceSession(q));
      } catch (e) {
        onError(e);
        failure.resolve();
        throw e;
      }
    };
    const intercepted = async (
      sql: string,
      parameters?: unknown[],
      structured?: boolean,
    ) => {
      const command = sql.trim().toUpperCase();
      if (command === 'COMMIT') state.commitState = 'UNKNOWN';
      if (command === 'ROLLBACK') state.rollbackState = 'UNKNOWN';
      let result: unknown;
      try {
        result =
          structured === true
            ? await query(sql, parameters, true)
            : await query(sql, parameters);
      } catch (e) {
        onError(e);
        failure.resolve();
        throw e;
      }
      if (command === 'COMMIT') state.commitState = 'CONFIRMED';
      if (command === 'ROLLBACK') state.rollbackState = 'CONFIRMED';
      if (sql.trim().toUpperCase() === 'COMMIT') state.commit = true;
      if (sql.trim().toUpperCase() === 'ROLLBACK') state.rollback = true;
      if (
        sql.includes('"profesionales"') &&
        sql.includes('"professional"."fechaBaja"') &&
        /FOR SHARE OF professional\b/.test(sql)
      ) {
        state.lockObserved = true;
        locked.resolve();
        if (pause) await gate.promise;
        if (state.aborted)
          throw new Error('Ensayo abortado antes de continuar reserva');
      }
      return result;
    };
    q.query = intercepted as QueryRunner['query'];
    return q;
  };
  return {
    failed: failure.promise,
    started: started.promise,
    locked: locked.promise,
    state,
    proceed: () => gate.resolve(),
    abort: () => {
      state.aborted = true;
      gate.resolve();
    },
    restore: () => {
      source.createQueryRunner = original;
    },
  };
}
export async function closeRaceSource(
  source: DataSource | undefined,
): Promise<void> {
  if (!source) return;
  try {
    if (source.isInitialized) await source.destroy();
  } finally {
    (source.options as { password?: string }).password = undefined;
  }
}
