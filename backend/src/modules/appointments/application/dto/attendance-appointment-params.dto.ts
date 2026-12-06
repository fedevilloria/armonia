import { IsPostgresIntegerIdParam } from '../../../../common/validation/is-postgres-integer-id-param';

export class AttendanceAppointmentParamsDto {
  @IsPostgresIntegerIdParam({
    message: 'El identificador del turno debe ser un entero positivo',
  })
  id!: string;
}
