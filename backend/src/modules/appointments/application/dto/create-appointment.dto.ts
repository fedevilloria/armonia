import { POSTGRES_INTEGER_MAX } from '../../../../common/validation/postgres-integer';
import { IsInt, IsPositive, Matches, Max } from 'class-validator';
import { GetFreeSlotsDto } from './get-free-slots.dto';
export class CreateAppointmentDto extends GetFreeSlotsDto {
  @IsInt({ message: 'El paciente debe tener un identificador entero' })
  @IsPositive({ message: 'El identificador del paciente debe ser positivo' })
  @Max(POSTGRES_INTEGER_MAX, {
    message: 'El identificador del paciente excede el rango permitido',
  })
  patientId!: number;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'La hora de inicio debe tener el formato HH:mm',
  })
  startTime!: string;
}
