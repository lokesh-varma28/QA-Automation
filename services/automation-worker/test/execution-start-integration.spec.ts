import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'playwright';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { CallbackClient } from '../src/callback/api-callback.client.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../src/clients/api-execution-start.client.js';
import {
  parseWorkerConfig,
  WORKER_SHARED_SECRET_HEADER,
} from '../src/config/env.js';
import type { BrowserLauncher } from '../src/execution/playwright-runner.js';
import { createWorkerApp } from '../src/server.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../src/types/contracts.js';

const TEST_SECRET = 'test-worker-exec-start-integration-secret-123456';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createSampleJob(testRunId: string): ExecutionJobRequest {
  const targetUrl = `https://example.com/audit/${testRunId}`;
  return {
    testRunId,
    websiteUrl: targetUrl,
    testGoal: `Verify page readiness and quality audit for ${testRunId}`,
    plan: {
      plan_id: `plan-${testRunId}`,
      target_url: targetUrl,
      goal: `Verify page readiness and quality audit for ${testRunId}`,
      strategy: 'deterministic-baseline',
      estimated_steps: 1,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target URL',
          target: targetUrl,
          expected_result: 'Document responds with HTTP < 400',
        },
      ],
      assertions: ['Entry URL returns HTTP < 400'],
    },
  };
}

function createMockBrowserLauncher(events: string[]): {
  launcher: BrowserLauncher;
  launchSpy: ReturnType<typeof vi.fn>;
} {
  const launchSpy = vi.fn(async () => {
    events.push('browser:launch');
    throw new Error('simulated-browser-launch-marker');
  });
  return {
    launcher: {
      launch: launchSpy as unknown as BrowserLauncher['launch'],
    },
    launchSpy,
  };
}

function createPassingBrowserLauncher(
  events: string[],
  targetOrigin = 'https://example.com',
): {
  launcher: BrowserLauncher;
  launchSpy: ReturnType<typeof vi.fn>;
} {
  const launchSpy = vi.fn(async () => {
    events.push('browser:launch');

    const fakePage = {
      setDefaultTimeout: vi.fn(),
      setDefaultNavigationTimeout: vi.fn(),
      on: vi.fn(),
      goto: vi.fn(async (url: string) => ({
        status: () => 200,
        url: () => url,
      })),
      title: vi.fn(async () => 'Fixture Title'),
      url: vi.fn(() => `${targetOrigin}/`),
      evaluate: vi.fn(async () => ({
        title: 'Fixture Title',
        bodyTextLength: 100,
        hasMain: true,
        elements: [],
      })),
      screenshot: vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
      close: vi.fn(async () => undefined),
      isClosed: vi.fn(() => false),
      mainFrame: vi.fn(() => ({ id: 'main' })),
      locator: vi.fn(() => ({
        count: vi.fn(async () => 0),
      })),
    };

    const fakeContext = {
      grantPermissions: vi.fn(async () => undefined),
      on: vi.fn(),
      route: vi.fn(async () => undefined),
      routeWebSocket: vi.fn(async () => undefined),
      addInitScript: vi.fn(async () => undefined),
      newCDPSession: vi.fn(async () => ({
        send: vi.fn(async () => undefined),
        on: vi.fn(),
        detach: vi.fn(async () => undefined),
      })),
      newPage: vi.fn(async () => fakePage),
      close: vi.fn(async () => undefined),
    };

    const fakeBrowser = {
      newContext: vi.fn(async () => fakeContext),
      close: vi.fn(async () => undefined),
    };

    return fakeBrowser as unknown as Browser;
  });

  return {
    launcher: {
      launch: launchSpy as unknown as BrowserLauncher['launch'],
    },
    launchSpy,
  };
}

interface RecordedApiRequest {
  method: string;
  url: string;
  secretHeader: string | string[] | undefined;
  body: Record<string, unknown>;
}

async function startMockApiServer(
  handler: (
    reqInfo: RecordedApiRequest,
    respond: (status: number, body: unknown) => void,
  ) => Promise<void> | void,
): Promise<{
  baseUrl: string;
  requests: RecordedApiRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedApiRequest[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      const reqInfo: RecordedApiRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        secretHeader: req.headers[WORKER_SHARED_SECRET_HEADER],
        body: raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {},
      };
      requests.push(reqInfo);

      const respond = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      void Promise.resolve(handler(reqInfo, respond)).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : 'handler error',
          }),
        );
      });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

