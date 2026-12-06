import { DataSource, EntityManager } from 'typeorm';
import {
  TypeOrmAppointmentTransaction,
  appointmentExclusionConstraint,
} from './typeorm-appointment.transaction';
import { UnconfiguredPatientAccessFactory } from './patient-access.factory';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { TypeOrmAppointmentRepository } from '../repositories/typeorm-appointment.repository';
import { TypeOrmPatientAccessFactory } from './typeorm-patient-access.factory';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';
import { AvailabilityOrmEntity } from '../../../availabilities/infrastructure/persistence/availability.orm-entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { Appointment } from '../../domain/entities/appointment.entity';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { databaseEntities } from '../../../../database/entities';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';

describe('TypeOrmAppointmentTransaction', () => {
  const professional = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const builder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const manager = {
    getRepository: jest.fn((entity: unknown) => ({
      createQueryBuilder: () =>
        entity === Profesional ? professional : builder,
    })),
  };
  const dataSource = { transaction: jest.fn() };
  const factory = new UnconfiguredPatientAccessFactory();
  const adapter = new TypeOrmAppointmentTransaction(
    dataSource as unknown as DataSource,
    factory,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    professional.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    dataSource.transaction.mockImplementation(
      (_level: string, work: (manager: EntityManager) => Promise<unknown>) =>
        work(manager as unknown as EntityManager),
    );
  });
  it('locks availability and binds repositories to the transaction manager', async () => {
    await adapter.run(42, '2026-11-09', async (context) => {
      expect(context.appointments).toBeInstanceOf(TypeOrmAppointmentRepository);
      expect(await context.patientAccess.resolveForBooking(25, 42)).toBeNull();
    });
    expect(dataSource.transaction).toHaveBeenCalledWith(
      'READ COMMITTED',
      expect.any(Function),
    );
    expect(builder.setLock).toHaveBeenCalledWith('pessimistic_read');
    expect(builder.where).toHaveBeenCalledWith(expect.any(String), {
      professionalId: 42,
    });
    expect(builder.orderBy).toHaveBeenCalledWith('availability.id', 'ASC');
    expect(manager.getRepository).toHaveBeenCalledTimes(4);
    expect(professional.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['professional'],
    );
    expect(professional.getOne.mock.invocationCallOrder[0]).toBeLessThan(
      builder.getMany.mock.invocationCallOrder[0],
    );
  });
  it.each([
    null,
    { idProfesional: 42, fechaBaja: new Date('2026-11-01') },
    { idProfesional: 42 },
    { idProfesional: 99, fechaBaja: null },
  ])(
    'rejects an absent, inactive or inconsistent locked professional: %p',
    async (row) => {
      professional.getOne.mockResolvedValue(row);
      const work = jest.fn();
      await expect(adapter.run(42, '2026-11-09', work)).rejects.toMatchObject({
        code: 'professional-unavailable',
        message: 'No tiene un profesional habilitado asociado',
      });
      expect(work).not.toHaveBeenCalled();
      expect(builder.getMany).not.toHaveBeenCalled();
    },
  );
  it('revalidates deactivation after a controlled lock wait before agenda/work', async () => {
    let release!: (
      row: { idProfesional: number; fechaBaja: Date | null } | null,
    ) => void;
    professional.getOne.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const work = jest.fn();
    const pending = adapter.run(42, '2026-11-09', work);
    expect(work).not.toHaveBeenCalled();
    expect(builder.getMany).not.toHaveBeenCalled();
    release({ idProfesional: 42, fechaBaja: new Date('2026-11-01') });
    await expect(pending).rejects.toMatchObject({
      code: 'professional-unavailable',
    });
    expect(work).not.toHaveBeenCalled();
    expect(builder.getMany).not.toHaveBeenCalled();
  });
  it('can continue if the row returned after a controlled wait remains enabled', async () => {
    let release!: (row: { idProfesional: number; fechaBaja: null }) => void;
    professional.getOne.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const work = jest.fn().mockResolvedValue('booked');
    const pending = adapter.run(42, '2026-11-09', work);
    expect(work).not.toHaveBeenCalled();
    release({ idProfesional: 42, fechaBaja: null });
    await expect(pending).resolves.toBe('booked');
    expect(work).toHaveBeenCalledTimes(1);
  });
  it('sanitizes errors acquiring the professional lock without running work', async () => {
    professional.getOne.mockRejectedValue(
      new Error('PRIVATE_PROFESSIONAL_SQL'),
    );
    const work = jest.fn();
    await expect(adapter.run(42, '2026-11-09', work)).rejects.toMatchObject({
      code: 'persistence',
      message: 'No se pudo registrar el turno. Intente nuevamente',
    });
    expect(work).not.toHaveBeenCalled();
    expect(builder.getMany).not.toHaveBeenCalled();
  });
  it('keeps real patient access closed', async () => {
    expect(
      await factory
        .create(manager as unknown as EntityManager)
        .resolveForBooking(25, 42),
    ).toBeNull();
  });
  it('throws domain errors out of the transaction callback for rollback', async () => {
    const error = new AppointmentException(
      'patient-not-found',
      'Paciente no encontrado',
    );
    await expect(
      adapter.run(42, '2026-11-09', () => Promise.reject(error)),
    ).rejects.toBe(error);
  });
  it('translates the named exclusion violation after transaction rollback', async () => {
    dataSource.transaction.mockRejectedValue({
      driverError: {
        code: '23P01',
        constraint: appointmentExclusionConstraint,
        detail: 'private SQL data',
      },
    });
    await expect(
      adapter.run(42, '2026-11-09', () => Promise.resolve()),
    ).rejects.toMatchObject({ code: 'occupied' });
  });
  it.each([
    { code: '23P01', constraint: 'another_constraint' },
    { code: '23503', detail: 'private patient' },
    { message: 'secret SQL' },
  ])('sanitizes persistence failures: %p', async (failure) => {
    dataSource.transaction.mockRejectedValue(failure);
    await expect(
      adapter.run(42, '2026-11-09', () => Promise.resolve()),
    ).rejects.toMatchObject({
      code: 'persistence',
      message: 'No se pudo registrar el turno. Intente nuevamente',
    });
  });
});

