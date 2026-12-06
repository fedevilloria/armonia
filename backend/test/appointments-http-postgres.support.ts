import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  database: 'armonia_booking_http_test',
  username: 'armonia_booking_http_runner',
});
export function authorizedHttpDatabase(): HttpDatabaseTarget {
  return { ...HTTP_DATABASE_TARGET };
}
export const HTTP_POSTGRES_OPT_IN = 'RUN_AUTHORIZED_BOOKING_HTTP_TESTS';
export function validateHttpTarget(target: HttpDatabaseTarget): void {
  if (
    target.host !== HTTP_DATABASE_TARGET.host ||
    target.port !== HTTP_DATABASE_TARGET.port ||
    target.database !== HTTP_DATABASE_TARGET.database ||
    target.username !== HTTP_DATABASE_TARGET.username ||
    Object.keys(target).sort().join(',') !== 'database,host,port,username'
  )
    throw new Error('Destino HTTP exclusivo no autorizado');
}
export function httpPostgresRequested(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.ARMONIA_BOOKING_HTTP_POSTGRES === HTTP_POSTGRES_OPT_IN;
}
const quietLogger = {
  log: () => {},
  logQuery: () => {},
  logQueryError: () => {},
  logQuerySlow: () => {},
  logSchemaBuild: () => {},
  logMigration: () => {},
};
export function httpDatabaseOptions(
  target: HttpDatabaseTarget,
  password: string,
): DataSourceOptions {
  validateHttpTarget(target);
  if (!password || /[\r\n\0]/.test(password))
    throw new Error('Credencial HTTP de testing requerida');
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
      max: 5,
      connectionTimeoutMillis: 5000,
      options:
        '-c search_path=public -c TimeZone=UTC -c statement_timeout=15000 -c lock_timeout=8000 -c idle_in_transaction_session_timeout=30000',
    },
  };
}
export function expectedHttpMigrations(): {
  name: string;
  timestamp: string;
}[] {
  const root = join(__dirname, '../src/migrations');
  const rows = readdirSync(root)
    .filter((n) => /^\d{13}-.+\.ts$/.test(n))
    .sort()
    .map((file) => ({
      name:
        readFileSync(join(root, file), 'utf8').match(
          /export\s+class\s+(\w+)/,
        )?.[1] ?? '',
      timestamp: file.slice(0, 13),
    }));
  if (
    rows.length !== 19 ||
    rows[18].name !== 'LinkAppointmentsTherapeuticProcess1795046400000' ||
    rows.some((r) => !r.name.endsWith(r.timestamp))
  )
    throw new Error('Se requieren las 19 migraciones revisadas');
  return rows;
}
export async function safeHttpDatabase<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch {
    throw new Error(
      'Fallo de integracion HTTP PostgreSQL; detener sin reintentar ni limpiar datos',
    );
  }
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
export async function preflightHttpDatabase(
  source: DataSource,
  target: HttpDatabaseTarget,
): Promise<void> {
  validateHttpTarget(target);
  const runner = source.createQueryRunner();
  try {
    await runner.connect();
    await runner.startTransaction('REPEATABLE READ');
    await runner.query('SET TRANSACTION READ ONLY');
    const [identity] = (await runner.query(
      `SELECT current_database() AS database,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS version,current_schema() AS schema,current_setting('search_path') AS path,current_schemas(false)::text[] AS schemas,current_setting('transaction_read_only') AS readonly,pg_get_userbyid(d.datdba) AS owner,p.rolsuper,p.rolcreatedb,p.rolcreaterole,p.rolreplication,p.rolbypassrls,p.rolcanlogin,(SELECT count(*)::int FROM pg_auth_members WHERE member=p.oid) AS memberships,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`,
    )) as ServerIdentity[];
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
      !['["public"]', '"{public}"'].includes(
        JSON.stringify(identity.schemas),
      ) ||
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
      throw new Error('Identidad HTTP PostgreSQL insegura');
    const history = (await runner.query(
      'SELECT name,timestamp::text FROM public.migrations ORDER BY timestamp',
    )) as { name: string; timestamp: string }[];
    if (JSON.stringify(history) !== JSON.stringify(expectedHttpMigrations()))
      throw new Error('Historial HTTP inesperado');
    const [extension] = (await runner.query(
      "SELECT extversion,n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE extname='btree_gist'",
    )) as { extversion: string; schema: string }[];
    if (extension?.extversion !== '1.8' || extension.schema !== 'public')
      throw new Error('Extension HTTP inesperada');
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
      if (row.count !== 0)
        throw new Error('Destino HTTP ya contiene datos: no reutilizar');
    }
    if (source.entityMetadatas.length !== 12)
      throw new Error('Registro HTTP incompleto');
  } finally {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
    }
  }
  const diff = await source.driver.createSchemaBuilder().log();
  if (diff.upQueries.length || diff.downQueries.length)
    throw new Error('Esquema HTTP incompatible');
}
export async function closeHttpDatabase(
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
