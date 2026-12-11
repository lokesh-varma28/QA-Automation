export type DrainOutcome = 'settled' | 'timed_out';

/**
 * Waits until `getPending()` yields no active operations or `timeoutMs` elapses.
 * Always clears internal timers as soon as operations settle to avoid dangling handles.
 */
export async function waitForOperationsToSettle(
  getPending: () => ReadonlyArray<Promise<unknown>>,
  timeoutMs: number,
): Promise<DrainOutcome> {
  const deadline = Date.now() + Math.max(0, timeoutMs);

  while (true) {
    const pending = getPending();
    if (pending.length === 0) {
      return 'settled';
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return 'timed_out';
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<'timed_out'>((resolve) => {
      timeoutId = setTimeout(() => resolve('timed_out'), remainingMs);
      timeoutId.unref?.();
    });

    try {
      const outcome = await Promise.race([
        Promise.allSettled(pending).then(() => 'settled' as const),
        timeoutPromise,
      ]);
      if (outcome === 'timed_out') {
        return 'timed_out';
      }
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }
}
