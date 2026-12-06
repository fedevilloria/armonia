import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
export const ATTENDANCE_V2_CASES = [
  'MATRIX_R_A',
  'MATRIX_C_N',
  'MATRIX_R_N_CLOSED',
  'MATRIX_C_A_NULL',
  'BEFORE_END',
  'EXACT_END',
  'AFTER_END',
  'IDEMPOTENT_A',
  'IDEMPOTENT_N',
  'CONTRADICT_A',
  'CONTRADICT_N',
  'CANCELLED',
  'RESCHEDULED',
  'OWNERSHIP',
  'LINK_PRESERVATION',
  'HISTORICAL',
  'POST_UPDATE_ROLLBACK',
  'DOUBLE_SAME',
  'DOUBLE_OPPOSITE',
  'VS_CANCEL',
  'VS_RESCHEDULE',
  'BLOCKING_STATUSES',
] as const;
export const digest = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export interface AttendancePins {
  branch: string;
  head: string;
  files: Record<string, string>;
}
export function verifyAttendancePins(
  pins: AttendancePins,
  read: (file: string) => Buffer,
  revision: { branch: string; head: string },
) {
  if (
    pins.branch !== 'integracion-clinica-back2-back3' ||
    pins.head !== '988ca77abbe4a65d7c2d24485381dda64ead6c91' ||
    revision.branch !== pins.branch ||
    revision.head !== pins.head
  )
    throw new Error('ATTENDANCE_V2_GIT_CHANGED');
  if (Object.keys(pins.files).length === 0)
    throw new Error('EMPTY_AUTHORIZATION');
  for (const [file, sha] of Object.entries(pins.files))
    if (
      !/^backend\/(src\/[^\r\n]+\.ts|test\/(appointments-attendance-v2[^/]*\.(ts|json)|jest-appointments-attendance-v2.json|run-attendance-v2-postgres.ps1|attendance-v2-directory-security.ps1|ATTENDANCE_V2_POSTGRES.md)|package(?:-lock)?\.json|tsconfig(?:.build)?\.json)$/.test(
        file,
      ) ||
      file.includes('..') ||
      digest(read(file)) !== sha
    )
      throw new Error('ATTENDANCE_V2_CODE_CHANGED');
}
export function verifyAttendanceCode() {
  const root = resolve(__dirname, '../..').replaceAll('\\', '/');
  const pins = JSON.parse(
    readFileSync(
      join(__dirname, 'appointments-attendance-v2-code.json'),
      'utf8',
    ),
  ) as AttendancePins;
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'safe.directory=' + root, '-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  verifyAttendancePins(pins, (f) => readFileSync(join(root, f)), {
    branch: git('branch', '--show-current'),
    head: git('rev-parse', 'HEAD'),
  });
  return digest(
    readFileSync(join(__dirname, 'appointments-attendance-v2-code.json')),
  );
}
export function attendanceMigrations() {
  const root = join(__dirname, '../src/migrations');
  const files = readdirSync(root)
    .filter((f) => /^\d{13}-.+\.ts$/.test(f))
    .sort();
  if (files.length !== 20) throw new Error('EXACT_20_MIGRATIONS_REQUIRED');
  const rows = files.map((f) => ({
    name:
      readFileSync(join(root, f), 'utf8').match(
        /export\s+class\s+(\w+)/,
      )?.[1] ?? '',
    timestamp: f.slice(0, 13),
  }));
  if (
    rows.some((r) => !r.name.endsWith(r.timestamp)) ||
    rows[18].name !== 'LinkAppointmentsTherapeuticProcess1795046400000' ||
    rows[19].name !== 'AddAppointmentRescheduling1795132800000'
  )
    throw new Error('MIGRATION_REGISTRY_CHANGED');
  return rows;
}
