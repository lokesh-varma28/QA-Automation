import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CallbackClient } from '../src/callback/api-callback.client.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../src/clients/api-execution-start.client.js';
import { parseWorkerConfig, WORKER_SHARED_SECRET_HEADER } from '../src/config/env.js';
import { workerErrorHandler } from '../src/security/http-error-handler.js';
import { createWorkerApp } from '../src/server.js';
import type { ExecutionJobRequest, ExecutionResult } from '../src/types/contracts.js';

const TEST_SECRET = 'test-worker-shared-secret-value-123456';

function createSampleJob(
  overrides: Partial<ExecutionJobRequest> = {},
): ExecutionJobRequest {
  const targetUrl = overrides.websiteUrl ?? 'https://example.com/login';
  return {
    testRunId: '550e8400-e29b-41d4-a716-446655440000',
    websiteUrl: targetUrl,
    testGoal: 'Verify user login flow and baseline page health',
    plan: {
      plan_id: 'plan-1234567890ab',
      target_url: targetUrl,
      goal: 'Verify user login flow and baseline page health',
      strategy: 'deterministic-baseline',
      estimated_steps: 2,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target URL',
          target: targetUrl,
          expected_result: 'Document responds with HTTP < 400',
        },
        {
          step_number: 2,
          action: 'assert_page_ready',
          description: 'Verify title and visible content',
          target: 'main, [role="main"], body',
          expected_result: 'Non-empty title and visible primary content',
        },
      ],
      assertions: ['Entry URL returns HTTP status < 400'],
    },
    ...overrides,
  };
}

