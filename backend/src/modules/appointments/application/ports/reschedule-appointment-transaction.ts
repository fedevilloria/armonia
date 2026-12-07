import type { Appointment } from '../../domain/entities/appointment.entity';
import type { AppointmentRepository } from '../../domain/repositories/appointment.repository';
import type { AvailabilityRepository } from '../../../availabilities/domain/repositories/availability.repository';
export interface RescheduleAppointmentContext {
  readonly appointment: Appointment | null;
  readonly availabilities: Pick<
    AvailabilityRepository,
    'findByProfessionalAndDay'
  >;
  readonly appointments: Pick<
    AppointmentRepository,
    'findByProfessionalAndDate'
  >;
  requireOriginalActiveProcess(): Promise<void>;
  markRescheduled(): Promise<void>;
  createReplacement(replacement: Appointment): Promise<Appointment>;
}
export abstract class RescheduleAppointmentTransaction {
  abstract run<T>(
    professionalId: number,
    appointmentId: number,
    date: string,
    work: (context: RescheduleAppointmentContext) => Promise<T>,
  ): Promise<T>;
}
