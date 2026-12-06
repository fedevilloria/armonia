import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import { DataSource, type EntityManager } from 'typeorm';
import { TypeOrmAttendanceAppointmentTransaction } from './typeorm-attendance-appointment.transaction';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';

describe('Attendance transaction without PostgreSQL', () => {
  const professional = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const appointment = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const update = {
    update: jest.fn().mockReturnThis(),
    set: jest
      .fn<unknown, [{ status: string; updatedAt: () => string }]>()
      .mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn(),
  };
  const queryRunner = { isTransactionActive: true };
  const repository = {
    manager: { queryRunner },
    createQueryBuilder: jest.fn((alias?: string) =>
      alias ? appointment : update,
    ),
  };
  const manager = {
    queryRunner,
    getRepository: jest.fn((entity: unknown) =>
      entity === Profesional
        ? { createQueryBuilder: () => professional }
        : repository,
    ),
  };
  const source = { transaction: jest.fn() };
  const adapter = new TypeOrmAttendanceAppointmentTransaction(
    source as unknown as DataSource,
  );
  const original = {
    id: 3,
    professionalId: 42,
    patientId: 25,
    date: '2026-10-19',
    startTime: '09:00:00',
    endTime: '09:30:00',
    status: 'RESERVED',
    therapeuticProcessId: null,
    rescheduledFromId: 2,
    createdByUserId: 7,
    createdAt: new Date('2026-10-01T10:00Z'),
    updatedAt: new Date('2026-10-01T10:00Z'),
  };
  beforeEach(() => {
    jest.clearAllMocks();
    queryRunner.isTransactionActive = true;
    professional.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    appointment.getOne.mockResolvedValue({ ...original });
    update.execute.mockResolvedValue({
      affected: 1,
      raw: [{ updated_at: new Date('2026-10-18T12:00Z') }],
    });
    source.transaction.mockImplementation(
      (_level: string, work: (m: EntityManager) => Promise<unknown>) =>
        work(manager as unknown as EntityManager),
    );
  });
  it('locks professional then owned appointment and uses only the supplied manager', async () => {
    const result = await adapter.run(42, 3, (c) =>
      c.record(AppointmentStatus.ATTENDED),
    );
    expect(source.transaction).toHaveBeenCalledWith(
      'READ COMMITTED',
      expect.any(Function),
    );
    expect(manager.getRepository.mock.calls).toEqual([
      [Profesional],
      [AppointmentOrmEntity],
    ]);
    expect(professional.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['professional'],
    );
    expect(appointment.setLock).toHaveBeenCalledWith(
      'pessimistic_write',
      undefined,
      ['appointment'],
    );
    expect(appointment.where).toHaveBeenCalledWith(expect.any(String), {
      id: 3,
      professionalId: 42,
    });
    expect(appointment.addSelect).toHaveBeenCalledWith(
      'appointment.therapeuticProcessId',
    );
    expect(professional.getOne.mock.invocationCallOrder[0]).toBeLessThan(
      appointment.getOne.mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({
      professionalId: 42,
      patientId: 25,
      therapeuticProcessId: null,
      rescheduledFromId: 2,
      createdByUserId: 7,
      createdAt: original.createdAt,
      date: new Date('2026-10-19T00:00Z'),
      startTime: '09:00',
      endTime: '09:30',
      status: 'ATTENDED',
    });
    const changes = update.set.mock.calls[0][0];
    expect(Object.keys(changes).sort()).toEqual(['status', 'updatedAt']);
    expect(changes.updatedAt()).toBe('CURRENT_TIMESTAMP');
    expect(update.where).toHaveBeenCalledWith(expect.any(String), {
      id: 3,
      professionalId: 42,
      status: 'RESERVED',
    });
  });
  it.each([
    null,
    { idProfesional: 42, fechaBaja: new Date() },
    { idProfesional: 99, fechaBaja: null },
  ])(
    'rejects invalid professional before reading an appointment %p',
    async (row) => {
      professional.getOne.mockResolvedValue(row);
      await expect(
        adapter.run(42, 3, (c) => c.record(AppointmentStatus.ATTENDED)),
      ).rejects.toMatchObject({ code: 'professional-unavailable' });
      expect(appointment.getOne).not.toHaveBeenCalled();
      expect(update.execute).not.toHaveBeenCalled();
    },
  );
  it('returns a missing owned row to the use case without querying another owner', async () => {
    appointment.getOne.mockResolvedValue(null);
    await adapter.run(42, 3, (c) => {
      expect(c.appointment).toBeNull();
      return Promise.resolve();
    });
    expect(update.execute).not.toHaveBeenCalled();
  });
  it('rejects a manager outside a transaction', async () => {
    queryRunner.isTransactionActive = false;
    await expect(
      adapter.run(42, 3, (c) => c.record(AppointmentStatus.ATTENDED)),
    ).rejects.toMatchObject({
      code: 'persistence',
    });
    expect(appointment.getOne).not.toHaveBeenCalled();
  });
  it.each([0, 2])(
    'rejects an unexpected affected-row count %s',
    async (affected) => {
      update.execute.mockResolvedValue({ affected, raw: [] });
      await expect(
        adapter.run(42, 3, (c) => c.record(AppointmentStatus.ATTENDED)),
      ).rejects.toMatchObject({ code: 'invalid-state' });
    },
  );
  it('requires an actual returned audit timestamp', async () => {
    update.execute.mockResolvedValue({ affected: 1, raw: [{}] });
    await expect(
      adapter.run(42, 3, (c) => c.record(AppointmentStatus.ATTENDED)),
    ).rejects.toMatchObject({
      code: 'persistence',
    });
  });
  it('rethrows domain errors so the TypeORM transaction can roll back', async () => {
    const error = new AppointmentException(
      'invalid-state',
      'El turno no admite cancelación',
    );
    await expect(adapter.run(42, 3, () => Promise.reject(error))).rejects.toBe(
      error,
    );
  });
  it('sanitizes a failure after an update and propagates rejection through the transaction boundary', async () => {
    let stored = 'RESERVED',
      rolledBack = false;
    update.execute.mockImplementation(() => {
      stored = 'ATTENDED';
      return Promise.resolve({
        affected: 1,
        raw: [{ updated_at: new Date() }],
      });
    });
    source.transaction.mockImplementation(
      async (_l: string, work: (m: EntityManager) => Promise<unknown>) => {
        const before = stored;
        try {
          return await work(manager as unknown as EntityManager);
        } catch (e) {
          stored = before;
          rolledBack = true;
          throw e;
        }
      },
    );
    await expect(
      adapter.run(42, 3, async (c) => {
        await c.record(AppointmentStatus.ATTENDED);
        throw new Error('private SQL and values');
      }),
    ).rejects.toMatchObject({
      code: 'persistence',
      message: 'No se pudo registrar la asistencia. Intente nuevamente',
    });
    expect(update.execute).toHaveBeenCalledTimes(1);
    expect(rolledBack).toBe(true);
    expect(stored).toBe('RESERVED');
  });
});
