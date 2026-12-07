import { CancelAppointmentService } from './cancel-appointment.service';
import {
  CancelAppointmentTransaction,
  type CancelAppointmentContext,
} from '../ports/cancel-appointment-transaction';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as Status } from '../../domain/enums/appointment-status.enum';

function appointment(
  status = Status.RESERVED,
  process: number | null = 31,
  date = '2026-10-19',
  professional = 42,
) {
  return new Appointment(
    3,
    professional,
    25,
    new Date(date + 'T00:00:00Z'),
    '09:00',
    '09:30',
    status,
    new Date('2026-10-01T10:00Z'),
    new Date('2026-10-01T10:00Z'),
    7,
    process,
  );
}

describe('CancelAppointmentService without PostgreSQL', () => {
  let current: Appointment | null;
  const cancel = jest.fn<Promise<Appointment>, []>();
  const clock = { now: jest.fn(() => new Date('2026-10-18T12:00:00Z')) };
  const transaction = { run: jest.fn() };
  const service = new CancelAppointmentService(transaction, clock);
  beforeEach(() => {
    jest.clearAllMocks();
    current = appointment();
    clock.now.mockReturnValue(new Date('2026-10-18T12:00:00Z'));
    cancel.mockResolvedValue(appointment(Status.CANCELLED));
    transaction.run.mockImplementation(
      (
        _professional: number,
        _id: number,
        work: (context: CancelAppointmentContext) => Promise<unknown>,
      ) => work({ appointment: current, cancel }),
    );
  });
  it.each([Status.RESERVED, Status.CONFIRMED])(
    'cancels future %s and keeps the response contract',
    async (status) => {
      current = appointment(status);
      await expect(service.execute(42, 3)).resolves.toEqual({
        id: 3,
        patientId: 25,
        date: '2026-10-19',
        startTime: '09:00',
        endTime: '09:30',
        status: Status.CANCELLED,
      });
      expect(transaction.run).toHaveBeenCalledWith(42, 3, expect.any(Function));
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );
  it.each([Status.ATTENDED, Status.NOT_ATTENDED, Status.RESCHEDULED])(
    'rejects %s without writing',
    async (status) => {
      current = appointment(status);
      await expect(service.execute(42, 3)).rejects.toMatchObject({
        code: 'invalid-state',
      });
      expect(cancel).not.toHaveBeenCalled();
    },
  );
  it.each(['2026-10-17', '2026-10-19'])(
    'returns a previously cancelled %s idempotently without changing audit',
    async (date) => {
      current = appointment(Status.CANCELLED, 31, date);
      const before = current.updatedAt;
      await expect(service.execute(42, 3)).resolves.toMatchObject({
        status: Status.CANCELLED,
      });
      expect(cancel).not.toHaveBeenCalled();
      expect(clock.now).not.toHaveBeenCalled();
      expect(current.updatedAt).toBe(before);
    },
  );
  it.each([
    '2026-10-19T12:00:00Z',
    '2026-10-19T12:00:01Z',
    '2026-10-20T12:00:00Z',
  ])('rejects a started/past appointment at %s', async (now) => {
    clock.now.mockReturnValue(new Date(now));
    await expect(service.execute(42, 3)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(cancel).not.toHaveBeenCalled();
  });
  it('allows one second before start, without a minimum advance period', async () => {
    clock.now.mockReturnValue(new Date('2026-10-19T11:59:59Z'));
    await expect(service.execute(42, 3)).resolves.toMatchObject({
      status: Status.CANCELLED,
    });
  });
  it('evaluates the server clock only inside the locked callback', async () => {
    transaction.run.mockImplementation(
      (
        _p: number,
        _id: number,
        work: (c: CancelAppointmentContext) => Promise<unknown>,
      ) => {
        expect(clock.now).not.toHaveBeenCalled();
        clock.now.mockReturnValue(new Date('2026-10-19T12:00:00Z'));
        return work({ appointment: current, cancel });
      },
    );
    await expect(service.execute(42, 3)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(cancel).not.toHaveBeenCalled();
  });
  it.each([null, 99])(
    'uses the same generic not-found result for absent/foreign %s',
    async (owner) => {
      current =
        owner === null
          ? null
          : appointment(Status.RESERVED, 31, '2026-10-19', owner);
      await expect(service.execute(42, 3)).rejects.toMatchObject({
        code: 'appointment-not-found',
        message: 'Turno no encontrado o no disponible',
      });
      expect(cancel).not.toHaveBeenCalled();
    },
  );
  it.each([null, 31])(
    'does not require an active process for an existing association %s',
    async (process) => {
      current = appointment(Status.RESERVED, process);
      await expect(service.execute(42, 3)).resolves.toMatchObject({
        status: Status.CANCELLED,
      });
    },
  );
  it.each([0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid ID %s before transaction',
    async (id) => {
      await expect(service.execute(42, id)).rejects.toMatchObject({
        code: 'invalid',
      });
      expect(transaction.run).not.toHaveBeenCalled();
    },
  );
  it('propagates update errors to the transaction boundary', async () => {
    const failure = new Error('offline failure');
    cancel.mockRejectedValue(failure);
    await expect(service.execute(42, 3)).rejects.toBe(failure);
  });
  it('simulates two serialized cancellations: one write and two identical responses (not a PostgreSQL lock test)', async () => {
    let stored = appointment(),
      tail = Promise.resolve(),
      writes = 0;
    const serial = new (class extends CancelAppointmentTransaction {
      run<T>(
        _p: number,
        _id: number,
        work: (context: CancelAppointmentContext) => Promise<T>,
      ): Promise<T> {
        const result = tail.then(() =>
          work({
            appointment: stored,
            cancel: () => {
              writes++;
              stored = appointment(Status.CANCELLED);
              return Promise.resolve(stored);
            },
          }),
        );
        tail = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      }
    })();
    const useCase = new CancelAppointmentService(serial, clock);
    const responses = await Promise.all([
      useCase.execute(42, 3),
      useCase.execute(42, 3),
    ]);
    expect(writes).toBe(1);
    expect(responses[0]).toEqual(responses[1]);
    expect(clock.now).toHaveBeenCalledTimes(1);
  });
});
