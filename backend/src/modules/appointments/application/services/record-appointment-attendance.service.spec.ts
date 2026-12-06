import { RecordAppointmentAttendanceService } from './record-appointment-attendance.service';
import type { AttendanceAppointmentContext } from '../ports/attendance-appointment-transaction';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as S } from '../../domain/enums/appointment-status.enum';
import type { AttendanceStatus } from '../../domain/policies/attendance-policy';
const row = (
  status: S = S.RESERVED,
  process: number | null = 31,
  professional = 42,
) =>
  new Appointment(
    3,
    professional,
    25,
    new Date('2026-10-19T00:00Z'),
    '09:00',
    '09:30',
    status,
    new Date('2020-01-01'),
    new Date('2020-01-02'),
    7,
    process,
    2,
  );
describe('RecordAppointmentAttendanceService', () => {
  let current: Appointment | null;
  const record = jest.fn<Promise<Appointment>, [AttendanceStatus]>();
  const clock = { now: jest.fn() };
  const transaction = { run: jest.fn() };
  const service = new RecordAppointmentAttendanceService(transaction, clock);
  beforeEach(() => {
    jest.clearAllMocks();
    current = row();
    clock.now.mockReturnValue(new Date('2026-10-19T12:30:00Z'));
    record.mockImplementation((status) => Promise.resolve(row(status)));
    transaction.run.mockImplementation(
      (
        _p: number,
        _id: number,
        work: (c: AttendanceAppointmentContext) => Promise<unknown>,
      ) => work({ appointment: current, endTime: '09:30:00', record }),
    );
  });
  it.each([S.ATTENDED, S.NOT_ATTENDED] as AttendanceStatus[])(
    'records %s',
    async (status) => {
      await expect(service.execute(42, 3, { status })).resolves.toMatchObject({
        id: 3,
        patientId: 25,
        status,
      });
      expect(record).toHaveBeenCalledWith(status);
    },
  );
  it.each([S.ATTENDED, S.NOT_ATTENDED] as AttendanceStatus[])(
    'idempotent %s has no write',
    async (status) => {
      current = row(status);
      const initial = current.updatedAt;
      await service.execute(42, 3, { status });
      expect(record).not.toHaveBeenCalled();
      expect(current.updatedAt).toBe(initial);
    },
  );
  it.each([null, 99])(
    'same not found for absent/foreign %s',
    async (professional) => {
      current =
        professional === null ? null : row(S.RESERVED, 31, professional);
      await expect(
        service.execute(42, 3, { status: S.ATTENDED }),
      ).rejects.toMatchObject({
        code: 'appointment-not-found',
        message: 'Turno no encontrado o no disponible',
      });
      expect(record).not.toHaveBeenCalled();
    },
  );
  it.each([null, 31])('does not resolve a new process %s', async (process) => {
    current = row(S.CONFIRMED, process);
    await expect(
      service.execute(42, 3, { status: S.ATTENDED }),
    ).resolves.toMatchObject({ status: S.ATTENDED });
  });
  it('evaluates clock inside acquired transaction', async () => {
    clock.now.mockReturnValue(new Date('2026-10-19T12:29Z'));
    transaction.run.mockImplementation(
      (
        _p: number,
        _id: number,
        work: (c: AttendanceAppointmentContext) => Promise<unknown>,
      ) => {
        clock.now.mockReturnValue(new Date('2026-10-19T12:30Z'));
        return work({ appointment: current, endTime: '09:30', record });
      },
    );
    await service.execute(42, 3, { status: S.ATTENDED });
    expect(record).toHaveBeenCalledTimes(1);
  });
  it('rejects before end without updating', async () => {
    clock.now.mockReturnValue(new Date('2026-10-19T12:29Z'));
    await expect(
      service.execute(42, 3, { status: S.ATTENDED }),
    ).rejects.toMatchObject({ code: 'invalid-state' });
    expect(record).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'invalid id %s',
    async (id) => {
      await expect(
        service.execute(42, id, { status: S.ATTENDED }),
      ).rejects.toMatchObject({ code: 'invalid' });
      expect(transaction.run).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    'serializes simulated concurrent outcomes, contradictory=%s',
    async (contradictory) => {
      let tail: Promise<unknown> = Promise.resolve();
      transaction.run.mockImplementation(
        (
          _p: number,
          _id: number,
          work: (c: AttendanceAppointmentContext) => Promise<unknown>,
        ) => {
          const next = tail.then(() =>
            work({ appointment: current, endTime: '09:30', record }),
          );
          tail = next.catch(() => undefined);
          return next;
        },
      );
      record.mockImplementation((status) => {
        current = row(status);
        return Promise.resolve(current);
      });
      const results = await Promise.allSettled([
        service.execute(42, 3, { status: S.ATTENDED }),
        service.execute(42, 3, {
          status: contradictory ? S.NOT_ATTENDED : S.ATTENDED,
        }),
      ]);
      expect(record).toHaveBeenCalledTimes(1);
      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe(contradictory ? 'rejected' : 'fulfilled');
      expect(current?.status).toBe(S.ATTENDED);
    },
  );
});
