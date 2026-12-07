import type { QueryRunner } from 'typeorm';
function need(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code);
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export async function bounded<T>(promise: Promise<T>, ms = 18000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(Object.assign(new Error('RACE_TIMEOUT'), { safe: true })),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// La espera se aprueba por evidencia del servidor, nunca por el tiempo transcurrido.
export async function observeBlocking(
  observer: QueryRunner,
  waiting: number,
  blocking: number,
  allowed: number[],
  signal?: AbortSignal,
): Promise<void> {
  if (
    waiting === blocking ||
    !allowed.includes(waiting) ||
    !allowed.includes(blocking)
  )
    throw new Error('PIDs del ensayo invalidos');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    need(!signal?.aborted, 'OBSERVATION_ABORTED');
    await observer.query('SELECT pg_stat_clear_snapshot()');
    const sessions = (await observer.query(
      'SELECT pid FROM pg_stat_activity WHERE datname=current_database()',
    )) as { pid: number }[];
    if (sessions.some((row) => !allowed.includes(row.pid)))
      need(false, 'UNEXPECTED_CONNECTION');
    const [row] = (await observer.query(
      "SELECT pg_blocking_pids($1) AS blockers,EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock') AS waiting",
      [waiting],
    )) as { blockers: number[]; waiting: boolean }[];
    if (row?.waiting && row.blockers.includes(blocking)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  need(false, 'BLOCK_NOT_OBSERVED');
}
