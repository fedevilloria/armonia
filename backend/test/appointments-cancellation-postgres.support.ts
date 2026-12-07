import { expectedHttpMigrations } from './appointments-http-postgres.support';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { databaseEntities } from '../src/database/entities';

export interface HttpDatabaseTarget {
  host: 'localhost';
  port: 5432;
  database: string;
  username: string;
}
// Autorizacion exclusiva de testing; no cambia el proveedor de produccion.
// La conexion sigue requiriendo opt-in explicito y credencial independiente.
const HTTP_DATABASE_TARGET: Readonly<HttpDatabaseTarget> = Object.freeze({
  host: 'localhost',
  port: 5432,
  database: 'armonia_booking_cancellation_test',
  username: 'armonia_booking_cancellation_runner',
});
export function cancellationTarget(): HttpDatabaseTarget {
  return { ...HTTP_DATABASE_TARGET };
}
export const CANCELLATION_OPT_IN = 'RUN_AUTHORIZED_CANCELLATION_TESTS_ONCE';
export function validateCancellationTarget(target: HttpDatabaseTarget): void {
  if (
    target.host !== HTTP_DATABASE_TARGET.host ||
    target.port !== HTTP_DATABASE_TARGET.port ||
    target.database !== HTTP_DATABASE_TARGET.database ||
    target.username !== HTTP_DATABASE_TARGET.username ||
    Object.keys(target).sort().join(',') !== 'database,host,port,username'
  )
    throw new Error('CANCELLATION_TARGET_REJECTED');
}
export function cancellationRequested(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.ARMONIA_BOOKING_CANCELLATION_POSTGRES === CANCELLATION_OPT_IN;
}
const quietLogger = {
  log: () => {},
  logQuery: () => {},
  logQueryError: () => {},
  logQuerySlow: () => {},
  logSchemaBuild: () => {},
  logMigration: () => {},
};
export function cancellationOptions(
  target: HttpDatabaseTarget,
  password: string,
): DataSourceOptions {
  validateCancellationTarget(target);
  if (!password || /[\r\n\0]/.test(password))
    throw new Error('CANCELLATION_PASSWORD_REQUIRED');
  return {
    type: 'postgres',
    ...target,
    password,
    schema: 'public',
    entities: databaseEntities,
    migrations: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    logger: quietLogger,
    extra: {
      max: 2,
      connectionTimeoutMillis: 5000,
      options:
        '-c search_path=public -c TimeZone=UTC -c statement_timeout=15000 -c lock_timeout=8000 -c idle_in_transaction_session_timeout=30000',
    },
  };
}
interface ServerIdentity {
  database: string;
  username: string;
  address: string;
  port: number;
  version: string;
  schema: string;
  path: string;
  schemas: string[] | string;
  readonly: string;
  owner: string;
  rolsuper: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
  memberships: number;
  others: number;
}
export async function cancellationPreflight(
  source: DataSource,
  target: HttpDatabaseTarget,
): Promise<void> {
  validateCancellationTarget(target);
  const runner = source.createQueryRunner();
  try {
    await runner.connect();
    await runner.startTransaction('REPEATABLE READ');
    await runner.query('SET TRANSACTION READ ONLY');
    const [identity] = (await runner.query(
      `SELECT current_database() AS database,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS version,current_schema() AS schema,current_setting('search_path') AS path,current_schemas(false)::text[] AS schemas,current_setting('transaction_read_only') AS readonly,pg_get_userbyid(d.datdba) AS owner,p.rolsuper,p.rolcreatedb,p.rolcreaterole,p.rolreplication,p.rolbypassrls,p.rolcanlogin,(SELECT count(*)::int FROM pg_auth_members WHERE member=p.oid) AS memberships,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`,
    )) as ServerIdentity[];
    validateCancellationIdentity(identity, target);
    const unexpected = (await runner.query(
      `SELECT nspname FROM pg_namespace WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname !~ '^pg_'`,
    )) as unknown[];
    if (unexpected.length) throw new Error('UNEXPECTED_SCHEMA');
    const invalid = (await runner.query(
      `SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated`,
    )) as unknown[];
    if (invalid.length) throw new Error('UNVALIDATED_CONSTRAINT');
    const expectedTables = [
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
    ];
    const actualTables = (await runner.query(
      `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`,
    )) as { tablename: string }[];
    if (
      JSON.stringify(actualTables.map((t) => t.tablename)) !==
      JSON.stringify(expectedTables)
    )
      throw new Error('UNEXPECTED_TABLES');
    const history = (await runner.query(
      'SELECT name,timestamp::text FROM public.migrations ORDER BY timestamp',
    )) as { name: string; timestamp: string }[];
    if (JSON.stringify(history) !== JSON.stringify(expectedHttpMigrations()))
      throw new Error('MIGRATION_HISTORY_MISMATCH');
    const [extension] = (await runner.query(
      "SELECT extversion,n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE extname='btree_gist'",
    )) as { extversion: string; schema: string }[];
    if (extension?.extversion !== '1.8' || extension.schema !== 'public')
      throw new Error('BTREE_GIST_VERSION_OR_SCHEMA_MISMATCH');
    const tables = [
      'usuarios',
      'profesionales',
      'especialidades',
      'patients',
      'procesos_terapeuticos',
      'availabilities',
      'appointments',
      'historias_clinicas',
      'evoluciones_clinicas',
    ];
    for (const table of tables) {
      const [row] = (await runner.query(
        'SELECT count(*)::int AS count FROM public."' + table + '"',
      )) as { count: number }[];
      if (row.count !== 0) throw new Error('BUSINESS_DATA_NOT_EMPTY_NO_RETRY');
    }
    if (source.entityMetadatas.length !== 12)
      throw new Error('ENTITY_REGISTRY_MISMATCH');
  } finally {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
    }
  }
  const diff = await source.driver.createSchemaBuilder().log();
  if (diff.upQueries.length || diff.downQueries.length)
    throw new Error('SCHEMA_METADATA_MISMATCH');
}
export async function closeCancellationDatabase(
  source: DataSource | undefined,
): Promise<void> {
  if (!source) return;
  try {
    if (source.isInitialized) await source.destroy();
  } finally {
    const options = source.options as { password?: string };
    options.password = undefined;
  }
}

