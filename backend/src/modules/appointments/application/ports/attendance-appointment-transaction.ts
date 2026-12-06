import type { Appointment } from '../../domain/entities/appointment.entity';
import type { AttendanceStatus } from '../../domain/policies/attendance-policy';
export interface AttendanceAppointmentContext {
  readonly appointment: Appointment | null;
  readonly endTime: string | null;
  record(status: AttendanceStatus): Promise<Appointment>;
}
export abstract class AttendanceAppointmentTransaction {
  abstract run<T>(
    professionalId: number,
    appointmentId: number,
    work: (context: AttendanceAppointmentContext) => Promise<T>,
  ): Promise<T>;
}
