export type AppointmentErrorCode =
  | 'invalid'
  | 'patient-not-found'
  | 'appointment-not-found'
  | 'invalid-state'
  | 'professional-unavailable'
  | 'occupied'
  | 'ambiguous'
  | 'process-conflict'
  | 'invalid-schedule'
  | 'persistence';
export class AppointmentException extends Error {
  constructor(
    public readonly code: AppointmentErrorCode,
    message: string,
  ) {
    super(message);
  }
}
