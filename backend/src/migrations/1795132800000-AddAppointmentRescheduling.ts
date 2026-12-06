import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddAppointmentRescheduling1795132800000 implements MigrationInterface {
  name = 'AddAppointmentRescheduling1795132800000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD "rescheduled_from_id" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD CONSTRAINT "UQ_appointments_rescheduled_from" UNIQUE ("rescheduled_from_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD CONSTRAINT "FK_appointments_rescheduled_from" FOREIGN KEY ("rescheduled_from_id") REFERENCES "public"."appointments" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD CONSTRAINT "CK_appointments_rescheduled_from_not_self" CHECK ("rescheduled_from_id" IS NULL OR "rescheduled_from_id" <> "id")`,
    );
  }
  down(_queryRunner: QueryRunner): Promise<void> {
    void _queryRunner;
    return Promise.reject(
      new Error(
        'La reversi\u00f3n requiere revisi\u00f3n manual autorizada para conservar las cadenas de reprogramaci\u00f3n',
      ),
    );
  }
}
