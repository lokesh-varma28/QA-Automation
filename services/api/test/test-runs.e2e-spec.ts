import { createHash } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import {
  DNS_RESOLVER,
  type DnsResolver,
} from '../src/test-runs/url-security.service.js';
import { WORKER_SHARED_SECRET_HEADER } from '../src/test-runs/worker-secret.guard.js';

interface RecordedCall {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

const TEST_WORKER_SECRET = 'e2e-test-worker-shared-secret-123456';
const SAMPLE_PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function buildDeterministicDjangoResponse(
  targetUrl: string,
  goal: string,
  maxSteps = 5,
) {
  const digest = createHash('sha256')
    .update(`${targetUrl}|${goal}|${maxSteps}`)
    .digest('hex')
    .slice(0, 12);

  return {
    success: true,
    planner_mode: 'deterministic',
    plan: {
      plan_id: `plan-${digest}`,
      target_url: targetUrl,
      goal,
      strategy: 'deterministic-baseline',
      estimated_steps: 2,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target application entry URL',
          target: targetUrl,
          expected_result:
            'Document responds with HTTP 2xx/3xx and completes initial load',
        },
        {
          step_number: 2,
          action: 'assert_page_ready',
          description: 'Verify document title and primary landmark visibility',
          target: 'main, [role="main"], body',
          expected_result:
            'Page title is non-empty and primary content is visible',
        },
      ],
      assertions: [
        'Entry URL returns HTTP status < 400',
        'Document has a non-empty title and visible primary content',
      ],
    },
  };
}

