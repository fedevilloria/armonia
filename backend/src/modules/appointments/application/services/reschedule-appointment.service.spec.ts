import { RescheduleAppointmentService } from './reschedule-appointment.service';
import { RescheduleAppointmentContext } from '../ports/reschedule-appointment-transaction';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as Status } from '../../domain/enums/appointment-status.enum';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { Availability } from '../../../availabilities/domain/entities/availability.entity';
import { DayOfWeek } from '../../../availabilities/domain/enums/day-of-week.enum';
function make(
  status = Status.RESERVED,
  process: number | null = 31,
  professional = 42,
) {
  return new Appointment(
    3,
    professional,
    25,
    new Date('2026-10-19T00:00Z'),
    '09:00',
    '09:30',
    status,
    new Date('2026-10-01T10:00Z'),
    new Date('2026-10-01T10:00Z'),
    5,
    process,
    1,
  );
}
const block = (duration = 30) =>
  new Availability(
    11,
    42,
    DayOfWeek.MONDAY,
    '09:00',
    '12:00',
    duration,
    new Date('2026-10-01T00:00Z'),
    new Date('2026-10-31T00:00Z'),
  );
describe('RescheduleAppointmentService without PostgreSQL', () => {
  let original: Appointment | null;
  const requireProcess = jest.fn<Promise<void>, []>(),
    mark = jest.fn<Promise<void>, []>(),
    create = jest.fn<Promise<Appointment>, [Appointment]>();
  const availabilities = { findByProfessionalAndDay: jest.fn() },
    appointments = { findByProfessionalAndDate: jest.fn() };
  const clock = { now: jest.fn(() => new Date('2026-10-18T12:00Z')) };
  const transaction = { run: jest.fn() };
  const service = new RescheduleAppointmentService(transaction, clock);
  const dto = { date: '2026-10-19', startTime: '09:30' };
  beforeEach(() => {
    jest.clearAllMocks();
    original = make();
    clock.now.mockReturnValue(new Date('2026-10-18T12:00Z'));
    requireProcess.mockResolvedValue();
    mark.mockResolvedValue();
    availabilities.findByProfessionalAndDay.mockResolvedValue([block()]);
    appointments.findByProfessionalAndDate.mockResolvedValue([]);
    create.mockImplementation((a) =>
      Promise.resolve(
        new Appointment(
          77,
          a.professionalId,
          a.patientId,
          a.date,
          a.startTime,
          a.endTime,
          a.status,
          new Date(),
          new Date(),
          a.createdByUserId,
          a.therapeuticProcessId,
          a.rescheduledFromId,
        ),
      ),
    );
    transaction.run.mockImplementation(
      (
        _p: number,
        _id: number,
        _date: string,
        work: (c: RescheduleAppointmentContext) => Promise<unknown>,
      ) =>
        work({
          appointment: original,
          requireOriginalActiveProcess: requireProcess,
          markRescheduled: mark,
          createReplacement: create,
          availabilities,
          appointments,
        }),
    );
  });
  it.each([Status.RESERVED, Status.CONFIRMED])(
    'creates a linked RESERVED successor from %s without altering identity or old audit',
    async (status) => {
      original = make(status);
      const before = { ...original };
      await expect(service.execute(42, 7, 3, dto)).resolves.toEqual({
        originalAppointmentId: 3,
        appointment: {
          id: 77,
          patientId: 25,
          date: dto.date,
          startTime: '09:30',
          endTime: '10:00',
          status: Status.RESERVED,
        },
      });
      expect(transaction.run).toHaveBeenCalledWith(
        42,
        3,
        dto.date,
        expect.any(Function),
      );
      expect(create.mock.calls[0][0]).toMatchObject({
        professionalId: 42,
        patientId: 25,
        therapeuticProcessId: 31,
        rescheduledFromId: 3,
        createdByUserId: 7,
        status: Status.RESERVED,
      });
      expect(original).toEqual(before);
      expect(original.rescheduledFromId).toBe(1);
      expect(mark.mock.invocationCallOrder[0]).toBeLessThan(
        create.mock.invocationCallOrder[0],
      );
    },
  );
  it.each([
    Status.CANCELLED,
    Status.ATTENDED,
    Status.NOT_ATTENDED,
    Status.RESCHEDULED,
  ])('rejects %s and repeated rescheduling without writing', async (status) => {
    original = make(status);
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(mark).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it.each([null, make(Status.RESERVED, 31, 99)])(
    'returns generic 404 for missing or foreign original %#',
    async (value) => {
      original = value;
      await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
        code: 'appointment-not-found',
        message: 'Turno no encontrado o no disponible',
      });
      expect(requireProcess).not.toHaveBeenCalled();
    },
  );
  it('rejects NULL process and never selects a replacement process', async () => {
    original = make(Status.RESERVED, null);
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(requireProcess).not.toHaveBeenCalled();
  });
  it('rejects closed or incompatible process before writes', async () => {
    requireProcess.mockRejectedValue(
      new AppointmentException(
        'process-conflict',
        'El turno no admite reprogramacion',
      ),
    );
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'process-conflict',
    });
    expect(mark).not.toHaveBeenCalled();
  });
  it('rejects identical interval', async () => {
    await expect(
      service.execute(42, 7, 3, { ...dto, startTime: '09:00' }),
    ).rejects.toMatchObject({ code: 'invalid-state' });
    expect(mark).not.toHaveBeenCalled();
  });
  it.each([15, 60])(
    'rejects a destination grid with duration %s',
    async (duration) => {
      availabilities.findByProfessionalAndDay.mockResolvedValue([
        block(duration),
      ]);
      await expect(
        service.execute(42, 7, 3, { ...dto, startTime: '10:00' }),
      ).rejects.toMatchObject({ code: 'invalid-state' });
      expect(mark).not.toHaveBeenCalled();
    },
  );
  it('rejects absent destination availability with 409', async () => {
    availabilities.findByProfessionalAndDay.mockResolvedValue([]);
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'invalid-state',
    });
  });
  it('rejects ambiguity even when one cell has the original duration', async () => {
    availabilities.findByProfessionalAndDay.mockResolvedValue([
      block(30),
      block(60),
    ]);
    await expect(
      service.execute(42, 7, 3, { ...dto, startTime: '10:00' }),
    ).rejects.toMatchObject({ code: 'ambiguous' });
  });
  it('rejects another occupied appointment and accepts adjacency', async () => {
    appointments.findByProfessionalAndDate.mockResolvedValue([
      new Appointment(
        8,
        42,
        25,
        new Date('2026-10-19T00:00Z'),
        '09:30',
        '10:00',
        Status.RESERVED,
        null,
        null,
        7,
        31,
      ),
    ]);
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'occupied',
    });
    expect(mark).not.toHaveBeenCalled();
  });
  it('excludes only the locked original from the occupancy calculation', async () => {
    appointments.findByProfessionalAndDate.mockResolvedValue([make()]);
    await expect(service.execute(42, 7, 3, dto)).resolves.toMatchObject({
      originalAppointmentId: 3,
    });
  });
  it('rechecks the clock after blocking queries before UPDATE', async () => {
    clock.now
      .mockReturnValueOnce(new Date('2026-10-18T12:00Z'))
      .mockReturnValue(new Date('2026-10-19T12:00Z'));
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(mark).not.toHaveBeenCalled();
  });
  it('propagates failure after INSERT to the transaction owner for rollback', async () => {
    clock.now
      .mockReturnValueOnce(new Date('2026-10-18T12:00Z'))
      .mockReturnValueOnce(new Date('2026-10-18T12:00Z'))
      .mockReturnValue(new Date('2026-10-19T12:00Z'));
    await expect(service.execute(42, 7, 3, dto)).rejects.toMatchObject({
      code: 'invalid-state',
    });
    expect(mark).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it.each([0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid IDs %s before transaction',
    async (id) => {
      await expect(service.execute(42, 7, id, dto)).rejects.toMatchObject({
        code: 'invalid',
      });
      expect(transaction.run).not.toHaveBeenCalled();
    },
  );
  it.each([
    { date: '2026-02-30', startTime: '09:30' },
    { date: '2026-10-19', startTime: '24:00' },
  ])('rejects invalid civil inputs %p', async (value) => {
    await expect(service.execute(42, 7, 3, value)).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(transaction.run).not.toHaveBeenCalled();
  });

  it('preserves a chain through two successive reschedulings without changing earlier links', async () => {
    await service.execute(42, 7, 3, dto);
    const middle = (await create.mock.results[0].value) as Appointment;
    original = middle;
    create.mockImplementation((a) =>
      Promise.resolve(
        new Appointment(
          88,
          a.professionalId,
          a.patientId,
          a.date,
          a.startTime,
          a.endTime,
          a.status,
          new Date(),
          new Date(),
          a.createdByUserId,
          a.therapeuticProcessId,
          a.rescheduledFromId,
        ),
      ),
    );
    const response = await service.execute(42, 7, 77, {
      ...dto,
      startTime: '10:00',
    });
    expect(middle.rescheduledFromId).toBe(3);
    expect(response.originalAppointmentId).toBe(77);
    expect(create.mock.calls[1][0].rescheduledFromId).toBe(77);
    expect(response.appointment.id).toBe(88);
  });

  it('permits a new interval overlapping only the locked original, without excluding another appointment', async () => {
    availabilities.findByProfessionalAndDay.mockResolvedValue([
      new Availability(
        11,
        42,
        DayOfWeek.MONDAY,
        '09:15',
        '11:15',
        30,
        new Date('2026-10-01T00:00Z'),
        new Date('2026-10-31T00:00Z'),
      ),
    ]);
    appointments.findByProfessionalAndDate.mockResolvedValue([make()]);
    await expect(
      service.execute(42, 7, 3, { ...dto, startTime: '09:15' }),
    ).resolves.toMatchObject({
      appointment: { startTime: '09:15', endTime: '09:45' },
    });
    expect(mark.mock.invocationCallOrder[0]).toBeLessThan(
      create.mock.invocationCallOrder[0],
    );
  });
});
