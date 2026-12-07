import { isPostgresPositiveInteger } from '../../../../common/validation/postgres-integer';
import { Injectable } from '@nestjs/common';
import { AttendanceAppointmentTransaction } from '../ports/attendance-appointment-transaction';
import { Clock } from '../ports/clock';
import { AppointmentResponseDto } from '../dto/appointment-response.dto';
import { RecordAttendanceDto } from '../dto/record-attendance.dto';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { attendanceNeedsUpdate } from '../../domain/policies/attendance-policy';
import { civilDate } from '../../domain/services/slot-calculator';
@Injectable()
export class RecordAppointmentAttendanceService {
  constructor(
    private readonly transaction: AttendanceAppointmentTransaction,
    private readonly clock: Clock,
  ) {}
  async execute(
    professionalId: number,
    appointmentId: number,
    dto: RecordAttendanceDto,
  ): Promise<AppointmentResponseDto> {
    if (
      !Number.isSafeInteger(professionalId) ||
      professionalId <= 0 ||
      !isPostgresPositiveInteger(appointmentId)
    )
      throw new AppointmentException(
        'invalid',
        'Identificador de turno inválido',
      );
    return this.transaction.run(
      professionalId,
      appointmentId,
      async (context) => {
        const appointment = context.appointment;
        if (
          !appointment ||
          appointment.id !== appointmentId ||
          appointment.professionalId !== professionalId
        )
          throw new AppointmentException(
            'appointment-not-found',
            'Turno no encontrado o no disponible',
          );
        const update = attendanceNeedsUpdate(
          appointment,
          dto.status,
          context.endTime ?? '',
          this.clock.now(),
        );
        const result = update ? await context.record(dto.status) : appointment;
        return {
          id: result.id!,
          patientId: result.patientId,
          date: civilDate(result.date),
          startTime: result.startTime,
          endTime: result.endTime,
          status: result.status,
        };
      },
    );
  }
}
