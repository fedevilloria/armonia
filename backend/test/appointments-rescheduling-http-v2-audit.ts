import { DataSource, QueryRunner } from 'typeorm';
import {
  businessTables,
  hash,
  need,
} from './appointments-rescheduling-http-v2-postgres.support';
const tables = [
  ...businessTables,
  'roles',
  'tipos_documento',
  'estados_proceso_terapeutico',
] as const;
type Row = Record<string, unknown>;
export interface Snapshot {
  data: Record<string, string>;
  counts: Record<string, number>;
  columns: Row[];
  constraints: Row[];
  indexes: Row[];
  enums: Row[];
  extensions: Row[];
  sequences: Record<string, { last: string; called: boolean }>;
  history: Row[];
  migrationSequence: string;
}
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export async function snapshot(
  r: QueryRunner,
  ignoreNewColumn = false,
): Promise<Snapshot> {
  const data: Record<string, string> = {},
    counts: Record<string, number> = {};
  for (const table of tables) {
    const rows = (await r.query(
      `SELECT ${ignoreNewColumn && table === 'appointments' ? "to_jsonb(t)-'rescheduled_from_id'" : 'to_jsonb(t)'} AS value FROM public.${quote(table)} t`,
    )) as { value: Row }[];
    data[table] = hash(
      JSON.stringify(rows.map((row) => JSON.stringify(row.value)).sort()),
    );
    counts[table] = rows.length;
  }
  const columns = (await r.query(
    `SELECT c.relname AS table_name,a.attname AS column_name,a.attnum,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,a.attidentity,a.attgenerated,a.attcollation::text,pg_get_expr(d.adbin,d.adrelid) AS default_expr FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
  )) as Row[];
  const constraints = (await r.query(
    `SELECT c.relname AS table_name,k.conname,k.contype,k.convalidated,k.condeferrable,k.condeferred,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,k.conname`,
  )) as Row[];
  const indexes = (await r.query(
    `SELECT t.relname AS table_name,c.relname AS name,i.indisunique,i.indisvalid,i.indisready,pg_get_indexdef(i.indexrelid) AS definition,pg_get_expr(i.indpred,i.indrelid) AS predicate FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' ORDER BY t.relname,c.relname`,
  )) as Row[];
  const enums = (await r.query(
    `SELECT t.typname,e.enumlabel,e.enumsortorder FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' ORDER BY t.typname,e.enumsortorder`,
  )) as Row[];
  const extensions = (await r.query(
    `SELECT e.extname,e.extversion,n.nspname,coalesce((SELECT jsonb_agg(pg_describe_object(d.classid,d.objid,d.objsubid) ORDER BY pg_describe_object(d.classid,d.objid,d.objsubid)) FROM pg_depend d WHERE d.refclassid='pg_extension'::regclass AND d.refobjid=e.oid AND d.deptype='e'),'[]'::jsonb) AS members FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY e.extname`,
  )) as Row[];
  const sequences: Snapshot['sequences'] = {};
  const names = (await r.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname`,
  )) as { relname: string }[];
  for (const { relname } of names) {
    const [row] = (await r.query(
      `SELECT last_value::text AS last,is_called AS called FROM public.${quote(relname)}`,
    )) as { last: string; called: boolean }[];
    sequences[relname] = row;
  }
  const [serial] = (await r.query(
    "SELECT pg_get_serial_sequence('public.migrations','id') AS name",
  )) as { name: string }[];
  need(serial.name?.startsWith('public.'), 'MIGRATION_SEQUENCE_NOT_IDENTIFIED');
  return {
    data,
    counts,
    columns,
    constraints,
    indexes,
    enums,
    extensions,
    sequences,
    history: (await r.query(
      'SELECT id,name,timestamp::text FROM public.migrations ORDER BY timestamp',
    )) as Row[],
    migrationSequence: serial.name.slice(7).replaceAll('"', ''),
  };
}
const newConstraints = [
  'UQ_appointments_rescheduled_from',
  'FK_appointments_rescheduled_from',
  'CK_appointments_rescheduled_from_not_self',
];
export function compareUpgrade(before: Snapshot, after: Snapshot) {
  const equal = (a: unknown, b: unknown, code: string) =>
    need(JSON.stringify(a) === JSON.stringify(b), code);
  equal(before.data, after.data, 'ORIGINAL_DATA_CHANGED');
  equal(before.counts, after.counts, 'ORIGINAL_COUNTS_CHANGED');
  equal(
    before.columns,
    after.columns.filter(
      (row) =>
        !(
          row.table_name === 'appointments' &&
          row.column_name === 'rescheduled_from_id'
        ),
    ),
    'ORIGINAL_COLUMNS_CHANGED',
  );
  const added = after.columns.filter(
    (row) =>
      row.table_name === 'appointments' &&
      row.column_name === 'rescheduled_from_id',
  );
  need(
    added.length === 1 &&
      added[0].type === 'integer' &&
      added[0].attnotnull === false &&
      added[0].default_expr === null,
    'NEW_COLUMN_MISMATCH',
  );
  equal(
    before.constraints,
    after.constraints.filter(
      (row) => !newConstraints.includes(String(row.conname)),
    ),
    'ORIGINAL_CONSTRAINTS_CHANGED',
  );
  need(
    after.constraints.length === before.constraints.length + 3,
    'UNEXPECTED_CONSTRAINT_DELTA',
  );
  equal(
    before.indexes,
    after.indexes.filter(
      (row) => row.name !== 'UQ_appointments_rescheduled_from',
    ),
    'ORIGINAL_INDEXES_CHANGED',
  );
  need(
    after.indexes.length === before.indexes.length + 1,
    'UNEXPECTED_INDEX_DELTA',
  );
  equal(before.enums, after.enums, 'ENUMS_CHANGED');
  equal(before.extensions, after.extensions, 'EXTENSION_MEMBERS_CHANGED');
  equal(before.history, after.history.slice(0, 19), 'ORIGINAL_HISTORY_CHANGED');
  need(after.history.length === 20, 'MIGRATION_20_MISSING');
  equal(
    Object.keys(before.sequences),
    Object.keys(after.sequences),
    'SEQUENCE_SET_CHANGED',
  );
  for (const [name, state] of Object.entries(before.sequences)) {
    const actual = after.sequences[name];
    if (name === before.migrationSequence)
      need(
        BigInt(actual.last) === BigInt(state.last) + 1n && actual.called,
        'MIGRATION_SEQUENCE_MISMATCH',
      );
    else equal(state, actual, 'ORIGINAL_SEQUENCE_CHANGED');
  }
}
export async function rows(source: DataSource) {
  return source
    .query<{ value: Row }[]>(
      'SELECT to_jsonb(t) AS value FROM public.appointments t ORDER BY id',
    )
    .then((result) => result.map((row) => row.value));
}
export function unchangedExceptCancellation(before: Row, after: Row) {
  const clean = (row: Row) =>
    Object.fromEntries(
      Object.entries(row)
        .filter(([k]) => !['status', 'updated_at'].includes(k))
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  return JSON.stringify(clean(before)) === JSON.stringify(clean(after));
}
