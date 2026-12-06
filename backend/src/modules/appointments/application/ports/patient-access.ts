export interface AuthorizedTherapeuticProcess {
  readonly therapeuticProcessId: number;
  readonly patientId: number;
  readonly professionalId: number;
}

// El resultado solo es valido mientras permanezca abierta la transaccion.
export interface PatientAccess {
  resolveForBooking(
    patientId: number,
    professionalId: number,
  ): Promise<AuthorizedTherapeuticProcess | null>;
}
