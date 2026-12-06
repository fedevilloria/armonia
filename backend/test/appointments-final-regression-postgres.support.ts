import { attendanceMigrations } from './appointments-final-regression-authorization';
import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm';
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
  database: 'armonia_booking_final_regression_test',
  username: 'armonia_booking_final_regression_runner',
});
export function attendanceTarget(): HttpDatabaseTarget {
  return { ...HTTP_DATABASE_TARGET };
}
export const FINAL_REGRESSION_OPT_IN =
  'RUN_AUTHORIZED_FINAL_REGRESSION_TESTS_ONCE';
export function validateAttendanceTarget(target: HttpDatabaseTarget): void {
  if (
    target.host !== HTTP_DATABASE_TARGET.host ||
    target.port !== HTTP_DATABASE_TARGET.port ||
    target.database !== HTTP_DATABASE_TARGET.database ||
    target.username !== HTTP_DATABASE_TARGET.username ||
    Object.keys(target).sort().join(',') !== 'database,host,port,username'
  )
    throw new Error('FINAL_REGRESSION_TARGET_REJECTED');
}
export function attendanceRequested(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.ARMONIA_BOOKING_FINAL_REGRESSION_POSTGRES === FINAL_REGRESSION_OPT_IN
  );
}
const quietLogger = {
  log: () => {},
  logQuery: () => {},
  logQueryError: () => {},
  logQuerySlow: () => {},
  logSchemaBuild: () => {},
  logMigration: () => {},
};
export function attendanceOptions(
  target: HttpDatabaseTarget,
  password: string,
): DataSourceOptions {
  validateAttendanceTarget(target);
  if (!password || /[\r\n\0]/.test(password))
    throw new Error('FINAL_REGRESSION_PASSWORD_REQUIRED');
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
export interface ServerIdentity {
  build: string;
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
export async function attendancePreflight(
  source: DataSource,
  target: HttpDatabaseTarget,
): Promise<void> {
  validateAttendanceTarget(target);
  const runner = source.createQueryRunner();
  try {
    await runner.connect();
    await runner.startTransaction('REPEATABLE READ');
    await runner.query('SET TRANSACTION READ ONLY');
    const [identity] = (await runner.query(
      `SELECT current_database() AS database,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS version,version() AS build,current_schema() AS schema,current_setting('search_path') AS path,current_schemas(false)::text[] AS schemas,current_setting('transaction_read_only') AS readonly,pg_get_userbyid(d.datdba) AS owner,p.rolsuper,p.rolcreatedb,p.rolcreaterole,p.rolreplication,p.rolbypassrls,p.rolcanlogin,(SELECT count(*)::int FROM pg_auth_members WHERE member=p.oid) AS memberships,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`,
    )) as ServerIdentity[];
    validateAttendanceIdentity(identity, target);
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
    if (JSON.stringify(history) !== JSON.stringify(attendanceMigrations()))
      throw new Error('MIGRATION_HISTORY_MISMATCH');
    const [extension] = (await runner.query(
      "SELECT extversion,n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE extname='btree_gist'",
    )) as { extversion: string; schema: string }[];
    if (extension?.extversion !== '1.8' || extension.schema !== 'public')
      throw new Error('BTREE_GIST_VERSION_OR_SCHEMA_MISMATCH');
    const catalogs = [
      {
        table: 'roles',
        columns: '"idRol",nombre,descripcion',
        order: '"idRol"',
        rows: [
          {
            idRol: 1,
            nombre: 'ADMINISTRADOR',
            descripcion: 'Administrador del sistema',
          },
          {
            idRol: 2,
            nombre: 'PROFESIONAL',
            descripcion: 'Profesional del centro de salud',
          },
        ],
      },
      {
        table: 'tipos_documento',
        columns: '"idTipoDocumento",descripcion',
        order: '"idTipoDocumento"',
        rows: [
          { idTipoDocumento: 1, descripcion: 'DNI' },
          { idTipoDocumento: 2, descripcion: 'Pasaporte' },
          { idTipoDocumento: 3, descripcion: 'C\u00e9dula de identidad' },
        ],
      },
      {
        table: 'estados_proceso_terapeutico',
        columns: '"idEstadoProcesoTerapeutico",nombre',
        order: '"idEstadoProcesoTerapeutico"',
        rows: [
          { idEstadoProcesoTerapeutico: 1, nombre: 'Activo' },
          { idEstadoProcesoTerapeutico: 2, nombre: 'Dado de alta' },
          { idEstadoProcesoTerapeutico: 3, nombre: 'Inactivo' },
          { idEstadoProcesoTerapeutico: 4, nombre: 'Derivado' },
        ],
      },
    ];
    for (const catalog of catalogs) {
      const rows: unknown = await runner.query(
        'SELECT ' +
          catalog.columns +
          ' FROM public.' +
          catalog.table +
          ' ORDER BY ' +
          catalog.order,
      );
      if (JSON.stringify(rows) !== JSON.stringify(catalog.rows))
        throw new Error('INITIAL_CATALOG_MISMATCH');
    }
    const [initialSequence] = (await runner.query(
      'SELECT last_value::text AS last,is_called AS called FROM public.appointments_id_seq',
    )) as { last: string; called: boolean }[];
    if (initialSequence?.last !== '1' || initialSequence.called)
      throw new Error('INITIAL_APPOINTMENT_SEQUENCE_NOT_PRISTINE');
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
    const [extraObjects] = (await runner.query(
      "SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('v','m','f','p')) AS relations,(SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e')) AS functions,(SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS triggers",
    )) as { relations: number; functions: number; triggers: number }[];
    if (!extraObjects || Object.values(extraObjects).some((n) => n !== 0))
      throw new Error('UNEXPECTED_APPLICATION_OBJECTS');
    const badIndexes = (await runner.query(
      "SELECT i.indexrelid FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND (NOT i.indisvalid OR NOT i.indisready)",
    )) as unknown[];
    if (badIndexes.length) throw new Error('INVALID_INDEX');
    const names = [
      'EX_appointments_professional_time',
      'CK_appointments_time_order',
      'FK_appointments_therapeutic_process_identity',
      'UQ_therapeutic_process_booking_identity',
      'UQ_appointments_rescheduled_from',
      'FK_appointments_rescheduled_from',
      'CK_appointments_rescheduled_from_not_self',
    ];
    const constraints = (await runner.query(
      "SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.convalidated AND c.conname=ANY($1::text[])",
      [names],
    )) as { conname: string }[];
    if (
      constraints.length !== names.length ||
      !names.every((name) => constraints.some((c) => c.conname === name))
    )
      throw new Error('REQUIRED_CONSTRAINT_MISSING');
    const [ownership] = (await runner.query(
      "SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','S') AND pg_get_userbyid(c.relowner)<>current_user) AS valid,has_schema_privilege(current_user,'public','CREATE') AS can_create",
    )) as { valid: boolean; can_create: boolean }[];
    if (!ownership?.valid || !ownership.can_create)
      throw new Error('OBJECT_OWNER_OR_PRIVILEGES_INVALID');
    const create = source.createQueryRunner.bind(
        source,
      ) as DataSource['createQueryRunner'],
      release = runner.release.bind(runner) as QueryRunner['release'];
    source.createQueryRunner = () => runner;
    runner.release = async () => {};
    try {
      const diff = await source.driver.createSchemaBuilder().log();
      if (diff.upQueries.length || diff.downQueries.length)
        throw new Error('SCHEMA_METADATA_MISMATCH');
    } finally {
      source.createQueryRunner = create;
      runner.release = release;
    }
    const [pending] = (await runner.query(
      'SELECT (SELECT count(*)::int FROM pg_prepared_xacts WHERE database=current_database()) AS prepared',
    )) as { prepared: number }[];
    if (pending?.prepared !== 0)
      throw new Error('PREPARED_TRANSACTION_PRESENT');
    if (source.entityMetadatas.length !== 12)
      throw new Error('ENTITY_REGISTRY_MISMATCH');
  } finally {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
    }
  }
}
export async function closeAttendanceDatabase(
  source: DataSource | undefined,
): Promise<void> {
  if (!source) return;
  try {
    if (source.isInitialized) await source.destroy();
    else {
      const driver = source.driver as typeof source.driver & {
        master?: unknown;
        slaves?: unknown[];
      };
      if (driver.master || driver.slaves?.length) await driver.disconnect();
    }
  } finally {
    const options = source.options as { password?: string };
    options.password = undefined;
    (source.driver.options as { password?: string }).password = undefined;
  }
}

export function safeAttendanceError(error: unknown): {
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
      : 'FINAL_REGRESSION_CHECK_FAILED';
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

export function validateAttendanceIdentity(
  identity: ServerIdentity,
  target: HttpDatabaseTarget,
): void {
  validateAttendanceTarget(target);
  if (
    !identity ||
    identity.database !== target.database ||
    identity.username !== target.username ||
    identity.owner !== target.username ||
    !['::1', '127.0.0.1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1'].includes(
      identity.address,
    ) ||
    identity.port !== 5432 ||
    identity.version !== '180003' ||
    !/windows/i.test(identity.build) ||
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
    throw new Error('FINAL_REGRESSION_IDENTITY_REJECTED');
}