describe('Automation Worker HTTP server (/health, /internal/jobs)', () => {
  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(path.join(os.tmpdir(), 'autoqa-worker-http-'));
  });

  afterAll(async () => {
    await rm(tempArtifactsDir, { recursive: true, force: true });
  });

  it('returns worker status from GET /health', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    const res = await request(workerApp.app).get('/health').expect(200);
    expect(res.body).toMatchObject({
      success: true,
      application: 'AutoQA',
      service: 'automation-worker',
      status: 'healthy',
      browser: 'chromium',
      headless: true,
      concurrency: 1,
      activeJobs: 0,
      queuedJobs: 0,
    });
  });

  it('rejects unauthenticated requests to POST /internal/jobs with 401', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    await request(workerApp.app)
      .post('/internal/jobs')
      .send(createSampleJob())
      .expect(401);

    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, 'wrong-secret')
      .send(createSampleJob())
      .expect(401);
  });

  it('validates strict job payload schemas and rejects extra fields, invalid IDs, and SSRF targets', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const dnsResolver = vi.fn(async (hostname: string) => {
      if (hostname === 'rebind.example.com') {
        return [{ address: '10.0.0.5', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    });
    const workerApp = createWorkerApp({ config, dnsResolver });
    await workerApp.prepare();

    // Unknown field like callbackUrl or screenshotPath must be rejected strictly.
    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send({
        ...createSampleJob(),
        callbackUrl: 'https://evil.example.com/steal',
      })
      .expect(400);

    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send({
        ...createSampleJob(),
        screenshotPath: '/etc/cron.d/pwn',
      })
      .expect(400);

    // Path traversal testRunId rejected.
    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: '../escape' }))
      .expect(400);

    // Localhost, metadata, unsafe scheme, and private DNS targets rejected.
    for (const badUrl of [
      'http://localhost:4000/',
      'http://127.0.0.1:8000/',
      'http://169.254.169.254/latest/meta-data/',
      'file:///etc/passwd',
      'https://rebind.example.com/',
    ]) {
      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob({ websiteUrl: badUrl }))
        .expect(400);
    }

    // Origin mismatch between websiteUrl and plan.target_url rejected.
    const baseJob = createSampleJob({ websiteUrl: 'https://example.com/' });
    baseJob.plan.target_url = 'https://other.example.org/';
    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(baseJob)
      .expect(400);
  });

  it('returns HTTP 202 immediately, executes asynchronously, enforces concurrency=1, and rejects duplicate testRunId with 409', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });

    let activeCount = 0;
    let maxObservedConcurrency = 0;
    const deliveredCallbacks: Array<{ testRunId: string; result: ExecutionResult }> = [];
    let releaseFirstJob!: () => void;
    const firstJobGate = new Promise<void>((resolve) => {
      releaseFirstJob = resolve;
    });

    const jobExecutor = {
      executeJob: vi.fn(async (job: ExecutionJobRequest): Promise<ExecutionResult> => {
        activeCount += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeCount);
        if (job.testRunId === 'run-1') {
          await firstJobGate;
        }
        activeCount -= 1;
        return {
          workerId: 'test-worker',
          status: 'passed',
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          durationMs: 12,
          finalUrl: job.websiteUrl,
          httpStatus: 200,
          pageTitle: 'Fixture',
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
      }),
    };

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId, result) => {
        deliveredCallbacks.push({ testRunId, result });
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

    const dnsResolver = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
    ]);

    const workerApp = createWorkerApp({
      config,
      dnsResolver,
      jobExecutor,
      callbackClient,
      executionStartClient,
    });
    await workerApp.prepare();

    // Job 1 accepted immediately with 202 while executor waits on gate.
    const accept1 = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: 'run-1' }))
      .expect(202);
    expect(accept1.body).toMatchObject({
      accepted: true,
      testRunId: 'run-1',
      status: 'queued',
    });

    // Duplicate testRunId rejected with 409 Conflict.
    const dupRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: 'run-1' }))
      .expect(409);
    expect(dupRes.body.code).toBe('DUPLICATE_TEST_RUN');

    // Second distinct job queued behind first (concurrency = 1).
    const accept2 = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: 'run-2' }))
      .expect(202);
    expect(accept2.body.queuedPosition).toBeGreaterThanOrEqual(1);

    releaseFirstJob();
    await vi.waitFor(() => {
      expect(deliveredCallbacks).toHaveLength(2);
    });
    await workerApp.queue.shutdown(5000);

    expect(maxObservedConcurrency).toBe(1);
    expect(deliveredCallbacks.map((c) => c.testRunId)).toEqual([
      'run-1',
      'run-2',
    ]);

    // After shutdown begins, new jobs are rejected with 503.
    await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: 'run-3' }))
      .expect(503);
  });

  it('delivers callback to configured API_BASE_URL with shared secret', async () => {
    const receivedHeaders: Array<string | string[] | undefined> = [];
    const receivedPaths: Array<string | undefined> = [];
    const receivedBodies: unknown[] = [];

    const mockApiServer: Server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk.toString();
      });
      req.on('end', () => {
        receivedHeaders.push(req.headers[WORKER_SHARED_SECRET_HEADER]);
        receivedPaths.push(req.url);
        receivedBodies.push(JSON.parse(raw));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url?.endsWith('/execution-start')) {
          res.end(JSON.stringify({ id: 'run-cb-1', status: 'running' }));
          return;
        }
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => {
      mockApiServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (mockApiServer.address() as AddressInfo).port;

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        API_BASE_URL: `http://127.0.0.1:${port}`,
        WORKER_SHARED_SECRET: TEST_SECRET,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });

      const workerApp = createWorkerApp({
        config,
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        jobExecutor: {
          executeJob: async () => ({
            workerId: 'test-worker',
            status: 'passed',
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            durationMs: 5,
            finalUrl: 'https://example.com/',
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
          }),
        },
      });
      await workerApp.prepare();

      await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob({ testRunId: 'run-cb-1' }))
        .expect(202);

      // Wait briefly for execution-start + microtask + fetch callback.
      await vi.waitFor(() => {
        expect(receivedBodies).toHaveLength(2);
      });

      expect(receivedPaths).toEqual([
        '/api/v1/internal/test-runs/run-cb-1/execution-start',
        '/api/v1/internal/test-runs/run-cb-1/execution-result',
      ]);
      expect(receivedHeaders).toEqual([TEST_SECRET, TEST_SECRET]);
      expect(receivedBodies[0]).toEqual({
        workerId: config.workerId,
        workerInstanceId: config.workerInstanceId,
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        mockApiServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('serves screenshot artifacts only with valid shared secret and safe testRunId', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    const pngStub = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(path.join(config.screenshotsDir, 'shot-run-1.png'), pngStub);

    await request(workerApp.app)
      .get('/internal/jobs/shot-run-1/screenshot')
      .expect(401);

    await request(workerApp.app)
      .get('/internal/jobs/..bad/screenshot')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .expect(400);

    await request(workerApp.app)
      .get('/internal/jobs/missing-shot/screenshot')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .expect(404);

    const okRes = await request(workerApp.app)
      .get('/internal/jobs/shot-run-1/screenshot')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .expect(200);
    expect(okRes.headers['content-type']).toContain('image/png');
    expect(Buffer.compare(okRes.body as Buffer, pngStub)).toBe(0);
  });
});

