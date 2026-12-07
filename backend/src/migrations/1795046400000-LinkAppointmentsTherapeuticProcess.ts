import { MigrationInterface, QueryRunner } from 'typeorm';

// Transicion aditiva: no inventa asociaciones para turnos historicos.
// MATCH SIMPLE permite NULL; el servicio exige proceso para nuevas reservas.
// Antes de NOT NULL se deben auditar, asociar y validar todos los turnos legados.
export class LinkAppointmentsTherapeuticProcess1795046400000 implements MigrationInterface {
  name = 'LinkAppointmentsTherapeuticProcess1795046400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD "therapeutic_process_id" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "public"."procesos_terapeuticos" ADD CONSTRAINT "UQ_therapeutic_process_booking_identity" UNIQUE ("idProcesoTerapeutico", "idProfesional", "idPaciente")`,
    );
    // La terna completa debe pertenecer al mismo proceso; no elimina en cascada.
    await queryRunner.query(
      `ALTER TABLE "public"."appointments" ADD CONSTRAINT "FK_appointments_therapeutic_process_identity" FOREIGN KEY ("therapeutic_process_id", "professional_id", "patient_id") REFERENCES "public"."procesos_terapeuticos" ("idProcesoTerapeutico", "idProfesional", "idPaciente") MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  down(_queryRunner: QueryRunner): Promise<void> {
    void _queryRunner;
    // No borrar asociaciones ni debilitar integridad de manera automatica.
    return Promise.reject(
      new Error(
        'La reversión requiere revisión manual autorizada para conservar las asociaciones entre turnos y procesos terapéuticos',
      ),
    );
  }
}
