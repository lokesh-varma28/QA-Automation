import { describe, expect, it, vi } from 'vitest';
import type { CallbackClient } from '../src/callback/api-callback.client.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../src/clients/api-execution-start.client.js';
import { SingleConcurrencyJobQueue } from '../src/queue/job-queue.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../src/types/contracts.js';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createSampleJob(testRunId: string): ExecutionJobRequest {
  const url = `https://example.com/${testRunId}`;
  return {
    testRunId,
    websiteUrl: url,
    testGoal: `Test goal for ${testRunId}`,
    plan: {
      plan_id: `plan-${testRunId}`,
      target_url: url,
      goal: `Test goal for ${testRunId}`,
      strategy: 'deterministic-baseline',
      estimated_steps: 1,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target',
          target: url,
          expected_result: 'HTTP < 400',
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
    pageTitle: 'Test Page',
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

describe('Mandatory Execution-Start Client Enforcement', () => {
  it('requires executionStartClient as a constructor parameter', () => {
    const executor = { executeJob: vi.fn() };
    const callbackClient: CallbackClient = { reportResult: vi.fn() };
    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(),
    };

    // Should construct successfully with all required parameters
    expect(() => {
      new SingleConcurrencyJobQueue(
        executor,
        callbackClient,
        executionStartClient,
        20,
      );
    }).not.toThrow();
  });

  it('calls execution-start before browser launch and allows execution when acknowledged', async () => {
    const browserLaunched: string[] = [];
    const startCalls: string[] = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        browserLaunched.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = { reportResult: vi.fn() };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId): Promise<ExecutionStartAcknowledgement> => {
          startCalls.push(testRunId);
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
    );

    queue.enqueue(createSampleJob('run-ack-success'));

    await vi.waitFor(() => {
      expect(startCalls).toEqual(['run-ack-success']);
      expect(browserLaunched).toEqual(['run-ack-success']);
    });

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });

  it('prevents browser launch when execution-start returns HTTP 409 and continues to next job', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const browserLaunched: string[] = [];
    const startCalls: string[] = [];
    const callbacks: Array<{ testRunId: string; status: string }> = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        browserLaunched.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId, result) => {
        callbacks.push({ testRunId, status: result.status });
      }),
    };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId): Promise<ExecutionStartAcknowledgement> => {
          startCalls.push(testRunId);
          if (testRunId === 'run-conflict') {
            return {
              acknowledged: false,
              reason: 'conflict',
              statusCode: 409,
              attempts: 1,
              retryable: false,
              conflictCode: 'TEST_RUN_QUEUE_EXPIRED',
            };
          }
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
    );

    queue.enqueue(createSampleJob('run-conflict'));
    queue.enqueue(createSampleJob('run-after-conflict'));

    await vi.waitFor(() => {
      expect(startCalls).toEqual(['run-conflict', 'run-after-conflict']);
      expect(browserLaunched).toEqual(['run-after-conflict']);
    });

    // Conflict job never launched browser or emitted callback
    expect(callbacks).toHaveLength(1);
    expect(callbacks[0]).toEqual({
      testRunId: 'run-after-conflict',
      status: 'passed',
    });

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });

  it('prevents browser launch after retry exhaustion and delivers a failure callback', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const browserLaunched: string[] = [];
    const startCalls: string[] = [];
    const callbacks: Array<{ testRunId: string; status: string }> = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        browserLaunched.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId, result) => {
        callbacks.push({ testRunId, status: result.status });
      }),
    };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId): Promise<ExecutionStartAcknowledgement> => {
          startCalls.push(testRunId);
          if (testRunId === 'run-retry-exhausted') {
            return {
              acknowledged: false,
              reason: 'transient_exhausted',
              statusCode: 503,
              attempts: 3,
              retryable: true,
            };
          }
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
    );

    queue.enqueue(createSampleJob('run-retry-exhausted'));
    queue.enqueue(createSampleJob('run-after-exhausted'));

    await vi.waitFor(() => {
      expect(callbacks).toHaveLength(2);
    });

    expect(startCalls).toEqual(['run-retry-exhausted', 'run-after-exhausted']);
    expect(browserLaunched).toEqual(['run-after-exhausted']);

    // Exhausted job delivered a failed callback
    expect(callbacks[0]).toEqual({
      testRunId: 'run-retry-exhausted',
      status: 'failed',
    });
    expect(callbacks[1]).toEqual({
      testRunId: 'run-after-exhausted',
      status: 'passed',
    });

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });

  it('queue continues processing next job after rejected execution-start without blocking', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const browserLaunched: string[] = [];
    const startCalls: string[] = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        browserLaunched.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async () => undefined),
    };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId): Promise<ExecutionStartAcknowledgement> => {
          startCalls.push(testRunId);
          if (testRunId === 'run-auth-fail') {
            return {
              acknowledged: false,
              reason: 'auth_error',
              statusCode: 401,
              attempts: 1,
              retryable: false,
            };
          }
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
    );

    queue.enqueue(createSampleJob('run-auth-fail'));
    queue.enqueue(createSampleJob('run-valid-1'));
    queue.enqueue(createSampleJob('run-valid-2'));

    await vi.waitFor(() => {
      expect(browserLaunched).toEqual(['run-valid-1', 'run-valid-2']);
    });

    expect(startCalls).toEqual(['run-auth-fail', 'run-valid-1', 'run-valid-2']);

    const summary = await queue.shutdown(1000);
    expect(summary.completedNormally).toBe(true);
  });

  it('aborts in-flight execution-start during shutdown without launching browser or emitting callbacks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const startGate = createDeferred();
    const browserLaunched: string[] = [];
    const callbacks: string[] = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        browserLaunched.push(job.testRunId);
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        callbacks.push(testRunId);
      }),
    };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId, options): Promise<ExecutionStartAcknowledgement> => {
          if (testRunId === 'run-abort-during-start') {
            await startGate.promise;
            if (options?.signal?.aborted) {
              return {
                acknowledged: false,
                reason: 'aborted',
                statusCode: null,
                attempts: 1,
                retryable: false,
              };
            }
          }
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
    );

    queue.enqueue(createSampleJob('run-abort-during-start'));
    queue.enqueue(createSampleJob('run-queued'));

    // Wait for execution-start to be in-flight
    await vi.waitFor(() => {
      expect(queue.getStats().startingTestRunId).toBe('run-abort-during-start');
    });

    // Trigger shutdown while execution-start is blocked
    const summaryPromise = queue.shutdown(1000);

    // Unblock execution-start (it should detect abort and return)
    startGate.resolve();

    const summary = await summaryPromise;

    expect(summary.completedNormally).toBe(true);
    expect(summary.unstartedPendingTestRunIds).toEqual(['run-queued']);
    expect(browserLaunched).toHaveLength(0);
    expect(callbacks).toHaveLength(0);
  });

  it('existing callback and shutdown behavior remains correct with mandatory execution-start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const browserGate = createDeferred();
    const callbackGate = createDeferred();
    const callbacks: string[] = [];
    const reconciledJobs: string[] = [];

    const executor = {
      executeJob: vi.fn(async (job) => {
        if (job.testRunId === 'run-active') {
          await browserGate.promise;
        }
        return createExecutionResult(job);
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        if (testRunId === 'run-active') {
          await callbackGate.promise;
        }
        callbacks.push(testRunId);
      }),
    };

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (): Promise<ExecutionStartAcknowledgement> => ({
          acknowledged: true,
          statusCode: 200,
          attempts: 1,
        }),
      ),
    };

    const queue = new SingleConcurrencyJobQueue(
      executor,
      callbackClient,
      executionStartClient,
      20,
      {
        pendingJobReconciler: (jobs) => {
          for (const job of jobs) {
            reconciledJobs.push(job.testRunId);
          }
        },
      },
    );

    queue.enqueue(createSampleJob('run-active'));
    queue.enqueue(createSampleJob('run-queued-1'));
    queue.enqueue(createSampleJob('run-queued-2'));

    await vi.waitFor(() => {
      expect(queue.getStats().activeTestRunId).toBe('run-active');
      expect(queue.getStats().queuedJobs).toBe(2);
    });

    const summaryPromise = queue.shutdown(2000);

    await vi.waitFor(() => {
      expect(reconciledJobs).toEqual(['run-queued-1', 'run-queued-2']);
    });

    // Callback still in-flight
    expect(callbacks).toHaveLength(0);

    // Complete browser execution -> generates callback
    browserGate.resolve();
    
    await vi.waitFor(() => {
      expect(queue.getStats().activeCallbacks).toBe(1);
    });

    // Complete callback
    callbackGate.resolve();

    const summary = await summaryPromise;

    expect(summary.completedNormally).toBe(true);
    expect(summary.completedActiveJobDuringDrain).toBe(true);
    expect(summary.unstartedPendingTestRunIds).toEqual([
      'run-queued-1',
      'run-queued-2',
    ]);
    expect(summary.callbacksDrained).toBe(true);
    expect(callbacks).toEqual(['run-active']);
  });
});
