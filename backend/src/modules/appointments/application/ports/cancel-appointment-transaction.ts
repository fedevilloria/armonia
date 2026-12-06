import type { Appointment } from '../../domain/entities/appointment.entity';

export interface CancelAppointmentContext {
  readonly appointment: Appointment | null;
  cancel(): Promise<Appointment>;
}

export abstract class CancelAppointmentTransaction {
  abstract run<T>(
    professionalId: number,
    appointmentId: number,
    work: (context: CancelAppointmentContext) => Promise<T>,
  ): Promise<T>;
}
