import { Repository, type FindOneOptions, type FindManyOptions } from 'typeorm';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from './typeorm-appointment.repository';

describe('TypeOrmAppointmentRepository', () => {
  const row = {
    id: 3,
    professionalId: 42,
    patientId: 9,
    date: '2026-10-19',
    startTime: '09:00:00',
    endTime: '09:30:00',
    status: AppointmentStatus.RESERVED,
    createdAt: new Date('2026-10-18T12:00:00Z'),
    updatedAt: new Date('2026-10-18T12:00:00Z'),
    createdByUserId: 7,
    therapeuticProcessId: 31,
    rescheduledFromId: null,
  };
  const repository = {
    find: jest.fn<
      Promise<AppointmentOrmEntity[]>,
      [FindManyOptions<AppointmentOrmEntity>]
    >(),
    findOne: jest.fn<
      Promise<AppointmentOrmEntity | null>,
      [FindOneOptions<AppointmentOrmEntity>]
    >(),
    save: jest.fn<Promise<AppointmentOrmEntity>, [AppointmentOrmEntity]>(),
  };
  const adapter = new TypeOrmAppointmentRepository(
    repository as unknown as Repository<AppointmentOrmEntity>,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    repository.findOne.mockResolvedValue(row);
  });
  it('filters by owner, date and statuses and maps to the domain', async () => {
    repository.find.mockResolvedValue([row]);
    const result = await adapter.findByProfessionalAndDate(
      42,
      new Date('2026-10-19T00:00:00.000Z'),
      [AppointmentStatus.RESERVED],
    );
    const [options] = repository.find.mock.calls[0];
    expect(options.where).toMatchObject({
      professionalId: 42,
      date: '2026-10-19',
    });
    expect(options.where).toHaveProperty('status');
    expect(result[0]).toBeInstanceOf(Appointment);
    expect(result[0].startTime).toBe('09:00');
    expect(result[0].createdByUserId).toBe(7);
    expect(result[0].therapeuticProcessId).toBe(31);
    expect(result[0].createdAt).toEqual(row.createdAt);
    expect(result[0].updatedAt).toEqual(row.updatedAt);
    expect(result[0].date.getUTCDate()).toBe(19);
  });
  it.each([null, 3])(
    'preserves identifiers and values on save (%s)',
    async (id) => {
      repository.save.mockResolvedValue(row);
      const result = await adapter.save(
        new Appointment(
          id,
          42,
          9,
          new Date('2026-10-19T00:00:00.000Z'),
          '09:00',
          '09:30',
          AppointmentStatus.RESERVED,
          null,
          null,
          7,
          31,
        ),
      );
      if (id === null)
        expect(repository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            professionalId: 42,
            patientId: 9,
            therapeuticProcessId: 31,
            date: '2026-10-19',
          }),
        );
      const saved = repository.save.mock.calls[0][0];
      if (id === null) expect(saved).toBeInstanceOf(AppointmentOrmEntity);
      expect(saved.id).toBe(id === null ? undefined : id);
      expect(result.id).toBe(3);
      expect(result.therapeuticProcessId).toBe(31);
    },
  );

  it('reads legacy rows without a process without changing occupation', async () => {
    repository.find.mockResolvedValue([{ ...row, therapeuticProcessId: null }]);
    const [result] = await adapter.findByProfessionalAndDate(
      42,
      new Date('2026-10-19T00:00:00Z'),
      [AppointmentStatus.RESERVED],
    );
    expect(result.therapeuticProcessId).toBeNull();
    expect(result.status).toBe(AppointmentStatus.RESERVED);
  });
  it.each(['absent', 'undefined', 'null'])(
    'distinguishes unloaded and legacy process (%s), preserving updates',
    async (kind) => {
      const loaded = { ...row } as Partial<AppointmentOrmEntity>;
      if (kind === 'absent') delete loaded.therapeuticProcessId;
      else loaded.therapeuticProcessId = kind === 'null' ? null : undefined;
      repository.find.mockResolvedValue([loaded as AppointmentOrmEntity]);
      repository.findOne.mockResolvedValue({
        ...row,
        therapeuticProcessId: kind === 'null' ? null : 31,
      });
      repository.save.mockImplementation((value) =>
        Promise.resolve({
          ...row,
          ...value,
        }),
      );
      const [appointment] = await adapter.findByProfessionalAndDate(
        42,
        new Date('2026-10-19T00:00:00Z'),
        [AppointmentStatus.RESERVED],
      );
      expect(appointment.therapeuticProcessId).toBe(
        kind === 'null' ? null : undefined,
      );
      appointment.status = AppointmentStatus.CONFIRMED;
      const result = await adapter.save(appointment);
      const update = repository.save.mock.calls[0][0];
      for (const key of [
        'therapeuticProcessId',
        'professionalId',
        'patientId',
        'createdByUserId',
        'createdAt',
      ])
        expect(update).not.toHaveProperty(key);
      expect(result.therapeuticProcessId).toBe(kind === 'null' ? null : 31);
      expect(result.status).toBe(AppointmentStatus.CONFIRMED);
      expect(result.professionalId).toBe(42);
      expect(result.patientId).toBe(9);
      expect(result.createdByUserId).toBe(7);
      expect(repository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 3, professionalId: 42 },
          select: expect.objectContaining({
            therapeuticProcessId: true,
          }) as unknown,
        }),
      );
    },
  );
  it.each([null, 99])(
    'rejects reassignment or clearing (%s)',
    async (process) => {
      repository.find.mockResolvedValue([
        { ...row, therapeuticProcessId: process },
      ]);
      const [appointment] = await adapter.findByProfessionalAndDate(
        42,
        new Date('2026-10-19T00:00:00Z'),
        [AppointmentStatus.RESERVED],
      );
      await expect(adapter.save(appointment)).rejects.toMatchObject({
        code: 'invalid',
      });
      expect(repository.save).not.toHaveBeenCalled();
    },
  );
  it('does not backfill a legacy association', async () => {
    repository.findOne.mockResolvedValue({
      ...row,
      therapeuticProcessId: null,
    });
    repository.find.mockResolvedValue([row]);
    const [appointment] = await adapter.findByProfessionalAndDate(
      42,
      new Date('2026-10-19T00:00:00Z'),
      [AppointmentStatus.RESERVED],
    );
    await expect(adapter.save(appointment)).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(repository.save).not.toHaveBeenCalled();
  });
  it('propagates failed updates without writing any association', async () => {
    repository.find.mockResolvedValue([row]);
    repository.save.mockRejectedValueOnce(new Error('controlled failure'));
    const [appointment] = await adapter.findByProfessionalAndDate(
      42,
      new Date('2026-10-19T00:00:00Z'),
      [AppointmentStatus.RESERVED],
    );
    await expect(adapter.save(appointment)).rejects.toThrow(
      'controlled failure',
    );
    expect(repository.save.mock.calls[0][0]).not.toHaveProperty(
      'therapeuticProcessId',
    );
  });
  it.each([null, undefined])(
    'rejects new bookings without a process (%s)',
    (process) => {
      expect(
        () =>
          new Appointment(
            null,
            42,
            9,
            new Date('2026-10-19T00:00:00Z'),
            '09:00',
            '09:30',
            AppointmentStatus.RESERVED,
            null,
            null,
            7,
            process,
          ),
      ).toThrow();
    },
  );
  it.each(['patientId', 'createdByUserId', 'professionalId'] as const)(
    'rejects changed immutable identity %s',
    async (key) => {
      repository.find.mockResolvedValue([row]);
      repository.findOne.mockResolvedValue(
        key === 'professionalId' ? null : { ...row, [key]: 999 },
      );
      const [appointment] = await adapter.findByProfessionalAndDate(
        42,
        new Date('2026-10-19T00:00:00Z'),
        [AppointmentStatus.RESERVED],
      );
      await expect(adapter.save(appointment)).rejects.toMatchObject({
        code: 'invalid',
      });
      expect(repository.save).not.toHaveBeenCalled();
    },
  );
});
