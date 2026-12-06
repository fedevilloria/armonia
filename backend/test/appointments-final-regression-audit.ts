import type { QueryRunner } from 'typeorm';
import { digest } from './appointments-final-regression-authorization';
import type { Fixtures } from './appointments-final-regression-fixtures';
export const TABLES = [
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
] as const;
export interface Snapshot {
  tables: Record<string, { count: number; sha256: string }>;
  schema: string;
  sequences: Record<string, { last: string; called: boolean }>;
}
export async function snapshot(q: QueryRunner): Promise<Snapshot> {
  const tables: Snapshot['tables'] = {};
  for (const table of TABLES) {
    const rows = (await q.query(
      'SELECT to_jsonb(t) AS row FROM public."' +
        table +
        '" t ORDER BY to_jsonb(t)::text',
    )) as { row: unknown }[];
    tables[table] = {
      count: rows.length,
      sha256: digest(JSON.stringify(rows)),
    };
  }
  const catalog: unknown = await q.query(`SELECT jsonb_build_object(
 'columns',(SELECT jsonb_agg(x ORDER BY x.table_name,x.ordinal_position) FROM information_schema.columns x WHERE x.table_schema='public'),
 'constraints',(SELECT jsonb_agg(jsonb_build_object('table',c.relname,'name',k.conname,'validated',k.convalidated,'definition',pg_get_constraintdef(k.oid)) ORDER BY c.relname,k.conname) FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'),
 'indexes',(SELECT jsonb_agg(jsonb_build_object('name',c.relname,'valid',i.indisvalid,'ready',i.indisready,'definition',pg_get_indexdef(i.indexrelid)) ORDER BY c.relname) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'),
 'enums',(SELECT jsonb_agg(jsonb_build_object('name',t.typname,'label',e.enumlabel,'order',e.enumsortorder) ORDER BY t.typname,e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public'),
 'extension',(SELECT jsonb_agg(jsonb_build_object('name',e.extname,'version',e.extversion,'schema',n.nspname,'members',(SELECT jsonb_agg(pg_describe_object(d.classid,d.objid,d.objsubid) ORDER BY pg_describe_object(d.classid,d.objid,d.objsubid)) FROM pg_depend d WHERE d.refclassid='pg_extension'::regclass AND d.refobjid=e.oid AND d.deptype='e')) ORDER BY e.extname) FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace)
 ) AS value`);
  const names = (await q.query(
    `SELECT c.relname,s.seqcache::text AS cache FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname`,
  )) as { relname: string; cache: string }[];
  if (names.length !== 13 || names.some((n) => n.cache !== '1'))
    throw new Error('SEQUENCE_REGISTRY_OR_CACHE_UNEXPECTED');
  const sequences: Snapshot['sequences'] = {};
  for (const n of names) {
    if (!/^[A-Za-z_0-9]+$/.test(n.relname))
      throw new Error('SEQUENCE_NAME_UNEXPECTED');
    const [r] = (await q.query(
      'SELECT last_value::text AS last,is_called AS called FROM public."' +
        n.relname +
        '"',
    )) as { last: string; called: boolean }[];
    sequences[n.relname] = r;
  }
  return { tables, schema: digest(JSON.stringify(catalog)), sequences };
}
export async function appointments(
  q: QueryRunner,
): Promise<Record<string, unknown>[]> {
  return (
    (await q.query(
      'SELECT to_jsonb(a) AS row FROM public.appointments a ORDER BY id',
    )) as { row: Record<string, unknown> }[]
  ).map((r) => r.row);
}
export function verifyPreservation(
  before: Snapshot,
  after: Snapshot,
  insertedId: number,
) {
  if (before.schema !== after.schema) throw new Error('SCHEMA_CHANGED');
  for (const table of TABLES)
    if (
      table !== 'appointments' &&
      JSON.stringify(before.tables[table]) !==
        JSON.stringify(after.tables[table])
    )
      throw new Error('OTHER_TABLE_CHANGED');
  for (const [name, value] of Object.entries(before.sequences)) {
    if (name === 'appointments_id_seq') {
      const current = after.sequences[name];
      if (!current?.called || current.last !== String(insertedId))
        throw new Error('APPOINTMENT_SEQUENCE_MISMATCH');
    } else if (JSON.stringify(value) !== JSON.stringify(after.sequences[name]))
      throw new Error('OTHER_SEQUENCE_CHANGED');
  }
}
export function verifySuccessfulRow(
  row: Record<string, unknown>,
  ids: Fixtures,
) {
  if (
    row.professional_id !== ids.professional ||
    row.patient_id !== ids.patient ||
    row.therapeutic_process_id !== ids.process ||
    row.created_by_user_id !== ids.user ||
    row.rescheduled_from_id !== null ||
    row.date !== '2030-01-07' ||
    row.start_time !== '09:30:00' ||
    row.end_time !== '10:00:00' ||
    row.status !== 'RESERVED'
  )
    throw new Error('CLINICAL_OR_SCHEDULE_MISMATCH');
  for (const field of ['created_at', 'updated_at'])
    if (
      typeof row[field] !== 'string' ||
      !Number.isFinite(Date.parse(row[field]))
    )
      throw new Error('AUDIT_TIMESTAMP_INVALID');
}
export async function verifySessions(q: QueryRunner, pids: number[]) {
  const rows = (await q.query(
    'SELECT pid FROM pg_stat_activity WHERE datname=current_database() ORDER BY pid',
  )) as { pid: number }[];
  if (
    pids.length !== 2 ||
    new Set(pids).size !== 2 ||
    rows.length !== 2 ||
    rows.some((r) => !pids.includes(r.pid))
  )
    throw new Error('UNEXPECTED_CONNECTIONS');
  const [r] = (await q.query(
    'SELECT count(*)::int AS n FROM pg_prepared_xacts WHERE database=current_database()',
  )) as { n: number }[];
  if (r.n !== 0) throw new Error('PREPARED_TRANSACTION_PRESENT');
}
