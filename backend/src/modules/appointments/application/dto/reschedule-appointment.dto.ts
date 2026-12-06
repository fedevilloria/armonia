import { Matches } from 'class-validator';
import { GetFreeSlotsDto } from './get-free-slots.dto';
export class RescheduleAppointmentDto extends GetFreeSlotsDto {
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'La hora de inicio debe tener el formato HH:mm',
  })
  startTime!: string;
}