describe('Real process factory with controlled transaction dependencies', () => {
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
    getMany: jest.fn().mockResolvedValue([]),
  };
  const process = {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getRawMany: jest.fn(),
  };
  const appointments = { save: jest.fn() };
  const manager = {
    queryRunner: { isTransactionActive: true },
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Profesional)
        return { createQueryBuilder: () => professional };
      if (entity === AvailabilityOrmEntity)
        return { createQueryBuilder: () => availability };
      if (entity === TherapeuticProcessOrmEntity)
        return { createQueryBuilder: () => process };
      if (entity === AppointmentOrmEntity) return appointments;
      throw new Error('Unexpected entity');
    }),
  };
  const commits = jest.fn(),
    rollbacks = jest.fn();
  const source = {
    transaction: jest.fn(
      async (
        _level: string,
        work: (manager: EntityManager) => Promise<unknown>,
      ) => {
        try {
          const result = await work(manager as unknown as EntityManager);
          commits();
          return result;
        } catch (error) {
          rollbacks();
          throw error;
        }
      },
    ),
  };
  const adapter = new TypeOrmAppointmentTransaction(
    source as unknown as DataSource,
    new TypeOrmPatientAccessFactory(),
  );
  const work = (
    context: import('../../application/ports/appointment-transaction').AppointmentTransactionContext,
  ) =>
    context.patientAccess.resolveForBooking(25, 42).then((resolved) => {
      if (!resolved)
        throw new AppointmentException(
          'patient-not-found',
          'Paciente no encontrado o no disponible',
        );
      return context.appointments.save(
        new Appointment(
          null,
          resolved.professionalId,
          resolved.patientId,
          new Date('2026-11-09T00:00:00Z'),
          '09:00',
          '09:30',
          AppointmentStatus.RESERVED,
          null,
          null,
          7,
          resolved.therapeuticProcessId,
        ),
      );
    });
  beforeEach(() => {
    jest.clearAllMocks();
    professional.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    process.getRawMany.mockResolvedValue([
      {
        therapeuticProcessId: 31,
        patientId: 25,
        professionalId: 42,
        stateId: 1,
      },
    ]);
    appointments.save.mockImplementation((row: AppointmentOrmEntity) =>
      Promise.resolve({ ...row, id: 77, date: '2026-11-09' }),
    );
  });
  it('uses the same manager for locking, process resolution and persistence', async () => {
    const result = await adapter.run(42, '2026-11-09', work);
    expect(result.therapeuticProcessId).toBe(31);
    expect(manager.getRepository).toHaveBeenCalledWith(
      TherapeuticProcessOrmEntity,
    );
    expect(manager.getRepository).toHaveBeenCalledWith(AppointmentOrmEntity);
    expect(appointments.save).toHaveBeenCalledWith(
      expect.objectContaining({
        therapeuticProcessId: 31,
        professionalId: 42,
        patientId: 25,
      }),
    );
    expect(commits).toHaveBeenCalledTimes(1);
    expect(rollbacks).not.toHaveBeenCalled();
  });
  it('rolls back an unavailable professional before process lookup or persistence', async () => {
    professional.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: new Date('2026-11-01'),
    });
    await expect(adapter.run(42, '2026-11-09', work)).rejects.toMatchObject({
      code: 'professional-unavailable',
    });
    expect(process.getRawMany).not.toHaveBeenCalled();
    expect(appointments.save).not.toHaveBeenCalled();
    expect(rollbacks).toHaveBeenCalledTimes(1);
    expect(commits).not.toHaveBeenCalled();
  });
  it('rolls back and performs no save when resolution is ambiguous', async () => {
    const row = {
      therapeuticProcessId: 31,
      patientId: 25,
      professionalId: 42,
      stateId: 1,
    };
    process.getRawMany.mockResolvedValue([
      row,
      { ...row, therapeuticProcessId: 32 },
    ]);
    await expect(adapter.run(42, '2026-11-09', work)).rejects.toMatchObject({
      code: 'process-conflict',
    });
    expect(appointments.save).not.toHaveBeenCalled();
    expect(rollbacks).toHaveBeenCalledTimes(1);
    expect(commits).not.toHaveBeenCalled();
  });
  it('sanitizes a process query failure after rollback', async () => {
    process.getRawMany.mockRejectedValue(new Error('PRIVATE_SQL_SENTINEL'));
    await expect(adapter.run(42, '2026-11-09', work)).rejects.toMatchObject({
      code: 'persistence',
      message: 'No se pudo registrar el turno. Intente nuevamente',
    });
    expect(appointments.save).not.toHaveBeenCalled();
    expect(rollbacks).toHaveBeenCalledTimes(1);
  });
});

