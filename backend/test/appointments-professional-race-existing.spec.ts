import { DataSource, type QueryRunner } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  deactivateRaceProfessional,
  expectedRaceResult,
  expectedRaceSequences,
  RACE_COUNTS,
  type RaceRows,
  validateExistingRaceRows,
} from './appointments-professional-race-fixtures';
import {
  earlyRaceCompletion,
  RaceDiagnostics,
} from './appointments-professional-race-diagnostics';
import {
  bookingProbe,
  closeRaceSource,
  raceOptions,
  racePreflight,
  raceRequested,
} from './appointments-professional-race.support';

function fixtures(): RaceRows {
  const label = 'PROF_RACE_' + 'a'.repeat(32);
  const rows: RaceRows = Object.fromEntries(
    Object.keys(RACE_COUNTS).map((t) => [t, []]),
  );
  rows.especialidades.push({
    idEspecialidad: 7,
    nombre: label,
    descripcion: 'Fixture ficticio de concurrencia',
    fechaBaja: null,
  });
  for (let i = 0; i < 4; i++)
    rows.usuarios.push({
      idUsuario: i + 11,
      nombre: 'PROF_RACE',
      apellido: 'Ficticio',
      correoElectronico: label + i + '@example.invalid',
      contrasena: 'NOT_A_USABLE_LOGIN_PASSWORD',
      idRol: 2,
      fechaCreacion: '2026-12-01T10:00:00',
    });
  for (let i = 0; i < 3; i++) {
    rows.profesionales.push({
      idProfesional: i + 21,
      nroDNI: label + i,
      matricula: label + i,
      telefono: '000',
      descripcionProfesional: 'Fixture ficticio',
      fechaBaja: null,
      idUsuario: i + 12,
      idTipoDocumento: 1,
      idEspecialidad: 7,
    });
    rows.patients.push({
      idPaciente: i + 31,
      nombre: 'PROF_RACE',
      apellido: 'Ficticio',
      telefono: '000',
      correoElectronico: label + 'p' + i + '@example.invalid',
      idTipoDocumento: 1,
      numeroDocumento: label + i,
      fechaNacimiento: '1990-01-01',
      direccion: 'Fixture ficticio',
      pareja: false,
      nombreContactoEmergencia: null,
      telefonoContactoEmergencia: null,
    });
    rows.procesos_terapeuticos.push({
      idProcesoTerapeutico: i + 41,
      idProfesional: i + 21,
      idPaciente: i + 31,
      idEstadoProcesoTerapeutico: 1,
      observaciones: null,
      fechaInicio: '2029-01-01',
      fechaFinalizacion: null,
      motivoFinalizacion: null,
    });
    rows.availabilities.push({
      id: i + 51,
      professional_id: i + 21,
      day_of_week: 'MONDAY',
      start_time: '09:00:00',
      end_time: '10:00:00',
      duration: 30,
      valid_from: '2030-01-01',
      valid_until: '2030-01-31',
    });
  }
  return rows;
}

