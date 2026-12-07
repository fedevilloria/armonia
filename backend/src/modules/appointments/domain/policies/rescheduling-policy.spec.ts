import { Appointment } from '../entities/appointment.entity';
import { AppointmentStatus as Status } from '../enums/appointment-status.enum';
import {
  assertReschedulable,
  selectReschedulingSlot,
} from './rescheduling-policy';
const original = (status = Status.RESERVED, process: number | null = 31) =>
  new Appointment(
    3,
    42,
    25,
    new Date('2026-10-19T00:00Z'),
    '09:00',
    '09:30',
    status,
    null,
    null,
    7,
    process,
    1,
  );
const now = new Date('2026-10-18T12:00Z');
describe('Rescheduling policy without persistence', () => {
  it.each([Status.RESERVED, Status.CONFIRMED])('accepts future %s', (status) =>
    expect(() =>
      assertReschedulable(original(status), '2026-10-19', '09:30', now),
    ).not.toThrow(),
  );
  it.each([
    Status.CANCELLED,
    Status.ATTENDED,
    Status.NOT_ATTENDED,
    Status.RESCHEDULED,
  ])('rejects %s with conflict', (status) =>
    expect(() =>
      assertReschedulable(original(status), '2026-10-19', '09:30', now),
    ).toThrow(expect.objectContaining({ code: 'invalid-state' }) as Error),
  );
  it('rejects a historical NULL without choosing another process', () =>
    expect(() =>
      assertReschedulable(
        original(Status.RESERVED, null),
        '2026-10-19',
        '09:30',
        now,
      ),
    ).toThrow(expect.objectContaining({ code: 'invalid-state' }) as Error));
  it('rejects the same interval', () =>
    expect(() =>
      assertReschedulable(original(), '2026-10-19', '09:00', now),
    ).toThrow(expect.objectContaining({ code: 'invalid-state' }) as Error));
  it.each(['2026-10-19T12:00:00Z', '2026-10-19T12:00:01Z'])(
    'rejects an original starting at or before server time %s',
    (time) =>
      expect(() =>
        assertReschedulable(original(), '2026-10-19', '10:00', new Date(time)),
      ).toThrow(expect.objectContaining({ code: 'invalid-state' }) as Error),
  );
  it('rejects a past destination even when original is future', () =>
    expect(() =>
      assertReschedulable(original(), '2026-10-17', '09:00', now),
    ).toThrow(expect.objectContaining({ code: 'invalid' }) as Error));
  it('requires a complete cell of exactly the original duration', () =>
    expect(
      selectReschedulingSlot(original(), '10:00', [
        { startTime: '10:00', endTime: '10:30', duration: 30 },
      ]),
    ).toEqual({ startTime: '10:00', endTime: '10:30', duration: 30 }));
  it.each(
    [
      [],
      [{ startTime: '10:00', endTime: '10:15', duration: 15 }],
      [{ startTime: '10:00', endTime: '11:00', duration: 60 }],
      [{ startTime: '10:00', endTime: '10:15', duration: 30 }],
    ].map((slots) => ({ slots })),
  )('rejects absent, shorter, longer or partial cells %#', ({ slots }) =>
    expect(() => selectReschedulingSlot(original(), '10:00', slots)).toThrow(
      expect.objectContaining({ code: 'invalid-state' }) as Error,
    ),
  );
  it('does not concatenate adjacent shorter cells', () =>
    expect(() =>
      selectReschedulingSlot(original(), '10:00', [
        { startTime: '10:00', endTime: '10:15', duration: 15 },
        { startTime: '10:15', endTime: '10:30', duration: 15 },
      ]),
    ).toThrow(expect.objectContaining({ code: 'invalid-state' }) as Error));
  it('rejects ambiguity before selecting the matching duration', () =>
    expect(() =>
      selectReschedulingSlot(original(), '10:00', [
        { startTime: '10:00', endTime: '10:30', duration: 30 },
        { startTime: '10:00', endTime: '11:00', duration: 60 },
      ]),
    ).toThrow(expect.objectContaining({ code: 'ambiguous' }) as Error));
});
