export type ShareOrigin =
  'professional' | 'availability' | 'process' | 'unknown';
export function classifyShareOrigin(sql: string): ShareOrigin {
  if (
    !/^\s*SELECT\b/i.test(sql) ||
    /;|--|\/\*|\bJOIN\b|\bUNION\b|\bINTO\b/i.test(sql) ||
    (sql.match(/\bFROM\b/gi) ?? []).length !== 1
  )
    return 'unknown';
  const table =
    /\bFROM\s+(?:"public"\.)?"(profesionales|availabilities|procesos_terapeuticos)"\s+"([A-Za-z_][A-Za-z_0-9]*)"/i.exec(
      sql,
    );
  if (!table) return 'unknown';
  const expected = {
    profesionales: 'professional',
    availabilities: 'availability',
    procesos_terapeuticos: 'process',
  } as const;
  const origin = expected[table[1] as keyof typeof expected];
  if (!origin || table[2] !== origin) return 'unknown';
  const lock =
    /\bFOR SHARE(?:\s+OF\s+(?:"([A-Za-z_][A-Za-z_0-9]*)"|([A-Za-z_][A-Za-z_0-9]*)))?\s*$/i.exec(
      sql,
    );
  if (!lock) return 'unknown';
  const lockedAlias = lock[1] ?? lock[2]?.toLowerCase();
  return lockedAlias === undefined || lockedAlias === table[2]
    ? origin
    : 'unknown';
}
export type TechnicalCheck =
  | 'SHARES_TOTAL'
  | 'SHARES_PROFESSIONAL'
  | 'SHARES_AVAILABILITY'
  | 'SHARES_PROCESS'
  | 'SHARES_UNKNOWN'
  | 'PROFESSIONAL_SESSION_COUNT'
  | 'AVAILABILITY_SESSION_COUNT'
  | 'HTTP_RESULTS'
  | 'UPDATE_COUNT'
  | 'COMMIT_COUNT'
  | 'ROLLBACK_COUNT';
type TechnicalValue = number | readonly number[];
function safeValue(value: unknown): value is TechnicalValue {
  const number = (n: unknown): n is number =>
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= 2147483647;
  return (
    number(value) ||
    (Array.isArray(value) && value.length <= 8 && value.every(number))
  );
}
export class AttendanceTechnicalError extends Error {
  constructor(
    readonly check: TechnicalCheck,
    readonly expected: TechnicalValue,
    readonly observed: TechnicalValue,
  ) {
    super('ATTENDANCE_V3_TECHNICAL_EXPECTATION_FAILED');
  }
}
export function technicalEqual(
  check: TechnicalCheck,
  expected: TechnicalValue,
  observed: TechnicalValue,
): void {
  if (!safeValue(expected) || !safeValue(observed))
    throw new Error('UNSAFE_TECHNICAL_DIAGNOSTIC');
  if (JSON.stringify(expected) !== JSON.stringify(observed))
    throw new AttendanceTechnicalError(check, expected, observed);
}
export function technicalDiagnostic(error: unknown): Record<string, unknown> {
  if (
    !(error instanceof AttendanceTechnicalError) ||
    ![
      'SHARES_TOTAL',
      'SHARES_PROFESSIONAL',
      'SHARES_AVAILABILITY',
      'SHARES_PROCESS',
      'SHARES_UNKNOWN',
      'PROFESSIONAL_SESSION_COUNT',
      'AVAILABILITY_SESSION_COUNT',
      'HTTP_RESULTS',
      'UPDATE_COUNT',
      'COMMIT_COUNT',
      'ROLLBACK_COUNT',
    ].includes(error.check) ||
    !safeValue(error.expected) ||
    !safeValue(error.observed)
  )
    return {};
  return {
    check: error.check,
    expected: error.expected,
    observed: error.observed,
  };
}
export function assertConcurrentShares(
  kind: 'same' | 'opposite' | 'cancel' | 'reschedule',
  state: {
    shares: number;
    shareOrigins: Record<ShareOrigin, number>;
    shareSessions: { pid: number; origin: ShareOrigin }[];
  },
  pids: readonly number[],
): void {
  technicalEqual('SHARES_TOTAL', kind === 'reschedule' ? 3 : 2, state.shares);
  technicalEqual('SHARES_PROFESSIONAL', 2, state.shareOrigins.professional);
  technicalEqual(
    'SHARES_AVAILABILITY',
    kind === 'reschedule' ? 1 : 0,
    state.shareOrigins.availability,
  );
  technicalEqual('SHARES_PROCESS', 0, state.shareOrigins.process);
  technicalEqual('SHARES_UNKNOWN', 0, state.shareOrigins.unknown);
  technicalEqual(
    'PROFESSIONAL_SESSION_COUNT',
    2,
    new Set(
      state.shareSessions
        .filter((s) => s.origin === 'professional' && pids.includes(s.pid))
        .map((s) => s.pid),
    ).size,
  );
  technicalEqual(
    'AVAILABILITY_SESSION_COUNT',
    kind === 'reschedule' ? 1 : 0,
    state.shareSessions.filter(
      (s) => s.origin === 'availability' && s.pid === pids[1],
    ).length,
  );
}
export function refuseStoppedCase(
  stopped: boolean,
  record: (event: string, detail: Record<string, unknown>) => void,
): void {
  if (stopped) {
    record('CASE_NOT_EXECUTED', { reason: 'STOPPED_NO_RETRY' });
    throw new Error('STOPPED_NO_RETRY');
  }
}
