import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
export interface Fixtures {
  users: number[];
  professionals: number[];
  patients: number[];
  processes: number[];
  appointments: number[];
  speciality: number;
  availability: number;
}
export async function seedCancellationFixtures(
  source: DataSource,
): Promise<Fixtures> {
  const label = randomUUID().replaceAll('-', '');
  return source.transaction('READ COMMITTED', async (manager) => {
    const [role] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'PROFESIONAL\'',
    );
    const [admin] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'ADMINISTRADOR\'',
    );
    const [doc] = await manager.query<{ id: number }[]>(
      'SELECT "idTipoDocumento" AS id FROM public.tipos_documento WHERE descripcion=\'DNI\'',
    );
    if (!role || !admin || !doc) throw new Error('Catalogos HTTP incompletos');
    const users: number[] = [],
      professionals: number[] = [],
      patients: number[] = [],
      processes: number[] = [];
    const [speciality] = await manager.query<{ id: number }[]>(
      'INSERT INTO public.especialidades(nombre,descripcion) VALUES($1,$2) RETURNING "idEspecialidad" AS id',
      ['CANCEL_' + label, 'Fixture ficticio CANCEL'],
    );
    for (let i = 0; i < 3; i++) {
      const [user] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.usuarios(nombre,apellido,"correoElectronico",contrasena,"idRol") VALUES($1,$2,$3,$4,$5) RETURNING "idUsuario" AS id',
        [
          'CANCEL_FICTICIO',
          String(i),
          label + '-' + i + '@example.invalid',
          'NOT_A_USABLE_LOGIN_PASSWORD',
          i === 0 ? admin.id : role.id,
        ],
      );
      users.push(user.id);
    }
    for (const i of [1, 2]) {
      const [professional] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.profesionales("nroDNI",matricula,telefono,"descripcionProfesional","idUsuario","idTipoDocumento","idEspecialidad","fechaBaja") VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING "idProfesional" AS id',
        [
          'CANCEL_' + label + i,
          'CANCEL_' + label + i,
          '000',
          'Fixture CANCEL',
          users[i],
          doc.id,
          speciality.id,
          null,
        ],
      );
      professionals.push(professional.id);
    }
    for (let i = 0; i < 2; i++) {
      const [patient] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.patients(nombre,apellido,telefono,"correoElectronico","idTipoDocumento","numeroDocumento","fechaNacimiento",direccion,pareja) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false) RETURNING "idPaciente" AS id',
        [
          'CANCEL_FICTICIO',
          String(i),
          '000',
          label + '-p' + i + '@example.invalid',
          doc.id,
          'CANCEL_' + label + i,
          '1990-01-01',
          'Fixture CANCEL',
        ],
      );
      patients.push(patient.id);
    }
    for (let i = 0; i < 2; i++) {
      const [process] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio") VALUES($1,$2,$3,$4) RETURNING "idProcesoTerapeutico" AS id',
        [patients[i], professionals[i === 1 ? 1 : 0], 1, '2029-01-01'],
      );
      processes.push(process.id);
    }
    const [availability] = await manager.query<{ id: number }[]>(
      "INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'MONDAY','09:00','12:00',30,'2030-01-01','2030-01-31') RETURNING id",
      [professionals[0]],
    );
    const appointments: number[] = [];
    for (let i = 0; i < 6; i++) {
      const time = (n: number) =>
        String(9 + Math.floor(n / 2)).padStart(2, '0') +
        (n % 2 ? ':30' : ':00');
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,status,created_by_user_id,created_at,updated_at) VALUES($1,$2,$3,'2030-01-07',$4,$5,$6,$7,'2029-01-01T12:00Z','2029-01-01T12:00Z') RETURNING id`,
        [
          professionals[0],
          patients[0],
          i === 1 ? null : processes[0],
          time(i),
          time(i + 1),
          i === 1 ? 'CONFIRMED' : 'RESERVED',
          users[1],
        ],
      );
      appointments.push(row.id);
    }
    return {
      users,
      professionals,
      patients,
      processes,
      appointments,
      speciality: speciality.id,
      availability: availability.id,
    };
  });
}
