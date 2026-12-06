import { AppointmentResponseDto } from './appointment-response.dto';
export class RescheduleAppointmentResponseDto {
  originalAppointmentId!: number;
  appointment!: AppointmentResponseDto;
}
