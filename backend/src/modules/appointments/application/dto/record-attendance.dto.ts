import { IsIn } from 'class-validator';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import type { AttendanceStatus } from '../../domain/policies/attendance-policy';
export class RecordAttendanceDto {
  @IsIn([AppointmentStatus.ATTENDED, AppointmentStatus.NOT_ATTENDED])
  status!: AttendanceStatus;
}