describe('Existing professional race fixture safety WITHOUT PostgreSQL', () => {
  it('recognizes exactly the 17 fixtures, including shifted IDs and fictitious relationships', () => {
    const rows = fixtures();
    expect(Object.values(rows).flat()).toHaveLength(17);
    expect(validateExistingRaceRows(rows, 2, 1)).toEqual(
      [0, 1, 2].map((i) => ({
        user: i + 12,
        professional: i + 21,
        patient: i + 31,
        process: i + 41,
      })),
    );
  });
  it.each([
    'usuarios',
    'especialidades',
    'profesionales',
    'patients',
    'procesos_terapeuticos',
    'availabilities',
    'appointments',
    'historias_clinicas',
    'evoluciones_clinicas',
  ])('rejects unexpected count in %s', (table) => {
    const rows = fixtures();
    rows[table].push({ ...rows[table][0] });
    expect(() => validateExistingRaceRows(rows, 2, 1)).toThrow('FIXTURE_COUNT');
  });
  it.each([
    ['profesionales', 'fechaBaja', '2029-12-31'],
    ['profesionales', 'idUsuario', 11],
    ['patients', 'pareja', true],
    ['procesos_terapeuticos', 'idPaciente', 99],
    ['procesos_terapeuticos', 'idEstadoProcesoTerapeutico', 3],
    ['availabilities', 'duration', 60],
    ['usuarios', 'correoElectronico', 'unexpected@example.invalid'],
  ])('rejects modified fixture %s.%s', (table, key, value) => {
    const rows = fixtures();
    rows[table][0][key] = value;
    expect(() => validateExistingRaceRows(rows, 2, 1)).toThrow(
      'FIXTURE_CONTENT',
    );
  });
  it('rejects unknown fixture tables and a previously accepted opt-in', () => {
    const rows = fixtures();
    rows.unexpected = [];
    expect(() => validateExistingRaceRows(rows, 2, 1)).toThrow(
      'FIXTURE_TABLES',
    );
    expect(
      raceRequested({
        ARMONIA_PROFESSIONAL_RACE_POSTGRES:
          'RUN_AUTHORIZED_PROFESSIONAL_RACE_TESTS',
      }),
    ).toBe(false);
  });
  it('contains no seed, fixture INSERT or destructive cleanup in the scenario implementation', () => {
    const source = readFileSync(
      join(__dirname, 'appointments-professional-race.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(source).not.toMatch(
      /\b(?:INSERT\s+INTO|TRUNCATE|DELETE\s+FROM|DROP\s+TABLE|function\s+seed)\b/i,
    );
    expect(source).toContain('racePreflight(booking)');
    expect(source).toContain('verifyState(watch)');
    expect(source).toContain('jest.retryTimes(0)');
  });
  it('checks the installed TypeORM driver raw and structured UPDATE formats without a network', async () => {
    const source = new DataSource(raceOptions('offline-only'));
    const q = source.createQueryRunner();
    const connect = jest.spyOn(q, 'connect').mockResolvedValue({
      query: () =>
        Promise.resolve({
          command: 'UPDATE',
          rows: [{ idProfesional: 21 }],
          rowCount: 1,
        }),
    });
    try {
      expect(await q.query('UPDATE offline_only RETURNING id')).toEqual([
        [{ idProfesional: 21 }],
        1,
      ]);
      expect(
        await q.query('UPDATE offline_only RETURNING id', [], true),
      ).toMatchObject({ affected: 1, records: [{ idProfesional: 21 }] });
    } finally {
      connect.mockRestore();
    }
  });
  it('all deactivations demand a structured result from the same active QueryRunner', async () => {
    const query = jest
      .fn()
      .mockResolvedValue({ affected: 1, records: [{ idProfesional: 21 }] });
    await deactivateRaceProfessional(
      { isTransactionActive: true, query } as unknown as QueryRunner,
      21,
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.profesionales'),
      ['2029-12-31', 21],
      true,
    );
  });
  it.each([
    [[{ idProfesional: 21 }], 1],
    { affected: 0, records: [] },
    { affected: 1, records: [{ idProfesional: 99 }] },
    { affected: 2, records: [{ idProfesional: 21 }, { idProfesional: 21 }] },
  ])('rejects a wrong UPDATE result %#', async (result) => {
    const q = {
      isTransactionActive: true,
      query: jest.fn().mockResolvedValue(result),
    };
    await expect(
      deactivateRaceProfessional(q as unknown as QueryRunner, 21),
    ).rejects.toThrow();
  });
  it('never UPDATEs without a transaction', async () => {
    const q = { isTransactionActive: false, query: jest.fn() };
    await expect(
      deactivateRaceProfessional(q as unknown as QueryRunner, 21),
    ).rejects.toThrow('TRANSACTION_REQUIRED');
    expect(q.query).not.toHaveBeenCalled();
  });
  it('stops before any write when the read-only identity or connection check fails', async () => {
    const q = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      isTransactionActive: true,
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      query: jest.fn((sql: string) =>
        Promise.resolve(sql.startsWith('SET') ? [] : [{ safe: false }]),
      ),
    };
    const source = { createQueryRunner: () => q };
    await expect(
      racePreflight(source as unknown as DataSource),
    ).rejects.toThrow('PREFLIGHT_IDENTITY_OR_CONNECTIONS');
    expect(
      q.query.mock.calls.every(([sql]) =>
        /^(SELECT|SET TRANSACTION READ ONLY)/.test(sql),
      ),
    ).toBe(true);
    expect(q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(q.release).toHaveBeenCalledTimes(1);
  });
  it('removes the credential even when DataSource closure fails, without claiming success', async () => {
    const root = new Error('offline close failure');
    const source = {
      isInitialized: true,
      options: { password: 'offline-only' },
      destroy: jest.fn().mockRejectedValue(root),
    };
    await expect(closeRaceSource(source as unknown as DataSource)).rejects.toBe(
      root,
    );
    expect(source.options.password).toBeUndefined();
    expect(source.destroy).toHaveBeenCalledTimes(1);
  });
  it('keeps the first SQLSTATE separate from secondary timeout, rollback and close errors without exposing messages', () => {
    const d = new RaceDiagnostics('A');
    d.phase = 'DEACTIVATION_UPDATE';
    d.capture({
      driverError: { code: '55P03' },
      message: 'secret-password SQL parameter',
    });
    d.capture(new Error('secondary timeout'), 'WAITING_BOOKING_LOCK');
    d.controls.DEACTIVATION_ROLLBACK = 'UNKNOWN';
    d.capture(new Error('secret rollback'), 'ROLLBACK');
    d.closed.BOOKING_SOURCE = 'FAILED';
    d.capture(new Error('secret close'), 'SOURCE_CLOSE');
    expect(d.summary().first).toEqual({
      phase: 'DEACTIVATION_UPDATE',
      code: 'POSTGRES_FAILURE',
      sqlstate: '55P03',
    });
    expect(d.summary().secondary).toHaveLength(3);
    expect(d.failure().message).not.toMatch(/secret|password|parameter/);
    expect(d.summary().controls.DEACTIVATION_ROLLBACK).toBe('UNKNOWN');
  });
  it('propagates an early booking error immediately instead of waiting for a lock timeout', async () => {
    const root = new Error('offline sentinel');
    await expect(
      Promise.resolve({ ok: false as const, error: root }).then(
        earlyRaceCompletion,
      ),
    ).rejects.toBe(root);
    expect(() => earlyRaceCompletion({ ok: true, value: { id: 1 } })).toThrow(
      'BOOKING_COMPLETED_BEFORE_REQUIRED_SIGNAL',
    );
  });
  it('reports driver errors immediately and retains COMMIT uncertainty', async () => {
    const root = { code: '08006', message: 'secret-driver-detail' },
      capture = jest.fn();
    const q = {
      startTransaction: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockRejectedValue(root),
    };
    const source = { createQueryRunner: () => q };
    const p = bookingProbe(source as unknown as DataSource, false, capture);
    await expect(source.createQueryRunner().query('COMMIT')).rejects.toBe(root);
    await p.failed;
    expect(capture).toHaveBeenCalledWith(root);
    expect(p.state.commitState).toBe('UNKNOWN');
    expect(p.state.rollbackState).toBe('NOT_ATTEMPTED');
    p.restore();
  });
  it('permits only the intended confirmed deactivation in A, never an appointment', () => {
    const before = fixtures(),
      fixture = validateExistingRaceRows(before, 2, 1)[0],
      actual = structuredClone(before);
    actual.profesionales[0].fechaBaja = '2029-12-31T00:00:00';
    expect(expectedRaceResult(before, actual, fixture, 'A')).toEqual(actual);
    actual.appointments.push({ id: 1 });
    expect(() => expectedRaceResult(before, actual, fixture, 'A')).toThrow(
      'PRESERVATION',
    );
  });
  it('permits only one correctly associated and audited booking in B/C', () => {
    const before = fixtures(),
      fixture = validateExistingRaceRows(before, 2, 1)[2],
      actual = structuredClone(before);
    actual.appointments.push({
      id: 100,
      professional_id: fixture.professional,
      patient_id: fixture.patient,
      therapeutic_process_id: fixture.process,
      created_by_user_id: fixture.user,
      status: 'RESERVED',
      date: '2030-01-07',
      start_time: '09:00:00',
      end_time: '09:30:00',
      created_at: '2030-01-01T10:00:00+00:00',
      updated_at: '2030-01-01T10:00:00+00:00',
    });
    expect(expectedRaceResult(before, actual, fixture, 'C')).toEqual(actual);
    actual.appointments[0].therapeutic_process_id = null;
    expect(() => expectedRaceResult(before, actual, fixture, 'C')).toThrow(
      'CONTENT_MISMATCH',
    );
  });
  it('handles previously advanced booking sequences, rejecting unrelated sequence movement', () => {
    const before = [
      { name: 'appointments_id_seq', last_value: '99', is_called: true },
      { name: 'patients_idPaciente_seq', last_value: '3', is_called: true },
    ];
    const after = structuredClone(before);
    after[0].last_value = '100';
    expect(expectedRaceSequences(before, after, true)).toEqual(after);
    after[1].last_value = '4';
    expect(() => expectedRaceSequences(before, after, true)).toThrow(
      'SEQUENCE_PRESERVATION',
    );
    expect(() => expectedRaceSequences(before, after, false)).toThrow(
      'SEQUENCE_PRESERVATION',
    );
  });
});
