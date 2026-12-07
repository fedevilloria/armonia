import type { AttendanceStatus } from '../../domain/policies/attendance-policy';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import type { AppointmentRepository } from '../../domain/repositories/appointment.repository';
import { minutes } from '../../domain/services/slot-calculator';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';

/**
 * Implementa el repositorio de turnos utilizando TypeORM.
 *
 * Esta clase se encarga de realizar las operaciones de persistencia
 * definidas por AppointmentRepository y de convertir las entidades
 * entre el modelo de dominio y el modelo de persistencia.
 */
@Injectable()
export class TypeOrmAppointmentRepository implements AppointmentRepository {
  constructor(
    @InjectRepository(AppointmentOrmEntity)
    private readonly repository: Repository<AppointmentOrmEntity>,
  ) {}

  private requireTransaction(): void {
    if (!this.repository.manager.queryRunner?.isTransactionActive) {
      throw new AppointmentException(
        'persistence',
        'No se pudo cancelar el turno',
      );
    }
  }

  private async findOwnedRowForUpdate(
    id: number,
    professionalId: number,
  ): Promise<AppointmentOrmEntity | null> {
    this.requireTransaction();
    const row = await this.repository
      .createQueryBuilder('appointment')
      .addSelect('appointment.therapeuticProcessId')
      .where(
        'appointment.id = :id AND appointment.professionalId = :professionalId',
        { id, professionalId },
      )
      .setLock('pessimistic_write', undefined, ['appointment'])
      .getOne();
    return row;
  }

  async findOwnedForUpdate(
    id: number,
    professionalId: number,
  ): Promise<Appointment | null> {
    const row = await this.findOwnedRowForUpdate(id, professionalId);
    return row ? this.toDomain(row) : null;
  }
  async findOwnedForReschedulingUpdate(
    id: number,
    professionalId: number,
  ): Promise<Appointment | null> {
    const row = await this.findOwnedRowForUpdate(id, professionalId);
    // No truncar segundos historicos al calcular la duracion original.
    const wholeMinute = /^([01]\d|2[0-3]):[0-5]\d(?::00(?:\.0+)?)?$/;
    if (
      row &&
      (!wholeMinute.test(row.startTime) || !wholeMinute.test(row.endTime))
    )
      throw new AppointmentException(
        'invalid-state',
        'El intervalo original no admite reprogramaci\u00f3n',
      );
    return row ? this.toDomain(row) : null;
  }
  async findOwnedForAttendanceUpdate(
    id: number,
    professionalId: number,
  ): Promise<{ appointment: Appointment; endTime: string } | null> {
    const row = await this.findOwnedRowForUpdate(id, professionalId);
    return row
      ? { appointment: this.toDomain(row), endTime: row.endTime }
      : null;
  }

  async recordAttendanceLocked(
    appointment: Appointment,
    status: AttendanceStatus,
  ): Promise<Appointment> {
    this.requireTransaction();
    if (
      appointment.id === null ||
      ![AppointmentStatus.RESERVED, AppointmentStatus.CONFIRMED].includes(
        appointment.status,
      ) ||
      ![AppointmentStatus.ATTENDED, AppointmentStatus.NOT_ATTENDED].includes(
        status,
      )
    )
      throw new AppointmentException(
        'invalid-state',
        'El turno no admite el registro de asistencia',
      );
    const result = await this.repository
      .createQueryBuilder()
      .update(AppointmentOrmEntity)
      .set({ status, updatedAt: () => 'CURRENT_TIMESTAMP' })
      .where(
        'id = :id AND professional_id = :professionalId AND status = :status',
        {
          id: appointment.id,
          professionalId: appointment.professionalId,
          status: appointment.status,
        },
      )
      .returning(['updatedAt'])
      .execute();
    if (result.affected !== 1)
      throw new AppointmentException(
        'invalid-state',
        'El turno no admite el registro de asistencia',
      );
    const updatedAt = (result.raw as { updated_at?: unknown }[])[0]?.updated_at;
    if (!(updatedAt instanceof Date) || !Number.isFinite(updatedAt.getTime()))
      throw new AppointmentException(
        'persistence',
        'No se pudo registrar la asistencia',
      );
    return new Appointment(
      appointment.id,
      appointment.professionalId,
      appointment.patientId,
      appointment.date,
      appointment.startTime,
      appointment.endTime,
      status,
      appointment.createdAt,
      updatedAt,
      appointment.createdByUserId,
      appointment.therapeuticProcessId,
      appointment.rescheduledFromId,
    );
  }
  async cancelLocked(appointment: Appointment): Promise<Appointment> {
    return this.transitionLocked(appointment, AppointmentStatus.CANCELLED);
  }

