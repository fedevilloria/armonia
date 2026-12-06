import {
  classifyShareOrigin,
  type ShareOrigin,
} from './appointments-attendance-v2-diagnostics';
import { DataSource, QueryRunner } from 'typeorm';
import { bounded, deferred } from './appointments-attendance-v2-coordination';
import {
  attendanceTarget,
  safeAttendanceError,
} from './appointments-attendance-v2-postgres.support';

export type ProbeEvent =
  | 'QUERY_FAILED'
  | 'COMMIT_STARTED'
  | 'COMMIT_CONFIRMED'
  | 'ROLLBACK_STARTED'
  | 'ROLLBACK_CONFIRMED'
  | 'UPDATE_CONFIRMED'
  | 'FOR_SHARE_CONFIRMED';
export function attendanceProbe(
  source: DataSource,
  pause: 'lock' | 'update' | undefined,
  failAfterUpdate = false,
  event: (
    value: ProbeEvent,
    detail?: Record<string, unknown>,
  ) => void = () => {},
) {
  const original = source.createQueryRunner.bind(
    source,
  ) as DataSource['createQueryRunner'];
  const first = deferred<number>(),
    second = deferred<number>(),
    locked = deferred<void>(),
    updated = deferred<void>(),
    gate = deferred<void>();
  let firstError: unknown,
    aborted = false,
    paused = false;
  const failure = deferred<void>();
  const state = {
    updates: 0,
    commits: 0,
    rollbacks: 0,
    shares: 0,
    shareOrigins: { professional: 0, availability: 0, process: 0, unknown: 0 },
    shareSessions: [] as { pid: number; origin: ShareOrigin }[],
    pids: [] as number[],
    sharePids: [] as number[],
    commitUnknown: false,
    rollbackUnknown: false,
  };
  source.createQueryRunner = (...args) => {
    const q = original(...args),
      query = q.query.bind(q) as QueryRunner['query'];
    q.query = (async (
      sql: string,
      parameters?: unknown[],
      structured?: boolean,
    ) => {
      const command = sql.trim().toUpperCase();
      try {
        const ownedRead =
          /FOR UPDATE/.test(command) && sql.includes('appointments');
        if (ownedRead) {
          const [identity] = (await query(
            `SELECT pg_backend_pid() AS pid,current_database() AS database,current_user AS username`,
          )) as { pid: number; database: string; username: string }[];
          const target = attendanceTarget();
          if (
            identity.database !== target.database ||
            identity.username !== target.username ||
            !Number.isSafeInteger(identity.pid)
          )
            throw new Error('SESSION_IDENTITY_FAILED');
          state.pids.push(identity.pid);
          if (state.pids.length === 1) first.resolve(identity.pid);
          else if (state.pids.length === 2) second.resolve(identity.pid);
        }
        if (command === 'COMMIT') {
          state.commitUnknown = true;
          event('COMMIT_STARTED');
        }
        if (command === 'ROLLBACK') {
          state.rollbackUnknown = true;
          event('ROLLBACK_STARTED');
        }
        const result: unknown =
          structured === true
            ? await query(sql, parameters, true)
            : await query(sql, parameters);
        if (command === 'COMMIT') {
          state.commits++;
          state.commitUnknown = false;
          event('COMMIT_CONFIRMED');
        }
        if (command === 'ROLLBACK') {
          state.rollbacks++;
          state.rollbackUnknown = false;
          event('ROLLBACK_CONFIRMED');
        }
        if (/FOR SHARE/.test(command)) {
          const [session] = (await query(
            'SELECT pg_backend_pid() AS pid,current_database() AS database,current_user AS username',
          )) as { pid: number; database: string; username: string }[];
          const target = attendanceTarget();
          if (
            session.database !== target.database ||
            session.username !== target.username ||
            !Number.isSafeInteger(session.pid)
          )
            throw new Error('SESSION_IDENTITY_FAILED');
          state.sharePids.push(session.pid);
          state.shares++;
          const origin = classifyShareOrigin(sql);
          state.shareOrigins[origin]++;
          state.shareSessions.push({ pid: session.pid, origin });
          event('FOR_SHARE_CONFIRMED', { origin, pid: session.pid });
        }
        const update = /^UPDATE\s+"(?:public"\.")?appointments"/i.test(sql);
        if (update) {
          const assignments = sql.match(/ SET (.*?) WHERE /i)?.[1];
          if (
            !assignments ||
            !/^"status"\s*=\s*\$\d+,\s*"updated_at"\s*=\s*CURRENT_TIMESTAMP$/i.test(
              assignments,
            )
          )
            throw new Error('UNEXPECTED_UPDATE_COLUMNS');
          const value = result as { affected?: number };
          if (structured !== true || value.affected !== 1)
            throw new Error('UPDATE_NOT_CONFIRMED');
          state.updates++;
          event('UPDATE_CONFIRMED');
          const match = sql.match(/WHERE "?id"?\s*=\s*\$(\d+)/);
          if (!match) throw new Error('UPDATE_ID_NOT_IDENTIFIED');
          const current: unknown = await query(
            'SELECT status,therapeutic_process_id FROM public.appointments WHERE id=$1',
            [parameters?.[Number(match[1]) - 1]],
          );
          // The generated UPDATE parameter order is not assumed: production SQL may change.
          if (
            !Array.isArray(current) ||
            current.length !== 1 ||
            (current as { status: string }[])[0].status !==
              parameters?.[
                Number(assignments.match(/"status"\s*=\s*\$(\d+)/)?.[1]) - 1
              ]
          )
            throw new Error('UPDATE_READBACK_FAILED');
          updated.resolve();
        }
        if (ownedRead) locked.resolve();
        if (
          !paused &&
          ((pause === 'lock' && ownedRead) || (pause === 'update' && update))
        ) {
          paused = true;
          await bounded(gate.promise, 6000);
        }
        if ((update && failAfterUpdate) || (aborted && (ownedRead || update)))
          throw new Error('CONTROLLED_POST_UPDATE_FAILURE');
        return result;
      } catch (error) {
        if (!firstError) {
          firstError = error;
          event('QUERY_FAILED', {
            ...safeAttendanceError(error),
            commitUnknown: state.commitUnknown,
            rollbackUnknown: state.rollbackUnknown,
          });
          failure.resolve();
        }
        throw error;
      }
    }) as QueryRunner['query'];
    return q;
  };
  return {
    state,
    first: first.promise,
    second: second.promise,
    locked: locked.promise,
    updated: updated.promise,
    wait: <T>(promise: Promise<T>) =>
      bounded(
        Promise.race([
          promise,
          failure.promise.then(() => {
            throw firstError;
          }),
        ]),
        7000,
      ),
    proceed: () => gate.resolve(),
    abort: () => {
      aborted = true;
      gate.resolve();
    },
    restore: () => {
      source.createQueryRunner = original;
    },
  };
}
