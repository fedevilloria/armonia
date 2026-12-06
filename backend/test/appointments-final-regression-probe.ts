import { DataSource, type QueryRunner } from 'typeorm';
import { safeAttendanceError } from './appointments-final-regression-postgres.support';
export const CASES = [
  'EXACT_START_AFTER_INSERT',
  'PAST_START_AFTER_INSERT',
  'FUTURE_START_AFTER_INSERT',
] as const;
export type CaseName = (typeof CASES)[number];
export type EventSink = (
  event: string,
  detail?: Record<string, unknown>,
) => void;
export class InsertClock {
  private value = new Date('2030-01-07T12:00:00Z');
  reset() {
    this.value = new Date('2030-01-07T12:00:00Z');
  }
  now = () => new Date(this.value);
  afterInsert(name: CaseName) {
    this.value = new Date(
      name === 'EXACT_START_AFTER_INSERT'
        ? '2030-01-07T12:30:00.000Z'
        : name === 'PAST_START_AFTER_INSERT'
          ? '2030-01-07T12:30:00.001Z'
          : '2030-01-07T12:29:59.999Z',
    );
  }
}
export interface CaseState {
  inserts: number;
  commits: number;
  rollbacks: number;
  started: number;
  commitUnknown: boolean;
  rollbackUnknown: boolean;
  inserted?: Record<string, unknown>;
  id?: number;
}
export function emptyState(): CaseState {
  return {
    inserts: 0,
    commits: 0,
    rollbacks: 0,
    started: 0,
    commitUnknown: false,
    rollbackUnknown: false,
  };
}
export function finalProbe(
  source: DataSource,
  clock: InsertClock,
  event: EventSink,
) {
  const original = source.createQueryRunner.bind(
    source,
  ) as DataSource['createQueryRunner'];
  const live = new Set<QueryRunner>();
  let name: CaseName | undefined;
  let state = emptyState();
  let active = false;
  source.createQueryRunner = (...args) => {
    const q = original(...args),
      raw = q.query.bind(q) as (
        sql: string,
        parameters?: unknown[],
        structured?: boolean,
      ) => Promise<unknown>,
      release = q.release.bind(q) as QueryRunner['release'];
    live.add(q);
    q.query = (async (
      sql: string,
      parameters?: unknown[],
      structured?: boolean,
    ) => {
      const command = sql.trim();
      if (
        /^(UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|REVOKE|MERGE|WITH|CALL|DO|COPY)\b/i.test(
          command,
        )
      ) {
        event('FORBIDDEN_OPERATION');
        throw new Error('FORBIDDEN_OPERATION');
      }
      if (
        !/^(SELECT|INSERT|LOCK TABLE|START TRANSACTION|BEGIN|SET TRANSACTION|COMMIT|ROLLBACK)\b/i.test(
          command,
        )
      )
        throw new Error('UNREVIEWED_STATEMENT');
      if (active && /^LOCK TABLE/i.test(command))
        throw new Error('UNEXPECTED_LOCK_COMMAND');
      const insert =
        /^INSERT INTO (?:(?:"public"|public)\.)?"appointments"\s*\(/i.test(
          command,
        );
      if (active && /^INSERT\b/i.test(command) && !insert)
        throw new Error('UNEXPECTED_INSERT');
      if (active && /^(START TRANSACTION|BEGIN)$/i.test(command)) {
        state.started++;
        event('TRANSACTION_STARTED');
      }
      const commit = /^COMMIT$/i.test(command),
        rollback = /^ROLLBACK$/i.test(command);
      if (commit) event('COMMIT_STARTED');
      if (rollback) event('ROLLBACK_STARTED');
      let result: unknown;
      try {
        result = await raw(sql, parameters, structured);
      } catch (error) {
        if (commit) {
          state.commitUnknown = true;
          event('COMMIT_UNKNOWN');
        }
        if (rollback) {
          state.rollbackUnknown = true;
          event('ROLLBACK_UNKNOWN');
        }
        event('QUERY_FAILED', safeAttendanceError(error));
        throw error;
      }
      if (commit) {
        if (active) state.commits++;
        event('COMMIT_CONFIRMED');
      }
      if (rollback) {
        if (active) state.rollbacks++;
        event('ROLLBACK_CONFIRMED');
      }
      if (active && insert) {
        if (!q.isTransactionActive || !name || ++state.inserts !== 1)
          throw new Error('INSERT_TRANSACTION_OR_COUNT_INVALID');
        const r = result as {
          records?: Record<string, unknown>[];
          raw?: Record<string, unknown>[];
        };
        const rows = Array.isArray(result)
          ? (result as Record<string, unknown>[])
          : (r.records ?? r.raw);
        const id = rows?.[0]?.id;
        if (typeof id !== 'number' || !Number.isInteger(id) || id < 1)
          throw new Error('INSERT_ID_NOT_CONFIRMED');
        state.id = id;
        event('INSERT_CONFIRMED', { appointmentId: id });
        clock.afterInsert(name);
        event('CLOCK_ADVANCED_AFTER_INSERT');
        const persisted = (await raw(
          'SELECT to_jsonb(a) AS row FROM public.appointments a WHERE id=$1',
          [id],
        )) as { row: Record<string, unknown> }[];
        if (persisted.length !== 1 || persisted[0].row.id !== id)
          throw new Error('INSERT_NOT_VISIBLE_IN_OWN_TRANSACTION');
        state.inserted = persisted[0].row;
        event('INSERT_ROW_CAPTURED', { appointmentId: id });
      }
      return result;
    }) as QueryRunner['query'];
    q.release = async () => {
      await release();
      live.delete(q);
      event('QUERY_RUNNER_RELEASED');
    };
    // connect() stays original: PostgresQueryRunner.query() relies on its actual return value.
    return q;
  };
  return {
    get state() {
      return state;
    },
    live,
    begin(scenario: CaseName) {
      if (live.size || active) throw new Error('RUNNER_LEAK_OR_CASE_ACTIVE');
      name = scenario;
      state = emptyState();
      active = true;
      clock.reset();
    },
    end() {
      if (live.size) throw new Error('RUNNER_NOT_RELEASED');
      active = false;
      name = undefined;
    },
    restore() {
      if (live.size) throw new Error('RUNNER_NOT_RELEASED');
      source.createQueryRunner = original;
    },
  };
}
export function verifyCase(
  name: CaseName,
  state: CaseState,
  status: number,
  rows: Record<string, unknown>[],
) {
  const future = name === 'FUTURE_START_AFTER_INSERT';
  if (
    state.inserts !== 1 ||
    state.started !== 1 ||
    state.commitUnknown ||
    state.rollbackUnknown ||
    !state.inserted ||
    status !== (future ? 201 : 400) ||
    state.commits !== (future ? 1 : 0) ||
    state.rollbacks !== (future ? 0 : 1) ||
    rows.length !== (future ? 1 : 0)
  )
    throw new Error('CASE_TRANSACTION_OR_HTTP_MISMATCH');
  if (future && JSON.stringify(rows[0]) !== JSON.stringify(state.inserted))
    throw new Error('PERSISTED_ROW_MISMATCH');
}
