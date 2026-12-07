import { DataSource } from 'typeorm';
import { databaseEntities } from '../../../../database/entities';
import { AppointmentOrmEntity } from './appointment.orm-entity';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';

class AppointmentMetadataSource extends DataSource {
  async inspect() {
    await this.buildMetadatas();
  }
}

describe('Prepared appointment process column without schema writes', () => {
  it('preserves twelve entities and keeps occupancy reads compatible before migration', async () => {
    const source = new AppointmentMetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      synchronize: false,
    });
    await source.inspect();
    const metadata = source.getMetadata(AppointmentOrmEntity);
    const column = metadata.columns.find(
      (c) => c.propertyName === 'therapeuticProcessId',
    )!;
    expect(column.databaseName).toBe('therapeutic_process_id');
    expect(source.driver.normalizeType(column)).toBe('integer');
    expect(column.isNullable).toBe(true);
    expect(column.isSelect).toBe(false);
    const foreignKey = metadata.foreignKeys.find(
      (key) => key.name === 'FK_appointments_therapeutic_process_identity',
    )!;
    expect(foreignKey.columnNames).toEqual([
      'therapeutic_process_id',
      'professional_id',
      'patient_id',
    ]);
    expect(foreignKey.referencedColumnNames).toEqual([
      'idProcesoTerapeutico',
      'idProfesional',
      'idPaciente',
    ]);
    expect(foreignKey.referencedEntityMetadata.target).toBe(
      TherapeuticProcessOrmEntity,
    );
    expect(foreignKey.onDelete).toBe('RESTRICT');
    expect(foreignKey.onUpdate).toBe('NO ACTION');
    const relation =
      metadata.findRelationWithPropertyPath('therapeuticProcess')!;
    expect(relation.relationType).toBe('many-to-one');
    expect(relation.isNullable).toBe(true);
    expect(relation.isEager).toBe(false);
    expect(relation.isCascadeInsert).toBe(false);
    expect(relation.isCascadeUpdate).toBe(false);
    expect(metadata.columns.map((c) => c.databaseName)).toHaveLength(
      new Set(metadata.columns.map((c) => c.databaseName)).size,
    );
    expect(
      metadata.columns.filter((c) => c.databaseName === 'professional_id'),
    ).toHaveLength(1);
    expect(
      metadata.columns.filter((c) => c.databaseName === 'patient_id'),
    ).toHaveLength(1);
    expect(
      metadata.findColumnWithPropertyName('professionalId')!.isNullable,
    ).toBe(false);
    expect(metadata.findColumnWithPropertyName('patientId')!.isNullable).toBe(
      false,
    );
    const process = source.getMetadata(TherapeuticProcessOrmEntity);
    expect(
      process.uniques
        .find((u) => u.name === 'UQ_therapeutic_process_booking_identity')!
        .columns.map((c) => c.databaseName),
    ).toEqual(foreignKey.referencedColumnNames);
    expect(
      process.columns.filter((c) => c.databaseName === 'idPaciente'),
    ).toHaveLength(1);
    expect(
      process.foreignKeys.filter((fk) => fk.columnNames.includes('idPaciente')),
    ).toHaveLength(1);
    expect(
      process.indices.find(
        (index) => index.name === 'IDX_proceso_activo_por_paciente',
      ),
    ).toMatchObject({
      isUnique: true,
      where: '"idEstadoProcesoTerapeutico" = 1',
    });
    const sql = source
      .getRepository(AppointmentOrmEntity)
      .createQueryBuilder('appointment')
      .getQuery();
    expect(sql).not.toContain('therapeutic_process_id');
    const joinSql = source
      .getRepository(AppointmentOrmEntity)
      .createQueryBuilder('appointment')
      .leftJoin('appointment.therapeuticProcess', 'process')
      .getQuery();
    expect(joinSql).toContain(
      '"process"."idProcesoTerapeutico"="appointment"."therapeutic_process_id"',
    );
    expect(joinSql).toContain(
      '"process"."idProfesional"="appointment"."professional_id"',
    );
    expect(joinSql).toContain(
      '"process"."idPaciente"="appointment"."patient_id"',
    );
    const [insertSql, parameters] = source
      .createQueryBuilder()
      .insert()
      .into(AppointmentOrmEntity)
      .values({
        professionalId: 42,
        patientId: 25,
        therapeuticProcessId: 31,
        date: '2026-12-07',
        startTime: '09:00',
        endTime: '09:30',
        createdByUserId: 7,
      })
      .getQueryAndParameters();
    expect(insertSql).toContain('"therapeutic_process_id"');
    expect(parameters).toContain(31);
    expect(
      metadata.exclusions.some(
        (e) => e.name === 'EX_appointments_professional_time',
      ),
    ).toBe(true);
    expect(
      metadata.checks.some((c) => c.name === 'CK_appointments_time_order'),
    ).toBe(true);
    expect(source.entityMetadatas).toHaveLength(12);
    expect(source.isInitialized).toBe(false);
  });
});
