import {
  StandardSchemaValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SafeExceptionFilter } from '../common/filters/safe-exception.filter.js';
import { workerConfig } from '../config/worker.config.js';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import { InternalTestRunsController } from './internal-test-runs.controller.js';
import { PlannerClientService } from './planner-client.service.js';
import { TEST_RUNS_REPOSITORY } from './test-runs.repository.js';
import { TestRunsService } from './test-runs.service.js';
import type { TestRunPlannerOutput, TestRunRecord, TestRunStatus } from './test-runs.types.js';
import { DNS_RESOLVER, UrlSecurityService } from './url-security.service.js';
import { WorkerClientService } from './worker-client.service.js';
import {
  WORKER_SHARED_SECRET_HEADER,
  WorkerSecretGuard,
} from './worker-secret.guard.js';

const TEST_WORKER_SECRET = 'controller-test-worker-shared-secret-1234';
const TEST_WATCHDOG_MS = 12_000;

const samplePlannerOutput: TestRunPlannerOutput = {
  plannerMode: 'deterministic',
  plan: {
    plan_id: 'plan-exec-start-1',
    target_url: 'https://example.com/',
    goal: 'Verify execution start endpoint',
    strategy: 'deterministic-baseline',
    estimated_steps: 1,
    steps: [
      {
        step_number: 1,
        action: 'navigate',
        description: 'Navigate to target URL',
        target: 'https://example.com/',
        expected_result: 'HTTP 200',
      },
    ],
    assertions: ['Entry URL returns HTTP status < 400'],
  },
};

async function createControllerTestApp() {
  const repository = new InMemoryTestRunsRepository();

  const moduleRef = await Test.createTestingModule({
    controllers: [InternalTestRunsController],
    providers: [
      {
        provide: DNS_RESOLVER,
        useValue: vi
          .fn()
          .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
      },
      UrlSecurityService,
      {
        provide: PlannerClientService,
        useValue: { generatePlan: vi.fn() },
      },
      {
        provide: WorkerClientService,
        useValue: {
          dispatchExecutionJob: vi.fn(),
          fetchScreenshot: vi.fn(),
          fetchActionScreenshot: vi.fn(),
        },
      },
      {
        provide: TEST_RUNS_REPOSITORY,
        useValue: repository,
      },
      {
        provide: workerConfig.KEY,
        useValue: {
          baseUrl: 'http://127.0.0.1:4100',
          dispatchTimeoutMs: 5000,
          executionWatchdogMs: TEST_WATCHDOG_MS,
          sharedSecret: TEST_WORKER_SECRET,
          usingDefaultSecret: false,
        },
      },
      WorkerSecretGuard,
      TestRunsService,
      {
        provide: APP_FILTER,
        inject: [HttpAdapterHost],
        useFactory: (httpAdapterHost: HttpAdapterHost) =>
          new SafeExceptionFilter(httpAdapterHost),
      },
    ],
  }).compile();

  const app: INestApplication<App> = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  await app.init();

  const service = moduleRef.get(TestRunsService);
  return { app, service, repository };
}