class ProfessionalLockMetadataSource extends DataSource {
  inspect(): Promise<void> {
    return this.buildMetadatas();
  }
}
describe('Professional lock SQL without a PostgreSQL connection', () => {
  it('generates a minimal own-row FOR SHARE query without joins or skipped locks', async () => {
    const source = new ProfessionalLockMetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      synchronize: false,
    });
    await source.inspect();
    const runner = source.createQueryRunner();
    Object.defineProperty(runner, 'isTransactionActive', {
      value: true,
      writable: true,
      configurable: true,
    });
    try {
      const professionalRepo = runner.manager.getRepository(Profesional);
      const professionalBuilder =
        professionalRepo.createQueryBuilder('professional');
      jest
        .spyOn(professionalRepo, 'createQueryBuilder')
        .mockReturnValue(professionalBuilder);
      const activeProfessional = Object.assign(new Profesional(), {
        idProfesional: 42,
        fechaBaja: null,
      });
      jest
        .spyOn(professionalBuilder, 'getOne')
        .mockResolvedValue(activeProfessional);
      const availabilityRepo = runner.manager.getRepository(
        AvailabilityOrmEntity,
      );
      const availabilityBuilder =
        availabilityRepo.createQueryBuilder('availability');
      jest
        .spyOn(availabilityRepo, 'createQueryBuilder')
        .mockReturnValue(availabilityBuilder);
      jest.spyOn(availabilityBuilder, 'getMany').mockResolvedValue([]);
      const controlled = {
        transaction: async (
          _level: string,
          work: (manager: EntityManager) => Promise<unknown>,
        ) => work(runner.manager),
      };
      const adapter = new TypeOrmAppointmentTransaction(
        controlled as unknown as DataSource,
        new UnconfiguredPatientAccessFactory(),
      );
      await adapter.run(42, '2026-11-09', () => Promise.resolve(undefined));
      const [sql, parameters] = professionalBuilder.getQueryAndParameters();
      expect(sql).toContain('FOR SHARE OF professional');
      expect(sql).toContain('"professional"."idProfesional"');
      expect(sql).toContain('"professional"."fechaBaja"');
      expect(parameters).toEqual([42]);
      expect(sql).not.toMatch(/JOIN|DISTINCT|SKIP LOCKED|NOWAIT/);
      expect(sql).not.toContain('contrasena');
      expect(source.isInitialized).toBe(false);
      expect(runner.isTransactionActive).toBe(true);
    } finally {
      Object.defineProperty(runner, 'isTransactionActive', { value: false });
      await runner.release();
    }
  });
});