describe('Automation Worker HTTP error-response security', () => {
  const FAKE_DB_URL =
    'postgresql://fake_user:FakeDbPassword987@fake-db.internal:5432/autoqa_fake';
  const FAKE_WIN_PATH = 'C:\\fake-workspace\\autoqa\\src\\internal\\db-client.ts:88:12';
  const FAKE_POSIX_PATH = '/srv/fake-autoqa/services/automation-worker/src/server.ts:156:9';
  const FAKE_ENV_SECRET = 'FAKE_ENV_KEY=fake-super-secret-token-value-999';
  const FAKE_STACK = [
    `Error: Connection failed to ${FAKE_DB_URL} with ${FAKE_ENV_SECRET} at ${FAKE_WIN_PATH}`,
    `    at InternalDbPool.connect (${FAKE_WIN_PATH})`,
    `    at Object.handleJob (${FAKE_POSIX_PATH})`,
  ].join('\n');

  const SENSITIVE_MARKERS = [
    FAKE_DB_URL,
    'FakeDbPassword987',
    FAKE_WIN_PATH,
    FAKE_POSIX_PATH,
    'C:\\fake-workspace',
    '/srv/fake-autoqa',
    FAKE_ENV_SECRET,
    'fake-super-secret-token-value-999',
    'InternalDbPool',
    TEST_SECRET,
    '<!DOCTYPE',
    '<html',
    '<pre>',
    'at InternalDbPool',
  ];

  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(path.join(os.tmpdir(), 'autoqa-worker-err-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await rm(tempArtifactsDir, { recursive: true, force: true });
  });

  function assertNoSensitiveLeakage(payloadText: string): void {
    for (const marker of SENSITIVE_MARKERS) {
      expect(payloadText).not.toContain(marker);
    }
  }

  it.each(['development', 'production'] as const)(
    'returns generic JSON 500 without stack, paths, headers, or secrets on unexpected errors in %s mode',
    async (nodeEnv) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const config = parseWorkerConfig({
        NODE_ENV: nodeEnv,
        WORKER_SHARED_SECRET: TEST_SECRET,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });
      const workerApp = createWorkerApp({ config });
      await workerApp.prepare();

      const sensitiveError = new Error(
        `Unexpected failure: ${FAKE_DB_URL} ${FAKE_ENV_SECRET} ${FAKE_WIN_PATH} secret=${TEST_SECRET}`,
      ) as Error & {
        headers?: Record<string, string>;
        name: string;
      };
      sensitiveError.stack = FAKE_STACK;
      sensitiveError.name = `PoisonedName_${FAKE_DB_URL}`;
      sensitiveError.headers = {
        'x-leaked-internal-header': 'fake-internal-header-value',
      };

      vi.spyOn(workerApp.urlSecurityService, 'validatePublicTargetUrl').mockRejectedValueOnce(
        sensitiveError,
      );

      const res = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(createSampleJob({ testRunId: `err-500-${nodeEnv}` }))
        .expect(500);

      expect(res.headers['content-type']).toContain('application/json');
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-leaked-internal-header']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.body).toEqual({
        statusCode: 500,
        error: 'Internal Server Error',
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected internal error occurred.',
      });
      assertNoSensitiveLeakage(res.text);

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const serializedLogs = JSON.stringify(errorSpy.mock.calls);
      expect(serializedLogs).toContain('INTERNAL_SERVER_ERROR');
      expect(serializedLogs).toContain('"statusCode":500');
      expect(serializedLogs).toContain('"errorType":"Error"');
      expect(serializedLogs).toContain('"method":"POST"');
      expect(serializedLogs).toContain('"route":"/internal/jobs"');
      assertNoSensitiveLeakage(serializedLogs);
      expect(serializedLogs).not.toContain('PoisonedName_');
      expect(serializedLogs).not.toContain('Unexpected failure:');
    },
  );

  it.each(['development', 'production'] as const)(
    'returns generic JSON 404 for unknown routes without HTML or path reflection in %s mode',
    async (nodeEnv) => {
      const config = parseWorkerConfig({
        NODE_ENV: nodeEnv,
        WORKER_SHARED_SECRET: TEST_SECRET,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });
      const workerApp = createWorkerApp({ config });
      await workerApp.prepare();

      const getRes = await request(workerApp.app)
        .get('/unknown-secret-endpoint?token=fake-query-token-777')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .expect(404);

      expect(getRes.headers['content-type']).toContain('application/json');
      expect(getRes.body).toEqual({
        statusCode: 404,
        error: 'Not Found',
        code: 'ROUTE_NOT_FOUND',
        message: 'Requested endpoint was not found.',
      });
      expect(getRes.text).not.toContain('unknown-secret-endpoint');
      expect(getRes.text).not.toContain('fake-query-token-777');
      expect(getRes.text).not.toContain('Cannot GET');
      assertNoSensitiveLeakage(getRes.text);

      const postRes = await request(workerApp.app)
        .post('/unknown-post-endpoint')
        .set('Content-Type', 'text/plain')
        .send('plain body')
        .expect(404);
      expect(postRes.headers['content-type']).toContain('application/json');
      expect(postRes.body.code).toBe('ROUTE_NOT_FOUND');
    },
  );

  it.each(['development', 'production'] as const)(
    'returns generic JSON 413 for oversized request bodies in %s mode without leaking details',
    async (nodeEnv) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = parseWorkerConfig({
        NODE_ENV: nodeEnv,
        WORKER_SHARED_SECRET: TEST_SECRET,
        WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      });
      const workerApp = createWorkerApp({ config });
      await workerApp.prepare();

      const oversizedJob = createSampleJob({
        testGoal: 'a'.repeat(270 * 1024),
      });

      const res = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .send(oversizedJob)
        .expect(413);

      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body).toEqual({
        statusCode: 413,
        error: 'Payload Too Large',
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds the maximum allowed size.',
      });
      assertNoSensitiveLeakage(res.text);

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const serializedLogs = JSON.stringify(warnSpy.mock.calls);
      expect(serializedLogs).toContain('PAYLOAD_TOO_LARGE');
      expect(serializedLogs).toContain('"statusCode":413');
      assertNoSensitiveLeakage(serializedLogs);
    },
  );

  it('rejects unsupported content types, charsets, and content encodings with safe JSON 415', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = parseWorkerConfig({
      NODE_ENV: 'development',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    for (const contentType of [
      'text/plain',
      'application/xml',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=----fakeboundary',
      'invalid-content-type',
    ]) {
      const res = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .set('Content-Type', contentType)
        .send('raw-body-content')
        .expect(415);

      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body).toEqual({
        statusCode: 415,
        error: 'Unsupported Media Type',
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json.',
      });
      assertNoSensitiveLeakage(res.text);
    }

    const untypedBodyRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Length', '12')
      .send('{"raw":true}')
      .unset('Content-Type');
    // Supertest sets a default Content-Type on string bodies unless explicitly cleared;
    // either way, non-JSON payloads are safely rejected with JSON 415.
    expect(untypedBodyRes.status).toBe(415);
    expect(untypedBodyRes.headers['content-type']).toContain('application/json');
    expect(untypedBodyRes.body.code).toBe('UNSUPPORTED_MEDIA_TYPE');

    for (const badCharset of ['latin1', 'iso-8859-1', 'utf-99']) {
      const charsetRes = await request(workerApp.app)
        .post('/internal/jobs')
        .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
        .set('Content-Type', `application/json; charset=${badCharset}`)
        .send('{"hello":"world"}')
        .expect(415);

      expect(charsetRes.headers['content-type']).toContain('application/json');
      expect(charsetRes.body).toEqual({
        statusCode: 415,
        error: 'Unsupported Media Type',
        code: 'UNSUPPORTED_CHARSET',
        message: 'Request charset is not supported.',
      });
      expect(charsetRes.text.toLowerCase()).not.toContain(badCharset);
      assertNoSensitiveLeakage(charsetRes.text);
    }

    const badEncodingRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'fake-lz4')
      .send('compressed-bytes')
      .expect(415);

    expect(badEncodingRes.headers['content-type']).toContain('application/json');
    expect(badEncodingRes.body).toEqual({
      statusCode: 415,
      error: 'Unsupported Media Type',
      code: 'UNSUPPORTED_CONTENT_ENCODING',
      message: 'Request Content-Encoding is not supported.',
    });
    expect(badEncodingRes.text).not.toContain('fake-lz4');
    assertNoSensitiveLeakage(badEncodingRes.text);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('rejects malformed JSON, corrupt compressed bodies, non-object JSON, and invalid URI encoding safely', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = parseWorkerConfig({
      NODE_ENV: 'development',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    const malformedJsonRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Type', 'application/json')
      .send(`{"secret":"${FAKE_ENV_SECRET}", bad`)
      .expect(400);

    expect(malformedJsonRes.headers['content-type']).toContain('application/json');
    expect(malformedJsonRes.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: 'MALFORMED_JSON',
      message: 'Request body must be valid JSON.',
    });
    assertNoSensitiveLeakage(malformedJsonRes.text);

    const primitiveJsonRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Type', 'application/json')
      .send('"just-a-string"')
      .expect(400);

    expect(primitiveJsonRes.headers['content-type']).toContain('application/json');
    expect(primitiveJsonRes.body.code).toBe('MALFORMED_JSON');

    const corruptGzipRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send('not-valid-gzip-stream')
      .expect(400);

    expect(corruptGzipRes.headers['content-type']).toContain('application/json');
    expect(corruptGzipRes.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: 'INVALID_REQUEST_BODY',
      message: 'Request body could not be processed.',
    });
    expect(corruptGzipRes.text).not.toContain('incorrect header check');
    assertNoSensitiveLeakage(corruptGzipRes.text);

    const emptyObjectRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .set('Content-Type', 'application/json')
      .send({})
      .expect(400);

    expect(emptyObjectRes.headers['content-type']).toContain('application/json');
    expect(emptyObjectRes.body.code).toBe('INVALID_JOB_PAYLOAD');
    assertNoSensitiveLeakage(emptyObjectRes.text);

    const badUriRes = await request(workerApp.app)
      .get('/internal/jobs/%E0%A4%A/screenshot')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .expect(400);

    expect(badUriRes.headers['content-type']).toContain('application/json');
    expect(badUriRes.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: 'INVALID_REQUEST_URI',
      message: 'Request path contains invalid URL encoding.',
    });
    expect(badUriRes.text).not.toContain('Failed to decode param');
    assertNoSensitiveLeakage(badUriRes.text);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('handles errors safely when headers were already sent, when non-Error values are thrown, or when internal errors carry status', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const destroyMock = vi.fn();
    const sentRes = {
      headersSent: true,
      writableEnded: false,
      destroy: destroyMock,
      end: vi.fn(),
    } as unknown as Response;

    const req = {
      method: 'POST',
      route: { path: '/internal/jobs' },
      headers: { [WORKER_SHARED_SECRET_HEADER]: TEST_SECRET },
    } as unknown as Request;

    const nextMock = vi.fn() as unknown as NextFunction;
    const rawThrow = `raw-secret-leak ${FAKE_DB_URL} ${TEST_SECRET}`;
    workerErrorHandler(rawThrow, req, sentRes, nextMock);

    expect(nextMock).not.toHaveBeenCalled();
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const sentLogText = JSON.stringify(errorSpy.mock.calls);
    expect(sentLogText).toContain('"errorType":"string"');
    assertNoSensitiveLeakage(sentLogText);
    expect(sentLogText).not.toContain('raw-secret-leak');

    const statusMock = vi.fn();
    const setHeaderMock = vi.fn();
    const jsonMock = vi.fn();
    const unsentRes = {
      headersSent: false,
      status: statusMock,
      setHeader: setHeaderMock,
      json: jsonMock,
    } as unknown as Response;
    statusMock.mockReturnValue(unsentRes);
    setHeaderMock.mockReturnValue(unsentRes);

    const internalWithStatus = new Error(
      `Internal error with status=400 ${FAKE_DB_URL}`,
    ) as Error & { status: number; headers: Record<string, string> };
    internalWithStatus.status = 400;
    internalWithStatus.headers = { 'x-secret-leak': TEST_SECRET };

    workerErrorHandler(internalWithStatus, req, unsentRes, nextMock);
    expect(statusMock).toHaveBeenCalledWith(500);
    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 500,
      error: 'Internal Server Error',
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
    });
    expect(setHeaderMock).not.toHaveBeenCalledWith('x-secret-leak', expect.anything());
  });

  it('preserves GET /health and POST /internal/jobs behavior in production mode', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'production',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const deliveredCallbacks: string[] = [];
    const workerApp = createWorkerApp({
      config,
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      jobExecutor: {
        executeJob: async (job) => ({
          workerId: 'prod-test-worker',
          status: 'passed',
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          durationMs: 1,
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
        }),
      },
      callbackClient: {
        reportResult: async (testRunId) => {
          deliveredCallbacks.push(testRunId);
        },
      },
      executionStartClient: {
        notifyExecutionStart: async () => ({
          acknowledged: true,
          statusCode: 200,
          attempts: 1,
        }),
      },
    });
    await workerApp.prepare();

    const healthRes = await request(workerApp.app).get('/health').expect(200);
    expect(healthRes.body).toMatchObject({
      success: true,
      service: 'automation-worker',
      status: 'healthy',
    });

    const jobRes = await request(workerApp.app)
      .post('/internal/jobs')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .send(createSampleJob({ testRunId: 'prod-compat-run-1' }))
      .expect(202);

    expect(jobRes.body).toMatchObject({
      accepted: true,
      testRunId: 'prod-compat-run-1',
      status: 'queued',
    });

    await vi.waitFor(() => {
      expect(deliveredCallbacks).toEqual(['prod-compat-run-1']);
    });
    await workerApp.queue.shutdown(5000);
  });

  it('rejects genuine untyped raw bodies (415) and chunked oversized streams (413) over raw HTTP', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = parseWorkerConfig({
      NODE_ENV: 'development',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
    });
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();

    const server = workerApp.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve());
    });
    const port = (server.address() as AddressInfo).port;

    const sendRaw = (
      headers: Record<string, string>,
      chunks: string[],
    ): Promise<{ status: number; contentType: string | undefined; body: string }> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path: '/internal/jobs',
            method: 'POST',
            headers,
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                contentType: res.headers['content-type'],
                body,
              });
            });
          },
        );
        req.on('error', reject);
        for (const chunk of chunks) {
          req.write(chunk);
        }
        req.end();
      });

    try {
      const noContentTypeRes = await sendRaw(
        {
          [WORKER_SHARED_SECRET_HEADER]: TEST_SECRET,
          'Content-Length': '12',
        },
        ['{"raw":true}'],
      );
      expect(noContentTypeRes.status).toBe(415);
      expect(noContentTypeRes.contentType).toContain('application/json');
      expect(JSON.parse(noContentTypeRes.body)).toEqual({
        statusCode: 415,
        error: 'Unsupported Media Type',
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json.',
      });
      assertNoSensitiveLeakage(noContentTypeRes.body);

      const chunkedOversizedRes = await sendRaw(
        {
          [WORKER_SHARED_SECRET_HEADER]: TEST_SECRET,
          'Content-Type': 'application/json',
          'Transfer-Encoding': 'chunked',
        },
        ['{"data":"', 'x'.repeat(270 * 1024), '"}'],
      );
      expect(chunkedOversizedRes.status).toBe(413);
      expect(chunkedOversizedRes.contentType).toContain('application/json');
      expect(JSON.parse(chunkedOversizedRes.body)).toEqual({
        statusCode: 413,
        error: 'Payload Too Large',
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds the maximum allowed size.',
      });
      assertNoSensitiveLeakage(chunkedOversizedRes.body);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
