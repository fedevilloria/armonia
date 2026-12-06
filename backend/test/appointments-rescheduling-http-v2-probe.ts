import { DataSource, QueryRunner } from 'typeorm';
import { deferred, bounded } from './appointments-professional-race.support';
import {
  Recorder,
  ReschedulingMode,
  need,
  safeFailure,
  session,
  migrations,
} from './appointments-rescheduling-http-v2-postgres.support';
import { unchangedExceptCancellation } from './appointments-rescheduling-http-v2-audit';
export type Fault =
  'before-update' | 'after-update' | 'before-insert' | 'after-insert';
export function trace(
  source: DataSource,
  mode: ReschedulingMode,
  record: Recorder,
  pause?: 'lock' | 'update' | 'insert',
  fault?: Fault,
) {
  const original = source.createQueryRunner.bind(
    source,
  ) as DataSource['createQueryRunner'];
  const locked = deferred<void>(),
    updated = deferred<void>(),
    inserted = deferred<void>(),
    first = deferred<number>(),
    second = deferred<number>(),
    secondTransaction = deferred<number>(),
    gate = deferred<void>(),
    failed = deferred<void>();
  let firstError: unknown,
    hasError = false,
    paused = false,
    aborted = false;
  const state = {
    updates: 0,
    inserts: 0,
    commits: 0,
    rollbacks: 0,
    commitUnknown: false,
    rollbackUnknown: false,
    pids: [] as number[],
    transactionPids: [] as number[],
    allocatedIds: [] as number[],
  };
  source.createQueryRunner = (...args) => {
    const q = original(...args),
      raw = q.query.bind(q) as QueryRunner['query'];
    let originalBefore: Record<string, unknown> | undefined,
      originalId: number | undefined;
    q.query = (async (
      sql: string,
      parameters?: unknown[],
      structured?: boolean,
    ) => {
      const command = sql.trim().toUpperCase();
      const ownedRead =
        /FOR UPDATE/.test(command) && sql.includes('appointments');
      const update = /^UPDATE\s+"(?:public"\.")?appointments"/i.test(sql),
        insert = /^INSERT INTO\s+"(?:public"\.")?appointments"/i.test(sql);
      try {
        if (ownedRead || /FOR SHARE/.test(command)) {
          // Verificar el runner real antes de observar o instrumentar su avance.
          const pid = await session(qProxy(raw), mode, false);
          if (!state.transactionPids.includes(pid)) {
            state.transactionPids.push(pid);
            if (state.transactionPids.length === 2)
              secondTransaction.resolve(pid);
          }
          if (ownedRead) {
            state.pids.push(pid);
            if (state.pids.length === 1) first.resolve(pid);
            else if (state.pids.length === 2) second.resolve(pid);
          }
        }
        if (
          (aborted && (ownedRead || update || insert)) ||
          (update && fault === 'before-update') ||
          (insert && fault === 'before-insert')
        )
          throw new Error('CONTROLLED_WRITE_FAILURE');
        let before: Record<string, unknown> | undefined,
          updateId: number | undefined;
        if (update) {
          const assignments = sql.match(/ SET (.*?) WHERE /i)?.[1];
          need(
            assignments &&
              /^"status"\s*=\s*\$\d+,\s*"updated_at"\s*=\s*CURRENT_TIMESTAMP$/i.test(
                assignments,
              ),
            'UNEXPECTED_UPDATE_COLUMNS',
          );
          const id = sql.match(/WHERE "?id"?\s*=\s*\$(\d+)/);
          need(id, 'UPDATE_ID_NOT_IDENTIFIED');
          updateId = parameters?.[Number(id[1]) - 1] as number;
          need(Number.isSafeInteger(updateId), 'UPDATE_ID_INVALID');
          [before] = (await raw(
            'SELECT * FROM public.appointments WHERE id=$1',
            [updateId],
          )) as Record<string, unknown>[];
          need(before, 'ORIGINAL_ROW_MISSING');
        }
        if (command === 'COMMIT') {
          state.commitUnknown = true;
          record('COMMIT_STARTED');
        }
        if (command === 'ROLLBACK') {
          state.rollbackUnknown = true;
          record('ROLLBACK_STARTED');
        }
        const result: unknown =
          structured === true
            ? await raw(sql, parameters, true)
            : await raw(sql, parameters);
        if (command === 'COMMIT') {
          state.commits++;
          state.commitUnknown = false;
          record('COMMIT_CONFIRMED');
        }
        if (command === 'ROLLBACK') {
          state.rollbacks++;
          state.rollbackUnknown = false;
          record('ROLLBACK_CONFIRMED');
        }
        if (ownedRead) {
          locked.resolve();
        }
        if (update) {
          need(
            structured === true &&
              (result as { affected?: number }).affected === 1,
            'UPDATE_NOT_CONFIRMED',
          );
          const [after] = (await raw(
            'SELECT * FROM public.appointments WHERE id=$1',
            [updateId],
          )) as Record<string, unknown>[];
          need(
            after &&
              before &&
              unchangedExceptCancellation(before, after) &&
              ['RESCHEDULED', 'CANCELLED'].includes(String(after.status)),
            'UPDATE_PRESERVATION_FAILED',
          );
          originalBefore = before;
          originalId = updateId;
          state.updates++;
          record('UPDATE_CONFIRMED', { appointmentId: updateId });
          updated.resolve();
        }
        if (insert) {
          const values = (
            structured
              ? (result as { records?: { id?: number }[] }).records
              : result
          ) as { id?: number }[] | undefined;
          const id = values?.[0]?.id;
          need(id && Number.isSafeInteger(id), 'INSERT_NOT_CONFIRMED');
          const [child] = (await raw(
            'SELECT * FROM public.appointments WHERE id=$1',
            [id],
          )) as Record<string, unknown>[];
          need(child && child.status === 'RESERVED', 'INSERT_STATE_MISMATCH');
          if (originalBefore) {
            need(
              child.rescheduled_from_id === originalId &&
                child.professional_id === originalBefore.professional_id &&
                child.patient_id === originalBefore.patient_id &&
                child.therapeutic_process_id ===
                  originalBefore.therapeutic_process_id,
              'INSERT_IDENTITY_OR_LINK_MISMATCH',
            );
          } else
            need(
              child.rescheduled_from_id === null,
              'ORDINARY_INSERT_HAS_PARENT',
            );
          state.inserts++;
          state.allocatedIds.push(id);
          record('INSERT_CONFIRMED', { allocatedAppointmentId: id });
          inserted.resolve();
        }
        if (
          (update && fault === 'after-update') ||
          (insert && fault === 'after-insert')
        )
          throw new Error('CONTROLLED_POST_WRITE_FAILURE');
        if (
          !paused &&
          ((pause === 'lock' && ownedRead) ||
            (pause === 'update' && update) ||
            (pause === 'insert' && insert))
        ) {
          paused = true;
          await bounded(gate.promise, 6500);
          if (aborted) throw new Error('CONTROLLED_ABORT');
        }
        return result;
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
          record('FIRST_QUERY_FAILURE', {
            ...safeFailure(error),
            commitUnknown: state.commitUnknown,
            rollbackUnknown: state.rollbackUnknown,
          });
          failed.resolve();
        }
        throw error;
      }
    }) as QueryRunner['query'];
    return q;
  };
  return {
    state,
    locked: locked.promise,
    updated: updated.promise,
    inserted: inserted.promise,
    first: first.promise,
    second: second.promise,
    secondTransaction: secondTransaction.promise,
    wait: <T>(promise: Promise<T>) =>
      bounded(
        Promise.race([
          promise,
          failed.promise.then(() => {
            throw firstError;
          }),
        ]),
        7500,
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
// Leer con el mismo runner, sin volver a instrumentar la consulta de identidad.
function qProxy(query: QueryRunner['query']) {
  return { query } as QueryRunner;
}
export async function first19(source: DataSource) {
  need(source.migrations.length === 20, 'EXPECTED_20_LOADED_MIGRATIONS');
  need(
    JSON.stringify(
      source.migrations.map((m) => m.name ?? m.constructor.name),
    ) === JSON.stringify(migrations().map((m) => m.name)),
    'LOADED_MIGRATIONS_MISMATCH',
  );
  const tail = source.migrations.splice(19);
  try {
    need(Number(source.migrations.length) === 19, 'EXACT_FIRST_19_REQUIRED');
    return await source.runMigrations({ transaction: 'all' });
  } finally {
    source.migrations.push(...tail);
  }
}
