import { Appointment } from '../entities/appointment.entity';
import { AppointmentStatus } from '../enums/appointment-status.enum';
import { AppointmentException } from '../exceptions/appointment.exception';
import { isCivilDate } from '../value-objects/civil-date';

export type AttendanceStatus =
  AppointmentStatus.ATTENDED | AppointmentStatus.NOT_ATTENDED;

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function attendanceNeedsUpdate(
  appointment: Appointment,
  target: AttendanceStatus,
  endTime: string,
  now: Date,
): boolean {
  if (
    ![AppointmentStatus.ATTENDED, AppointmentStatus.NOT_ATTENDED].includes(
      target,
    )
  )
    throw new AppointmentException(
      'invalid',
      'Resultado de asistencia inválido',
    );
  if (appointment.status === target) return false;
  const date = appointment.date.toISOString().slice(0, 10);
  const match =
    /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,6}))?)?$/.exec(endTime);
  if (!isCivilDate(date) || !match || !Number.isFinite(now.getTime()))
    throw new AppointmentException(
      'invalid-state',
      'No se puede registrar la asistencia del turno',
    );
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value]),
  );
  const current = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${String(now.getUTCMilliseconds()).padStart(3, '0')}000`;
  const end = `${date}T${match[1]}:${match[2]}:${match[3] ?? '00'}.${(match[4] ?? '').padEnd(6, '0')}`;
  if (
    ![AppointmentStatus.RESERVED, AppointmentStatus.CONFIRMED].includes(
      appointment.status,
    ) ||
    current < end
  )
    throw new AppointmentException(
      'invalid-state',
      'El turno no admite el registro de asistencia',
    );
  return true;
}