  async markRescheduledLocked(appointment: Appointment): Promise<Appointment> {
    return this.transitionLocked(appointment, AppointmentStatus.RESCHEDULED);
  }

  private async transitionLocked(
    appointment: Appointment,
    status: AppointmentStatus.CANCELLED | AppointmentStatus.RESCHEDULED,
  ): Promise<Appointment> {
    this.requireTransaction();
    if (
      appointment.id === null ||
      ![AppointmentStatus.RESERVED, AppointmentStatus.CONFIRMED].includes(
        appointment.status,
      )
    ) {
      throw new AppointmentException(
        'invalid-state',
        status === AppointmentStatus.CANCELLED
          ? 'El turno no admite cancelación'
          : 'El turno no admite reprogramación',
      );
    }
    const result = await this.repository
      .createQueryBuilder()
      .update(AppointmentOrmEntity)
      .set({
        status,
        updatedAt: () => 'CURRENT_TIMESTAMP',
      })
      .where(
        'id = :id AND professional_id = :professionalId AND status = :status',
        {
          id: appointment.id,
          professionalId: appointment.professionalId,
          status: appointment.status,
        },
      )
      .returning(['updatedAt'])
      .execute();
    if (result.affected !== 1)
      throw new AppointmentException(
        'invalid-state',
        status === AppointmentStatus.CANCELLED
          ? 'El turno no admite cancelación'
          : 'El turno no admite reprogramación',
      );
    const raw = result.raw as { updated_at?: unknown }[];
    const updatedAt = raw[0]?.updated_at;
    if (!(updatedAt instanceof Date) || !Number.isFinite(updatedAt.getTime())) {
      throw new AppointmentException(
        'persistence',
        status === AppointmentStatus.CANCELLED
          ? 'No se pudo cancelar el turno'
          : 'No se pudo reprogramar el turno',
      );
    }
    return new Appointment(
      appointment.id,
      appointment.professionalId,
      appointment.patientId,
      appointment.date,
      appointment.startTime,
      appointment.endTime,
      status,
      appointment.createdAt,
      updatedAt,
      appointment.createdByUserId,
      appointment.therapeuticProcessId,
      appointment.rescheduledFromId,
    );
  }

  async saveReplacement(
    replacement: Appointment,
    original: Appointment,
  ): Promise<Appointment> {
    this.requireTransaction();
    if (
      original.id === null ||
      original.status !== AppointmentStatus.RESCHEDULED ||
      replacement.id !== null ||
      replacement.status !== AppointmentStatus.RESERVED ||
      replacement.rescheduledFromId !== original.id ||
      replacement.professionalId !== original.professionalId ||
      replacement.patientId !== original.patientId ||
      original.therapeuticProcessId == null ||
      replacement.therapeuticProcessId !== original.therapeuticProcessId ||
      minutes(replacement.endTime) - minutes(replacement.startTime) !==
        minutes(original.endTime) - minutes(original.startTime)
    )
      throw new AppointmentException(
        'invalid-state',
        'El turno no admite reprogramación',
      );
    return this.toDomain(
      await this.repository.save(this.toPersistence(replacement)),
    );
  }

  /**
   * Busca los turnos de un profesional para una fecha determinada
   * que se encuentren en alguno de los estados indicados.
   *
   * @param professionalId Identificador del profesional.
   * @param date Fecha para la cual se desean consultar los turnos.
   * @param statuses Estados de los turnos que deben incluirse.
   * @returns Lista de turnos encontrados.
   */
  async findByProfessionalAndDate(
    professionalId: number,
    date: Date,
    statuses: AppointmentStatus[],
  ): Promise<Appointment[]> {
    const entities = await this.repository.find({
      where: {
        professionalId,
        date: this.formatDate(date),
        status: In(statuses),
      },
      order: {
        startTime: 'ASC',
      },
    });

    return entities.map((entity) => this.toDomain(entity));
  }