export function safeCancellationError(error: unknown): {
  code: string;
  sqlstate?: string;
} {
  const e = error as {
    message?: unknown;
    code?: unknown;
    driverError?: { code?: unknown };
  };
  const code =
    typeof e?.message === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(e.message)
      ? e.message
      : 'CANCELLATION_CHECK_FAILED';
  const state = e?.driverError?.code ?? e?.code;
  return {
    code,
    ...(typeof state === 'string' && /^[0-9A-Z]{5}$/.test(state)
      ? { sqlstate: state }
      : {}),
  };
}
export function unchangedIdentity(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  const omit = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row)
        .filter(([k]) => !['status', 'updated_at'].includes(k))
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  return JSON.stringify(omit(before)) === JSON.stringify(omit(after));
}

export function validateCancellationIdentity(
  identity: ServerIdentity,
  target: HttpDatabaseTarget,
): void {
  validateCancellationTarget(target);
  if (
    !identity ||
    identity.database !== target.database ||
    identity.username !== target.username ||
    identity.owner !== target.username ||
    !['::1', '127.0.0.1'].includes(identity.address) ||
    identity.port !== 5432 ||
    identity.version !== '180003' ||
    identity.schema !== 'public' ||
    identity.path !== 'public' ||
    !['["public"]', '"{public}"'].includes(JSON.stringify(identity.schemas)) ||
    identity.readonly !== 'on' ||
    identity.rolsuper ||
    identity.rolcreatedb ||
    identity.rolcreaterole ||
    identity.rolreplication ||
    identity.rolbypassrls ||
    !identity.rolcanlogin ||
    identity.memberships !== 0 ||
    identity.others !== 0
  )
    throw new Error('CANCELLATION_IDENTITY_REJECTED');
}