describe('Worker Execution-Start Integration (Queue + Runner + API Client)', () => {
  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(
      path.join(os.tmpdir(), 'autoqa-worker-exec-start-'),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await rm(tempArtifactsDir, { recursive: true, force: true });
  });

  it('calls execution-start after dequeue/reservation and BEFORE browser launch, and delivers callback on completion', async () => {
    const events: string[] = [];
    const startGate = createDeferred();
    let sawExecutionStart = false;

    const apiServer = await startMockApiServer(async (reqInfo, respond) => {
      if (reqInfo.url.endsWith('/execution-start')) {
        const match = /\/test-runs\/([^/]+)\/execution-start$/.exec(reqInfo.url);
        const runId = match?.[1] ?? 'unknown';
        events.push(`api:execution-start:${reqInfo.url}`);
        if (runId === 'run-ack-order-1') {
          sawExecutionStart = true;
          await startGate.promise;
        }
        respond(200, { id: runId, status: 'running' });
        return;
      }
      if (reqInfo.url.endsWith('/execution-result')) {
        events.push(`api:execution-result:${reqInfo.url}`);
        respond(200, { ok: true });
      }
    });

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: apiServer.baseUrl,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
        WORKER_ID: 'autoqa-playwright-chromium-worker',
        WORKER_INSTANCE_ID: 'inst-order-check-1',
      });

      const { launcher, launchSpy } = createPassingBrowserLauncher(events);
      const workerApp = createWorkerApp({
        config,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        browserLauncher: launcher,
      });
      await workerApp.prepare();

      // Job 1 accepted immediately with 202 (does not mean browser started).
      const accept1 = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-ack-order-1'))
        .expect(202);
      expect(accept1.body.status).toBe('queued');

      await vi.waitFor(() => {
        expect(sawExecutionStart).toBe(true);
      });

      // While awaiting API execution-start acknowledgement:
      // 1) job has been dequeued (queuedJobs === 0)
      // 2) browser has NOT launched
      // 3) browser concurrency slot is NOT held as active (activeJobs === 0)
      expect(launchSpy).not.toHaveBeenCalled();
      expect(workerApp.queue.getStats()).toMatchObject({
        queuedJobs: 0,
        activeJobs: 0,
        activeTestRunId: null,
        startingTestRunId: 'run-ack-order-1',
      });

      // Job 2 queued behind Job 1 must wait in FIFO order and report queuedPosition >= 1.
      const accept2 = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-ack-order-2'))
        .expect(202);
      expect(accept2.body.queuedPosition).toBe(1);
      expect(launchSpy).not.toHaveBeenCalled();

      // Acknowledge Job 1 execution-start; browser launch runs for Job 1, then Job 2.
      startGate.resolve();

      await vi.waitFor(() => {
        expect(
          apiServer.requests.filter((r) => r.url.endsWith('/execution-result')),
        ).toHaveLength(2);
      });

      expect(launchSpy).toHaveBeenCalledTimes(2);
      expect(events[0]).toBe(
        'api:execution-start:/api/v1/internal/test-runs/run-ack-order-1/execution-start',
      );
      expect(events[1]).toBe('browser:launch');

      const startRequests = apiServer.requests.filter((r) =>
        r.url.endsWith('/execution-start'),
      );
      expect(startRequests).toHaveLength(2);
      for (const req of startRequests) {
        expect(req.method).toBe('POST');
        expect(req.secretHeader).toBe(TEST_SECRET);
        expect(req.body).toEqual({
          workerId: 'autoqa-playwright-chromium-worker',
          workerInstanceId: 'inst-order-check-1',
        });
      }

      const summary = await workerApp.queue.shutdown(5_000);
      expect(summary.completedNormally).toBe(true);
    } finally {
      startGate.resolve();
      await apiServer.close();
    }
  });

  it('retries transient execution-start failures, fails closed after bounded retries without launching Playwright, records 1 sanitized failure outcome, and unblocks queue', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const events: string[] = [];
    const startAttemptsByRun = new Map<string, number>();

    const apiServer = await startMockApiServer((reqInfo, respond) => {
      if (reqInfo.url.endsWith('/execution-start')) {
        const match = /\/test-runs\/([^/]+)\/execution-start$/.exec(reqInfo.url);
        const runId = match?.[1] ?? 'unknown';
        const attempt = (startAttemptsByRun.get(runId) ?? 0) + 1;
        startAttemptsByRun.set(runId, attempt);

        if (runId === 'run-transient-exhaust') {
          respond(503, {
            message: `upstream unavailable ${TEST_SECRET}`,
          });
          return;
        }
        if (runId === 'run-transient-recover' && attempt === 1) {
          respond(502, { message: 'temporary gateway error' });
          return;
        }
        respond(200, { id: runId, status: 'running' });
        return;
      }

      if (reqInfo.url.endsWith('/execution-result')) {
        events.push(`callback:${reqInfo.url}`);
        respond(200, { ok: true });
      }
    });

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: apiServer.baseUrl,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
        WORKER_EXECUTION_START_MAX_ATTEMPTS: '3',
      });

      const { launcher, launchSpy } = createMockBrowserLauncher(events);
      const workerApp = createWorkerApp({
        config,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        browserLauncher: launcher,
      });
      await workerApp.prepare();

      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-transient-exhaust'))
        .expect(202);

      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-transient-recover'))
        .expect(202);

      await vi.waitFor(
        () => {
          expect(
            apiServer.requests.filter((r) =>
              r.url.endsWith('/execution-result'),
            ),
          ).toHaveLength(2);
        },
        { timeout: 10_000 },
      );

      // First job exhausted all 3 attempts and NEVER launched Playwright.
      expect(startAttemptsByRun.get('run-transient-exhaust')).toBe(3);
      // Second job retried once (502 -> 200) and DID launch Playwright.
      expect(startAttemptsByRun.get('run-transient-recover')).toBe(2);
      expect(launchSpy).toHaveBeenCalledTimes(1);

      const cbRequests = apiServer.requests.filter((r) =>
        r.url.endsWith('/execution-result'),
      );
      const exhaustedCb = cbRequests.find((r) =>
        r.url.includes('/run-transient-exhaust/'),
      );
      expect(exhaustedCb).toBeDefined();
      const cbBody = exhaustedCb!.body as unknown as ExecutionResult;
      expect(cbBody.status).toBe('failed');
      expect(cbBody.error).toEqual({
        code: 'EXECUTION_FAILED',
        message:
          'Worker failed to confirm execution start with API; browser execution was not started.',
      });
      expect(JSON.stringify(cbBody)).not.toContain(TEST_SECRET);

      // No duplicate callback and logs sanitized.
      expect(
        cbRequests.filter((r) => r.url.includes('/run-transient-exhaust/')),
      ).toHaveLength(1);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(TEST_SECRET);

      const summary = await workerApp.queue.shutdown(5_000);
      expect(summary.completedNormally).toBe(true);
    } finally {
      await apiServer.close();
    }
  });

  it('treats HTTP 409, 401/403, and 400/404 as non-retryable fail-closed responses without launching browser or emitting duplicate callbacks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const startAttemptsByRun = new Map<string, number>();

    const apiServer = await startMockApiServer((reqInfo, respond) => {
      if (reqInfo.url.endsWith('/execution-start')) {
        const match = /\/test-runs\/([^/]+)\/execution-start$/.exec(reqInfo.url);
        const runId = match?.[1] ?? 'unknown';
        startAttemptsByRun.set(
          runId,
          (startAttemptsByRun.get(runId) ?? 0) + 1,
        );

        if (runId === 'run-conflict-expired') {
          respond(409, {
            statusCode: 409,
            code: 'TEST_RUN_QUEUE_EXPIRED',
            message: 'Queue expired',
          });
          return;
        }
        if (runId === 'run-conflict-terminal') {
          respond(409, {
            statusCode: 409,
            code: 'TEST_RUN_ALREADY_TERMINAL',
            message: 'Already terminal',
          });
          return;
        }
        if (runId === 'run-auth-401') {
          respond(401, { message: `Unauthorized ${TEST_SECRET}` });
          return;
        }
        if (runId === 'run-auth-403') {
          respond(403, { message: 'Forbidden' });
          return;
        }
        if (runId === 'run-bad-400') {
          respond(400, { message: 'Bad Request' });
          return;
        }
        if (runId === 'run-missing-404') {
          respond(404, { message: 'Not Found' });
          return;
        }
        respond(200, { id: runId, status: 'running' });
        return;
      }

      if (reqInfo.url.endsWith('/execution-result')) {
        respond(200, { ok: true });
      }
    });

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: apiServer.baseUrl,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });

      const events: string[] = [];
      const { launcher, launchSpy } = createMockBrowserLauncher(events);
      const workerApp = createWorkerApp({
        config,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        browserLauncher: launcher,
      });
      await workerApp.prepare();

      const rejectedRuns = [
        'run-conflict-expired',
        'run-conflict-terminal',
        'run-auth-401',
        'run-auth-403',
        'run-bad-400',
        'run-missing-404',
      ];
      for (const runId of rejectedRuns) {
        await request(workerApp.app)
          .post('/internal/jobs')
          .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
          .send(createSampleJob(runId))
          .expect(202);
      }

      // Queue one valid run behind all non-retryable failures to prove queue stays unblocked.
      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-after-rejections'))
        .expect(202);

      await vi.waitFor(() => {
        expect(
          apiServer.requests.filter((r) => r.url.endsWith('/execution-result')),
        ).toHaveLength(1);
      });

      // None of the 409/401/403/400/404 runs retried or launched Playwright or emitted callbacks.
      for (const runId of rejectedRuns) {
        expect(startAttemptsByRun.get(runId)).toBe(1);
      }
      expect(startAttemptsByRun.get('run-after-rejections')).toBe(1);
      expect(launchSpy).toHaveBeenCalledTimes(1);

      const cbRequests = apiServer.requests.filter((r) =>
        r.url.endsWith('/execution-result'),
      );
      expect(cbRequests).toHaveLength(1);
      expect(cbRequests[0]?.url).toBe(
        '/api/v1/internal/test-runs/run-after-rejections/execution-result',
      );

      // Re-submitting failed/rejected testRunId still triggers 409 DUPLICATE_TEST_RUN.
      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-conflict-expired'))
        .expect(409);

      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(TEST_SECRET);

      const summary = await workerApp.queue.shutdown(5_000);
      expect(summary.completedNormally).toBe(true);
    } finally {
      await apiServer.close();
    }
  });

  it('aborts in-flight execution-start cleanly during worker shutdown without launching browser or emitting fake callbacks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const requestReceived = createDeferred();
    const apiServer = await startMockApiServer((_reqInfo, _respond) => {
      // Intentionally leave execution-start open until shutdown aborts it.
      requestReceived.resolve();
    });

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: apiServer.baseUrl,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });

      const events: string[] = [];
      const { launcher, launchSpy } = createMockBrowserLauncher(events);
      const callbackSpy = vi.fn(async () => undefined);
      const callbackClient: CallbackClient = {
        reportResult: callbackSpy,
      };

      const workerApp = createWorkerApp({
        config,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        browserLauncher: launcher,
        callbackClient,
      });
      await workerApp.prepare();

      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-shutdown-during-start'))
        .expect(202);
      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob('run-shutdown-queued'))
        .expect(202);

      await requestReceived.promise;

      const summary = await workerApp.queue.shutdown(2_000);

      expect(summary.completedNormally).toBe(true);
      expect(summary.activeTestRunIdAtStart).toBeNull();
      expect(summary.unstartedPendingTestRunIds).toEqual([
        'run-shutdown-queued',
      ]);
      expect(launchSpy).not.toHaveBeenCalled();
      expect(callbackSpy).not.toHaveBeenCalled();
      expect(workerApp.queue.getStats()).toMatchObject({
        activeJobs: 0,
        startingTestRunId: null,
        queuedJobs: 0,
        activeCallbacks: 0,
        queuedCallbacks: 0,
      });
    } finally {
      await apiServer.close();
    }
  });

  it('fails closed without leaking secrets or blocking queue if custom ExecutionStartClient throws unexpectedly', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });

    const events: string[] = [];
    const { launcher, launchSpy } = createMockBrowserLauncher(events);
    const deliveredCallbacks: Array<{ testRunId: string; status: string }> =
      [];

    const executionStartClient: ExecutionStartClient = {
      notifyExecutionStart: vi.fn(
        async (testRunId: string): Promise<ExecutionStartAcknowledgement> => {
          if (testRunId === 'run-throws') {
            throw new Error(
              `unexpected failure secret=${TEST_SECRET} postgresql://user:Pass123@db.internal:5432/autoqa`,
            );
          }
          return { acknowledged: true, statusCode: 200, attempts: 1 };
        },
      ),
    };

    const workerApp = createWorkerApp({
      config,
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      browserLauncher: launcher,
      executionStartClient,
      callbackClient: {
        reportResult: async (testRunId, result) => {
          deliveredCallbacks.push({ testRunId, status: result.status });
        },
      },
    });
    await workerApp.prepare();

    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob('run-throws'))
      .expect(202);
    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob('run-recovers'))
      .expect(202);

    await vi.waitFor(() => {
      expect(deliveredCallbacks).toHaveLength(2);
    });

    expect(launchSpy).toHaveBeenCalledTimes(1);
    expect(deliveredCallbacks).toEqual([
      { testRunId: 'run-throws', status: 'failed' },
      { testRunId: 'run-recovers', status: 'failed' },
    ]);

    const serializedLogs = JSON.stringify(errorSpy.mock.calls);
    expect(serializedLogs).not.toContain(TEST_SECRET);
    expect(serializedLogs).not.toContain('Pass123');
    expect(serializedLogs).toContain('postgresql:[REDACTED]');

    const summary = await workerApp.queue.shutdown(5_000);
    expect(summary.completedNormally).toBe(true);
  });
});
