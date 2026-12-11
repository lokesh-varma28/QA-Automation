import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiCallbackClient,
  type CallbackClient,
} from '../src/callback/api-callback.client.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../src/clients/api-execution-start.client.js';
import { parseWorkerConfig } from '../src/config/env.js';
import {
  CallbackCapacityError,
  DuplicateJobError,
  SingleConcurrencyJobQueue,
  WorkerDrainingError,
  type JobExecutor,
} from '../src/queue/job-queue.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../src/types/contracts.js';

function createGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockExecutionStartClient(): ExecutionStartClient {
  return {
    notifyExecutionStart: vi.fn(
      async (): Promise<ExecutionStartAcknowledgement> => ({
        acknowledged: true,
        statusCode: 200,
        attempts: 1,
      }),
    ),
  };
}

function createSampleJob(testRunId: string): ExecutionJobRequest {
  const url = `https://example.com/run/${testRunId}`;
  return {
    testRunId,
    websiteUrl: url,
    testGoal: `Verify baseline audit for ${testRunId}`,
    plan: {
      plan_id: `plan-${testRunId}`,
      target_url: url,
      goal: `Verify baseline audit for ${testRunId}`,
      strategy: 'deterministic-baseline',
      estimated_steps: 1,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target URL',
          target: url,
          expected_result: 'Document responds with HTTP < 400',
        },
      ],
      assertions: ['Entry URL returns HTTP < 400'],
    },
  };
}

