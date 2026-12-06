import {
  attendanceNeedsUpdate,
  type AttendanceStatus,
} from './attendance-policy';
import { Appointment } from '../entities/appointment.entity';
import { AppointmentStatus as S } from '../enums/appointment-status.enum';
const row = (status: S) =>
  new Appointment(
    3,
    42,
    25,
    new Date('2026-10-19T00:00:00Z'),
    '09:00',
    '09:30',
    status,
    null,
    null,
    7,
    null,
    2,
  );
describe('Attendance policy', () => {
  for (const status of Object.values(S))
    for (const target of [S.ATTENDED, S.NOT_ATTENDED] as AttendanceStatus[]) {
      it(`${status} -> ${target}`, () => {
        const work = () =>
          attendanceNeedsUpdate(
            row(status),
            target,
            '09:30',
            new Date('2026-10-19T12:30:00Z'),
          );
        if (status === target) expect(work()).toBe(false);
        else if (status === S.RESERVED || status === S.CONFIRMED)
          expect(work()).toBe(true);
        else expect(work).toThrow();
      });
    }
  it.each(['2026-10-19T12:29:59.999Z', '2026-10-19T09:30:00Z'])(
    'rejects before BA end %s',
    (now) =>
      expect(() =>
        attendanceNeedsUpdate(
          row(S.RESERVED),
          S.ATTENDED,
          '09:30',
          new Date(now),
        ),
      ).toThrow(),
  );
  it.each([
    '2026-10-19T12:30:00.000Z',
    '2026-10-19T12:30:00.001Z',
    '2039-01-01T00:00:00Z',
  ])('accepts inclusive end and historical %s', (now) =>
    expect(
      attendanceNeedsUpdate(
        row(S.RESERVED),
        S.NOT_ATTENDED,
        '09:30:00',
        new Date(now),
      ),
    ).toBe(true),
  );
  it('does not truncate historical end seconds', () => {
    expect(() =>
      attendanceNeedsUpdate(
        row(S.RESERVED),
        S.ATTENDED,
        '09:30:45.123456',
        new Date('2026-10-19T12:30:45.123Z'),
      ),
    ).toThrow();
    expect(
      attendanceNeedsUpdate(
        row(S.RESERVED),
        S.ATTENDED,
        '09:30:45.123456',
        new Date('2026-10-19T12:30:45.124Z'),
      ),
    ).toBe(true);
  });
  it.each(['', '24:00', '09:99', '09:30:00.1234567'])(
    'rejects malformed persisted end %s',
    (end) =>
      expect(() =>
        attendanceNeedsUpdate(row(S.RESERVED), S.ATTENDED, end, new Date()),
      ).toThrow(),
  );
  it('rejects invalid clock', () =>
    expect(() =>
      attendanceNeedsUpdate(
        row(S.RESERVED),
        S.ATTENDED,
        '09:30',
        new Date(NaN),
      ),
    ).toThrow());
  it('idempotent terminal result ignores current time', () =>
    expect(
      attendanceNeedsUpdate(
        row(S.ATTENDED),
        S.ATTENDED,
        '09:30',
        new Date('2020-01-01'),
      ),
    ).toBe(false));
});
