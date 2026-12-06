import { AppointmentStatus } from '../../modules/appointments/domain/enums/appointment-status.enum';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  POSTGRES_INTEGER_MAX,
  isPostgresPositiveInteger,
  isPostgresIntegerIdParam,
} from './postgres-integer';
import { CreateAppointmentDto } from '../../modules/appointments/application/dto/create-appointment.dto';
import { CancelAppointmentParamsDto } from '../../modules/appointments/application/dto/cancel-appointment-params.dto';
import { RescheduleAppointmentParamsDto } from '../../modules/appointments/application/dto/reschedule-appointment-params.dto';
import { AttendanceAppointmentParamsDto } from '../../modules/appointments/application/dto/attendance-appointment-params.dto';
import { CreateAppointmentService } from '../../modules/appointments/application/services/create-appointment.service';
import { CancelAppointmentService } from '../../modules/appointments/application/services/cancel-appointment.service';
import { RescheduleAppointmentService } from '../../modules/appointments/application/services/reschedule-appointment.service';
import { RecordAppointmentAttendanceService } from '../../modules/appointments/application/services/record-appointment-attendance.service';
const invalidNumbers = [
  0,
  -1,
  1.5,
  2147483648,
  Number.MAX_SAFE_INTEGER,
  NaN,
  Infinity,
  -Infinity,
];
describe('PostgreSQL integer identifiers without connections', () => {
  it.each([1, POSTGRES_INTEGER_MAX])('accepts numeric boundary %s', (value) =>
    expect(isPostgresPositiveInteger(value)).toBe(true),
  );
  it.each([...invalidNumbers, '1', null, undefined])(
    'rejects numeric value %s',
    (value) => expect(isPostgresPositiveInteger(value)).toBe(false),
  );
  it.each(['1', '2147483647', '0001', '0002147483647'])(
    'accepts decimal parameter %s',
    (value) => expect(isPostgresIntegerIdParam(value)).toBe(true),
  );
  const invalidParams = [
    '0',
    '000',
    '-1',
    '+1',
    ' 1',
    '1 ',
    '1.0',
    '1e2',
    'text',
    '',
    '2147483648',
    '999999999999999999999999999',
    'NaN',
    'Infinity',
    '1\n',
    '1\r\n',
    '\t1',
    '\uff11',
  ];
  it.each(invalidParams)('rejects parameter %s in all patch DTOs', (id) => {
    expect(isPostgresIntegerIdParam(id)).toBe(false);
    for (const dto of [
      CancelAppointmentParamsDto,
      RescheduleAppointmentParamsDto,
      AttendanceAppointmentParamsDto,
    ])
      expect(validateSync(plainToInstance(dto, { id }))).not.toHaveLength(0);
  });
  it.each([1, POSTGRES_INTEGER_MAX])(
    'accepts patient boundary %s',
    (patientId) =>
      expect(
        validateSync(
          plainToInstance(CreateAppointmentDto, {
            patientId,
            date: '2029-01-01',
            startTime: '09:00',
          }),
        ),
      ).toHaveLength(0),
  );
  it.each([...invalidNumbers, '1', '2147483647'])(
    'rejects patient %s without string coercion',
    (patientId) =>
      expect(
        validateSync(
          plainToInstance(CreateAppointmentDto, {
            patientId,
            date: '2029-01-01',
            startTime: '09:00',
          }),
        ),
      ).not.toHaveLength(0),
  );
  it.each(invalidNumbers)(
    'rejects direct use-case IDs %s before transactions',
    async (id) => {
      const transaction = { run: jest.fn() };
      const clock = { now: () => new Date('2026-01-01') };
      const services = [
        new CreateAppointmentService(transaction as never, clock).execute(
          42,
          7,
          { patientId: id, date: '2029-01-01', startTime: '09:00' },
        ),
        new CancelAppointmentService(transaction as never, clock).execute(
          42,
          id,
        ),
        new RescheduleAppointmentService(transaction as never, clock).execute(
          42,
          7,
          id,
          { date: '2029-01-01', startTime: '09:00' },
        ),
        new RecordAppointmentAttendanceService(
          transaction as never,
          clock,
        ).execute(42, id, { status: AppointmentStatus.ATTENDED }),
      ];
      await Promise.all(
        services.map((operation) =>
          expect(operation).rejects.toMatchObject({ code: 'invalid' }),
        ),
      );
      expect(transaction.run).not.toHaveBeenCalled();
    },
  );
});
