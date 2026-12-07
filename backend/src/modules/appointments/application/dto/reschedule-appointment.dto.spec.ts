import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { RescheduleAppointmentDto } from './reschedule-appointment.dto';
import { RescheduleAppointmentParamsDto } from './reschedule-appointment-params.dto';
describe('Rescheduling DTO whitelist without HTTP or PostgreSQL', () => {
  const valid = { date: '2026-10-19', startTime: '09:30' };
  const validate = (value: object) =>
    validateSync(plainToInstance(RescheduleAppointmentDto, value), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
  it('accepts only date and startTime', () =>
    expect(validate(valid)).toHaveLength(0));
  it.each([
    'patientId',
    'professionalId',
    'therapeuticProcessId',
    'duration',
    'status',
    'createdAt',
    'updatedAt',
    'createdByUserId',
    'rescheduledFromId',
    'rescheduled_from_id',
    'endTime',
  ])('rejects client field %s', (field) =>
    expect(validate({ ...valid, [field]: 7 }).length).toBeGreaterThan(0),
  );
  it.each([
    { date: '2026-02-30', startTime: '09:30' },
    { date: '2026-10-19T00:00Z', startTime: '09:30' },
    { date: '2026-10-19', startTime: '9:30' },
    { date: '2026-10-19', startTime: '24:00' },
    { date: '2026-10-19', startTime: '09:30:00' },
    {},
    { date: null, startTime: null },
  ])('rejects malformed body %p', (value) =>
    expect(validate(value).length).toBeGreaterThan(0),
  );
  it.each(['-1', '1.2', '1e2', 'text'])('rejects non-decimal ID %s', (id) =>
    expect(
      validateSync(plainToInstance(RescheduleAppointmentParamsDto, { id }))
        .length,
    ).toBeGreaterThan(0),
  );
});
