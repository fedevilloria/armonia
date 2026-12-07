import { Appointment } from '../entities/appointment.entity';
import { AppointmentStatus } from '../enums/appointment-status.enum';
import { AppointmentException } from '../exceptions/appointment.exception';
import { isFutureStart } from '../services/center-time';
import { civilDate, minutes, Slot } from '../services/slot-calculator';

export function assertReschedulable(
  original: Appointment,
  date: string,
  startTime: string,
  now: Date,
): void {
  if (
    ![AppointmentStatus.RESERVED, AppointmentStatus.CONFIRMED].includes(
      original.status,
    ) ||
    !isFutureStart(civilDate(original.date), original.startTime, now) ||
    !Number.isSafeInteger(original.therapeuticProcessId) ||
    (original.therapeuticProcessId ?? 0) <= 0
  )
    throw new AppointmentException(
      'invalid-state',
      'El turno no admite reprogramaci\u00f3n',
    );
  if (civilDate(original.date) === date && original.startTime === startTime)
    throw new AppointmentException(
      'invalid-state',
      'El nuevo intervalo debe ser diferente',
    );
  if (!isFutureStart(date, startTime, now))
    throw new AppointmentException(
      'invalid',
      'La fecha y hora de inicio deben ser futuras',
    );
}

export function selectReschedulingSlot(
  original: Appointment,
  startTime: string,
  slots: Slot[],
): Slot {
  const candidates = slots.filter((slot) => slot.startTime === startTime);
  if (new Set(candidates.map((slot) => slot.duration)).size > 1)
    throw new AppointmentException(
      'ambiguous',
      'El horario corresponde a disponibilidades con duraciones distintas',
    );
  const duration = minutes(original.endTime) - minutes(original.startTime);
  const candidate = candidates.find(
    (slot) =>
      slot.duration === duration &&
      minutes(slot.endTime) - minutes(slot.startTime) === duration,
  );
  if (!candidate)
    throw new AppointmentException(
      'invalid-state',
      'No existe una disponibilidad con la duraci\u00f3n original',
    );
  return candidate;
}
