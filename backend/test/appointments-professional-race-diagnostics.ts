type TransactionState = 'NOT_ATTEMPTED' | 'UNKNOWN' | 'CONFIRMED';
export type RaceOutcome =
  { ok: true; value: { id: number } } | { ok: false; error: unknown };
const domains = new Set([
  'invalid',
  'professional-unavailable',
  'patient-not-found',
  'occupied',
  'ambiguous',
  'process-conflict',
  'invalid-schedule',
  'persistence',
]);
export function safeRaceFailure(error: unknown) {
  const e = error as {
    safe?: boolean;
    message?: string;
    code?: string;
    driverError?: { code?: string };
    matcherResult?: unknown;
  };
  const sqlstate = e?.driverError?.code ?? e?.code;
  return {
    code:
      e?.safe &&
      typeof e.message === 'string' &&
      /^[A-Z][A-Z0-9_]{0,100}$/.test(e.message)
        ? e.message
        : domains.has(e?.code ?? '')
          ? 'DOMAIN_' + e.code!.replaceAll('-', '_').toUpperCase()
          : e?.matcherResult
            ? 'ASSERTION_FAILED'
            : typeof sqlstate === 'string' && /^[A-Z0-9]{5}$/.test(sqlstate)
              ? 'POSTGRES_FAILURE'
              : 'UNEXPECTED_FAILURE',
    sqlstate:
      typeof sqlstate === 'string' && /^[A-Z0-9]{5}$/.test(sqlstate)
        ? sqlstate
        : null,
  };
}
export class RaceDiagnostics {
  phase = 'PREFLIGHT';
  readonly errors: { phase: string; code: string; sqlstate: string | null }[] =
    [];
  readonly controls: Record<string, TransactionState> = {};
  readonly closed: Record<string, 'CONFIRMED' | 'FAILED'> = {};
  constructor(readonly scenario: string) {}
  capture(error: unknown, phase = this.phase) {
    this.errors.push({ phase, ...safeRaceFailure(error) });
  }
  summary() {
    return {
      scenario: this.scenario,
      phase: this.phase,
      first: this.errors[0] ?? null,
      secondary: this.errors.slice(1),
      controls: { ...this.controls },
      closed: { ...this.closed },
    };
  }
  failure() {
    return new Error(
      'PROFESSIONAL_RACE_FAILED ' + JSON.stringify(this.summary()),
    );
  }
}
export function earlyRaceCompletion(outcome: RaceOutcome): never {
  if (!outcome.ok) throw outcome.error;
  throw Object.assign(new Error('BOOKING_COMPLETED_BEFORE_REQUIRED_SIGNAL'), {
    safe: true,
  });
}