function buildValidExecutionCallback(status: 'passed' | 'failed' = 'passed') {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status,
    startedAt: '2026-11-28T04:00:01.000Z',
    endedAt: '2026-11-28T04:00:02.000Z',
    durationMs: 1000,
    finalUrl: 'https://example.com/login',
    httpStatus: status === 'passed' ? 200 : 500,
    pageTitle: 'Example Login',
    summary: {
      totalSteps: 2,
      passedSteps: status === 'passed' ? 2 : 1,
      failedSteps: status === 'passed' ? 0 : 1,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: status === 'passed' ? 0 : 1,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [
      {
        stepNumber: 1,
        action: 'navigate',
        description: 'Navigate to target application entry URL',
        target: 'https://example.com/login',
        expectedResult:
          'Document responds with HTTP 2xx/3xx and completes initial load',
        status: status === 'passed' ? 'passed' : 'failed',
        startedAt: '2026-11-28T04:00:01.000Z',
        endedAt: '2026-11-28T04:00:01.500Z',
        durationMs: 500,
        message: status === 'passed' ? 'Navigated (200)' : 'HTTP 500',
        httpStatus: status === 'passed' ? 200 : 500,
        finalUrl: 'https://example.com/login',
      },
      {
        stepNumber: 2,
        action: 'assert_page_ready',
        description: 'Verify document title and primary landmark visibility',
        target: 'main, [role="main"], body',
        expectedResult:
          'Page title is non-empty and primary content is visible',
        status: 'passed',
        startedAt: '2026-11-28T04:00:01.500Z',
        endedAt: '2026-11-28T04:00:01.900Z',
        durationMs: 400,
        message: 'Title and visible content verified.',
      },
    ],
    pageErrors: [],
    http5xxResponses:
      status === 'failed'
        ? [
            {
              url: 'https://example.com/login',
              status: 500,
              resourceType: 'document',
              timestamp: '2026-11-28T04:00:01.500Z',
            },
          ]
        : [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: {
      fileName: 'shot-1.png',
      mimeType: 'image/png',
      sizeBytes: SAMPLE_PNG_HEADER.length,
      width: 1280,
      height: 800,
      capturedAt: '2026-11-28T04:00:01.950Z',
    },
    error:
      status === 'failed'
        ? {
            code: 'EXECUTION_RUNTIME_ERRORS',
            message: 'Detected 1 HTTP 5xx response(s).',
          }
        : null,
  };
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: Buffer | string) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function getUnusedLocalPort(): Promise<number> {
  const tempServer = createServer();
  await new Promise<void>((resolve) => {
    tempServer.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (tempServer.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => {
    tempServer.close((err) => (err ? reject(err) : resolve()));
  });
  return port;
}

describe('TestRuns (e2e)', () => {
  let plannerServer: Server;
  let workerServer: Server;
  let plannerPort: number;
  let workerPort: number;
  let plannerDelayMs = 0;
  let workerDelayMs = 0;
  let plannerResponseOverride: unknown = null;
  let recordedPlannerCalls: RecordedCall[] = [];
  let recordedWorkerCalls: RecordedCall[] = [];
  let app: INestApplication<App>;

  const originalEnv = {
    AI_SERVICE_BASE_URL: process.env.AI_SERVICE_BASE_URL,
    AI_SERVICE_TIMEOUT_MS: process.env.AI_SERVICE_TIMEOUT_MS,
    WORKER_BASE_URL: process.env.WORKER_BASE_URL,
    WORKER_DISPATCH_TIMEOUT_MS: process.env.WORKER_DISPATCH_TIMEOUT_MS,
    WORKER_SHARED_SECRET: process.env.WORKER_SHARED_SECRET,
  };

  const dnsResolver: DnsResolver = vi.fn(async (hostname: string) => {
    if (hostname === 'rebind.example.com') {
      return [{ address: '127.0.0.1', family: 4 }];
    }
    if (hostname === 'private.example.com') {
      return [{ address: '10.0.0.5', family: 4 }];
    }
    return [{ address: '93.184.216.34', family: 4 }];
  });

  beforeAll(async () => {
    plannerServer = createServer(
      (req: IncomingMessage, res: ServerResponse) => {
        void (async () => {
          const body = await readJsonBody(req);
          recordedPlannerCalls.push({
            method: req.method,
            url: req.url,
            headers: req.headers,
            body,
          });

          if (plannerDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, plannerDelayMs));
          }

          if (res.destroyed || res.writableEnded) {
            return;
          }

          if (req.method === 'POST' && req.url === '/api/v1/planner/plan/') {
            const targetUrl =
              typeof body.target_url === 'string' ? body.target_url : '';
            const goal =
              typeof body.goal === 'string'
                ? body.goal
                : 'Verify core user journeys and page health';

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify(
                plannerResponseOverride ??
                  buildDeterministicDjangoResponse(targetUrl, goal),
              ),
            );
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Not found' }));
        })();
      },
    );

    workerServer = createServer(
      (req: IncomingMessage, res: ServerResponse) => {
        void (async () => {
          const body =
            req.method === 'POST' ? await readJsonBody(req) : {};
          recordedWorkerCalls.push({
            method: req.method,
            url: req.url,
            headers: req.headers,
            body,
          });

          if (workerDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, workerDelayMs));
          }

          if (res.destroyed || res.writableEnded) {
            return;
          }

          if (req.headers[WORKER_SHARED_SECRET_HEADER] !== TEST_WORKER_SECRET) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
          }

          if (req.method === 'POST' && req.url === '/internal/jobs') {
            res.writeHead(202, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                accepted: true,
                testRunId: body.testRunId,
                status: 'queued',
                queuedPosition: 0,
                receivedAt: new Date().toISOString(),
              }),
            );
            return;
          }

          if (
            req.method === 'GET' &&
            typeof req.url === 'string' &&
            (req.url.endsWith('/screenshot') ||
              req.url.includes('/screenshots/'))
          ) {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(SAMPLE_PNG_HEADER);
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found' }));
        })();
      },
    );

    await Promise.all([
      new Promise<void>((resolve) => {
        plannerServer.listen(0, '127.0.0.1', () => resolve());
      }),
      new Promise<void>((resolve) => {
        workerServer.listen(0, '127.0.0.1', () => resolve());
      }),
    ]);

    plannerPort = (plannerServer.address() as AddressInfo).port;
    workerPort = (workerServer.address() as AddressInfo).port;

    process.env.AI_SERVICE_BASE_URL = `http://127.0.0.1:${plannerPort}`;
    process.env.AI_SERVICE_TIMEOUT_MS = '250';
    process.env.WORKER_BASE_URL = `http://127.0.0.1:${workerPort}`;
    process.env.WORKER_DISPATCH_TIMEOUT_MS = '250';
    process.env.WORKER_SHARED_SECRET = TEST_WORKER_SECRET;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DNS_RESOLVER)
      .useValue(dnsResolver)
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(() => {
    plannerDelayMs = 0;
    workerDelayMs = 0;
    plannerResponseOverride = null;
    recordedPlannerCalls = [];
    recordedWorkerCalls = [];
    vi.clearAllMocks();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (plannerServer) {
      await new Promise<void>((resolve, reject) => {
        plannerServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
    if (workerServer) {
      await new Promise<void>((resolve, reject) => {
        workerServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('preserves GET /api/v1/health', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          success: true,
          application: 'AutoQA',
          status: 'healthy',
        });
      });
  });

  it('creates run, dispatches to worker with shared secret, validates callback auth, updates run to passed, and serves screenshot', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: '  https://Example.COM/login  ',
        testGoal: '  Verify user login flow and error states  ',
      })
      .expect(201);

    const runId = createRes.body.id as string;
    expect(createRes.body).toMatchObject({
      websiteUrl: 'https://example.com/login',
      testGoal: 'Verify user login flow and error states',
      status: 'running',
      executionResult: null,
      error: null,
      failedAt: null,
      plannerOutput: {
        plannerMode: 'deterministic',
        plan: {
          target_url: 'https://example.com/login',
        },
      },
    });
    expect(
      createRes.body.statusHistory.map((item: { status: string }) => item.status),
    ).toEqual(['queued', 'planning', 'planned', 'running']);

    expect(recordedPlannerCalls).toHaveLength(1);
    expect(recordedWorkerCalls).toHaveLength(1);
    expect(recordedWorkerCalls[0]?.headers[WORKER_SHARED_SECRET_HEADER]).toBe(
      TEST_WORKER_SECRET,
    );

    // Callback without secret -> 401.
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .send(buildValidExecutionCallback('passed'))
      .expect(401);

    // Callback with wrong secret -> 401.
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, 'wrong-secret')
      .send(buildValidExecutionCallback('passed'))
      .expect(401);

    // Malformed / unknown field callback -> 400.
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({ ...buildValidExecutionCallback('passed'), extraEvilField: true })
      .expect(400);

    // Valid callback transitions run to passed.
    const cbRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send(buildValidExecutionCallback('passed'))
      .expect(200);

    expect(cbRes.body.status).toBe('passed');
    expect(cbRes.body.statusHistory.map((s: { status: string }) => s.status)).toEqual([
      'queued',
      'planning',
      'planned',
      'running',
      'passed',
    ]);
    expect(cbRes.body.executionResult.summary.passedSteps).toBe(2);

    // Duplicate callback after terminal state -> 409.
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send(buildValidExecutionCallback('passed'))
      .expect(409);

    // GET by ID and list reflect updated status.
    const fetched = await request(app.getHttpServer())
      .get(`/api/v1/test-runs/${runId}`)
      .expect(200);
    expect(fetched.body.status).toBe('passed');

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/test-runs')
      .expect(200);
    expect(listRes.body.items[0].id).toBe(runId);

    // Screenshot proxy fetches PNG from worker with shared secret.
    const shotRes = await request(app.getHttpServer())
      .get(`/api/v1/test-runs/${runId}/screenshot`)
      .expect(200);
    expect(shotRes.headers['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(shotRes.body)).toBe(true);
  });

  it('GET /api/v1/test-runs/:id returns 404 for unknown run IDs', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/test-runs/unknown-run-id')
      .expect(404);
  });

  it.each([
    {
      name: 'empty websiteUrl',
      payload: { websiteUrl: '', testGoal: 'Verify user login flow' },
    },
    {
      name: 'missing scheme',
      payload: {
        websiteUrl: 'example.com/login',
        testGoal: 'Verify user login flow',
      },
    },
    {
      name: 'unsupported ftp scheme',
      payload: {
        websiteUrl: 'ftp://example.com/file',
        testGoal: 'Verify user login flow',
      },
    },
    {
      name: 'javascript scheme',
      payload: {
        websiteUrl: 'javascript:alert(1)',
        testGoal: 'Verify user login flow',
      },
    },
    {
      name: 'embedded credentials',
      payload: {
        websiteUrl: 'https://user:secret@example.com/',
        testGoal: 'Verify user login flow',
      },
    },
    {
      name: 'oversized websiteUrl',
      payload: {
        websiteUrl: `https://example.com/${'a'.repeat(2050)}`,
        testGoal: 'Verify user login flow',
      },
    },
    {
      name: 'testGoal shorter than 8 trimmed characters',
      payload: {
        websiteUrl: 'https://example.com/',
        testGoal: '   short   ',
      },
    },
    {
      name: 'testGoal longer than 500 characters',
      payload: {
        websiteUrl: 'https://example.com/',
        testGoal: 'a'.repeat(501),
      },
    },
    {
      name: 'unexpected extra field',
      payload: {
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
        internalOverride: true,
      },
    },
  ])('rejects invalid input ($name) with 400 without calling planner or worker', async ({ payload }) => {
    await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send(payload)
      .expect(400);

    expect(recordedPlannerCalls).toHaveLength(0);
    expect(recordedWorkerCalls).toHaveLength(0);
  });

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:8080/admin',
    'http://10.0.0.1/internal',
    'http://172.16.0.5/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'https://rebind.example.com/',
    'https://private.example.com/',
  ])('rejects unsafe target %s with 400 without calling planner or worker', async (websiteUrl) => {
    await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl,
        testGoal: 'Verify user login flow',
      })
      .expect(400);

    expect(recordedPlannerCalls).toHaveLength(0);
    expect(recordedWorkerCalls).toHaveLength(0);
  });

  it('returns 504 and persists failed state when Django planner times out', async () => {
    plannerDelayMs = 500;

    const timeoutRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.org/checkout',
        testGoal: 'Verify checkout validation rules',
      })
      .expect(504);

    expect(timeoutRes.body).toMatchObject({
      statusCode: 504,
      code: 'PLANNER_TIMEOUT',
      status: 'failed',
    });
    expect(recordedWorkerCalls).toHaveLength(0);
  });

  it('returns 504 and preserves plannerOutput when worker dispatch times out', async () => {
    workerDelayMs = 500;

    const timeoutRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.org/checkout',
        testGoal: 'Verify checkout validation rules',
      })
      .expect(504);

    expect(timeoutRes.body).toMatchObject({
      statusCode: 504,
      code: 'WORKER_TIMEOUT',
      status: 'failed',
    });
    expect(timeoutRes.body.testRun.plannerOutput).not.toBeNull();
    expect(timeoutRes.body.testRun.plannedAt).toBeTruthy();
  });

  it('returns 503 and preserves plannerOutput when automation worker is unavailable', async () => {
    const unusedWorkerPort = await getUnusedLocalPort();
    process.env.WORKER_BASE_URL = `http://127.0.0.1:${unusedWorkerPort}`;

    const offlineModuleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DNS_RESOLVER)
      .useValue(dnsResolver)
      .compile();

    const offlineApp = offlineModuleRef.createNestApplication();
    configureApp(offlineApp);
    await offlineApp.init();

    try {
      const res = await request(offlineApp.getHttpServer())
        .post('/api/v1/test-runs')
        .send({
          websiteUrl: 'https://example.org/signup',
          testGoal: 'Verify signup form error states',
        })
        .expect(503);

      expect(res.body).toMatchObject({
        statusCode: 503,
        code: 'WORKER_UNAVAILABLE',
        status: 'failed',
      });
      expect(res.body.testRun.plannerOutput).not.toBeNull();
      expect(res.body.testRun.plannedAt).toBeTruthy();

      const failedRunId = res.body.testRunId as string;
      const persisted = await request(offlineApp.getHttpServer())
        .get(`/api/v1/test-runs/${failedRunId}`)
        .expect(200);

      expect(persisted.body.status).toBe('failed');
      expect(persisted.body.error.code).toBe('WORKER_UNAVAILABLE');
      expect(persisted.body.plannerOutput).not.toBeNull();
      expect(persisted.body.statusHistory.map((s: { status: string }) => s.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'failed',
      ]);
    } finally {
      await offlineApp.close();
      process.env.WORKER_BASE_URL = `http://127.0.0.1:${workerPort}`;
    }
  });

  it('validates and persists Milestone 5A discovery and findings callbacks strictly', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.com/audit',
        testGoal: 'Verify DOM discovery and findings contract',
      })
      .expect(201);

    const runId = createRes.body.id as string;

    // Reject unknown field inside Milestone 5A domInventory
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        ...buildValidExecutionCallback('passed'),
        domInventory: {
          status: 'completed',
          skipReason: null,
          pageUrl: 'https://example.com/audit',
          totalElementsDiscovered: 1,
          storedElementCount: 1,
          truncated: false,
          countsByType: {
            button: 1,
            link: 0,
            'text-input': 0,
            'password-input': 0,
            'email-input': 0,
            textarea: 0,
            select: 0,
            form: 0,
            image: 0,
            heading: 0,
            'nav-landmark': 0,
            'main-landmark': 0,
          },
          linkCheckSummary: {
            totalCandidates: 0,
            checkedCount: 0,
            workingCount: 0,
            brokenCount: 0,
            skippedCount: 0,
          },
          elements: [],
          extraMaliciousField: 'nope',
        },
      })
      .expect(400);

    // Accept valid Milestone 5A payload on a passed execution
    const valid5aPayload = {
      ...buildValidExecutionCallback('passed'),
      discoveryDurationMs: 210,
      domInventory: {
        status: 'completed',
        skipReason: null,
        pageUrl: 'https://example.com/audit',
        totalElementsDiscovered: 2,
        storedElementCount: 1,
        truncated: false,
        countsByType: {
          button: 1,
          link: 0,
          'text-input': 0,
          'password-input': 0,
          'email-input': 0,
          textarea: 0,
          select: 0,
          form: 0,
          image: 0,
          heading: 1,
          'nav-landmark': 0,
          'main-landmark': 0,
        },
        linkCheckSummary: {
          totalCandidates: 0,
          checkedCount: 0,
          workingCount: 0,
          brokenCount: 0,
          skippedCount: 0,
        },
        elements: [
          {
            elementType: 'button',
            tagName: 'button',
            accessibleName: null,
            visibleText: null,
            inputType: null,
            placeholder: null,
            accessibleLabel: null,
            href: null,
            src: null,
            alt: null,
            visible: true,
            enabled: true,
            selector: '#empty-btn',
          },
        ],
      },
      findings: [
        {
          id: 'button_missing_accessible_name-abc123def456',
          ruleId: 'BUTTON_MISSING_ACCESSIBLE_NAME',
          category: 'accessibility',
          severity: 'medium',
          classification: 'accessibility-warning',
          title: 'Button missing meaningful accessible name',
          description: 'Visible button lacks accessible label or text.',
          affectedUrl: 'https://example.com/audit',
          selector: '#empty-btn',
          elementDescription: '<button>',
          detectedAt: '2026-11-28T04:00:01.900Z',
          evidence: { tagName: 'button' },
        },
      ],
      findingSummary: {
        total: 1,
        bySeverity: {
          critical: 0,
          high: 0,
          medium: 1,
          low: 0,
          info: 0,
        },
        byCategory: {
          accessibility: 1,
          'broken-resource': 0,
          navigation: 0,
          content: 0,
          runtime: 0,
        },
      },
      skippedChecks: [
        {
          checkType: 'internal-link',
          target: 'https://external.example.org/',
          reasonCode: 'EXTERNAL_ORIGIN',
          reason: 'Excluded external origin link.',
        },
      ],
    };

    const cbRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send(valid5aPayload)
      .expect(200);

    expect(cbRes.body.status).toBe('passed');
    expect(cbRes.body.executionResult.findingSummary.total).toBe(1);
    expect(cbRes.body.executionResult.findings[0].ruleId).toBe(
      'BUTTON_MISSING_ACCESSIBLE_NAME',
    );
    expect(cbRes.body.executionResult.skippedChecks).toHaveLength(1);
  });

  it('validates and persists Milestone 5B interactiveTesting, validation/navigation findings, and serves action screenshots safely', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.com/interactive',
        testGoal: 'Test form validation and same-origin navigation',
      })
      .expect(201);

    const runId = createRes.body.id as string;
    const actionShotName = `${runId}-act-form-1.png`;

    // Reject unknown field inside interactiveTesting
    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        ...buildValidExecutionCallback('passed'),
        interactiveTesting: {
          status: 'completed',
          skipReason: null,
          durationMs: 250,
          summary: {
            totalPlannedActions: 0,
            executedActions: 0,
            passedActions: 0,
            failedActions: 0,
            skippedActions: 0,
            formsDiscovered: 0,
            formTestsExecuted: 0,
            formTestsPassed: 0,
            formTestsFailed: 0,
            formTestsSkipped: 0,
            navigationCandidates: 0,
            navigationTestsExecuted: 0,
            navigationTestsPassed: 0,
            navigationTestsFailed: 0,
            navigationTestsSkipped: 0,
            unknownControlsSkipped: 0,
          },
          actions: [],
          unexpectedEvilField: true,
        },
      })
      .expect(400);

    // Accept valid Milestone 5B interactiveTesting callback
    const cbRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${runId}/execution-result`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        ...buildValidExecutionCallback('passed'),
        interactiveTesting: {
          status: 'completed',
          skipReason: null,
          durationMs: 310,
          summary: {
            totalPlannedActions: 2,
            executedActions: 2,
            passedActions: 1,
            failedActions: 1,
            skippedActions: 0,
            formsDiscovered: 1,
            formTestsExecuted: 1,
            formTestsPassed: 1,
            formTestsFailed: 0,
            formTestsSkipped: 0,
            navigationCandidates: 1,
            navigationTestsExecuted: 1,
            navigationTestsPassed: 0,
            navigationTestsFailed: 1,
            navigationTestsSkipped: 0,
            unknownControlsSkipped: 0,
          },
          actions: [
            {
              actionId: 'act-form-1',
              actionType: 'test_form_required_fields',
              category: 'form',
              target: '#demo-form',
              selector: '#demo-form',
              targetDescription: '<form#demo-form>',
              riskLevel: 'REVERSIBLE',
              reason: 'Safe required validation test',
              expectedOutcome: 'Blocks empty submission',
              timeoutMs: 4000,
              status: 'passed',
              startedAt: '2026-11-28T04:00:01.200Z',
              endedAt: '2026-11-28T04:00:01.350Z',
              durationMs: 150,
              message: 'Verified required validation.',
              failureReason: null,
              skipReasonCode: null,
              evidence: { requiredFieldCount: 1 },
              screenshotFileName: actionShotName,
            },
            {
              actionId: 'act-nav-1',
              actionType: 'navigate_internal_link',
              category: 'navigation',
              target: 'https://example.com/missing',
              selector: 'a[href="/missing"]',
              targetDescription: '<a> "Missing"',
              riskLevel: 'READ_ONLY',
              reason: 'Safe internal link',
              expectedOutcome: 'HTTP < 400',
              timeoutMs: 4000,
              status: 'failed',
              startedAt: '2026-11-28T04:00:01.350Z',
              endedAt: '2026-11-28T04:00:01.510Z',
              durationMs: 160,
              message: 'Broken destination HTTP 404.',
              failureReason: 'Destination returned HTTP 404.',
              skipReasonCode: null,
              evidence: { httpStatus: 404 },
              screenshotFileName: null,
            },
          ],
        },
        findings: [
          {
            id: 'interactive_nav_broken_destination-abc123',
            ruleId: 'INTERACTIVE_NAV_BROKEN_DESTINATION',
            category: 'navigation',
            severity: 'high',
            classification: 'navigation-failure',
            title: 'Interactive navigation destination returned HTTP 404',
            description: 'Destination returned HTTP 404.',
            affectedUrl: 'https://example.com/interactive',
            selector: 'a[href="/missing"]',
            elementDescription: '<a> "Missing"',
            detectedAt: '2026-11-28T04:00:01.510Z',
            remediationSuggestion: 'Update target route.',
            evidence: { httpStatus: 404 },
          },
        ],
        findingSummary: {
          total: 1,
          bySeverity: {
            critical: 0,
            high: 1,
            medium: 0,
            low: 0,
            info: 0,
          },
          byCategory: {
            accessibility: 0,
            'broken-resource': 0,
            navigation: 1,
            validation: 0,
            content: 0,
            runtime: 0,
          },
          byClassification: {
            'confirmed-defect': 0,
            'accessibility-warning': 0,
            'navigation-failure': 1,
            'validation-failure': 0,
          },
        },
      })
      .expect(200);

    expect(
      cbRes.body.executionResult.interactiveTesting.summary.formTestsExecuted,
    ).toBe(1);
    expect(
      cbRes.body.executionResult.findings[0].remediationSuggestion,
    ).toBe('Update target route.');

    // Action screenshot proxy serves valid action screenshot and blocks invalid/unregistered filenames
    const actionShotRes = await request(app.getHttpServer())
      .get(`/api/v1/test-runs/${runId}/screenshots/${actionShotName}`)
      .expect(200);
    expect(actionShotRes.headers['content-type']).toContain('image/png');

    await request(app.getHttpServer())
      .get(`/api/v1/test-runs/${runId}/screenshots/other-run-act-1.png`)
      .expect(400);

    await request(app.getHttpServer())
      .get(`/api/v1/test-runs/${runId}/screenshots/${runId}-nonexistent.png`)
      .expect(404);
  });

  it('rejects unsupported planner actions with 502 PLANNER_INVALID_RESPONSE without stripping steps or calling worker', async () => {
    const basePlan = buildDeterministicDjangoResponse(
      'https://example.com/unsupported',
      'Verify unsupported action handling',
    );
    plannerResponseOverride = {
      ...basePlan,
      plan: {
        ...basePlan.plan,
        estimated_steps: 3,
        steps: [
          ...basePlan.plan.steps,
          {
            step_number: 3,
            action: 'verify_auth_flow',
            description: 'Unsupported action step',
            target: 'form',
            expected_result: 'Should not silently strip this step',
          },
        ],
      },
    };

    const res = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.com/unsupported',
        testGoal: 'Verify unsupported action handling',
      })
      .expect(502);

    expect(res.body).toMatchObject({
      statusCode: 502,
      code: 'PLANNER_INVALID_RESPONSE',
      status: 'failed',
    });
    expect(res.body.testRun.plannerOutput).toBeNull();
    expect(res.body.testRun.error).toMatchObject({
      code: 'PLANNER_INVALID_RESPONSE',
    });
    expect(recordedWorkerCalls).toHaveLength(0);
  });

  it('rejects malformed planner payload containing secrets without leaking sensitive data or stack traces', async () => {
    plannerResponseOverride = {
      success: true,
      planner_mode: 'deterministic',
      apiKey: 'nvapi-do-not-expose',
      stack: 'Traceback (most recent call last): internal.py',
      plan: { invalid: true },
    };

    const res = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({
        websiteUrl: 'https://example.com/malformed',
        testGoal: 'Verify malformed planner payload handling',
      })
      .expect(502);

    expect(res.body).toMatchObject({
      statusCode: 502,
      code: 'PLANNER_INVALID_RESPONSE',
      status: 'failed',
    });
    expect(res.body.testRun.plannerOutput).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('nvapi-do-not-expose');
    expect(JSON.stringify(res.body)).not.toContain('Traceback');
    expect(recordedWorkerCalls).toHaveLength(0);
  });
});
