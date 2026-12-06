import { RecordAppointmentAttendanceService } from '../../application/services/record-appointment-attendance.service';
import { RecordAttendanceDto } from '../../application/dto/record-attendance.dto';
import { AttendanceAppointmentParamsDto } from '../../application/dto/attendance-appointment-params.dto';
import { RescheduleAppointmentService } from '../../application/services/reschedule-appointment.service';
import { RescheduleAppointmentDto } from '../../application/dto/reschedule-appointment.dto';
import { RescheduleAppointmentParamsDto } from '../../application/dto/reschedule-appointment-params.dto';
import { RescheduleAppointmentResponseDto } from '../../application/dto/reschedule-appointment-response.dto';
import { CreateAppointmentDto } from '../../application/dto/create-appointment.dto';
import { AppointmentResponseDto } from '../../application/dto/appointment-response.dto';
import { CreateAppointmentService } from '../../application/services/create-appointment.service';
import { AppointmentExceptionFilter } from '../filters/appointment-exception.filter';
import {
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
  Post,
  Body,
  UseFilters,
  Patch,
  Param,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../../../../auth/authenticated-request';
import { Roles } from '../../../../auth/decorators/roles.decorator';
import { ProfessionalIdentityGuard } from '../../../../auth/guards/professional-identity.guard';
import { GetFreeSlotsDto } from '../../application/dto/get-free-slots.dto';
import { FreeSlotsResponseDto } from '../../application/dto/free-slots-response.dto';
import { GetFreeSlotsService } from '../../application/services/get-free-slots.service';
import { CancelAppointmentService } from '../../application/services/cancel-appointment.service';
import { assertEmptyCancellationBody } from '../validators/empty-cancellation-body';
import { CancelAppointmentParamsDto } from '../../application/dto/cancel-appointment-params.dto';

@Controller('appointments')
export class AppointmentController {
  constructor(
    private readonly getFreeSlotsService: GetFreeSlotsService,
    private readonly createAppointmentService: CreateAppointmentService,
    private readonly cancelAppointmentService: CancelAppointmentService,
    private readonly rescheduleAppointmentService: RescheduleAppointmentService,
    private readonly attendanceService: RecordAppointmentAttendanceService,
  ) {}

  @Post()
  @Roles('PROFESIONAL')
  @UseGuards(ProfessionalIdentityGuard)
  @UseFilters(AppointmentExceptionFilter)
  create(
    @Body() dto: CreateAppointmentDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<AppointmentResponseDto> {
    return this.createAppointmentService.execute(
      request.professionalId!,
      request.user!.sub,
      dto,
    );
  }

  @Get('free-slots')
  @Roles('PROFESIONAL')
  @UseGuards(ProfessionalIdentityGuard)
  getFreeSlots(
    @Query() dto: GetFreeSlotsDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FreeSlotsResponseDto> {
    return this.getFreeSlotsService.execute(request.professionalId!, dto);
  }

  @Patch(':id/cancel')
  @Roles('PROFESIONAL')
  @UseGuards(ProfessionalIdentityGuard)
  @UseFilters(AppointmentExceptionFilter)
  cancel(
    @Param() params: CancelAppointmentParamsDto,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<AppointmentResponseDto> {
    assertEmptyCancellationBody(body, request.headers);
    return this.cancelAppointmentService.execute(
      request.professionalId!,
      Number(params.id),
    );
  }

  @Patch(':id/reschedule')
  @Roles('PROFESIONAL')
  @UseGuards(ProfessionalIdentityGuard)
  @UseFilters(AppointmentExceptionFilter)
  reschedule(
    @Param() params: RescheduleAppointmentParamsDto,
    @Body() dto: RescheduleAppointmentDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<RescheduleAppointmentResponseDto> {
    return this.rescheduleAppointmentService.execute(
      request.professionalId!,
      request.user!.sub,
      Number(params.id),
      dto,
    );
  }
  @Patch(':id/attendance')
  @Roles('PROFESIONAL')
  @UseGuards(ProfessionalIdentityGuard)
  @UseFilters(AppointmentExceptionFilter)
  attendance(
    @Param() params: AttendanceAppointmentParamsDto,
    @Body() dto: RecordAttendanceDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<AppointmentResponseDto> {
    return this.attendanceService.execute(
      request.professionalId!,
      Number(params.id),
      dto,
    );
  }
}
