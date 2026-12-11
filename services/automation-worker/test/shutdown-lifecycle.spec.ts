import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallbackClient } from '../src/callback/api-callback.client.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../src/clients/api-execution-start.client.js';
import {
  parseWorkerConfig,
  WORKER_SHARED_SECRET_HEADER,
} from '../src/config/env.js';
import {
  computeShutdownDrainBudgetMs,
  createGracefulShutdownHandler,
} from '../src/lifecycle/shutdown.js';
import { SingleConcurrencyJobQueue } from '../src/queue/job-queue.js';
import { createWorkerApp } from '../src/server.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../src/types/contracts.js';

const TEST_SECRET = 'test-shutdown-lifecycle-secret-123456';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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
  const url = 'https://example.com/';
  return {
    testRunId,
    websiteUrl: url,
    testGoal: 'Verify baseline page load and readiness',
    plan: {
      plan_id: `plan-${testRunId}`,
      target_url: url,
      goal: 'Verify baseline page load and readiness',
      strategy: 'deterministic-baseline',
      estimated_steps: 1,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target URL',
          target: url,
          expected_result: 'HTTP status < 400',
        },
      ],
      assertions: ['Entry URL responds with HTTP < 400'],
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
    pageTitle: 'Example',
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

describe('Worker graceful shutdown lifecycle and HTTP intake controls', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('computes bounded shutdown drain budget from execution and callback timeouts without changing configured timeouts', () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
    });
    expect(config.executionTimeoutMs).toBe(30_000);
    expect(config.callbackTimeoutMs).toBe(25_000);
    expect(computeShutdownDrainBudgetMs(config)).toBe(57_000);
  });

  it('does not call process.exit while active browser execution or in-flight callbacks remain within drain budget', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const browserGate = createDeferred();
    const callbackGate = createDeferred();
    const deliveredCallbacks: string[] = [];

    const queue = new SingleConcurrencyJobQueue(
      {
        executeJob: vi.fn(async (job) => {
          if (job.testRunId === 'run-active') {
            await browserGate.promise;
          }
          return createExecutionResult(job);
        }),
      },
      {
        reportResult: vi.fn(async (testRunId) => {
          if (testRunId === 'run-active') {
            await callbackGate.promise;
          }
          deliveredCallbacks.push(testRunId);
        }),
      },
      createMockExecutionStartClient(),
      20,
    );

    queue.enqueue(createSampleJob('run-active'));
    queue.enqueue(createSampleJob('run-pending-unstarted'));

    await vi.waitFor(() => {
      expect(queue.getStats().activeTestRunId).toBe('run-active');
    });

    const serverCloseGate = createDeferred();
    const serverCloseSpy = vi.fn((cb?: (err?: Error) => void) => {
      void serverCloseGate.promise.then(() => cb?.());
    });
    const exitSpy = vi.fn();
    const logger = { log: vi.fn(), error: vi.fn() };

    const handleShutdown = createGracefulShutdownHandler({
      server: { close: serverCloseSpy },
      queue,
      drainBudgetMs: 5_000,
      onExit: exitSpy,
      logger,
    });

    const firstCall = handleShutdown('SIGTERM');
    const duplicateCall = handleShutdown('SIGINT');
    expect(duplicateCall).toBe(firstCall);
    expect(serverCloseSpy).toHaveBeenCalledTimes(1);

    // Active browser job still running -> must NOT exit.
    await Promise.resolve();
    expect(exitSpy).not.toHaveBeenCalled();

    // Finish active browser job -> callback still in-flight -> must NOT exit.
    browserGate.resolve();
    await vi.waitFor(() => {
      expect(queue.getStats().activeCallbacks).toBe(1);
    });
    expect(exitSpy).not.toHaveBeenCalled();

    // Finish callback, server still closing -> must NOT exit until server.close callback fires.
    callbackGate.resolve();
    await vi.waitFor(() => {
      expect(deliveredCallbacks).toEqual(['run-active']);
    });
    expect(exitSpy).not.toHaveBeenCalled();

    // Complete server close -> exit(0) is called!
    serverCloseGate.resolve();
    const summary = await firstCall;

    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(summary).toMatchObject({
      completedNormally: true,
      completedActiveJobDuringDrain: true,
      unstartedPendingTestRunIds: ['run-pending-unstarted'],
      callbacksDrained: true,
    });
  });

  it('calls process exit after drain budget expires when tracked work remains hung', async () => {
    vi.useFakeTimers();

    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const hungBrowserGate = createDeferred();
    const queue = new SingleConcurrencyJobQueue(
      {
        executeJob: vi.fn(async (job) => {
          await hungBrowserGate.promise;
          return createExecutionResult(job);
        }),
      },
      { reportResult: vi.fn(async () => undefined) },
      createMockExecutionStartClient(),
      20,
    );

    queue.enqueue(createSampleJob('run-hung-shutdown'));
    await vi.advanceTimersByTimeAsync(0);

    const exitSpy = vi.fn();
    const logger = { log: vi.fn(), error: vi.fn() };
    const handleShutdown = createGracefulShutdownHandler({
      server: { close: (cb) => cb?.() },
      queue,
      drainBudgetMs: 400,
      onExit: exitSpy,
      logger,
    });

    const shutdownPromise = handleShutdown('SIGINT');
    await vi.advanceTimersByTimeAsync(399);
    expect(exitSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    const summary = await shutdownPromise;

    expect(summary?.completedNormally).toBe(false);
    expect(summary?.activeJobWaitTimedOut).toBe(true);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(logger.error).toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();

    hungBrowserGate.resolve();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('rejects new HTTP jobs with 503 WORKER_CALLBACK_BACKPRESSURE when callback capacity is saturated and 503 WORKER_DRAINING during shutdown', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_MAX_CONCURRENT_CALLBACKS: '1',
      WORKER_MAX_QUEUED_CALLBACKS: '1',
    });

    const cbGate1 = createDeferred();
    const cbGate2 = createDeferred();
    const executed: string[] = [];
    const delivered: string[] = [];

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId) => {
        if (testRunId === 'run-http-1') await cbGate1.promise;
        if (testRunId === 'run-http-2') await cbGate2.promise;
        delivered.push(testRunId);
      }),
    };

    const workerApp = createWorkerApp({
      config,
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      jobExecutor: {
        executeJob: vi.fn(async (job) => {
          executed.push(job.testRunId);
          return createExecutionResult(job);
        }),
      },
      callbackClient,
      executionStartClient: {
        notifyExecutionStart: async () => ({
          acknowledged: true,
          statusCode: 200,
          attempts: 1,
        }),
      },
    });
    await workerApp.prepare();

    const server = workerApp.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const exitSpy = vi.fn();
    const handleShutdown = createGracefulShutdownHandler({
      server,
      queue: workerApp.queue,
      drainBudgetMs: 5_000,
      onExit: exitSpy,
      logger: { log: vi.fn(), error: vi.fn() },
    });

    try {
      // Fill callback capacity (1 active + 1 queued).
      await request(baseUrl)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-http-1'))
        .expect(202);

      await request(baseUrl)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-http-2'))
        .expect(202);

      await vi.waitFor(() => {
        expect(executed).toEqual(['run-http-1', 'run-http-2']);
      });

      const saturatedHealth = await request(baseUrl).get('/health').expect(200);
      expect(saturatedHealth.body).toMatchObject({
        status: 'healthy',
        activeJobs: 0,
        activeCallbacks: 1,
        queuedCallbacks: 1,
        callbackCapacityExhausted: true,
      });

      const backpressureRes = await request(baseUrl)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-http-3-backpressure'))
        .expect(503);
      expect(backpressureRes.body.code).toBe('WORKER_CALLBACK_BACKPRESSURE');

      // Start shutdown while callbacks are still active/queued.
      const shutdownPromise = handleShutdown('SIGTERM');

      // Existing keep-alive/open requests or direct app handler see draining state immediately.
      const drainingHealth = await request(workerApp.app)
        .get('/health')
        .expect(503);
      expect(drainingHealth.body.status).toBe('draining');

      const drainingPost = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-http-4-draining'))
        .expect(503);
      expect(drainingPost.body.code).toBe('WORKER_DRAINING');

      expect(exitSpy).not.toHaveBeenCalled();

      cbGate1.resolve();
      cbGate2.resolve();
      const summary = await shutdownPromise;

      expect(summary?.completedNormally).toBe(true);
      expect(delivered).toEqual(['run-http-1', 'run-http-2']);
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      cbGate1.resolve();
      cbGate2.resolve();
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
    }
  });
});
