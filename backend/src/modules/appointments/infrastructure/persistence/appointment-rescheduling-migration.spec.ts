import { QueryRunner } from 'typeorm';
import { AddAppointmentRescheduling1795132800000 } from '../../../../migrations/1795132800000-AddAppointmentRescheduling';
describe('Migration 20 additive contract without executing PostgreSQL', () => {
  const migration = new AddAppointmentRescheduling1795132800000();
  it('adds only nullable link and named integrity constraints, with no data backfill', async () => {
    const query = jest.fn<Promise<void>, [string]>().mockResolvedValue();
    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map(([value]) => value);
    expect(sql).toHaveLength(4);
    expect(migration.name).toBe('AddAppointmentRescheduling1795132800000');
    expect(sql[0]).toBe(
      'ALTER TABLE "public"."appointments" ADD "rescheduled_from_id" integer NULL',
    );
    expect(sql[1]).toContain(
      '"UQ_appointments_rescheduled_from" UNIQUE ("rescheduled_from_id")',
    );
    expect(sql[2]).toContain(
      'REFERENCES "public"."appointments" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION',
    );
    expect(sql[3]).toContain(
      '"rescheduled_from_id" IS NULL OR "rescheduled_from_id" <> "id"',
    );
    expect(sql.join('\n')).not.toMatch(
      /\b(?:INSERT INTO|UPDATE "|DELETE FROM|DROP |CASCADE)/,
    );
  });
  it('blocks down without issuing SQL even for an apparently unused column', async () => {
    const query = jest.fn();
    await expect(
      migration.down({ query } as unknown as QueryRunner),
    ).rejects.toThrow(/manual/);
    expect(query).not.toHaveBeenCalled();
  });
  it('propagates up failure to the transaction owner without continuing or retrying', async () => {
    const query = jest.fn().mockRejectedValue(new Error('controlled'));
    await expect(
      migration.up({ query } as unknown as QueryRunner),
    ).rejects.toThrow('controlled');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
