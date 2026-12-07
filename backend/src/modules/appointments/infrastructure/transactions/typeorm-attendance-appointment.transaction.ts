import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AttendanceAppointmentTransaction,
  type AttendanceAppointmentContext,
} from '../../application/ports/attendance-appointment-transaction';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from '../repositories/typeorm-appointment.repository';

@Injectable()
export class TypeOrmAttendanceAppointmentTransaction extends AttendanceAppointmentTransaction {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  async run<T>(
    professionalId: number,
    appointmentId: number,
    work: (context: AttendanceAppointmentContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
          if (!manager.queryRunner?.isTransactionActive)
            throw new AppointmentException(
              'persistence',
              'No se pudo registrar la asistencia',
            );
          const professional = await manager
            .getRepository(Profesional)
            .createQueryBuilder('professional')
            .select(['professional.idProfesional', 'professional.fechaBaja'])
            .where('professional.idProfesional = :professionalId', {
              professionalId,
            })
            .setLock('pessimistic_read', undefined, ['professional'])
            .getOne();
          if (
            !professional ||
            professional.idProfesional !== professionalId ||
            professional.fechaBaja !== null
          ) {
            throw new AppointmentException(
              'professional-unavailable',
              'No tiene un profesional habilitado asociado',
            );
          }
          const repository = new TypeOrmAppointmentRepository(
            manager.getRepository(AppointmentOrmEntity),
          );
          const loaded = await repository.findOwnedForAttendanceUpdate(
            appointmentId,
            professionalId,
          );
          const appointment = loaded?.appointment ?? null;
          return work({
            appointment,
            endTime: loaded?.endTime ?? null,
            record: (status) => {
              if (!appointment) {
                throw new AppointmentException(
                  'appointment-not-found',
                  'Turno no encontrado o no disponible',
                );
              }
              return repository.recordAttendanceLocked(appointment, status);
            },
          });
        },
      );
    } catch (error) {
      if (error instanceof AppointmentException) throw error;
      throw new AppointmentException(
        'persistence',
        'No se pudo registrar la asistencia. Intente nuevamente',
      );
    }
  }
}