  /**
   * Guarda un turno en la base de datos.
   *
   * Convierte la entidad de dominio al modelo de persistencia,
   * almacena sus datos mediante TypeORM y devuelve nuevamente
   * una entidad perteneciente al dominio.
   *
   * @param appointment Turno que se desea almacenar.
   * @returns Turno almacenado.
   */
  async save(appointment: Appointment): Promise<Appointment> {
    if (appointment.id !== null) {
      // Usa el repositorio recibido del manager transaccional, nunca uno global.
      const current = await this.repository.findOne({
        where: {
          id: appointment.id,
          professionalId: appointment.professionalId,
        },
        select: {
          id: true,
          professionalId: true,
          patientId: true,
          therapeuticProcessId: true,
          rescheduledFromId: true,
          createdByUserId: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (
        !current ||
        current.patientId !== appointment.patientId ||
        (appointment.rescheduledFromId !== undefined &&
          current.rescheduledFromId !== appointment.rescheduledFromId) ||
        current.createdByUserId !== appointment.createdByUserId ||
        (appointment.therapeuticProcessId !== undefined &&
          current.therapeuticProcessId !== appointment.therapeuticProcessId)
      ) {
        throw new AppointmentException(
          'invalid',
          'No se puede modificar la identidad del turno',
        );
      }
      // No escribir asociaciones ni auditoria de creacion al actualizar.
      const saved = await this.repository.save({
        id: appointment.id,
        date: this.formatDate(appointment.date),
        startTime: appointment.startTime,
        endTime: appointment.endTime,
        status: appointment.status,
      });
      return this.toDomain({
        ...saved,
        professionalId: current.professionalId,
        patientId: current.patientId,
        therapeuticProcessId: current.therapeuticProcessId,
        rescheduledFromId: current.rescheduledFromId,
        createdByUserId: current.createdByUserId,
        createdAt: current.createdAt,
        updatedAt: saved.updatedAt ?? current.updatedAt,
      });
    }
    if (
      !Number.isSafeInteger(appointment.therapeuticProcessId) ||
      (appointment.therapeuticProcessId as number) <= 0
    ) {
      throw new AppointmentException(
        'invalid',
        'El turno requiere un proceso terapéutico',
      );
    }
    if (appointment.rescheduledFromId != null)
      throw new AppointmentException(
        'invalid',
        'El vinculo requiere una reprogramación transaccional',
      );
    const persistenceEntity = this.toPersistence(appointment);

    const savedEntity = await this.repository.save(persistenceEntity);

    return this.toDomain(savedEntity);
  }

  /**
   * Convierte una entidad de persistencia de TypeORM
   * en una entidad perteneciente al dominio.
   *
   * @param entity Entidad obtenida desde la base de datos.
   * @returns Entidad de dominio Appointment.
   */
  private toDomain(entity: AppointmentOrmEntity): Appointment {
    return new Appointment(
      entity.id,
      entity.professionalId,
      entity.patientId,
      new Date(`${entity.date}T00:00:00.000Z`),
      this.formatTime(entity.startTime),
      this.formatTime(entity.endTime),
      entity.status,
      entity.createdAt ?? null,
      entity.updatedAt ?? null,
      entity.createdByUserId ?? null,
      entity.therapeuticProcessId,
      entity.rescheduledFromId,
    );
  }

  /**
   * Convierte una entidad del dominio al modelo utilizado
   * por TypeORM para su persistencia.
   *
   * @param appointment Entidad de dominio que se desea convertir.
   * @returns Entidad preparada para ser almacenada por TypeORM.
   */
  private toPersistence(appointment: Appointment): AppointmentOrmEntity {
    const entity = new AppointmentOrmEntity();

    if (appointment.id !== null) {
      entity.id = appointment.id;
    }

    entity.professionalId = appointment.professionalId;
    entity.patientId = appointment.patientId;
    entity.rescheduledFromId = appointment.rescheduledFromId ?? null;
    entity.therapeuticProcessId = appointment.therapeuticProcessId!;
    entity.date = this.formatDate(appointment.date);
    entity.startTime = appointment.startTime;
    entity.endTime = appointment.endTime;
    entity.status = appointment.status;
    entity.createdByUserId = appointment.createdByUserId;

    return entity;
  }

  /**
   * Convierte un objeto Date al formato YYYY-MM-DD
   * utilizado por las columnas date de PostgreSQL.
   *
   * @param date Fecha que se desea convertir.
   * @returns Fecha representada en formato YYYY-MM-DD.
   */
  private formatDate(date: Date): string {
    // Usar UTC como contenedor de la fecha civil, igual que disponibilidades.
    return date.toISOString().slice(0, 10);
  }

  /**
   * Normaliza una hora obtenida desde PostgreSQL al formato HH:mm.
   *
   * @param time Hora que se desea normalizar.
   * @returns Hora representada en formato HH:mm.
   */
  private formatTime(time: string): string {
    return time.slice(0, 5);
  }
}