async function seedRunInStatus(
  repository: InMemoryTestRunsRepository,
  status: TestRunStatus,
  options?: { queueDeadlineAt?: string | null },
): Promise<TestRunRecord> {
  const createdAt = '2026-12-06T10:00:00.000Z';
  const created = await repository.create({
    websiteUrl: 'https://example.com/',
    testGoal: `Seeded ${status} test run`,
    status: 'queued',
    statusHistory: [{ status: 'queued', timestamp: createdAt }],
    createdAt,
  });

  if (status === 'queued') {
    return created;
  }

  const planning = await repository.updateStatus(created.id, {
    status: 'planning',
    statusTransition: {
      status: 'planning',
      timestamp: '2026-12-06T10:00:00.500Z',
    },
    updatedAt: '2026-12-06T10:00:00.500Z',
  });

  if (status === 'planning') {
    return planning;
  }

  const planned = await repository.updateStatus(created.id, {
    status: 'planned',
    statusTransition: {
      status: 'planned',
      timestamp: '2026-12-06T10:00:01.000Z',
    },
    plannerOutput: samplePlannerOutput,
    plannedAt: '2026-12-06T10:00:01.000Z',
    queueDeadlineAt:
      options && 'queueDeadlineAt' in options
        ? options.queueDeadlineAt
        : '2026-12-06T12:10:00.000Z',
    updatedAt: '2026-12-06T10:00:01.000Z',
  });

  if (status === 'planned') {
    return planned;
  }

  if (status === 'running') {
    return repository.updateStatus(created.id, {
      status: 'running',
      statusTransition: {
        status: 'running',
        timestamp: '2026-12-06T10:00:02.000Z',
        note: 'Playwright execution started by initial-worker (inst-0).',
      },
      executionStartedAt: '2026-12-06T10:00:02.000Z',
      executionDeadlineAt: '2026-12-06T10:00:14.000Z',
      updatedAt: '2026-12-06T10:00:02.000Z',
    });
  }

  const running = await repository.updateStatus(created.id, {
    status: 'running',
    statusTransition: {
      status: 'running',
      timestamp: '2026-12-06T10:00:02.000Z',
    },
    executionStartedAt: '2026-12-06T10:00:02.000Z',
    executionDeadlineAt: '2026-12-06T10:00:14.000Z',
    updatedAt: '2026-12-06T10:00:02.000Z',
  });

  if (status === 'passed') {
    return repository.updateStatus(running.id, {
      status: 'passed',
      statusTransition: {
        status: 'passed',
        timestamp: '2026-12-06T10:00:05.000Z',
      },
      completedAt: '2026-12-06T10:00:05.000Z',
      failedAt: null,
      updatedAt: '2026-12-06T10:00:05.000Z',
    });
  }

  return repository.updateStatus(running.id, {
    status: 'failed',
    statusTransition: {
      status: 'failed',
      timestamp: '2026-12-06T10:00:05.000Z',
      note: 'EXECUTION_FAILED',
    },
    error: { code: 'EXECUTION_FAILED', message: 'Browser execution failed.' },
    completedAt: '2026-12-06T10:00:05.000Z',
    failedAt: '2026-12-06T10:00:05.000Z',
    updatedAt: '2026-12-06T10:00:05.000Z',
  });
}

