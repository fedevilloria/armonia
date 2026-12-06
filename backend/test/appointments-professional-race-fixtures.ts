import type { QueryRunner } from 'typeorm';

export interface RaceFixture {
  user: number;
  professional: number;
  patient: number;
  process: number;
}
export type RaceRows = Record<string, Record<string, unknown>[]>;
export interface RaceSequence {
  name: string;
  last_value: string;
  is_called: boolean;
}
export const RACE_COUNTS: Record<string, number> = {
  usuarios: 4,
  especialidades: 1,
  profesionales: 3,
  patients: 3,
  procesos_terapeuticos: 3,
  availabilities: 3,
  appointments: 0,
  historias_clinicas: 0,
  evoluciones_clinicas: 0,
};
export function raceRequire(ok: unknown, code: string): asserts ok {
  if (!ok) throw Object.assign(new Error(code), { safe: true });
}
function canonical(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(row)
        .sort()
        .map((k) => [k, row[k]]),
    ),
  );
}
export function sameRaceRows(a: RaceRows, b: RaceRows): boolean {
  return (
    JSON.stringify(Object.keys(a).sort()) ===
      JSON.stringify(Object.keys(b).sort()) &&
    Object.keys(a).every(
      (t) =>
        JSON.stringify(a[t].map(canonical).sort()) ===
        JSON.stringify(b[t].map(canonical).sort()),
    )
  );
}
function id(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  raceRequire(
    Number.isSafeInteger(value) && Number(value) > 0,
    'FIXTURE_ID_INVALID',
  );
  return value as number;
}
function sorted(rows: Record<string, unknown>[], key: string) {
  return [...rows].sort((a, b) => id(a, key) - id(b, key));
}
function exact(
  actual: Record<string, unknown>,
  expected: Record<string, unknown>,
) {
  raceRequire(
    canonical(actual) === canonical(expected),
    'FIXTURE_CONTENT_MISMATCH',
  );
}
export function validateExistingRaceRows(
  rows: RaceRows,
  role: number,
  document: number,
): RaceFixture[] {
  raceRequire(
    JSON.stringify(Object.keys(rows).sort()) ===
      JSON.stringify(Object.keys(RACE_COUNTS).sort()),
    'FIXTURE_TABLES_MISMATCH',
  );
  for (const [table, count] of Object.entries(RACE_COUNTS))
    raceRequire(rows[table].length === count, 'FIXTURE_COUNT_MISMATCH');
  const speciality = rows.especialidades[0],
    specialityId = id(speciality, 'idEspecialidad'),
    label = speciality.nombre;
  raceRequire(
    typeof label === 'string' && /^PROF_RACE_[a-f0-9]{32}$/.test(label),
    'FIXTURE_LABEL_INVALID',
  );
  exact(speciality, {
    idEspecialidad: specialityId,
    nombre: label,
    descripcion: 'Fixture ficticio de concurrencia',
    fechaBaja: null,
  });
  const users = sorted(rows.usuarios, 'idUsuario'),
    professionals = sorted(rows.profesionales, 'idProfesional'),
    patients = sorted(rows.patients, 'idPaciente'),
    processes = sorted(rows.procesos_terapeuticos, 'idProcesoTerapeutico'),
    availabilities = sorted(rows.availabilities, 'id');
  const created = users[0].fechaCreacion;
  raceRequire(
    typeof created === 'string' && Number.isFinite(Date.parse(created)),
    'FIXTURE_CREATION_DATE_INVALID',
  );
  users.forEach((u, i) =>
    exact(u, {
      idUsuario: id(u, 'idUsuario'),
      nombre: 'PROF_RACE',
      apellido: 'Ficticio',
      correoElectronico: label + i + '@example.invalid',
      contrasena: 'NOT_A_USABLE_LOGIN_PASSWORD',
      idRol: role,
      fechaCreacion: created,
    }),
  );
  return professionals.map((p, i) => {
    const user = id(users[i + 1], 'idUsuario'),
      professional = id(p, 'idProfesional'),
      patient = id(patients[i], 'idPaciente'),
      process = id(processes[i], 'idProcesoTerapeutico');
    exact(p, {
      idProfesional: professional,
      nroDNI: label + i,
      matricula: label + i,
      telefono: '000',
      descripcionProfesional: 'Fixture ficticio',
      idUsuario: user,
      idTipoDocumento: document,
      idEspecialidad: specialityId,
      fechaBaja: null,
    });
    exact(patients[i], {
      idPaciente: patient,
      nombre: 'PROF_RACE',
      apellido: 'Ficticio',
      telefono: '000',
      correoElectronico: label + 'p' + i + '@example.invalid',
      idTipoDocumento: document,
      numeroDocumento: label + i,
      fechaNacimiento: '1990-01-01',
      direccion: 'Fixture ficticio',
      pareja: false,
      nombreContactoEmergencia: null,
      telefonoContactoEmergencia: null,
    });
    exact(processes[i], {
      idProcesoTerapeutico: process,
      idPaciente: patient,
      idProfesional: professional,
      idEstadoProcesoTerapeutico: 1,
      fechaInicio: '2029-01-01',
      fechaFinalizacion: null,
      motivoFinalizacion: null,
      observaciones: null,
    });
    exact(availabilities[i], {
      id: id(availabilities[i], 'id'),
      professional_id: professional,
      day_of_week: 'MONDAY',
      start_time: '09:00:00',
      end_time: '10:00:00',
      duration: 30,
      valid_from: '2030-01-01',
      valid_until: '2030-01-31',
    });
    return { user, professional, patient, process };
  });
}
export async function readRaceRows(q: QueryRunner): Promise<RaceRows> {
  const result: RaceRows = {};
  for (const table of Object.keys(RACE_COUNTS))
    result[table] = (
      (await q.query(
        'SELECT to_jsonb(t) AS record FROM public."' + table + '" t',
      )) as { record: Record<string, unknown> }[]
    ).map((r) => r.record);
  return result;
}
export async function readRaceSequences(
  q: QueryRunner,
): Promise<RaceSequence[]> {
  const names = (await q.query(
    "SELECT sequencename AS name FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename",
  )) as { name: string }[];
  const result: RaceSequence[] = [];
  for (const { name } of names) {
    const [row] = (await q.query(
      'SELECT last_value::text,is_called FROM public."' +
        name.replaceAll('"', '""') +
        '"',
    )) as { last_value: string; is_called: boolean }[];
    result.push({ name, ...row });
  }
  return result;
}
export function expectedRaceResult(
  before: RaceRows,
  actual: RaceRows,
  fixture: RaceFixture,
  scenario: 'A' | 'B' | 'C',
): RaceRows {
  const wanted = structuredClone(before);
  if (scenario !== 'C') {
    const professional = wanted.profesionales.find(
      (p) => p.idProfesional === fixture.professional,
    );
    raceRequire(
      professional && professional.fechaBaja === null,
      'FIXTURE_PROFESSIONAL_DRIFT',
    );
    professional.fechaBaja = '2029-12-31T00:00:00';
  }
  if (scenario !== 'A') {
    const previous = new Set(before.appointments.map((a) => a.id));
    const inserted = actual.appointments.filter((a) => !previous.has(a.id));
    raceRequire(inserted.length === 1, 'BOOKING_ROW_COUNT_MISMATCH');
    const row = inserted[0];
    raceRequire(
      typeof row.created_at === 'string' &&
        Number.isFinite(Date.parse(row.created_at)) &&
        row.updated_at === row.created_at,
      'BOOKING_AUDIT_MISMATCH',
    );
    exact(row, {
      id: id(row, 'id'),
      professional_id: fixture.professional,
      patient_id: fixture.patient,
      therapeutic_process_id: fixture.process,
      created_by_user_id: fixture.user,
      status: 'RESERVED',
      date: '2030-01-07',
      start_time: '09:00:00',
      end_time: '09:30:00',
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
    wanted.appointments.push(row);
  }
  raceRequire(sameRaceRows(wanted, actual), 'FIXTURE_PRESERVATION_MISMATCH');
  return wanted;
}
export function expectedRaceSequences(
  before: RaceSequence[],
  actual: RaceSequence[],
  inserted: boolean,
): RaceSequence[] {
  const wanted = structuredClone(before),
    sequence = wanted.find((s) => s.name === 'appointments_id_seq');
  raceRequire(sequence, 'BOOKING_SEQUENCE_MISSING');
  if (inserted) {
    if (sequence.is_called)
      sequence.last_value = (BigInt(sequence.last_value) + 1n).toString();
    sequence.is_called = true;
  }
  raceRequire(
    JSON.stringify(wanted) === JSON.stringify(actual),
    'SEQUENCE_PRESERVATION_MISMATCH',
  );
  return wanted;
}
export async function deactivateRaceProfessional(
  q: QueryRunner,
  professional: number,
): Promise<void> {
  raceRequire(q.isTransactionActive, 'DEACTIVATION_TRANSACTION_REQUIRED');
  const result = await q.query(
    'UPDATE public.profesionales SET "fechaBaja"=$1 WHERE "idProfesional"=$2 RETURNING "idProfesional"',
    ['2029-12-31', professional],
    true,
  );
  raceRequire(
    result.affected === 1 &&
      result.records.length === 1 &&
      (result.records[0] as { idProfesional?: unknown })?.idProfesional ===
        professional,
    'DEACTIVATION_RESULT_MISMATCH',
  );
}
