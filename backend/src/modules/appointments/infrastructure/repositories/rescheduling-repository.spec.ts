import { Repository } from 'typeorm';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from './typeorm-appointment.repository';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus as Status } from '../../domain/enums/appointment-status.enum';
describe('Rescheduling link persistence without PostgreSQL', () => {
  const base = {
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
  };
  const runner = { isTransactionActive: true };
  const store = {
    manager: { queryRunner: runner },
    find: jest.fn(),
    findOne: jest.fn(),
    save: jest.fn<
      Promise<AppointmentOrmEntity>,
      [Partial<AppointmentOrmEntity>]
    >(),
  };
  const repository = new TypeOrmAppointmentRepository(
    store as unknown as Repository<AppointmentOrmEntity>,
  );
  const entity = (link: number | null | undefined = undefined) =>
    new Appointment(
      3,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '09:00',
      '09:30',
      Status.RESERVED,
      base.createdAt,
      base.updatedAt,
      5,
      31,
      link,
    );
  beforeEach(() => {
    jest.clearAllMocks();
    runner.isTransactionActive = true;
    store.findOne.mockResolvedValue({ ...base });
    store.save.mockImplementation((value: Partial<AppointmentOrmEntity>) =>
      Promise.resolve({ ...base, ...value }),
    );
  });
  it.each([undefined, null, 1])(
    'maps unloaded, NULL and known link %p without coercion',
    async (value) => {
      store.find.mockResolvedValue([{ ...base, rescheduledFromId: value }]);
      const [result] = await repository.findByProfessionalAndDate(
        42,
        new Date('2026-10-19T00:00Z'),
        [Status.RESERVED],
      );
      expect(result.rescheduledFromId).toBe(value);
    },
  );
  it('preserves loaded identity and link when an update omitted the property', async () => {
    const result = await repository.save(entity());
    expect(result.rescheduledFromId).toBe(1);
    expect(result.createdByUserId).toBe(5);
    expect(result.therapeuticProcessId).toBe(31);
    const written = store.save.mock.calls[0][0];
    expect(written).not.toHaveProperty('rescheduledFromId');
    expect(written).not.toHaveProperty('therapeuticProcessId');
    expect(written).not.toHaveProperty('createdByUserId');
  });
  it.each([null, 2])(
    'rejects changing an existing link to %p',
    async (value) => {
      await expect(repository.save(entity(value))).rejects.toMatchObject({
        code: 'invalid',
      });
      expect(store.save).not.toHaveBeenCalled();
    },
  );
  it('rejects attaching a parent to an existing ordinary or historical appointment', async () => {
    store.findOne.mockResolvedValue({ ...base, rescheduledFromId: null });
    await expect(repository.save(entity(1))).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(store.save).not.toHaveBeenCalled();
  });
  it('rejects a linked INSERT through the ordinary save path', async () => {
    await expect(
      repository.save(
        new Appointment(
          null,
          42,
          25,
          new Date('2026-10-19T00:00Z'),
          '10:00',
          '10:30',
          Status.RESERVED,
          null,
          null,
          7,
          31,
          3,
        ),
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(store.save).not.toHaveBeenCalled();
  });
  it('allows a linked replacement only inside the transaction and preserves A -> B -> C', async () => {
    const original = new Appointment(
      3,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '09:00',
      '09:30',
      Status.RESCHEDULED,
      base.createdAt,
      base.updatedAt,
      5,
      31,
      1,
    );
    const child = new Appointment(
      null,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '10:00',
      '10:30',
      Status.RESERVED,
      null,
      null,
      7,
      31,
      3,
    );
    store.save.mockImplementation((value: Partial<AppointmentOrmEntity>) =>
      Promise.resolve({ ...base, ...value, id: 77 }),
    );
    const saved = await repository.saveReplacement(child, original);
    expect(saved.rescheduledFromId).toBe(3);
    expect(original.rescheduledFromId).toBe(1);
    expect(saved.createdByUserId).toBe(7);
    runner.isTransactionActive = false;
    await expect(
      repository.saveReplacement(child, original),
    ).rejects.toMatchObject({ code: 'persistence' });
  });
  it.each([
    { professional: 99, patient: 25, process: 31, parent: 3, end: '10:30' },
    { professional: 42, patient: 99, process: 31, parent: 3, end: '10:30' },
    { professional: 42, patient: 25, process: 99, parent: 3, end: '10:30' },
    { professional: 42, patient: 25, process: 31, parent: 8, end: '10:30' },
    { professional: 42, patient: 25, process: 31, parent: 3, end: '11:00' },
  ])(
    'rejects replacement identity, parent or duration mismatch %p',
    async (values) => {
      const original = new Appointment(
        3,
        42,
        25,
        new Date('2026-10-19T00:00Z'),
        '09:00',
        '09:30',
        Status.RESCHEDULED,
        null,
        null,
        5,
        31,
        1,
      );
      const child = new Appointment(
        null,
        values.professional,
        values.patient,
        new Date('2026-10-19T00:00Z'),
        '10:00',
        values.end,
        Status.RESERVED,
        null,
        null,
        7,
        values.process,
        values.parent,
      );
      await expect(
        repository.saveReplacement(child, original),
      ).rejects.toMatchObject({ code: 'invalid-state' });
      expect(store.save).not.toHaveBeenCalled();
    },
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 3])(
    'rejects invalid or self parent %p in the domain',
    (link) => expect(() => entity(link)).toThrow(),
  );
});