describe('InternalTestRunsController — POST /api/v1/internal/test-runs/:id/execution-start', () => {
  let app: INestApplication<App>;
  let service: TestRunsService;
  let repository: InMemoryTestRunsRepository;

  beforeEach(async () => {
    const harness = await createControllerTestApp();
    app = harness.app;
    service = harness.service;
    repository = harness.repository;
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await app?.close();
  });

  it('rejects requests with missing, empty, or invalid worker secret with 401 without mutating state', async () => {
    const planned = await seedRunInStatus(repository, 'planned');
    const startSpy = vi.spyOn(repository, 'startExecution');

    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
      })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, '')
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
      })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, 'wrong-secret-value')
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
      })
      .expect(401);

    expect(startSpy).not.toHaveBeenCalled();
    expect((await repository.findById(planned.id))?.status).toBe('planned');
  });

  it.each([
    { name: 'empty object', body: {} },
    {
      name: 'missing workerInstanceId',
      body: { workerId: 'autoqa-playwright-worker' },
    },
    {
      name: 'missing workerId',
      body: { workerInstanceId: 'inst-1' },
    },
    {
      name: 'whitespace-only workerId',
      body: { workerId: '   ', workerInstanceId: 'inst-1' },
    },
    {
      name: 'whitespace-only workerInstanceId',
      body: { workerId: 'autoqa-playwright-worker', workerInstanceId: '   ' },
    },
    {
      name: 'workerId longer than 128 chars',
      body: { workerId: 'a'.repeat(129), workerInstanceId: 'inst-1' },
    },
    {
      name: 'workerInstanceId longer than 128 chars',
      body: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'b'.repeat(129),
      },
    },
    {
      name: 'unknown property',
      body: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        extraField: true,
      },
    },
    {
      name: 'client-supplied executionStartedAt',
      body: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        executionStartedAt: '2026-12-06T00:00:00.000Z',
      },
    },
    {
      name: 'client-supplied executionDeadlineAt',
      body: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        executionDeadlineAt: '2099-01-01T00:00:00.000Z',
      },
    },
  ])('rejects invalid payload ($name) with 400', async ({ body }) => {
    const planned = await seedRunInStatus(repository, 'planned');
    const startSpy = vi.spyOn(repository, 'startExecution');

    await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send(body)
      .expect(400);

    expect(startSpy).not.toHaveBeenCalled();
  });

  it.each(['bad$id', 'bad%20id', 'a'.repeat(65)])(
    'rejects invalid testRunId (%s) with 400',
    async (rawId) => {
      const startSpy = vi.spyOn(repository, 'startExecution');

      await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${rawId}/execution-start`)
        .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
        .send({
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-1',
        })
        .expect(400);

      expect(startSpy).not.toHaveBeenCalled();
    },
  );

  it('transitions planned -> running with API clock timestamps, appends statusHistory, preserves plannerOutput, and handles duplicate idempotently with HTTP 200', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    const planned = await seedRunInStatus(repository, 'planned');

    const startRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: '  autoqa-playwright-worker  ',
        workerInstanceId: '  unique-process-instance-id  ',
      })
      .expect(200);

    expect(startRes.body).toMatchObject({
      id: planned.id,
      status: 'running',
      plannedAt: '2026-12-06T10:00:01.000Z',
      queueDeadlineAt: null,
      executionStartedAt: '2026-12-06T12:00:00.000Z',
      executionDeadlineAt: '2026-12-06T12:00:12.000Z',
      plannerOutput: samplePlannerOutput,
      completedAt: null,
      failedAt: null,
    });
    expect(
      startRes.body.statusHistory.map((item: { status: string }) => item.status),
    ).toEqual(['queued', 'planning', 'planned', 'running']);
    expect(startRes.body.statusHistory[3]).toEqual({
      status: 'running',
      timestamp: '2026-12-06T12:00:00.000Z',
      note: 'Playwright execution started by autoqa-playwright-worker (unique-process-instance-id).',
    });

    // Advance clock before sending duplicate notification.
    vi.setSystemTime(new Date('2026-12-06T12:00:05.000Z'));

    const duplicateRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'another-retry-instance',
      })
      .expect(200);

    expect(duplicateRes.body).toEqual(startRes.body);
    expect(duplicateRes.body.executionStartedAt).toBe(
      '2026-12-06T12:00:00.000Z',
    );
    expect(duplicateRes.body.executionDeadlineAt).toBe(
      '2026-12-06T12:00:12.000Z',
    );
    expect(duplicateRes.body.statusHistory).toHaveLength(4);
  });

  it.each(['passed', 'failed'] as const)(
    'returns 409 TEST_RUN_ALREADY_TERMINAL for %s runs without modifying record',
    async (terminalStatus) => {
      const terminal = await seedRunInStatus(repository, terminalStatus);

      const res = await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${terminal.id}/execution-start`)
        .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
        .send({
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-1',
        })
        .expect(409);

      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'Conflict',
        code: 'TEST_RUN_ALREADY_TERMINAL',
      });
      expect(await repository.findById(terminal.id)).toEqual(terminal);
      expect(service['executionWatchdogs'].has(terminal.id)).toBe(false);
    },
  );

  it.each(['queued', 'planning'] as const)(
    'returns 409 TEST_RUN_INVALID_STATE for %s runs without modifying record',
    async (prePlannedStatus) => {
      const prePlanned = await seedRunInStatus(repository, prePlannedStatus);

      const res = await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${prePlanned.id}/execution-start`)
        .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
        .send({
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-1',
        })
        .expect(409);

      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'Conflict',
        code: 'TEST_RUN_INVALID_STATE',
      });
      expect(await repository.findById(prePlanned.id)).toEqual(prePlanned);
      expect(service['executionWatchdogs'].has(prePlanned.id)).toBe(false);
    },
  );

  it('returns 404 Not Found for missing test run', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/internal/test-runs/nonexistent-run-id/execution-start')
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
      })
      .expect(404);

    expect(res.body).toMatchObject({
      statusCode: 404,
      error: 'Not Found',
    });
  });

  it('returns sanitized 500 without leaking DB details or arming watchdog when transition fails', async () => {
    const planned = await seedRunInStatus(repository, 'planned');
    const fakeDbUrl =
      'postgresql://secret_user:SecretPass99!@db.supabase.example.invalid:6543/postgres';
    vi.spyOn(repository, 'startExecution').mockRejectedValueOnce(
      new Error(`Connection failed on ${fakeDbUrl}`),
    );

    const res = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${planned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
      })
      .expect(500);

    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(JSON.stringify(res.body)).not.toContain('SecretPass99!');
    expect(JSON.stringify(res.body)).not.toContain('postgresql://');
    expect(service['executionWatchdogs'].has(planned.id)).toBe(false);
  });

  it('returns 409 TEST_RUN_QUEUE_EXPIRED and transitions planned -> failed with QUEUE_TIMEOUT when queueDeadlineAt <= now without arming watchdog', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:05:00.000Z'));

    const expiredPlanned = await seedRunInStatus(repository, 'planned', {
      queueDeadlineAt: '2026-12-06T12:05:00.000Z',
    });

    const res = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${expiredPlanned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-expired',
      })
      .expect(409);

    expect(res.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      code: 'TEST_RUN_QUEUE_EXPIRED',
    });

    const persisted = await repository.findById(expiredPlanned.id);
    expect(persisted).toMatchObject({
      id: expiredPlanned.id,
      status: 'failed',
      queueDeadlineAt: null,
      executionStartedAt: null,
      executionDeadlineAt: null,
      completedAt: '2026-12-06T12:05:00.000Z',
      failedAt: '2026-12-06T12:05:00.000Z',
      error: {
        code: 'QUEUE_TIMEOUT',
      },
    });
    expect(
      persisted?.statusHistory.map((item) => item.status),
    ).toEqual(['queued', 'planning', 'planned', 'failed']);
    expect(persisted?.statusHistory[3]).toEqual({
      status: 'failed',
      timestamp: '2026-12-06T12:05:00.000Z',
      note: 'QUEUE_TIMEOUT',
    });
    expect(service['executionWatchdogs'].has(expiredPlanned.id)).toBe(false);

    // Subsequent duplicate start sees terminal state without duplicating failed history entries.
    const followupRes = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${expiredPlanned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-expired',
      })
      .expect(409);
    expect(followupRes.body.code).toBe('TEST_RUN_ALREADY_TERMINAL');
    expect((await repository.findById(expiredPlanned.id))?.statusHistory).toHaveLength(4);
  });

  it('allows legacy planned runs with queueDeadlineAt: null to start execution normally', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:30:00.000Z'));

    const legacyPlanned = await seedRunInStatus(repository, 'planned', {
      queueDeadlineAt: null,
    });

    const res = await request(app.getHttpServer())
      .post(`/api/v1/internal/test-runs/${legacyPlanned.id}/execution-start`)
      .set(WORKER_SHARED_SECRET_HEADER, TEST_WORKER_SECRET)
      .send({
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-legacy',
      })
      .expect(200);

    expect(res.body).toMatchObject({
      id: legacyPlanned.id,
      status: 'running',
      queueDeadlineAt: null,
      executionStartedAt: '2026-12-06T12:30:00.000Z',
      executionDeadlineAt: '2026-12-06T12:30:12.000Z',
    });
    expect(service['executionWatchdogs'].has(legacyPlanned.id)).toBe(true);
  });
});
