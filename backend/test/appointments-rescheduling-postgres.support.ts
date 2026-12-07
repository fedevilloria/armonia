import { CreateUsuariosRoles1790624349036 } from '../src/migrations/1790624349036-CreateUsuariosRoles';
import { InsertRolesIniciales1790625149305 } from '../src/migrations/1790625149305-InsertRolesIniciales';
import { Tablas1790649926548 } from '../src/migrations/1790649926548-Tablas';
import { CreateProfesionalesEspecialidades1790702655133 } from '../src/migrations/1790702655133-CreateProfesionalesEspecialidades';
import { AddFechaBajaEspecialidad1790703530944 } from '../src/migrations/1790703530944-AddFechaBajaEspecialidad';
import { SeedTiposDocumento1790705382288 } from '../src/migrations/1790705382288-SeedTiposDocumento';
import { CreateAvailabilities1790707430491 } from '../src/migrations/1790707430491-CreateAvailabilities';
import { TablaHistoriaClinica1790724219467 } from '../src/migrations/1790724219467-TablaHistoriaClinica';
import { CreateAppointments1792108800000 } from '../src/migrations/1792108800000-CreateAppointments';
import { ProtectAppointmentBookings1792195200000 } from '../src/migrations/1792195200000-ProtectAppointmentBookings';
import { AddForeignKeyAvailabilityProfesional1792518488637 } from '../src/migrations/1792518488637-AddForeignKeyAvailabilityProfesional';
import { TablaEvolucionClinica1793122399746 } from '../src/migrations/1793122399746-TablaEvolucionClinica';
import { ArregloHistoriaClinica1793123690726 } from '../src/migrations/1793123690726-ArregloHistoriaClinica';
import { CreatePatients1793800000000 } from '../src/migrations/1793800000000-CreatePatients';
import { CreateTherapeuticProcesses1793800000001 } from '../src/migrations/1793800000001-CreateTherapeuticProcesses';
import { CorregirIdHistoriaClinica1793820065380 } from '../src/migrations/1793820065380-CorregirIdHistoriaClinica';
import { AddUniquePatientDocument1794400000000 } from '../src/migrations/1794400000000-AddUniquePatientDocument';
import { AgregarParejaPaciente1794936798010 } from '../src/migrations/1794936798010-AgregarParejaPaciente';
import { LinkAppointmentsTherapeuticProcess1795046400000 } from '../src/migrations/1795046400000-LinkAppointmentsTherapeuticProcess';
import { AddAppointmentRescheduling1795132800000 } from '../src/migrations/1795132800000-AddAppointmentRescheduling';
import {
  constants,
  closeSync,
  fsyncSync,
  openSync,
  writeSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DataSource,
  DataSourceOptions,
  MigrationInterface,
  QueryRunner,
} from 'typeorm';
import { databaseEntities } from '../src/database/entities';
import { safeCancellationError } from './appointments-cancellation-postgres.support';
const migrationRegistry: Record<string, new () => MigrationInterface> = {
  CreateUsuariosRoles1790624349036,
  InsertRolesIniciales1790625149305,
  Tablas1790649926548,
  CreateProfesionalesEspecialidades1790702655133,
  AddFechaBajaEspecialidad1790703530944,
  SeedTiposDocumento1790705382288,
  CreateAvailabilities1790707430491,
  TablaHistoriaClinica1790724219467,
  CreateAppointments1792108800000,
  ProtectAppointmentBookings1792195200000,
  AddForeignKeyAvailabilityProfesional1792518488637,
  TablaEvolucionClinica1793122399746,
  ArregloHistoriaClinica1793123690726,
  CreatePatients1793800000000,
  CreateTherapeuticProcesses1793800000001,
  CorregirIdHistoriaClinica1793820065380,
  AddUniquePatientDocument1794400000000,
  AgregarParejaPaciente1794936798010,
  LinkAppointmentsTherapeuticProcess1795046400000,
  AddAppointmentRescheduling1795132800000,
};
export type ReschedulingMode = 'Fresh' | 'Upgrade' | 'HttpSchema' | 'Http';
const targets = {
  Fresh: {
    database: 'armonia_booking_rescheduling_migrations_test',
    username: 'armonia_booking_rescheduling_migrations_test_runner',
  },
  Upgrade: {
    database: 'armonia_booking_rescheduling_upgrade_test',
    username: 'armonia_booking_rescheduling_upgrade_test_runner',
  },
  HttpSchema: {
    database: 'armonia_booking_rescheduling_http_test',
    username: 'armonia_booking_rescheduling_http_test_runner',
  },
  Http: {
    database: 'armonia_booking_rescheduling_http_test',
    username: 'armonia_booking_rescheduling_http_test_runner',
  },
} as const;
export function need(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}
export function target(mode: ReschedulingMode) {
  need(Object.hasOwn(targets, mode), 'UNKNOWN_MODE');
  return { host: 'localhost', port: 5432, schema: 'public', ...targets[mode] };
}
export function requested(
  mode: ReschedulingMode,
  env: NodeJS.ProcessEnv = process.env,
) {
  return (
    env.ARMONIA_RESCHEDULING_MODE === mode &&
    env.ARMONIA_RESCHEDULING_AUTHORIZATION ===
      `RUN_AUTHORIZED_RESCHEDULING_${mode.toUpperCase()}_ONCE`
  );
}
export function safeFailure(error: unknown) {
  const result = safeCancellationError(error);
  return {
    ...result,
    code:
      result.code === 'CANCELLATION_CHECK_FAILED'
        ? 'RESCHEDULING_CHECK_FAILED'
        : result.code,
  };
}
export function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}
export function verifyCode() {
  const root = resolve(__dirname, '..', '..').replaceAll('\\', '/');
  const pins = JSON.parse(
    readFileSync(
      join(__dirname, 'appointments-rescheduling-code.json'),
      'utf8',
    ),
  ) as { head: string; branch: string; files: Record<string, string> };
  need(
    pins.head === '988ca77abbe4a65d7c2d24485381dda64ead6c91' &&
      pins.branch === 'integracion-clinica-back2-back3',
    'UNAUTHORIZED_CODE_BASELINE',
  );
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'safe.directory=' + root, '-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  need(
    git('branch', '--show-current') === pins.branch &&
      git('rev-parse', 'HEAD') === pins.head,
    'GIT_REVISION_CHANGED',
  );
  for (const [file, digest] of Object.entries(pins.files))
    need(
      /^(backend\/src\/.*\.ts|backend\/test\/[^/]*\.(ts|json)|backend\/test\/(jest-appointments-rescheduling.json|run-rescheduling-postgres.ps1|RESCHEDULING_POSTGRES.md)|backend\/(package(?:-lock)?|tsconfig(?:.build)?)\.json)$/.test(
        file,
      ) && hash(readFileSync(join(root, file))) === digest,
      'CODE_FINGERPRINT_CHANGED',
    );
}
export function migrations(count: 19 | 20 = 20) {
  const root = join(__dirname, '../src/migrations');
  const files = readdirSync(root)
    .filter((f) => /^\d{13}-.+\.ts$/.test(f))
    .sort();
  need(files.length === 20, 'EXACT_20_MIGRATIONS_REQUIRED');
  const rows = files.map((file) => {
    const name = readFileSync(join(root, file), 'utf8').match(
      /export\s+class\s+(\w+)/,
    )?.[1];
    need(
      name && name.endsWith(file.slice(0, 13)),
      'MIGRATION_NAME_TIMESTAMP_MISMATCH',
    );
    need(
      typeof migrationRegistry[name] === 'function',
      'UNREGISTERED_MIGRATION',
    );
    return {
      name,
      timestamp: file.slice(0, 13),
      migration: migrationRegistry[name],
    };
  });
  need(
    rows[18].name === 'LinkAppointmentsTherapeuticProcess1795046400000' &&
      rows[19].name === 'AddAppointmentRescheduling1795132800000',
    'MIGRATION_ORDER_MISMATCH',
  );
  return rows.slice(0, count);
}
const quiet = {
  log() {},
  logQuery() {},
  logQueryError() {},
  logQuerySlow() {},
  logSchemaBuild() {},
  logMigration() {},
};
export function options(
  mode: ReschedulingMode,
  password: string,
  count: 19 | 20 = 20,
  readonly = false,
): DataSourceOptions {
  need(password?.length && !/[\r\n\0]/.test(password), 'PASSWORD_REQUIRED');
  return {
    type: 'postgres',
    ...target(mode),
    password,
    entities: databaseEntities,
    migrations: migrations(count).map((m) => m.migration),
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    logger: quiet,
    extra: {
      max: mode === 'Http' && !readonly ? 2 : 1,
      connectionTimeoutMillis: 5000,
      query_timeout: 20000,
      options:
        '-c search_path=public -c TimeZone=UTC -c default_transaction_read_only=' +
        (readonly ? 'on' : 'off') +
        ' -c statement_timeout=15000 -c lock_timeout=8000 -c idle_in_transaction_session_timeout=30000',
    },
  };
}
export interface Identity {
  database: string;
  username: string;
  owner: string;
  address: string;
  port: number;
  version: string;
  build: string;
  schema: string;
  path: string;
  schemas: string[] | string;
  readonly: string;
  login: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  replication: boolean;
  bypassrls: boolean;
  memberships: number;
  canCreate: boolean;
  pid: number;
}
export const identitySql = `SELECT current_database() AS database,current_user AS username,pg_get_userbyid(d.datdba) AS owner,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS version,version() AS build,current_schema() AS schema,current_setting('search_path') AS path,current_schemas(false)::text[] AS schemas,current_setting('transaction_read_only') AS readonly,p.rolcanlogin AS login,p.rolsuper AS superuser,p.rolcreatedb AS createdb,p.rolcreaterole AS createrole,p.rolreplication AS replication,p.rolbypassrls AS bypassrls,(SELECT count(*)::int FROM pg_auth_members WHERE member=p.oid) AS memberships,has_schema_privilege(current_user,'public','CREATE') AS "canCreate",pg_backend_pid() AS pid FROM pg_database d JOIN pg_roles p ON p.rolname=current_user WHERE d.datname=current_database()`;
export function validateIdentity(
  row: Identity,
  mode: ReschedulingMode,
  readonly: boolean,
) {
  const t = target(mode);
  need(
    row &&
      row.database === t.database &&
      row.username === t.username &&
      row.owner === t.username,
    'DATABASE_ROLE_OWNER_MISMATCH',
  );
  need(
    ['::1', '127.0.0.1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1'].includes(
      row.address,
    ) &&
      row.port === 5432 &&
      row.version === '180003' &&
      /windows/i.test(row.build),
    'SERVER_MISMATCH',
  );
  need(
    row.schema === 'public' &&
      row.path === 'public' &&
      ['["public"]', '"{public}"'].includes(JSON.stringify(row.schemas)) &&
      row.readonly === (readonly ? 'on' : 'off'),
    'SCHEMA_OR_READONLY_MISMATCH',
  );
  need(
    row.login &&
      !row.superuser &&
      !row.createdb &&
      !row.createrole &&
      !row.replication &&
      !row.bypassrls &&
      row.memberships === 0 &&
      row.canCreate &&
      Number.isSafeInteger(row.pid),
    'ROLE_PRIVILEGES_MISMATCH',
  );
}
export async function session(
  r: QueryRunner,
  mode: ReschedulingMode,
  readonly: boolean,
) {
  const [row] = (await r.query(identitySql)) as Identity[];
  validateIdentity(row, mode, readonly);
  return row.pid;
}
export async function read<T>(
  source: DataSource,
  mode: ReschedulingMode,
  work: (r: QueryRunner) => Promise<T>,
) {
  const r = source.createQueryRunner();
  try {
    await r.connect();
    await r.startTransaction('REPEATABLE READ');
    await r.query('SET TRANSACTION READ ONLY');
    await session(r, mode, true);
    return await work(r);
  } finally {
    try {
      if (r.isTransactionActive) await r.rollbackTransaction();
    } finally {
      await r.release();
    }
  }
}
export const businessTables = [
  'usuarios',
  'especialidades',
  'profesionales',
  'patients',
  'procesos_terapeuticos',
  'availabilities',
  'appointments',
  'historias_clinicas',
  'evoluciones_clinicas',
] as const;
export async function preflight(
  source: DataSource,
  mode: ReschedulingMode,
  initial: 0 | 19 | 20,
) {
  verifyCode();
  await read(source, mode, async (r) => {
    const [s] = (await r.query(
      `SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others,(SELECT extversion FROM pg_extension WHERE extname='btree_gist') AS version,(SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='btree_gist') AS schema,(SELECT count(*)::int FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')) AS extra_schemas,to_regclass('public.migrations') IS NOT NULL AS history`,
    )) as {
      others: number;
      version: string;
      schema: string;
      extra_schemas: number;
      history: boolean;
    }[];
    need(
      s.others === 0 && s.extra_schemas === 0,
      'UNEXPECTED_CONNECTION_OR_SCHEMA',
    );
    need(
      s.version === '1.8' && s.schema === 'public',
      'BTREE_GIST_1_8_REQUIRED',
    );
    if (initial === 0) {
      const [count] = (await r.query(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S','v','m','f')`,
      )) as { n: number }[];
      need(!s.history && count.n === 0, 'EMPTY_DESTINATION_REQUIRED');
      const [objects] = (await r.query(
        `SELECT (SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype IN ('c','d','e') AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass AND d.objid=t.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e')) AS types,(SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e')) AS functions,(SELECT count(*)::int FROM pg_extension WHERE extname NOT IN ('plpgsql','btree_gist')) AS extensions`,
      )) as { types: number; functions: number; extensions: number }[];
      need(
        objects.types === 0 &&
          objects.functions === 0 &&
          objects.extensions === 0,
        'UNEXPECTED_APPLICATION_OBJECTS',
      );
    } else {
      await exactHistory(r, initial);
      for (const table of businessTables) {
        const [count] = (await r.query(
          `SELECT count(*)::int AS n FROM public."${table}"`,
        )) as { n: number }[];
        need(count.n === 0, 'BUSINESS_DATA_ALREADY_PRESENT_NO_RETRY');
      }
    }
  });
  if (initial === 20) await postflight(source, mode);
}
export async function exactHistory(r: QueryRunner, count: 19 | 20) {
  const history = (await r.query(
    'SELECT id,name,timestamp::text FROM public.migrations ORDER BY timestamp',
  )) as { id: number; name: string; timestamp: string }[];
  need(
    JSON.stringify(
      history.map(({ name, timestamp }) => ({ name, timestamp })),
    ) ===
      JSON.stringify(
        migrations(count).map(({ name, timestamp }) => ({ name, timestamp })),
      ),
    'MIGRATION_HISTORY_MISMATCH',
  );
  return history;
}
export async function postflight(source: DataSource, mode: ReschedulingMode) {
  await read(source, mode, async (r) => {
    await exactHistory(r, 20);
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
    const actualTables = (await r.query(
      `SELECT tablename,tableowner FROM pg_tables WHERE schemaname='public' ORDER BY tablename`,
    )) as { tablename: string; tableowner: string }[];
    need(
      JSON.stringify(actualTables.map((t) => t.tablename)) ===
        JSON.stringify(expectedTables) &&
        actualTables.every((t) => t.tableowner === target(mode).username),
      'TABLE_SET_OR_OWNER_MISMATCH',
    );
    const rows = (await r.query(
      `SELECT conname,contype,convalidated,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname IN ('FK_appointments_rescheduled_from','UQ_appointments_rescheduled_from','CK_appointments_rescheduled_from_not_self','EX_appointments_professional_time','FK_appointments_therapeutic_process_identity','CK_appointments_time_order')`,
    )) as { conname: string; convalidated: boolean }[];
    need(
      rows.length === 6 && rows.every((row) => row.convalidated),
      'REQUIRED_CONSTRAINT_MISSING',
    );
    const bad = (await r.query(
      `SELECT indexrelid FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND (NOT indisvalid OR NOT indisready)`,
    )) as unknown[];
    need(bad.length === 0, 'INVALID_INDEX');
  });
  need(source.entityMetadatas.length === 12, 'ENTITY_REGISTRY_MISMATCH');
  const diff = await source.driver.createSchemaBuilder().log();
  need(
    !diff.upQueries.length && !diff.downQueries.length,
    'ORM_SCHEMA_MISMATCH',
  );
}
export async function close(source: DataSource | undefined) {
  if (!source) return;
  try {
    if (source.isInitialized) await source.destroy();
  } finally {
    (source.options as { password?: string }).password = undefined;
    const driver = source.driver as { options?: { password?: string } };
    if (driver?.options) driver.options.password = undefined;
  }
}
export type Recorder = (
  event: string,
  detail?: Record<string, unknown>,
) => void;
export function evidence(mode: ReschedulingMode) {
  const id = process.env.ARMONIA_RESCHEDULING_RUN_ID;
  need(id && /^[a-f0-9-]{36}$/.test(id), 'EXPLICIT_RUN_ID_REQUIRED');
  const base = join(tmpdir(), 'ArmoniaReschedulingEvidence');
  mkdirSync(base, { recursive: true });
  const t = target(mode);
  writeFileSync(
    join(base, t.database + '-' + mode + '.lock.json'),
    JSON.stringify({ id, mode, target: t }),
    { flag: 'wx', mode: 0o600 },
  );
  const root = join(base, id);
  mkdirSync(root, { recursive: false });
  const file = join(root, 'execution.jsonl');
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  let scenario = 'SETUP',
    broken = false;
  const record: Recorder = (event, detail = {}) => {
    validateEvidence(event, detail);
    const fd = openSync(file, constants.O_APPEND | constants.O_WRONLY);
    try {
      writeSync(
        fd,
        JSON.stringify({ ...detail, id, mode, target: t, scenario, event }) +
          '\n',
      );
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const safe: Recorder = (event, detail) => {
    try {
      record(event, detail);
    } catch {
      broken = true;
    }
  };
  record('RUN_STARTED');
  return {
    record,
    safe,
    file,
    artifact: (
      kind: 'baseline19' | 'baseline20' | 'audit20',
      value: unknown,
    ) => {
      need(
        ['baseline19', 'baseline20', 'audit20'].includes(kind),
        'UNKNOWN_ARTIFACT',
      );
      validateEvidence('ARTIFACT_SNAPSHOT', { snapshot: value });
      const path = join(root, kind + '.json');
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(
          fd,
          JSON.stringify({
            id,
            mode,
            target: t,
            kind,
            codeSha256: hash(
              readFileSync(
                join(__dirname, 'appointments-rescheduling-code.json'),
              ),
            ),
            snapshot: value,
          }),
        );
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      record('ARTIFACT_VERIFIED', {
        artifact: kind + '.json',
        sha256: hash(readFileSync(path)),
      });
    },
    scenario: (name: string) => {
      scenario = name;
    },
    isBroken: () => broken,
  };
}

export function validateEvidence(
  event: string,
  detail: Record<string, unknown>,
) {
  need(/^[A-Z][A-Z0-9_]+$/.test(event), 'INVALID_EVENT');
  need(
    !Object.keys(detail).some((k) =>
      ['id', 'mode', 'target', 'scenario', 'event'].includes(k),
    ),
    'RESERVED_EVIDENCE_FIELD',
  );
  const inspect = (value: unknown) => {
    if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) {
        need(
          !/^(password|contrasena|jwt|token|sql|query|parameters|stack|driverError|message)$/i.test(
            key,
          ),
          'SECRET_OR_RAW_ERROR_NOT_ALLOWED',
        );
        inspect(item);
      }
  };
  inspect(detail);
}

/** Pre-20 schema: current metadata minus the sole additive rescheduling relation. */
export async function schema19(source: DataSource) {
  await read(source, 'Upgrade', async (r) => {
    await exactHistory(r, 19);
    const cols = (await r.query(
      "SELECT table_name,column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name<>'migrations'",
    )) as {
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }[];
    const expected = source.entityMetadatas.flatMap((m) =>
      m.columns
        .filter((c) => c.databaseName !== 'rescheduled_from_id')
        .map((c) => ({
          table: m.tableName,
          column: c.databaseName,
          type: source.driver.normalizeType(c),
          nullable: c.isNullable,
        })),
    );
    need(cols.length === expected.length, 'SCHEMA19_COLUMN_SET_MISMATCH');
    const norm = (v: string) =>
      ({
        int4: 'integer',
        int: 'integer',
        varchar: 'character varying',
        timestamp: 'timestamp without time zone',
        timestamptz: 'timestamp with time zone',
        bool: 'boolean',
        time: 'time without time zone',
        enum: 'USER-DEFINED',
      })[v] ?? v;
    for (const e of expected) {
      const col = cols.find(
        (c) => c.table_name === e.table && c.column_name === e.column,
      );
      need(
        col &&
          norm(col.data_type) === norm(e.type) &&
          col.is_nullable === (e.nullable ? 'YES' : 'NO'),
        'SCHEMA19_COLUMN_MISMATCH',
      );
    }
    const constraints = (await r.query(
      "SELECT conname,convalidated FROM pg_constraint WHERE conname IN ('EX_appointments_professional_time','CK_appointments_time_order','FK_appointments_therapeutic_process_identity','UQ_therapeutic_process_booking_identity')",
    )) as { convalidated: boolean }[];
    need(
      constraints.length === 4 && constraints.every((c) => c.convalidated),
      'SCHEMA19_CONSTRAINT_MISMATCH',
    );
    const [invalid] = (await r.query(
      "SELECT count(*)::int AS n FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND (NOT i.indisvalid OR NOT i.indisready)",
    )) as { n: number }[];
    need(invalid.n === 0, 'SCHEMA19_INVALID_INDEX');
  });
}
