import type { QueryRunner } from 'typeorm';
import { LinkAppointmentsTherapeuticProcess1795046400000 } from '../../../../migrations/1795046400000-LinkAppointmentsTherapeuticProcess';

describe('Additive appointment process migration without a database', () => {
  const migration = new LinkAppointmentsTherapeuticProcess1795046400000();
  const query = jest
    .fn<Promise<unknown>, [string]>()
    .mockResolvedValue(undefined);
  const runner = { query } as unknown as QueryRunner;
  beforeEach(() => query.mockClear());

  it('adds only a nullable column, candidate key and matching composite FK in order', async () => {
    await migration.up(runner);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'ALTER TABLE "public"."appointments" ADD "therapeutic_process_id" integer NULL',
      'ALTER TABLE "public"."procesos_terapeuticos" ADD CONSTRAINT "UQ_therapeutic_process_booking_identity" UNIQUE ("idProcesoTerapeutico", "idProfesional", "idPaciente")',
      'ALTER TABLE "public"."appointments" ADD CONSTRAINT "FK_appointments_therapeutic_process_identity" FOREIGN KEY ("therapeutic_process_id", "professional_id", "patient_id") REFERENCES "public"."procesos_terapeuticos" ("idProcesoTerapeutico", "idProfesional", "idPaciente") MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION',
    ]);
    expect(migration.name).toBe(
      'LinkAppointmentsTherapeuticProcess1795046400000',
    );
  });

  it('does not backfill, delete or alter original columns, indexes or audit', async () => {
    await migration.up(runner);
    const sql = query.mock.calls.map(([statement]) => statement).join('\n');
    expect(sql).not.toMatch(
      /\b(UPDATE|DELETE|INSERT|DROP|TRUNCATE)\s+(TABLE|FROM|INTO|"public")/,
    );
    expect(sql).not.toContain('CASCADE');
    expect(sql).not.toContain('SET NOT NULL');
    expect(sql).not.toContain('NOT VALID');
    expect(sql).not.toMatch(
      /start_time|end_time|created_at|updated_at|created_by_user_id|IDX_proceso_activo_por_paciente|EX_appointments_professional_time/,
    );
  });

  it('refuses automatic reversal before executing any SQL', async () => {
    await expect(migration.down(runner)).rejects.toThrow(
      'La reversión requiere revisión manual autorizada',
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('propagates a DDL failure without retries or attempting subsequent operations', async () => {
    query.mockRejectedValueOnce(new Error('controlled failure'));
    await expect(migration.up(runner)).rejects.toThrow('controlled failure');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
