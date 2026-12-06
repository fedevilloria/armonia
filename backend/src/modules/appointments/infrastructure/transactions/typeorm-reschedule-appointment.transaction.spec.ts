import { DataSource, EntityManager } from 'typeorm';
import { TypeOrmRescheduleAppointmentTransaction } from './typeorm-reschedule-appointment.transaction';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { AvailabilityOrmEntity } from '../../../availabilities/infrastructure/persistence/availability.orm-entity';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as Status } from '../../domain/enums/appointment-status.enum';
import { RescheduleAppointmentContext } from '../../application/ports/reschedule-appointment-transaction';
describe('Rescheduling adapter: simulated transaction control, not PostgreSQL evidence', () => {
  let current: AppointmentOrmEntity,
    inserted: Partial<AppointmentOrmEntity>[],
    changes: { status: Status; updatedAt: () => string };
  const professional = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const availability = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getMany: jest.fn(),
  };
  const process = {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getRawOne: jest.fn(),
  };
  const appointment = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  interface UpdateBuilder {
    update: jest.Mock;
    set: jest.Mock<UpdateBuilder, [typeof changes]>;
    where: jest.Mock;
    returning: jest.Mock;
    execute: jest.Mock;
  }
  const update: UpdateBuilder = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn<UpdateBuilder, [typeof changes]>((value) => {
      changes = value;
      return update;
    }),
    where: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn(),
  };
  const runner = { isTransactionActive: true };
  const repository = {
    manager: { queryRunner: runner },
    createQueryBuilder: (alias?: string) => (alias ? appointment : update),
    save: jest.fn(),
  };
  const manager = {
    queryRunner: runner,
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Profesional)
        return { createQueryBuilder: () => professional };
      if (entity === AvailabilityOrmEntity)
        return { createQueryBuilder: () => availability };
      if (entity === TherapeuticProcessOrmEntity)
        return { createQueryBuilder: () => process };
      if (entity === AppointmentOrmEntity) return repository;
      throw new Error('UNEXPECTED_REPOSITORY');
    }),
  };
  const source = { transaction: jest.fn() };
  const adapter = new TypeOrmRescheduleAppointmentTransaction(
    source as unknown as DataSource,
  );
  const replacement = () =>
    new Appointment(
      null,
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
      3,
    );
  const complete = async (c: RescheduleAppointmentContext) => {
    await c.requireOriginalActiveProcess();
    await c.markRescheduled();
    return c.createReplacement(replacement());
  };
  beforeEach(() => {
    jest.clearAllMocks();
    inserted = [];
    runner.isTransactionActive = true;
    current = Object.assign(new AppointmentOrmEntity(), {
      id: 3,
      professionalId: 42,
      patientId: 25,
      therapeuticProcessId: 31,
      rescheduledFromId: 1,
      date: '2026-10-19',
      startTime: '09:00:00',
      endTime: '09:30:00',
      status: Status.RESERVED,
      createdByUserId: 5,
      createdAt: new Date('2026-10-01T10:00Z'),
      updatedAt: new Date('2026-10-01T10:00Z'),
    });
    professional.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    availability.getMany.mockResolvedValue([]);
    process.getRawOne.mockResolvedValue({
      id: 31,
      patientId: 25,
      professionalId: 42,
      state: 1,
    });
    appointment.getOne.mockImplementation(() =>
      Promise.resolve({ ...current }),
    );
    update.execute.mockImplementation(() => {
      current.status = changes.status;
      current.updatedAt = new Date('2026-10-18T12:00Z');
      return Promise.resolve({
        affected: 1,
        raw: [{ updated_at: current.updatedAt }],
      });
    });
    repository.save.mockImplementation((row: Partial<AppointmentOrmEntity>) => {
      inserted.push(row);
      return Promise.resolve({
        ...row,
        id: 77,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    source.transaction.mockImplementation(
      async (_level: string, work: (m: EntityManager) => Promise<unknown>) => {
        const snapshot = { ...current };
        const length = inserted.length;
        runner.isTransactionActive = true;
        try {
          return await work(manager as unknown as EntityManager);
        } catch (error) {
          current = Object.assign(new AppointmentOrmEntity(), snapshot);
          inserted.length = length;
          throw error;
        } finally {
          runner.isTransactionActive = false;
        }
      },
    );
  });
  it('uses one manager, deterministic locks and exact original process; preserves chain and original audit', async () => {
    const before = { ...current };
    const saved = await adapter.run(42, 3, '2026-10-19', complete);
    expect(source.transaction).toHaveBeenCalledWith(
      'READ COMMITTED',
      expect.any(Function),
    );
    expect(manager.getRepository.mock.calls.map((call) => call[0])).toEqual([
      Profesional,
      AppointmentOrmEntity,
      AvailabilityOrmEntity,
      AvailabilityOrmEntity,
      TherapeuticProcessOrmEntity,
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
    expect(availability.setLock).toHaveBeenCalledWith('pessimistic_read');
    expect(availability.orderBy).toHaveBeenCalledWith('availability.id', 'ASC');
    expect(process.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['process'],
    );
    expect(professional.getOne.mock.invocationCallOrder[0]).toBeLessThan(
      appointment.getOne.mock.invocationCallOrder[0],
    );
    expect(appointment.getOne.mock.invocationCallOrder[0]).toBeLessThan(
      availability.getMany.mock.invocationCallOrder[0],
    );
    expect(availability.getMany.mock.invocationCallOrder[0]).toBeLessThan(
      process.getRawOne.mock.invocationCallOrder[0],
    );
    expect(process.where).toHaveBeenCalledWith(
      'process.idProcesoTerapeutico = :id',
      { id: 31 },
    );
    expect(process.andWhere).toHaveBeenCalledWith(
      'process.idPaciente = :patientId',
      { patientId: 25 },
    );
    expect(process.andWhere).toHaveBeenCalledWith(
      'process.idProfesional = :professionalId',
      { professionalId: 42 },
    );
    expect(process.andWhere).toHaveBeenCalledWith(
      'process.idEstadoProcesoTerapeutico = :active',
      { active: 1 },
    );
    expect(Object.keys(changes)).toEqual(['status', 'updatedAt']);
    expect(current).toEqual({
      ...before,
      status: Status.RESCHEDULED,
      updatedAt: new Date('2026-10-18T12:00Z'),
    });
    expect(saved).toMatchObject({
      id: 77,
      rescheduledFromId: 3,
      therapeuticProcessId: 31,
      professionalId: 42,
      patientId: 25,
      createdByUserId: 7,
    });
    expect(current.rescheduledFromId).toBe(1);
  });
  it.each([
    null,
    { idProfesional: 42, fechaBaja: new Date() },
    { idProfesional: 99, fechaBaja: null },
  ])('rejects inactive/unresolved professional %#', async (row) => {
    professional.getOne.mockResolvedValue(row);
    await expect(
      adapter.run(42, 3, '2026-10-19', complete),
    ).rejects.toMatchObject({ code: 'professional-unavailable' });
    expect(appointment.getOne).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    { id: 31, patientId: 25, professionalId: 42, state: 2 },
    { id: 31, patientId: 25, professionalId: 42, state: 3 },
    { id: 31, patientId: 25, professionalId: 42, state: 4 },
    { id: 99, patientId: 25, professionalId: 42, state: 1 },
    { id: 31, patientId: 99, professionalId: 42, state: 1 },
    { id: 31, patientId: 25, professionalId: 99, state: 1 },
  ])(
    'rejects closed/mismatched process %# without marking original',
    async (row) => {
      process.getRawOne.mockResolvedValue(row);
      await expect(
        adapter.run(42, 3, '2026-10-19', complete),
      ).rejects.toMatchObject({ code: 'process-conflict' });
      expect(update.execute).not.toHaveBeenCalled();
      expect(inserted).toHaveLength(0);
    },
  );
  it('does not look at another professional process when original is missing', async () => {
    appointment.getOne.mockResolvedValue(null);
    await expect(
      adapter.run(42, 3, '2026-10-19', () =>
        Promise.reject(Object.assign(new Error('not found'), { code: 'test' })),
      ),
    ).rejects.toMatchObject({ code: 'persistence' });
    expect(process.getRawOne).not.toHaveBeenCalled();
    expect(availability.getMany).not.toHaveBeenCalled();
  });
  it('rejects writes unless original process was checked first', async () => {
    await expect(
      adapter.run(42, 3, '2026-10-19', (c) => c.markRescheduled()),
    ).rejects.toMatchObject({ code: 'invalid-state' });
    expect(update.execute).not.toHaveBeenCalled();
  });
  it('rolls back simulated UPDATE when INSERT fails and sanitizes original driver error', async () => {
    const before = { ...current };
    repository.save.mockRejectedValue(new Error('SQL secret parameters'));
    await expect(
      adapter.run(42, 3, '2026-10-19', complete),
    ).rejects.toMatchObject({
      code: 'persistence',
      message: 'No se pudo reprogramar el turno. Intente nuevamente',
    });
    expect(update.execute).toHaveBeenCalledTimes(1);
    expect(current).toEqual(before);
    expect(inserted).toHaveLength(0);
  });
  it('rolls back both simulated writes if callback fails after INSERT', async () => {
    const before = { ...current };
    await expect(
      adapter.run(42, 3, '2026-10-19', async (c) => {
        await complete(c);
        throw new Error('after insert');
      }),
    ).rejects.toMatchObject({ code: 'persistence' });
    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(current).toEqual(before);
    expect(inserted).toHaveLength(0);
  });
  it.each([
    [
      { code: '23P01', constraint: 'EX_appointments_professional_time' },
      'occupied',
    ],
    [
      { code: '23505', constraint: 'UQ_appointments_rescheduled_from' },
      'invalid-state',
    ],
    [{ code: '23505', constraint: 'other' }, 'persistence'],
    [{ code: '40P01' }, 'persistence'],
  ])(
    'maps only reviewed PostgreSQL error identities %p',
    async (error, code) => {
      repository.save.mockRejectedValue({ driverError: error });
      await expect(
        adapter.run(42, 3, '2026-10-19', complete),
      ).rejects.toMatchObject({ code });
      expect(current.status).toBe(Status.RESERVED);
    },
  );
  it('does not allow a second replacement within one transaction', async () => {
    await expect(
      adapter.run(42, 3, '2026-10-19', async (c) => {
        await complete(c);
        return c.createReplacement(replacement());
      }),
    ).rejects.toMatchObject({ code: 'invalid-state' });
    expect(inserted).toHaveLength(0);
    expect(current.status).toBe(Status.RESERVED);
  });

  it.each(['09:00:15', '09:00:00.5'])(
    'rejects non-minute historical time %s instead of silently changing duration',
    async (time) => {
      current.startTime = time;
      await expect(
        adapter.run(42, 3, '2026-10-19', complete),
      ).rejects.toMatchObject({ code: 'invalid-state' });
      expect(process.getRawOne).not.toHaveBeenCalled();
      expect(update.execute).not.toHaveBeenCalled();
    },
  );
});