function createExecutionResult(job: ExecutionJobRequest): ExecutionResult {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status: 'passed',
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: '2026-12-06T10:00:01.000Z',
    durationMs: 1000,
    finalUrl: job.websiteUrl,
    httpStatus: 200,
    pageTitle: `Title for ${job.testRunId}`,
    summary: {
      totalSteps: 1,
      passedSteps: 1,
      failedSteps: 0,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: 0,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [],
    pageErrors: [],
    http5xxResponses: [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: null,
    error: null,
  };
}

describe('SingleConcurrencyJobQueue decoupling and safe lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('allows the next browser job to run immediately when a prior callback is slow/stalled', async () => {
    const callbackGate1 = createGate();
    const browserExecutions: string[] = [];
    const callbackCompletions: string[] = [];

    const executor: JobExecutor = {
      executeJob: vi.fn(async (job) => {
        browserExecutions.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        if (testRunId === 'run-slow-cb') {
          await callbackGate1.promise;
        }
        callbackCompletions.push(testRunId);
      }),
    };

    const queue = new SingleConcurrencyJobQueue(executor, callbackClient, createMockExecutionStartClient(), 20, {
      maxConcurrentCallbacks: 2,
      maxQueuedCallbacks: 5,
    });

    queue.enqueue(createSampleJob('run-slow-cb'));
    queue.enqueue(createSampleJob('run-fast-next'));

    // Second browser job must execute AND complete its own callback while first callback is still stuck.
    await vi.waitFor(() => {
      expect(browserExecutions).toEqual(['run-slow-cb', 'run-fast-next']);
      expect(callbackCompletions).toEqual(['run-fast-next']);
    });

    expect(queue.getStats()).toMatchObject({
      activeJobs: 0,
      queuedJobs: 0,
      activeCallbacks: 1,
      queuedCallbacks: 0,
      pendingCallbacks: 1,
    });

    callbackGate1.resolve();
    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
    expect(callbackCompletions).toEqual(['run-fast-next', 'run-slow-cb']);
  });

  it('enforces browser concurrency === 1 and preserves FIFO job ordering even with stalled callbacks', async () => {
    let activeBrowserCount = 0;
    let maxObservedConcurrency = 0;
    const startedOrder: string[] = [];
    const gates = new Map<string, ReturnType<typeof createGate>>();
    const callbackGates = new Map<string, ReturnType<typeof createGate>>();

    for (const id of ['job-1', 'job-2', 'job-3', 'job-4']) {
      gates.set(id, createGate());
      callbackGates.set(id, createGate());
    }

    const executor: JobExecutor = {
      executeJob: vi.fn(async (job) => {
        activeBrowserCount += 1;
        maxObservedConcurrency = Math.max(
          maxObservedConcurrency,
          activeBrowserCount,
        );
        startedOrder.push(job.testRunId);
        await gates.get(job.testRunId)!.promise;
        activeBrowserCount -= 1;
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        await callbackGates.get(testRunId)!.promise;
      }),
    };

    const queue = new SingleConcurrencyJobQueue(executor, callbackClient, createMockExecutionStartClient(), 20, {
      maxConcurrentCallbacks: 4,
      maxQueuedCallbacks: 10,
    });

    queue.enqueue(createSampleJob('job-1'));
    queue.enqueue(createSampleJob('job-2'));
    queue.enqueue(createSampleJob('job-3'));
    queue.enqueue(createSampleJob('job-4'));

    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['job-1']);
    });
    expect(queue.getStats().activeTestRunId).toBe('job-1');
    expect(queue.getStats().queuedJobs).toBe(3);

    // Finish browser jobs 1..4 while ALL callbacks remain blocked.
    gates.get('job-1')!.resolve();
    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['job-1', 'job-2']);
    });

    gates.get('job-2')!.resolve();
    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['job-1', 'job-2', 'job-3']);
    });

    gates.get('job-3')!.resolve();
    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['job-1', 'job-2', 'job-3', 'job-4']);
    });

    gates.get('job-4')!.resolve();
    await vi.waitFor(() => {
      expect(queue.getStats()).toMatchObject({
        activeJobs: 0,
        queuedJobs: 0,
        activeCallbacks: 4,
      });
    });

    expect(maxObservedConcurrency).toBe(1);
    expect(startedOrder).toEqual(['job-1', 'job-2', 'job-3', 'job-4']);

    for (const gate of callbackGates.values()) {
      gate.resolve();
    }
    const summary = await queue.shutdown(1000);
    expect(summary.callbacksDrained).toBe(true);
  });

  it('applies backpressure when callback capacity is exhausted without discarding results and rejects new intake', async () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const cbGate1 = createGate();
    const cbGate2 = createGate();
    const cbGate3 = createGate();

    const executedJobs: string[] = [];
    const deliveredCallbacks: string[] = [];

    const executor: JobExecutor = {
      executeJob: vi.fn(async (job) => {
        executedJobs.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        if (testRunId === 'run-1') await cbGate1.promise;
        if (testRunId === 'run-2') await cbGate2.promise;
        if (testRunId === 'run-3') await cbGate3.promise;
        deliveredCallbacks.push(testRunId);
      }),
    };

    // Total callback capacity = 1 active + 1 queued = 2.
    const queue = new SingleConcurrencyJobQueue(executor, callbackClient, createMockExecutionStartClient(), 20, {
      maxConcurrentCallbacks: 1,
      maxQueuedCallbacks: 1,
    });

    // Enqueue 3 jobs upfront before execution begins.
    queue.enqueue(createSampleJob('run-1'));
    queue.enqueue(createSampleJob('run-2'));
    queue.enqueue(createSampleJob('run-3'));

    // run-1 & run-2 execute and fill the bounded callback queue (1 active + 1 queued).
    // run-3 MUST stay queued in pendingJobs under backpressure (not dropped, not started without callback capacity).
    await vi.waitFor(() => {
      expect(executedJobs).toEqual(['run-1', 'run-2']);
      expect(queue.getStats()).toMatchObject({
        activeJobs: 0,
        queuedJobs: 1,
        activeCallbacks: 1,
        queuedCallbacks: 1,
        callbackCapacityExhausted: true,
      });
    });
    expect(warnSpy).toHaveBeenCalled();

    // New job intake is explicitly rejected with CallbackCapacityError while saturated.
    expect(() => queue.enqueue(createSampleJob('run-4-rejected'))).toThrow(
      CallbackCapacityError,
    );

    // Release run-1 callback -> run-2 callback starts -> callback capacity opens -> run-3 executes & delivers!
    cbGate1.resolve();
    await vi.waitFor(() => {
      expect(executedJobs).toEqual(['run-1', 'run-2', 'run-3']);
    });

    cbGate2.resolve();
    cbGate3.resolve();

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
    expect(deliveredCallbacks).toEqual(['run-1', 'run-2', 'run-3']);
  });

  it('never repeats browser execution when callbacks fail and rejects duplicate testRunIds while callbacks are delayed', async () => {
    vi.useFakeTimers();

    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: 'test-worker-queue-secret-1234567890',
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('upstream error', { status: 503 }));

    const callbackClient = new ApiCallbackClient(config);
    const executeSpy = vi.fn(async (job: ExecutionJobRequest) =>
      createExecutionResult(job),
    );

    const queue = new SingleConcurrencyJobQueue(
      { executeJob: executeSpy },
      callbackClient,
      createMockExecutionStartClient(),
      20,
      {
        maxConcurrentCallbacks: 2,
        maxQueuedCallbacks: 5,
        sharedSecretForLog: config.sharedSecret,
      },
    );

    queue.enqueue(createSampleJob('run-cb-fail-once'));

    // Let browser execution finish and enter retry attempt 1 + backoff.
    await vi.advanceTimersByTimeAsync(0);
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(queue.getStats()).toMatchObject({
      activeJobs: 0,
      activeCallbacks: 1,
    });

    // Re-submitting same testRunId while callback is still retrying must fail with 409 DuplicateJobError.
    expect(() => queue.enqueue(createSampleJob('run-cb-fail-once'))).toThrow(
      DuplicateJobError,
    );

    // Exhaust all 3 callback attempts (250ms + 500ms backoffs).
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // Browser job must still have executed only once.
    expect(executeSpy).toHaveBeenCalledTimes(1);
    // Duplicate ID remains protected after callback failure.
    expect(() => queue.enqueue(createSampleJob('run-cb-fail-once'))).toThrow(
      DuplicateJobError,
    );

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });

  it('handles shutdown safely: rejects new jobs, stops queued jobs explicitly without fake callbacks, waits for active execution and callbacks within budget', async () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const browserGate1 = createGate();
    const callbackGate0 = createGate();
    const callbackGate1 = createGate();

    const executedJobs: string[] = [];
    const callbackCalls: string[] = [];
    const reconciledJobs: string[] = [];

    const executor: JobExecutor = {
      executeJob: vi.fn(async (job) => {
        executedJobs.push(job.testRunId);
        if (job.testRunId === 'run-active') {
          await browserGate1.promise;
        }
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        callbackCalls.push(testRunId);
        if (testRunId === 'run-prior-cb') {
          await callbackGate0.promise;
        }
        if (testRunId === 'run-active') {
          await callbackGate1.promise;
        }
      }),
    };

    const queue = new SingleConcurrencyJobQueue(executor, callbackClient, createMockExecutionStartClient(), 20, {
      maxConcurrentCallbacks: 2,
      maxQueuedCallbacks: 5,
      pendingJobReconciler: (jobs) => {
        for (const job of jobs) {
          reconciledJobs.push(job.testRunId);
        }
      },
    });

    // 1. Run 'run-prior-cb' so it finishes browser execution and has an in-flight callback.
    queue.enqueue(createSampleJob('run-prior-cb'));
    await vi.waitFor(() => {
      expect(callbackCalls).toEqual(['run-prior-cb']);
      expect(queue.getStats().activeJobs).toBe(0);
    });

    // 2. Start 'run-active' (blocked on browserGate1) and queue 'run-queued-1', 'run-queued-2'.
    queue.enqueue(createSampleJob('run-active'));
    queue.enqueue(createSampleJob('run-queued-1'));
    queue.enqueue(createSampleJob('run-queued-2'));

    await vi.waitFor(() => {
      expect(queue.getStats().activeTestRunId).toBe('run-active');
      expect(queue.getStats().queuedJobs).toBe(2);
    });

    // 3. Begin shutdown.
    let shutdownSettled = false;
    const shutdownPromise = queue.shutdown(5_000).then((res) => {
      shutdownSettled = true;
      return res;
    });

    // New jobs must immediately be rejected with WorkerDrainingError.
    expect(() => queue.enqueue(createSampleJob('run-rejected-during-shutdown'))).toThrow(
      WorkerDrainingError,
    );

    // Unstarted queued jobs must be handled explicitly and NOT sent to callbackClient.
    await vi.waitFor(() => {
      expect(reconciledJobs).toEqual(['run-queued-1', 'run-queued-2']);
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls.flat().join(' ')).toContain('run-queued-1');
    expect(warnSpy.mock.calls.flat().join(' ')).toContain('run-queued-2');

    // Shutdown must still be waiting while active browser job is executing.
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    // Finish active browser execution -> produces callback for 'run-active'.
    browserGate1.resolve();
    await vi.waitFor(() => {
      expect(callbackCalls).toEqual(['run-prior-cb', 'run-active']);
    });

    // Shutdown must STILL wait for both 'run-prior-cb' and 'run-active' callbacks!
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    // Release first callback -> still waiting on 'run-active' callback.
    callbackGate0.resolve();
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    // Release 'run-active' callback -> shutdown completes cleanly!
    callbackGate1.resolve();
    const summary = await shutdownPromise;

    expect(summary).toEqual({
      completedNormally: true,
      activeJobWaitTimedOut: false,
      activeTestRunIdAtStart: 'run-active',
      activeTestRunIdRemaining: null,
      completedActiveJobDuringDrain: true,
      unstartedPendingTestRunIds: ['run-queued-1', 'run-queued-2'],
      reconciliationDisposition: 'custom_reconciler',
      callbacksDrained: true,
      remainingActiveCallbacks: 0,
      remainingQueuedCallbacks: 0,
      undeliveredTestRunIds: [],
    });

    // Queued unstarted jobs must NEVER have executed or emitted fake ExecutionResult callbacks.
    expect(executedJobs).toEqual(['run-prior-cb', 'run-active']);
    expect(callbackCalls).toEqual(['run-prior-cb', 'run-active']);
  });

  it('logs explicit reconciliation for unstarted jobs and explicit undelivered callback errors when shutdown budget expires', async () => {
    vi.useFakeTimers();

    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const callbackGate = createGate();
    const reportResultSpy = vi.fn(async () => {
      await callbackGate.promise;
    });
    const callbackClient: CallbackClient = {
      reportResult: reportResultSpy,
    };

    const browserGate = createGate();
    const queue = new SingleConcurrencyJobQueue(
      {
        executeJob: vi.fn(async (job) => {
          if (job.testRunId === 'run-browser-hang') {
            await browserGate.promise;
          }
          return createExecutionResult(job);
        }),
      },
      callbackClient,
      createMockExecutionStartClient(),
      20,
    );

    // Complete run-cb-stuck so its callback stays stuck in-flight.
    queue.enqueue(createSampleJob('run-cb-stuck'));
    await vi.advanceTimersByTimeAsync(0);

    // Start run-browser-hang and queue run-unstarted.
    queue.enqueue(createSampleJob('run-browser-hang'));
    queue.enqueue(createSampleJob('run-unstarted'));
    await vi.advanceTimersByTimeAsync(0);

    const shutdownPromise = queue.shutdown(500);
    await vi.advanceTimersByTimeAsync(500);
    const summary = await shutdownPromise;

    expect(summary).toEqual({
      completedNormally: false,
      activeJobWaitTimedOut: true,
      activeTestRunIdAtStart: 'run-browser-hang',
      activeTestRunIdRemaining: 'run-browser-hang',
      completedActiveJobDuringDrain: false,
      unstartedPendingTestRunIds: ['run-unstarted'],
      reconciliationDisposition: 'api_watchdog_reconciliation',
      callbacksDrained: false,
      remainingActiveCallbacks: 1,
      remainingQueuedCallbacks: 0,
      undeliveredTestRunIds: ['run-cb-stuck'],
    });

    expect(warnSpy.mock.calls.flat().join(' ')).toContain('run-unstarted');
    const errors = errorSpy.mock.calls.flat().join(' ');
    expect(errors).toContain('run-browser-hang');
    expect(errors).toContain('run-cb-stuck');
    expect(reportResultSpy).toHaveBeenCalledTimes(1);

    // Clean up deferred gates.
    browserGate.resolve();
    callbackGate.resolve();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('does not block Job 2 browser execution or Job 2 callback while Job 1 ApiCallbackClient is blocked in retry backoff', async () => {
    vi.useFakeTimers();

    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: 'test-worker-slow-api-secret-1234567890',
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);

    const getFetchUrlString = (input: string | URL | Request): string =>
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const slowFirstAttemptGate = createDeferred<Response>();
    const deliveredUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        const urlStr = getFetchUrlString(url);
        if (urlStr.includes('/run-slow-api/')) {
          const callCountForRun1 = fetchSpy.mock.calls.filter((call) =>
            getFetchUrlString(call[0]).includes('/run-slow-api/'),
          ).length;
          if (callCountForRun1 === 1) {
            return slowFirstAttemptGate.promise;
          }
          deliveredUrls.push('run-slow-api-retry');
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        deliveredUrls.push('run-fast-api');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    const executedJobs: string[] = [];
    const queue = new SingleConcurrencyJobQueue(
      {
        executeJob: vi.fn(async (job) => {
          executedJobs.push(job.testRunId);
          return createExecutionResult(job);
        }),
      },
      new ApiCallbackClient(config),
      createMockExecutionStartClient(),
      20,
      {
        maxConcurrentCallbacks: config.maxConcurrentCallbacks,
        maxQueuedCallbacks: config.maxQueuedCallbacks,
        sharedSecretForLog: config.sharedSecret,
      },
    );

    queue.enqueue(createSampleJob('run-slow-api'));
    queue.enqueue(createSampleJob('run-fast-api'));

    // Both browser jobs run immediately and Job 2's callback finishes while Job 1's attempt 1 is still hanging!
    await vi.advanceTimersByTimeAsync(0);
    expect(executedJobs).toEqual(['run-slow-api', 'run-fast-api']);
    expect(deliveredUrls).toEqual(['run-fast-api']);
    expect(queue.getStats()).toMatchObject({
      activeJobs: 0,
      queuedJobs: 0,
      activeCallbacks: 1,
    });

    // Reject attempt 1 with a timeout error; retry succeeds after 250ms backoff.
    slowFirstAttemptGate.reject(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    );
    await vi.advanceTimersByTimeAsync(250);

    expect(deliveredUrls).toEqual(['run-fast-api', 'run-slow-api-retry']);
    expect(errorSpy).not.toHaveBeenCalled();

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });
});
