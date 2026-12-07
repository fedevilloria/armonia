import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CancelAppointmentTransaction,
  type CancelAppointmentContext,
} from '../../application/ports/cancel-appointment-transaction';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from '../repositories/typeorm-appointment.repository';

@Injectable()
export class TypeOrmCancelAppointmentTransaction extends CancelAppointmentTransaction {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  async run<T>(
    professionalId: number,
    appointmentId: number,
    work: (context: CancelAppointmentContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(
        'READ COMMITTED',
        async (manager) => {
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
          const appointment = await repository.findOwnedForUpdate(
            appointmentId,
            professionalId,
          );
          return work({
            appointment,
            cancel: () => {
              if (!appointment) {
                throw new AppointmentException(
                  'appointment-not-found',
                  'Turno no encontrado o no disponible',
                );
              }
              return repository.cancelLocked(appointment);
            },
          });
        },
      );
    } catch (error) {
      if (error instanceof AppointmentException) throw error;
      throw new AppointmentException(
        'persistence',
        'No se pudo cancelar el turno. Intente nuevamente',
      );
    }
  }
}
