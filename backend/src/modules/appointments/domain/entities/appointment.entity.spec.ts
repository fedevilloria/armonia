import { Appointment } from './appointment.entity';
import { AppointmentStatus } from '../enums/appointment-status.enum';
import { AppointmentException } from '../exceptions/appointment.exception';
describe('Appointment invariants', () => {
  const create = (
    professionalId = 42,
    patientId = 25,
    date = new Date('2026-11-09T00:00:00Z'),
    start = '09:00',
    end = '09:30',
    status = AppointmentStatus.RESERVED,
  ) =>
    new Appointment(
      null,
      professionalId,
      patientId,
      date,
      start,
      end,
      status,
      null,
      null,
      null,
      31,
    );
  it('allows a valid appointment', () =>
    expect(create()).toBeInstanceOf(Appointment));
  it.each([0, -1, 1.5, NaN])('rejects invalid process identifier %s', (id) => {
    expect(
      () =>
        new Appointment(
          null,
          42,
          25,
          new Date('2026-11-09T00:00:00Z'),
          '09:00',
          '09:30',
          AppointmentStatus.RESERVED,
          null,
          null,
          7,
          id,
        ),
    ).toThrow(AppointmentException);
  });
  it('accepts an authorized process and preserves legacy null for reading', () => {
    const legacy = new Appointment(
      1,
      42,
      25,
      new Date('2026-11-09T00:00:00Z'),
      '09:00',
      '09:30',
      AppointmentStatus.RESERVED,
      null,
      null,
      null,
      null,
    );
    expect(legacy.therapeuticProcessId).toBeNull();
    const appointment = new Appointment(
      null,
      42,
      25,
      new Date('2026-11-09T00:00:00Z'),
      '09:00',
      '09:30',
      AppointmentStatus.RESERVED,
      null,
      null,
      7,
      31,
    );
    expect(appointment.therapeuticProcessId).toBe(31);
  });
  it('requires a process for new appointments', () => {
    expect(
      () =>
        new Appointment(
          null,
          42,
          25,
          new Date('2026-11-09T00:00:00Z'),
          '09:00',
          '09:30',
          AppointmentStatus.RESERVED,
        ),
    ).toThrow(AppointmentException);
  });
  it.each([
    { professionalId: 0 },
    { patientId: -1 },
    { date: new Date('invalid') },
    { date: new Date('2026-11-09T01:00:00Z') },
    { start: '09:99' },
    { end: '08:00' },
    { end: '09:00' },
  ])('rejects invalid values %p', (changes) => {
    const {
      professionalId = 42,
      patientId = 25,
      date = new Date('2026-11-09T00:00:00Z'),
      start = '09:00',
      end = '09:30',
    } = changes;
    expect(() => create(professionalId, patientId, date, start, end)).toThrow(
      AppointmentException,
    );
  });
});
