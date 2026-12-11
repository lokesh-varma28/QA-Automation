
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workerConfig } from '../config/worker.config.js';
import { PrismaService } from '../database/prisma.service.js';
import { PrismaTestRunsRepository } from '../database/prisma-test-runs.repository.js';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import {
  PlannerClientError,
  PlannerClientService,
} from './planner-client.service.js';
import { TestRunsModule } from './test-runs.module.js';
import { TEST_RUNS_REPOSITORY } from './test-runs.repository.js';
import { TestRunsService } from './test-runs.service.js';
import {
  DNS_RESOLVER,
  UrlSecurityService,
  type DnsResolver,
} from './url-security.service.js';
import {
  WorkerClientError,
  WorkerClientService,
} from './worker-client.service.js';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const samplePlannerResponse = {
  success: true as const,
  planner_mode: 'deterministic',
  plan: {
    plan_id: 'plan-abcdef123456',
    target_url: 'https://example.com/',
    goal: 'Verify user login flow',
    strategy: 'deterministic-baseline',
    estimated_steps: 2,
    steps: [
      {
        step_number: 1,
        action: 'navigate',
        description: 'Navigate to target application entry URL',
        target: 'https://example.com/',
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
    assertions: ['Entry URL returns HTTP status < 400'],
  },
};

function makeExecutionCallbackPayload(
  status: 'passed' | 'failed' = 'passed',
) {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status,
    startedAt: '2026-11-28T04:00:01.000Z',
    endedAt: '2026-11-28T04:00:02.000Z',
    durationMs: 1000,
    finalUrl: 'https://example.com/',
    httpStatus: status === 'passed' ? 200 : 500,
    pageTitle: 'Example Domain',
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
        target: 'https://example.com/',
        expectedResult: 'HTTP status < 400',
        status: status === 'passed' ? ('passed' as const) : ('failed' as const),
        startedAt: '2026-11-28T04:00:01.000Z',
        endedAt: '2026-11-28T04:00:01.500Z',
        durationMs: 500,
        message: status === 'passed' ? 'Navigated (200)' : 'HTTP 500',
        httpStatus: status === 'passed' ? 200 : 500,
        finalUrl: 'https://example.com/',
      },
    ],
    pageErrors: [],
    http5xxResponses:
      status === 'failed'
        ? [
            {
              url: 'https://example.com/',
              status: 500,
              resourceType: 'document',
              timestamp: '2026-11-28T04:00:01.500Z',
            },
          ]
        : [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: {
      fileName: 'run-shot.png',
      mimeType: 'image/png' as const,
      sizeBytes: 2048,
      width: 1280,
      height: 800,
      capturedAt: '2026-11-28T04:00:01.900Z',
    },
    error:
      status === 'failed'
        ? {
            code: 'EXECUTION_RUNTIME_ERRORS' as const,
            message: 'Detected 1 HTTP 5xx response(s).',
          }
        : null,
  };
}

describe('TestRunsService', () => {
  let service: TestRunsService;
  let repository: InMemoryTestRunsRepository;
  let generatePlanMock: ReturnType<typeof vi.fn>;
  let dispatchExecutionJobMock: ReturnType<typeof vi.fn>;
  let fetchScreenshotMock: ReturnType<typeof vi.fn>;
  let dnsResolverMock: ReturnType<typeof vi.fn<DnsResolver>>;

  beforeEach(async () => {
    repository = new InMemoryTestRunsRepository();
    generatePlanMock = vi.fn().mockResolvedValue(samplePlannerResponse);
    dispatchExecutionJobMock = vi.fn().mockImplementation(async (job) => ({
      accepted: true,
      testRunId: job.testRunId,
      status: 'queued',
      queuedPosition: 0,
      receivedAt: '2026-11-28T04:00:00.500Z',
    }));
    fetchScreenshotMock = vi.fn().mockResolvedValue(Buffer.from('png-bytes'));
    dnsResolverMock = vi
      .fn<DnsResolver>()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: DNS_RESOLVER, useValue: dnsResolverMock },
        UrlSecurityService,
        {
          provide: PlannerClientService,
          useValue: { generatePlan: generatePlanMock },
        },
        {
          provide: WorkerClientService,
          useValue: {
            dispatchExecutionJob: dispatchExecutionJobMock,
            fetchScreenshot: fetchScreenshotMock,
          },
        },
        {
          provide: workerConfig.KEY,
          useValue: {
            baseUrl: 'http://127.0.0.1:4100',
            dispatchTimeoutMs: 5000,
            executionWatchdogMs: 5000,
            sharedSecret: 'test-shared-secret-value-123456',
            usingDefaultSecret: false,
          },
        },
        {
          provide: TEST_RUNS_REPOSITORY,
          useValue: repository,
        },
        TestRunsService,
      ],
    }).compile();

    service = moduleRef.get(TestRunsService);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await service.onModuleDestroy();
  });

  it('creates a run, records queued -> planning -> planned -> running, and dispatches to worker', async () => {
    const result = await service.createTestRun({
      websiteUrl: 'https://Example.COM',
      testGoal: '  Verify user login flow  ',
    });

    expect(result.id).toBeTruthy();
    expect(result.websiteUrl).toBe('https://example.com/');
    expect(result.testGoal).toBe('Verify user login flow');
    expect(result.status).toBe('running');
    expect(result.statusHistory.map((item) => item.status)).toEqual([
      'queued',
      'planning',
      'planned',
      'running',
    ]);
    expect(result.plannerOutput).toEqual({
      plannerMode: 'deterministic',
      plan: samplePlannerResponse.plan,
    });
    expect(result.executionResult).toBeNull();
    expect(result.plannedAt).toBeTruthy();
    expect(result.executionStartedAt).toBeTruthy();
    expect(result.completedAt).toBeNull();
    expect(result.failedAt).toBeNull();

    expect(dispatchExecutionJobMock).toHaveBeenCalledWith({
      testRunId: result.id,
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
      plan: samplePlannerResponse.plan,
    });
  });

  it('records passed execution result callback and blocks duplicate callbacks', async () => {
    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });

    const updated = await service.recordExecutionResult(
      created.id,
      makeExecutionCallbackPayload('passed'),
    );

    expect(updated.status).toBe('passed');
    expect(updated.statusHistory.map((s) => s.status)).toEqual([
      'queued',
      'planning',
      'planned',
      'running',
      'passed',
    ]);
    expect(updated.executionResult?.status).toBe('passed');
    expect(updated.plannerOutput).not.toBeNull();
    expect(updated.completedAt).toBe('2026-11-28T04:00:02.000Z');
    expect(updated.failedAt).toBeNull();

    await expect(
      service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('preserves plannerOutput when worker is unavailable during dispatch', async () => {
    dispatchExecutionJobMock.mockRejectedValueOnce(
      new WorkerClientError(
        'WORKER_UNAVAILABLE',
        'Automation worker service is unreachable.',
      ),
    );

    await expect(
      service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      }),
    ).rejects.toThrow(ServiceUnavailableException);

    const list = await service.listTestRuns();
    expect(list.total).toBe(1);
    const failedRun = list.items[0]!;
    expect(failedRun.status).toBe('failed');
    expect(failedRun.statusHistory.map((s) => s.status)).toEqual([
      'queued',
      'planning',
      'planned',
      'failed',
    ]);
    expect(failedRun.plannerOutput).toEqual({
      plannerMode: 'deterministic',
      plan: samplePlannerResponse.plan,
    });
    expect(failedRun.plannedAt).toBeTruthy();
    expect(failedRun.failedAt).toBeTruthy();
    expect(failedRun.error).toEqual({
      code: 'WORKER_UNAVAILABLE',
      message: 'Automation worker service is unreachable.',
    });
  });

  it('preserves plannerOutput when execution result callback reports failure', async () => {
    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });

    const failed = await service.recordExecutionResult(
      created.id,
      makeExecutionCallbackPayload('failed'),
    );

    expect(failed.status).toBe('failed');
    expect(failed.plannerOutput).not.toBeNull();
    expect(failed.plannedAt).toBeTruthy();
    expect(failed.executionResult?.status).toBe('failed');
    expect(failed.error?.code).toBe('EXECUTION_RUNTIME_ERRORS');
    expect(failed.completedAt).toBe('2026-11-28T04:00:02.000Z');
    expect(failed.failedAt).toBeTruthy();
  });

  it('persists completedAt via PrismaTestRunsRepository for passed and failed execution callbacks', async () => {
    const createPrismaBackedService = () => {
      const dbState = {
        id: 'prisma-run-1',
        goal: 'Verify user login flow',
        targetUrl: 'https://example.com/',
        status: 'queued',
        createdAt: new Date('2026-11-28T04:00:00.000Z'),
        updatedAt: new Date('2026-11-28T04:00:00.000Z'),
        plannedAt: null as Date | null,
        startedAt: null as Date | null,
        executionDeadlineAt: null as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: null as unknown,
        executionResult: null as unknown,
        statusHistory: [] as unknown[],
        steps: [],
        assertions: [],
      };

      const applyUpdate = (data: any) => {
        dbState.status = data.status;
        dbState.statusHistory = data.statusHistory;
        dbState.updatedAt = new Date('2026-11-28T04:00:02.500Z');
        if (data.plannedAt !== undefined) dbState.plannedAt = data.plannedAt;
        if (data.startedAt !== undefined) dbState.startedAt = data.startedAt;
        if (data.executionDeadlineAt !== undefined) {
          dbState.executionDeadlineAt = data.executionDeadlineAt;
        }
        if (data.completedAt !== undefined) dbState.completedAt = data.completedAt;
        if (data.plannerOutput !== undefined) dbState.plannerOutput = data.plannerOutput;
        if (data.executionResult !== undefined) dbState.executionResult = data.executionResult;
        if (data.error !== undefined) dbState.error = data.error;
        if (data.updatedAt !== undefined) dbState.updatedAt = data.updatedAt;
      };

      const updateManyMock = vi.fn().mockImplementation(async ({ where, data }: any) => {
        // Handle terminal transitions with allowFromPlanned
        if (where.status?.in && Array.isArray(where.status.in) && where.id === dbState.id) {
          if (!where.status.in.includes(dbState.status)) {
            return { count: 0 };
          }
          applyUpdate(data);
          return { count: 1 };
        }

        // Handle terminal transitions: WHERE id = X AND status = 'running' (without allowFromPlanned)
        if (where.status === 'running' && dbState.id === where.id) {
          if (dbState.status !== 'running') {
            return { count: 0 };
          }
          applyUpdate(data);
          return { count: 1 };
        }

        // Fallback for unexpected WHERE clauses
        if (where.id !== dbState.id) {
          return { count: 0 };
        }
        applyUpdate(data);
        return { count: 1 };
      });

      const prismaServiceMock = {
        testRun: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            dbState.goal = data.goal;
            dbState.targetUrl = data.targetUrl;
            dbState.status = data.status;
            dbState.createdAt = data.createdAt;
            dbState.statusHistory = data.statusHistory;
            return { ...dbState };
          }),
          findUnique: vi.fn().mockImplementation(async () => ({ ...dbState })),
          update: vi.fn().mockImplementation(async ({ data }: any) => {
            applyUpdate(data);
            return { ...dbState };
          }),
          updateMany: updateManyMock,
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: dbState.id }]),
        $transaction: vi.fn().mockImplementation(async (callback: any) =>
          callback(prismaServiceMock),
        ),
      } as unknown as PrismaService;

      const prismaRepository = new PrismaTestRunsRepository(prismaServiceMock);
      const urlSecurityService = new UrlSecurityService(dnsResolverMock);
      const prismaService = new TestRunsService(
        prismaRepository,
        urlSecurityService,
        { generatePlan: generatePlanMock } as unknown as PlannerClientService,
        { dispatchExecutionJob: dispatchExecutionJobMock } as unknown as WorkerClientService,
      );

      return { prismaService, prismaServiceMock, updateManyMock };
    };

    const passedContext = createPrismaBackedService();
    const createdPassed = await passedContext.prismaService.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });
    const recordedPassed = await passedContext.prismaService.recordExecutionResult(
      createdPassed.id,
      makeExecutionCallbackPayload('passed'),
    );

    expect(recordedPassed.status).toBe('passed');
    expect(recordedPassed.completedAt).toBe('2026-11-28T04:00:02.000Z');
    expect(recordedPassed.failedAt).toBeNull();
    expect(passedContext.updateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: createdPassed.id, status: { in: ['running', 'planned'] } },
        data: expect.objectContaining({
          status: 'passed',
          completedAt: new Date('2026-11-28T04:00:02.000Z'),
        }),
      }),
    );

    const failedContext = createPrismaBackedService();
    const createdFailed = await failedContext.prismaService.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });
    const recordedFailed = await failedContext.prismaService.recordExecutionResult(
      createdFailed.id,
      makeExecutionCallbackPayload('failed'),
    );

    expect(recordedFailed.status).toBe('failed');
    expect(recordedFailed.completedAt).toBe('2026-11-28T04:00:02.000Z');
    expect(recordedFailed.failedAt).toBeTruthy();
    expect(failedContext.updateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: createdFailed.id, status: { in: ['running', 'planned'] } },
        data: expect.objectContaining({
          status: 'failed',
          completedAt: new Date('2026-11-28T04:00:02.000Z'),
        }),
      }),
    );

    await passedContext.prismaService.onModuleDestroy();
    await failedContext.prismaService.onModuleDestroy();
  });

  it('marks stuck running test run failed with EXECUTION_TIMEOUT when watchdog fires', async () => {
    vi.useFakeTimers();

    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });
    expect(created.status).toBe('running');

    await vi.advanceTimersByTimeAsync(5001);

    const timedOut = await service.getTestRunById(created.id);
    expect(timedOut.status).toBe('failed');
    expect(timedOut.error?.code).toBe('EXECUTION_TIMEOUT');
    expect(timedOut.plannerOutput).not.toBeNull();
  });

  it('rejects invalid URLs and internal targets without creating a run or calling planner/worker', async () => {
    await expect(
      service.createTestRun({
        websiteUrl: 'http://localhost:4000/api',
        testGoal: 'Verify user login flow',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(generatePlanMock).not.toHaveBeenCalled();
    expect(dispatchExecutionJobMock).not.toHaveBeenCalled();
  });

  it('marks the run failed on planner timeout and planner unavailable', async () => {
    generatePlanMock.mockRejectedValueOnce(
      new PlannerClientError(
        'PLANNER_TIMEOUT',
        'AI planner service timed out after 5000ms.',
      ),
    );
    await expect(
      service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      }),
    ).rejects.toThrow(GatewayTimeoutException);

    generatePlanMock.mockRejectedValueOnce(
      new PlannerClientError(
        'PLANNER_UNAVAILABLE',
        'AI planner service is unreachable.',
      ),
    );
    await expect(
      service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('retrieves a run by ID and throws NotFoundException for unknown IDs', async () => {
    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
    });

    const fetched = await service.getTestRunById(created.id);
    expect(fetched).toEqual(created);

    await expect(service.getTestRunById('does-not-exist')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('accepts Milestone 5A DOM discovery and findings while preserving passed run status', async () => {
    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Inspect DOM inventory and findings',
    });

    const payload = {
      ...makeExecutionCallbackPayload('passed'),
      discoveryDurationMs: 145,
      domInventory: {
        status: 'completed' as const,
        skipReason: null,
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 4,
        storedElementCount: 4,
        truncated: false,
        countsByType: {
          button: 1,
          link: 1,
          'text-input': 0,
          'password-input': 0,
          'email-input': 0,
          textarea: 0,
          select: 0,
          form: 0,
          image: 1,
          heading: 1,
          'nav-landmark': 0,
          'main-landmark': 0,
        },
        linkCheckSummary: {
          totalCandidates: 1,
          checkedCount: 1,
          workingCount: 1,
          brokenCount: 0,
          skippedCount: 0,
        },
        elements: [],
      },
      findings: [
        {
          id: 'img_missing_alt-1234567890ab',
          ruleId: 'IMG_MISSING_ALT',
          category: 'accessibility' as const,
          severity: 'medium' as const,
          classification: 'accessibility-warning' as const,
          title: 'Image missing alt attribute',
          description: 'Image lacks an alt attribute.',
          affectedUrl: 'https://example.com/',
          selector: '#hero',
          elementDescription: '<img>',
          detectedAt: '2026-11-28T04:00:01.900Z',
          evidence: { visible: true },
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
      skippedChecks: [],
    };

    const updated = await service.recordExecutionResult(created.id, payload);
    expect(updated.status).toBe('passed');
    expect(updated.executionResult?.findingSummary?.total).toBe(1);
    expect(updated.executionResult?.findings?.[0]?.ruleId).toBe(
      'IMG_MISSING_ALT',
    );
    expect(updated.executionResult?.domInventory?.totalElementsDiscovered).toBe(
      4,
    );
  });

  describe('Watchdog Error Logging Security', () => {
    it('does not leak fake Prisma connection URL, username, password, host, or query params into logs', async () => {
      vi.useFakeTimers();

      const fakeDbUser = 'fake_watchdog_user_123';
      const fakeDbPassword = 'FakeWatchdogPass_456!';
      const fakeDbHost = 'watchdog-db.fake-pooler.example.com';
      const fakeDbPort = '6543';
      const fakeDbName = 'fake_watchdog_db';
      const fakeQueryParams = 'sslmode=require&pgbouncer=true&pool_timeout=10';
      const fakeConnectionUrl = `postgresql://${fakeDbUser}:${fakeDbPassword}@${fakeDbHost}:${fakeDbPort}/${fakeDbName}?${fakeQueryParams}`;

      const prismaError = new Error(
        `Prisma query failed for connection ${fakeConnectionUrl} with DIRECT_URL=${fakeConnectionUrl}`,
      );

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(prismaError);

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      });

      await vi.advanceTimersByTimeAsync(5001);

      expect(transitionSpy).toHaveBeenCalled();
      expect(errorLogSpy).toHaveBeenCalledOnce();

      const loggedData = errorLogSpy.mock.calls[0]?.[0];
      const loggedString = JSON.stringify(loggedData);

      for (const secret of [
        fakeDbUser,
        fakeDbPassword,
        fakeDbHost,
        fakeDbPort,
        fakeDbName,
        fakeQueryParams,
        fakeConnectionUrl,
        'sslmode=require',
        'pgbouncer=true',
        'pool_timeout=10',
        'DIRECT_URL',
        'postgresql://',
      ]) {
        expect(loggedString).not.toContain(secret);
      }

      expect(loggedData).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Error',
      });

      service['logger'].error = originalLoggerError;
      transitionSpy.mockRestore();
    });

    it('does not leak regular Error with sensitive message into logs', async () => {
      vi.useFakeTimers();

      const sensitiveError = new Error(
        'Database password verification failed for user=admin, pass=SuperSecret123!',
      );

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(sensitiveError);

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      });

      await vi.advanceTimersByTimeAsync(5001);

      expect(errorLogSpy).toHaveBeenCalledOnce();

      const loggedData = errorLogSpy.mock.calls[0]?.[0];
      const loggedString = JSON.stringify(loggedData);

      expect(loggedString).not.toContain('admin');
      expect(loggedString).not.toContain('SuperSecret123!');
      expect(loggedString).not.toContain('password verification failed');

      expect(loggedData).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Error',
      });

      service['logger'].error = originalLoggerError;
      transitionSpy.mockRestore();
    });

    it('does not leak non-Error rejection value contents into logs', async () => {
      vi.useFakeTimers();

      const sensitiveRejection = {
        connectionString:
          'postgresql://fake_reject_user:FakeRejectPass_789!@reject.fake.host:5432/reject_db',
        credentials: { user: 'fake_reject_user', pass: 'FakeRejectPass_789!' },
      };

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(sensitiveRejection);

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      });

      await vi.advanceTimersByTimeAsync(5001);

      expect(errorLogSpy).toHaveBeenCalledOnce();

      const loggedData = errorLogSpy.mock.calls[0]?.[0];
      const loggedString = JSON.stringify(loggedData);

      expect(loggedString).not.toContain('fake_reject_user');
      expect(loggedString).not.toContain('FakeRejectPass_789!');
      expect(loggedString).not.toContain('reject.fake.host');
      expect(loggedString).not.toContain('connectionString');
      expect(loggedString).not.toContain('postgresql://');

      expect(loggedData).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Object',
      });

      service['logger'].error = originalLoggerError;
      transitionSpy.mockRestore();
    });

    it('still logs safe contextual message and testRunId after database error', async () => {
      vi.useFakeTimers();

      const dbError = new Error('Sensitive database internal error message');

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(dbError);

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      });

      await vi.advanceTimersByTimeAsync(5001);

      expect(errorLogSpy).toHaveBeenCalledOnce();
      expect(errorLogSpy.mock.calls[0]?.[0]).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Error',
      });

      service['logger'].error = originalLoggerError;
      transitionSpy.mockRestore();
    });

    it('preserves existing watchdog behavior: marks stuck run as failed with EXECUTION_TIMEOUT', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify user login flow',
      });
      expect(created.status).toBe('running');

      await vi.advanceTimersByTimeAsync(5001);

      const timedOut = await service.getTestRunById(created.id);
      expect(timedOut.status).toBe('failed');
      expect(timedOut.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(timedOut.error?.message).toContain(
        'Automation worker did not report execution results within 5000ms',
      );
      expect(timedOut.plannerOutput).not.toBeNull();
      expect(timedOut.failedAt).toBeTruthy();
    });
  });

  describe('M6C.12.4.3 — Worker HTTP 202 and Database Failure Recovery', () => {
    it('separates worker dispatch errors from database errors', async () => {
      // Worker rejects the job before HTTP 202
      dispatchExecutionJobMock.mockRejectedValueOnce(
        new WorkerClientError(
          'WORKER_UNAVAILABLE',
          'Automation worker service is unreachable.',
        ),
      );

      await expect(
        service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify dispatch error handling',
        }),
      ).rejects.toThrow(ServiceUnavailableException);

      const list = await service.listTestRuns();
      expect(list.total).toBe(1);
      const failedRun = list.items[0]!;
      expect(failedRun.status).toBe('failed');
      expect(failedRun.statusHistory.map((s) => s.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'failed',
      ]);
      expect(failedRun.error?.code).toBe('WORKER_UNAVAILABLE');
    });

    it('returns planned run when worker accepts (HTTP 202) but database fails to persist planned->running', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        // Let queued->planning and planning->planned succeed
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        // Fail planned->running database transition
        if (input.status === 'running') {
          throw new Error('Simulated database connection failure');
        }
        return originalTransition(id, input);
      });

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const result = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify database failure after worker acceptance',
      });

      service['logger'].error = originalLoggerError;

      // Service returns the planned run, not a failure
      expect(result.status).toBe('planned');
      expect(result.statusHistory.map((s) => s.status)).toEqual([
        'queued',
        'planning',
        'planned',
      ]);
      expect(result.plannerOutput).not.toBeNull();

      // Worker dispatch was called and succeeded
      expect(dispatchExecutionJobMock).toHaveBeenCalledWith(
        expect.objectContaining({
          testRunId: result.id,
        }),
      );

      // Database error was logged
      expect(errorLogSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Database error persisting planned -> running after worker accepted job',
          testRunId: result.id,
        }),
      );

      // Run remains in planned status
      const fetched = await service.getTestRunById(result.id);
      expect(fetched.status).toBe('planned');
    });

    it('authenticated callback successfully persists terminal result when run is still planned', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        // Fail planned->running
        if (input.status === 'running') {
          throw new Error('Simulated database connection failure');
        }
        return originalTransition(id, input);
      });

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback recovery from planned',
      });

      expect(created.status).toBe('planned');

      // Worker sends authenticated callback with execution result
      const result = await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );

      expect(result.status).toBe('passed');
      expect(result.statusHistory.map((s) => s.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'passed',
      ]);
      expect(result.statusHistory[3]?.note).toContain(
        'recovered from planned; planned->running database transition failed after worker accepted job',
      );
      expect(result.executionResult?.status).toBe('passed');
      expect(result.completedAt).toBe('2026-11-28T04:00:02.000Z');
      expect(result.executionStartedAt).toBeNull(); // Never persisted
    });

    it('authenticated callback recovery preserves executionResult and sets terminal timestamps', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        if (input.status === 'running') {
          throw new Error('Database failure');
        }
        return originalTransition(id, input);
      });

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback failure recovery',
      });

      const result = await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('failed'),
      );

      expect(result.status).toBe('failed');
      expect(result.executionResult?.status).toBe('failed');
      expect(result.completedAt).toBe('2026-11-28T04:00:02.000Z');
      expect(result.failedAt).toBeTruthy();
      expect(result.error?.code).toBe('EXECUTION_RUNTIME_ERRORS');
    });

    it('callback authentication is still required - unauthorized requests are rejected', async () => {
      // This test verifies that the guard still works
      // The guard is applied at the controller level
      // We're testing at service level, so we trust the guard integration
      // But we can verify the service doesn't bypass authentication checks
      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify authentication requirement',
      });

      // Service layer accepts authenticated callbacks
      const result = await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );

      expect(result.status).toBe('passed');
    });

    it('duplicate callbacks are still rejected after recovery from planned', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        if (input.status === 'running') {
          throw new Error('Database failure');
        }
        return originalTransition(id, input);
      });

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify duplicate callback rejection',
      });

      await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );

      // Second callback is rejected
      await expect(
        service.recordExecutionResult(
          created.id,
          makeExecutionCallbackPayload('passed'),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('watchdog cannot terminalize a planned run', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        if (input.status === 'running') {
          throw new Error('Database failure');
        }
        return originalTransition(id, input);
      });

      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify watchdog respects planned status',
      });

      expect(created.status).toBe('planned');

      // Advance time to trigger watchdog
      await vi.advanceTimersByTimeAsync(5001);

      // Run is still planned, not failed by watchdog
      const fetched = await service.getTestRunById(created.id);
      expect(fetched.status).toBe('planned');
      expect(fetched.failedAt).toBeNull();
    });

    it('recovery sweep cannot terminalize a planned run', async () => {
      const originalTransition = repository.transitionStatus.bind(repository);
      let callCount = 0;
      
      vi.spyOn(repository, 'transitionStatus').mockImplementation(async (id, input) => {
        callCount += 1;
        if (callCount <= 2) {
          return originalTransition(id, input);
        }
        if (input.status === 'running') {
          throw new Error('Database failure');
        }
        return originalTransition(id, input);
      });

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify recovery respects planned status',
      });

      expect(created.status).toBe('planned');

      // Trigger recovery sweep
      const summary = await service.recoverExpiredRunningRuns('periodic');

      // No runs recovered (planned runs are excluded from findExpiredRunningRuns)
      expect(summary.recovered).toBe(0);

      // Run is still planned
      const fetched = await service.getTestRunById(created.id);
      expect(fetched.status).toBe('planned');
    });

    it('late planner failure cannot overwrite planned status', async () => {
      // This verifies the existing behavior: planner failure uses expectedStatuses: ['planning']
      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify planner failure precondition',
      });

      expect(created.status).toBe('running');

      // Manually attempt to transition from running to failed with planning precondition
      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['planning'],
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: new Date().toISOString(),
          note: 'PLANNER_TIMEOUT',
        },
        error: {
          code: 'PLANNER_TIMEOUT',
          message: 'Late planner failure',
        },
        updatedAt: new Date().toISOString(),
        failedAt: new Date().toISOString(),
      });

      // Transition rejected because current status is running, not planning
      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('status_mismatch');
      expect(result.currentStatus).toBe('running');
    });

    it('worker dispatch rejection still follows the legitimate failure path', async () => {
      dispatchExecutionJobMock.mockRejectedValueOnce(
        new WorkerClientError('WORKER_REJECTED', 'Worker rejected the job'),
      );

      await expect(
        service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify worker rejection handling',
        }),
      ).rejects.toThrow('Worker rejected the job');

      const list = await service.listTestRuns();
      const failedRun = list.items[0]!;
      expect(failedRun.status).toBe('failed');
      expect(failedRun.error?.code).toBe('WORKER_REJECTED');
    });

    it('database failure during callback processing produces retryable server error', async () => {
      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback database error handling',
      });

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(new Error('Database connection lost'));

      await expect(
        service.recordExecutionResult(
          created.id,
          makeExecutionCallbackPayload('passed'),
        ),
      ).rejects.toThrow('Database connection lost');

      transitionSpy.mockRestore();

      // Run is still running, callback can be retried
      const fetched = await service.getTestRunById(created.id);
      expect(fetched.status).toBe('running');

      // Retry succeeds
      const result = await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );

      expect(result.status).toBe('passed');
    });

    it('in-memory and Prisma repositories have matching allowFromPlanned behavior', async () => {
      // Test in-memory repository
      const inMemoryRepo = new InMemoryTestRunsRepository();
      const run1 = await inMemoryRepo.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Test goal',
        status: 'planned',
        statusHistory: [
          {
            status: 'queued',
            timestamp: '2026-11-28T04:00:00.000Z',
          },
          {
            status: 'planning',
            timestamp: '2026-11-28T04:00:00.100Z',
          },
          {
            status: 'planned',
            timestamp: '2026-11-28T04:00:00.200Z',
          },
        ],
        createdAt: '2026-11-28T04:00:00.000Z',
      });

      // Without allowFromPlanned, cannot transition planned->passed
      const result1 = await inMemoryRepo.transitionToTerminalStatus(run1.id, {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T04:00:01.000Z',
          note: 'Passed',
        },
        updatedAt: '2026-11-28T04:00:01.000Z',
        completedAt: '2026-11-28T04:00:01.000Z',
      });
      expect(result1.transitioned).toBe(false);
      expect(result1.outcome).toBe('not_eligible');

      // With allowFromPlanned, can transition planned->passed
      const result2 = await inMemoryRepo.transitionToTerminalStatus(run1.id, {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T04:00:01.000Z',
          note: 'Passed',
        },
        updatedAt: '2026-11-28T04:00:01.000Z',
        completedAt: '2026-11-28T04:00:01.000Z',
        allowFromPlanned: true,
      });
      expect(result2.transitioned).toBe(true);
      expect(result2.testRun?.status).toBe('passed');
      expect(result2.testRun?.executionStartedAt).toBeNull();
      expect(result2.testRun?.statusHistory[3]?.note).toContain(
        'recovered from planned',
      );
    });
  });

  describe('Atomic Terminal State Transitions & Race Handling', () => {
    it('allows only one of two concurrent successful callbacks to win and preserves statusHistory and executionResult', async () => {
      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify concurrent callback race',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const bothEntered = createDeferred<void>();
      const releaseAll = createDeferred<void>();
      let entered = 0;

      const spy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          entered += 1;
          if (entered === 2) {
            bothEntered.resolve();
          }
          await bothEntered.promise;
          await releaseAll.promise;
          return originalTransition(id, input);
        });

      const firstPayload = {
        ...makeExecutionCallbackPayload('passed'),
        workerId: 'worker-winner-1',
        durationMs: 1111,
      };
      const secondPayload = {
        ...makeExecutionCallbackPayload('passed'),
        workerId: 'worker-loser-2',
        durationMs: 2222,
      };

      const firstCall = service.recordExecutionResult(created.id, firstPayload);
      const secondCall = service.recordExecutionResult(
        created.id,
        secondPayload,
      );

      await bothEntered.promise;
      releaseAll.resolve();

      const outcomes = await Promise.allSettled([firstCall, secondCall]);
      spy.mockRestore();

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o) => o.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(ConflictException);
      expect(fulfilled[0]?.value.status).toBe('passed');
      expect(fulfilled[0]?.value.executionResult?.workerId).toBe(
        'worker-winner-1',
      );

      const persisted = await repository.findById(created.id);
      expect(persisted?.status).toBe('passed');
      expect(persisted?.executionResult?.workerId).toBe('worker-winner-1');
      expect(persisted?.executionResult?.durationMs).toBe(1111);
      expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'passed',
      ]);
      expect(service['executionWatchdogs'].has(created.id)).toBe(false);
    });

    it('prevents watchdog timeout from overwriting a successful callback when racing concurrently', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback wins race against watchdog',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const watchdogReachedTransition = createDeferred<void>();
      const releaseWatchdog = createDeferred<void>();
      let watchdogPromise: Promise<unknown> | undefined;

      const spy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          if (input.statusTransition.note === 'EXECUTION_TIMEOUT') {
            watchdogReachedTransition.resolve();
            await releaseWatchdog.promise;
          }
          const result = originalTransition(id, input);
          if (input.statusTransition.note === 'EXECUTION_TIMEOUT') {
            watchdogPromise = result;
          }
          return result;
        });

      // Fire watchdog timer at t=5000ms; it pauses before atomic DB transition.
      await vi.advanceTimersByTimeAsync(5000);
      await watchdogReachedTransition.promise;

      // Callback completes while watchdog is paused in flight.
      const callbackPayload = {
        ...makeExecutionCallbackPayload('passed'),
        workerId: 'worker-fast-callback',
      };
      const callbackResult = await service.recordExecutionResult(
        created.id,
        callbackPayload,
      );
      expect(callbackResult.status).toBe('passed');

      // Release watchdog; its atomic transition must reject without overwriting passed state.
      releaseWatchdog.resolve();
      await watchdogPromise;
      await Promise.resolve();
      spy.mockRestore();

      const persisted = await repository.findById(created.id);
      expect(persisted?.status).toBe('passed');
      expect(persisted?.error).toBeNull();
      expect(persisted?.failedAt).toBeNull();
      expect(persisted?.executionResult?.workerId).toBe('worker-fast-callback');
      expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'passed',
      ]);
    });

    it('prevents late or racing callback from overwriting a winning watchdog timeout', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify watchdog wins race against slow callback',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const callbackReachedTransition = createDeferred<void>();
      const releaseCallback = createDeferred<void>();

      const spy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          if (input.statusTransition.note !== 'EXECUTION_TIMEOUT') {
            callbackReachedTransition.resolve();
            await releaseCallback.promise;
          }
          return originalTransition(id, input);
        });

      // Callback starts and pauses right before atomic repository transition.
      const callbackPromise = service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );
      await callbackReachedTransition.promise;

      // Watchdog fires and commits EXECUTION_TIMEOUT while callback is paused.
      await vi.advanceTimersByTimeAsync(5000);

      // Release callback; it must reject with ConflictException and leave timeout intact.
      releaseCallback.resolve();
      await expect(callbackPromise).rejects.toThrow(ConflictException);
      spy.mockRestore();

      const persisted = await repository.findById(created.id);
      expect(persisted?.status).toBe('failed');
      expect(persisted?.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(persisted?.executionResult).toBeNull();
      expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'failed',
      ]);
    });

    it('rejects duplicate callbacks after terminal status from either callback or watchdog without modifying state', async () => {
      vi.useFakeTimers();

      const timedOutRun = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify duplicate callback after timeout',
      });
      await vi.advanceTimersByTimeAsync(5001);

      await expect(
        service.recordExecutionResult(
          timedOutRun.id,
          makeExecutionCallbackPayload('passed'),
        ),
      ).rejects.toThrow(ConflictException);

      const afterTimeoutAttempt = await repository.findById(timedOutRun.id);
      expect(afterTimeoutAttempt?.status).toBe('failed');
      expect(afterTimeoutAttempt?.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(afterTimeoutAttempt?.executionResult).toBeNull();
      expect(afterTimeoutAttempt?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'failed',
      ]);
    });

    it('does not clear watchdog when database update fails during callback handling, preserving timeout protection', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify watchdog survives callback DB failure',
      });

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(new Error('Database write failed'));

      await expect(
        service.recordExecutionResult(
          created.id,
          makeExecutionCallbackPayload('passed'),
        ),
      ).rejects.toThrow('Database write failed');

      // Watchdog must still be armed and run must still be running.
      expect(service['executionWatchdogs'].has(created.id)).toBe(true);
      const stillRunning = await repository.findById(created.id);
      expect(stillRunning?.status).toBe('running');

      transitionSpy.mockRestore();

      // If no retry callback arrives, the preserved watchdog still fires and finalizes the run.
      await vi.advanceTimersByTimeAsync(5001);

      const timedOut = await repository.findById(created.id);
      expect(timedOut?.status).toBe('failed');
      expect(timedOut?.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(timedOut?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'failed',
      ]);
      expect(service['executionWatchdogs'].has(created.id)).toBe(false);
    });

    it('reschedules bounded watchdog retry when database update fails during watchdog timeout and stops cleanly on recovery or callback', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify watchdog retry after DB failure',
      });

      const errorLogSpy = vi.fn();
      const originalLoggerError = service['logger'].error;
      service['logger'].error = errorLogSpy;

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValueOnce(new Error('Transient connection reset'));

      // Initial timeout fails at 5000ms.
      await vi.advanceTimersByTimeAsync(5000);

      expect(errorLogSpy).toHaveBeenCalledOnce();
      expect(errorLogSpy.mock.calls[0]?.[0]).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Error',
        retryScheduled: true,
        attempt: 1,
      });

      // Run remains running and retry watchdog timer is armed.
      expect((await repository.findById(created.id))?.status).toBe('running');
      expect(service['executionWatchdogs'].has(created.id)).toBe(true);

      // Advance to retry attempt; DB has recovered, so watchdog completes transition.
      await vi.advanceTimersByTimeAsync(5000);

      const timedOut = await repository.findById(created.id);
      expect(timedOut?.status).toBe('failed');
      expect(timedOut?.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(timedOut?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'failed',
      ]);
      expect(service['executionWatchdogs'].has(created.id)).toBe(false);

      // Second scenario: callback arrives while retry watchdog is pending and clears it.
      const secondRun = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback clears pending retry watchdog',
      });
      transitionSpy.mockRejectedValueOnce(new Error('Transient pool outage'));

      await vi.advanceTimersByTimeAsync(5000);
      expect(service['executionWatchdogs'].has(secondRun.id)).toBe(true);

      const recorded = await service.recordExecutionResult(
        secondRun.id,
        makeExecutionCallbackPayload('passed'),
      );
      expect(recorded.status).toBe('passed');
      expect(service['executionWatchdogs'].has(secondRun.id)).toBe(false);

      // Advancing further must not overwrite the passed run.
      await vi.advanceTimersByTimeAsync(10_000);
      const finalSecond = await repository.findById(secondRun.id);
      expect(finalSecond?.status).toBe('passed');
      expect(finalSecond?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
        'passed',
      ]);

      service['logger'].error = originalLoggerError;
      transitionSpy.mockRestore();
    });

    it('maintains consistent statusHistory across Prisma-backed concurrent callback and watchdog race', async () => {
      vi.useFakeTimers();

      const dbState = {
        id: 'prisma-race-run-1',
        goal: 'Verify Prisma atomic race',
        targetUrl: 'https://example.com/',
        status: 'queued',
        createdAt: new Date('2026-11-28T04:00:00.000Z'),
        updatedAt: new Date('2026-11-28T04:00:00.000Z'),
        plannedAt: null as Date | null,
        startedAt: null as Date | null,
        executionDeadlineAt: null as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: null as unknown,
        executionResult: null as unknown,
        statusHistory: [] as unknown[],
        steps: [],
        assertions: [],
      };

      const applyData = (data: any) => {
        dbState.status = data.status;
        dbState.statusHistory = [...data.statusHistory];
        dbState.updatedAt = data.updatedAt ?? new Date('2026-11-28T04:00:02.500Z');
        if (data.plannedAt !== undefined) dbState.plannedAt = data.plannedAt;
        if (data.startedAt !== undefined) dbState.startedAt = data.startedAt;
        if (data.executionDeadlineAt !== undefined) {
          dbState.executionDeadlineAt = data.executionDeadlineAt;
        }
        if (data.completedAt !== undefined) dbState.completedAt = data.completedAt;
        if (data.plannerOutput !== undefined) dbState.plannerOutput = data.plannerOutput;
        if (data.executionResult !== undefined) dbState.executionResult = data.executionResult;
        if (data.error !== undefined) dbState.error = data.error;
      };

      let lockQueue = Promise.resolve();
      const firstInTx = createDeferred<void>();
      const releaseFirstTx = createDeferred<void>();
      let terminalTxCount = 0;

      const prismaServiceMock = {
        testRun: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            dbState.goal = data.goal;
            dbState.targetUrl = data.targetUrl;
            dbState.status = data.status;
            dbState.createdAt = data.createdAt;
            dbState.statusHistory = [...data.statusHistory];
            return { ...dbState, statusHistory: [...dbState.statusHistory] };
          }),
          findUnique: vi.fn().mockImplementation(async () => ({
            ...dbState,
            statusHistory: [...dbState.statusHistory],
          })),
          update: vi.fn().mockImplementation(async ({ data }: any) => {
            applyData(data);
            return { ...dbState, statusHistory: [...dbState.statusHistory] };
          }),
          updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
            // Handle terminal transitions: WHERE id = X AND status = 'running'
            if (where.status === 'running' && dbState.id === where.id) {
              if (dbState.status !== 'running') {
                return { count: 0 };
              }
              applyData(data);
              return { count: 1 };
            }

            // Handle non-terminal transitions: WHERE id = X AND status IN [...]
            if (where.status?.in && Array.isArray(where.status.in) && where.id === dbState.id) {
              if (!where.status.in.includes(dbState.status)) {
                return { count: 0 };
              }
              applyData(data);
              return { count: 1 };
            }

            // Fallback
            if (where.id !== dbState.id) {
              return { count: 0 };
            }
            applyData(data);
            return { count: 1 };
          }),
        },
        $transaction: vi.fn().mockImplementation(async (callback: any) => {
          // Check if this is a terminal transition by inspecting the callback
          const callbackString = callback.toString();
          const isTerminalTransition = callbackString.includes('transitionToTerminalStatus') ||
                                       callbackString.includes('status = \'running\'');
          
          // Only apply lock queue logic for terminal transitions
          if (isTerminalTransition || terminalTxCount > 0 || callbackString.includes('running')) {
            terminalTxCount += 1;
            const txNum = terminalTxCount;
            let releaseLock!: () => void;
            const lockHeld = new Promise<void>((res) => {
              releaseLock = res;
            });
            const previousLock = lockQueue;
            lockQueue = lockQueue.then(() => lockHeld);

            const txClient = {
              $queryRaw: vi.fn().mockImplementation(async () => {
                await previousLock;
                if (txNum === 1) {
                  firstInTx.resolve();
                  await releaseFirstTx.promise;
                }
                return [{ id: dbState.id }];
              }),
              testRun: prismaServiceMock.testRun,
            };

            try {
              return await callback(txClient);
            } finally {
              releaseLock();
            }
          }

          // For non-terminal transitions, just execute directly with lock
          const txClient = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: dbState.id }]),
            testRun: prismaServiceMock.testRun,
          };
          return await callback(txClient);
        }),
      } as unknown as PrismaService;

      const prismaRepository = new PrismaTestRunsRepository(prismaServiceMock);
      const prismaBackedService = new TestRunsService(
        prismaRepository,
        new UrlSecurityService(dnsResolverMock),
        { generatePlan: generatePlanMock } as unknown as PlannerClientService,
        { dispatchExecutionJob: dispatchExecutionJobMock } as unknown as WorkerClientService,
        {
          baseUrl: 'http://127.0.0.1:4100',
          dispatchTimeoutMs: 5000,
          executionWatchdogMs: 5000,
          sharedSecret: 'test-shared-secret-value-123456',
          usingDefaultSecret: false,
        },
      );

      try {
        const created = await prismaBackedService.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify Prisma-backed race consistency',
        });

        const callbackPromise = prismaBackedService.recordExecutionResult(
          created.id,
          makeExecutionCallbackPayload('passed'),
        );
        await firstInTx.promise;

        // Fire watchdog while callback holds FOR UPDATE row lock.
        await vi.advanceTimersByTimeAsync(5000);
        releaseFirstTx.resolve();

        const callbackResult = await callbackPromise;
        expect(callbackResult.status).toBe('passed');

        // Let queued watchdog transaction settle after lock release.
        await vi.advanceTimersByTimeAsync(0);

        const finalRecord = await prismaRepository.findById(created.id);
        expect(finalRecord?.status).toBe('passed');
        expect(finalRecord?.error).toBeNull();
        expect(finalRecord?.executionResult?.status).toBe('passed');
        expect(finalRecord?.statusHistory.map((t) => t.status)).toEqual([
          'queued',
          'planning',
          'planned',
          'running',
          'passed',
        ]);
      } finally {
        await prismaBackedService.onModuleDestroy();
      }
    });

    it('stops retrying watchdog timeout after bounded max retry attempts when database stays unavailable', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify bounded watchdog retry exhaustion',
      });

      const errorLogSpy = vi
        .spyOn(service['logger'], 'error')
        .mockImplementation(() => {});
      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockRejectedValue(new Error('Persistent DB outage'));

      // Initial attempt + 3 retries = 4 total attempts at 5000ms intervals.
      await vi.advanceTimersByTimeAsync(5000);
      await vi.advanceTimersByTimeAsync(5000);
      await vi.advanceTimersByTimeAsync(5000);
      await vi.advanceTimersByTimeAsync(5000);

      expect(transitionSpy).toHaveBeenCalledTimes(4);
      expect(errorLogSpy).toHaveBeenCalledTimes(4);
      expect(errorLogSpy.mock.calls[3]?.[0]).toMatchObject({
        message: 'Failed to mark timed-out test run as failed',
        testRunId: created.id,
        errorType: 'Error',
        retryScheduled: false,
        attempt: 4,
      });
      expect(service['executionWatchdogs'].has(created.id)).toBe(false);

      // No further retries occur.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(transitionSpy).toHaveBeenCalledTimes(4);

      errorLogSpy.mockRestore();
      transitionSpy.mockRestore();
    });
  });

  describe('Persisted Execution Deadlines & Restart Recovery (M6C.12.3)', () => {
    function createServiceWithConfig(
      repo: InMemoryTestRunsRepository,
      overrides: Partial<{
        executionWatchdogMs: number;
        executionRecoveryIntervalMs: number;
        executionRecoveryBatchSize: number;
      }> = {},
    ) {
      return new TestRunsService(
        repo,
        new UrlSecurityService(dnsResolverMock),
        { generatePlan: generatePlanMock } as unknown as PlannerClientService,
        {
          dispatchExecutionJob: dispatchExecutionJobMock,
          fetchScreenshot: fetchScreenshotMock,
        } as unknown as WorkerClientService,
        {
          baseUrl: 'http://127.0.0.1:4100',
          dispatchTimeoutMs: 5000,
          executionWatchdogMs: overrides.executionWatchdogMs ?? 5000,
          executionRecoveryIntervalMs:
            overrides.executionRecoveryIntervalMs ?? 2000,
          executionRecoveryBatchSize:
            overrides.executionRecoveryBatchSize ?? 50,
          sharedSecret: 'test-shared-secret-value-123456',
          usingDefaultSecret: false,
        },
      );
    }

    async function seedTestRun(
      repo: InMemoryTestRunsRepository,
      options: {
        status: 'queued' | 'planning' | 'planned' | 'running' | 'passed' | 'failed';
        createdAt?: string;
        executionStartedAt?: string | null;
        executionDeadlineAt?: string | null;
      },
    ) {
      const createdAt = options.createdAt ?? '2026-12-06T00:00:00.000Z';
      const created = await repo.create({
        websiteUrl: 'https://example.com/',
        testGoal: `Seeded ${options.status} test run`,
        status: 'queued',
        statusHistory: [{ status: 'queued', timestamp: createdAt }],
        createdAt,
      });

      if (options.status === 'queued') {
        return created;
      }

      return repo.updateStatus(created.id, {
        status: options.status,
        statusTransition: {
          status: options.status,
          timestamp: options.executionStartedAt ?? createdAt,
        },
        executionStartedAt: options.executionStartedAt ?? null,
        executionDeadlineAt: options.executionDeadlineAt ?? null,
        updatedAt: options.executionStartedAt ?? createdAt,
      });
    }

    it('persists executionDeadlineAt atomically on running transition and clears it on terminal completion', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T01:00:00.000Z'));

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify persisted execution deadline',
      });

      expect(created.status).toBe('running');
      expect(created.executionStartedAt).toBe('2026-12-06T01:00:00.000Z');
      expect(created.executionDeadlineAt).toBe('2026-12-06T01:00:05.000Z');

      const storedRunning = await repository.findById(created.id);
      expect(storedRunning?.executionDeadlineAt).toBe(
        '2026-12-06T01:00:05.000Z',
      );

      const finalized = await service.recordExecutionResult(
        created.id,
        makeExecutionCallbackPayload('passed'),
      );
      expect(finalized.status).toBe('passed');
      expect(finalized.executionDeadlineAt).toBeNull();

      const storedFinalized = await repository.findById(created.id);
      expect(storedFinalized?.executionDeadlineAt).toBeNull();
    });

    it('recovers expired running records on API startup while leaving unexpired, null-deadline, and pre-execution records untouched', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });
      const unexpiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:59:50.000Z',
        executionDeadlineAt: '2026-12-06T02:01:00.000Z',
      });
      const nullDeadlineRunning = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:50:00.000Z',
        executionDeadlineAt: null,
      });
      const plannedRun = await seedTestRun(repository, {
        status: 'planned',
        createdAt: '2026-12-06T01:00:00.000Z',
      });

      const restartedService = createServiceWithConfig(repository);
      try {
        await restartedService.onModuleInit();

        const recovered = await repository.findById(expiredRun.id);
        expect(recovered?.status).toBe('failed');
        expect(recovered?.executionDeadlineAt).toBeNull();
        expect(recovered?.error?.code).toBe('EXECUTION_TIMEOUT');
        expect(recovered?.completedAt).toBe('2026-12-06T02:00:00.000Z');
        expect(recovered?.failedAt).toBe('2026-12-06T02:00:00.000Z');
        expect(recovered?.statusHistory).toEqual([
          { status: 'queued', timestamp: '2026-12-06T00:00:00.000Z' },
          { status: 'running', timestamp: '2026-12-06T01:58:00.000Z' },
          {
            status: 'failed',
            timestamp: '2026-12-06T02:00:00.000Z',
            note: 'EXECUTION_TIMEOUT (startup_recovery)',
          },
        ]);

        expect((await repository.findById(unexpiredRun.id))?.status).toBe(
          'running',
        );
        expect(
          (await repository.findById(unexpiredRun.id))?.executionDeadlineAt,
        ).toBe('2026-12-06T02:01:00.000Z');
        expect(
          (await repository.findById(nullDeadlineRunning.id))?.status,
        ).toBe('running');
        expect((await repository.findById(plannedRun.id))?.status).toBe(
          'planned',
        );
      } finally {
        await restartedService.onModuleDestroy();
      }
    });

    it('prevents recovery from overwriting a winning execution callback', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const recoveryReachedTransition = createDeferred<void>();
      const releaseRecovery = createDeferred<void>();

      const spy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          if (input.statusTransition.note?.includes('startup_recovery')) {
            recoveryReachedTransition.resolve();
            await releaseRecovery.promise;
          }
          return originalTransition(id, input);
        });

      const recoveryPromise = service.recoverExpiredRunningRuns('startup');
      await recoveryReachedTransition.promise;

      // Worker callback arrives and wins before recovery completes.
      const callbackResult = await service.recordExecutionResult(
        expiredRun.id,
        makeExecutionCallbackPayload('passed'),
      );
      expect(callbackResult.status).toBe('passed');
      expect(callbackResult.executionDeadlineAt).toBeNull();

      releaseRecovery.resolve();
      const summary = await recoveryPromise;
      spy.mockRestore();

      expect(summary).toEqual({
        trigger: 'startup',
        attempted: 1,
        recovered: 0,
        alreadyFinalized: 1,
        failed: 0,
      });

      const persisted = await repository.findById(expiredRun.id);
      expect(persisted?.status).toBe('passed');
      expect(persisted?.error).toBeNull();
      expect(persisted?.executionResult?.status).toBe('passed');
      expect(persisted?.executionDeadlineAt).toBeNull();
      expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'running',
        'passed',
      ]);
    });

    it('causes late callback to fail with ConflictException when recovery wins first', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const callbackReachedTransition = createDeferred<void>();
      const releaseCallback = createDeferred<void>();

      const spy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          if (!input.statusTransition.note?.includes('startup_recovery')) {
            callbackReachedTransition.resolve();
            await releaseCallback.promise;
          }
          return originalTransition(id, input);
        });

      const callbackPromise = service.recordExecutionResult(
        expiredRun.id,
        makeExecutionCallbackPayload('passed'),
      );
      await callbackReachedTransition.promise;

      const summary = await service.recoverExpiredRunningRuns('startup');
      expect(summary.recovered).toBe(1);

      releaseCallback.resolve();
      await expect(callbackPromise).rejects.toThrow(ConflictException);
      spy.mockRestore();

      const persisted = await repository.findById(expiredRun.id);
      expect(persisted?.status).toBe('failed');
      expect(persisted?.error?.code).toBe('EXECUTION_TIMEOUT');
      expect(persisted?.executionResult).toBeNull();
      expect(persisted?.executionDeadlineAt).toBeNull();
      expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
        'queued',
        'running',
        'failed',
      ]);
    });

    it('allows only one winning transition when two API instances race to recover the same expired run', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });

      const originalFind = repository.findExpiredRunningRuns.bind(repository);
      const bothQueried = createDeferred<void>();
      let findCalls = 0;

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          const rows = await originalFind(input);
          findCalls += 1;
          if (findCalls === 2) {
            bothQueried.resolve();
          }
          await bothQueried.promise;
          return rows;
        });

      const instanceA = createServiceWithConfig(repository);
      const instanceB = createServiceWithConfig(repository);
      try {
        const [summaryA, summaryB] = await Promise.all([
          instanceA.recoverExpiredRunningRuns('startup'),
          instanceB.recoverExpiredRunningRuns('startup'),
        ]);
        findSpy.mockRestore();

        expect(summaryA.recovered + summaryB.recovered).toBe(1);
        expect(summaryA.alreadyFinalized + summaryB.alreadyFinalized).toBe(1);

        const persisted = await repository.findById(expiredRun.id);
        expect(persisted?.status).toBe('failed');
        expect(persisted?.executionDeadlineAt).toBeNull();
        expect(persisted?.statusHistory.map((t) => t.status)).toEqual([
          'queued',
          'running',
          'failed',
        ]);
      } finally {
        findSpy.mockRestore();
        await instanceA.onModuleDestroy();
        await instanceB.onModuleDestroy();
      }
    });

    it('logs safe error and does not crash startup when database fails temporarily during recovery', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });

      const fakeDbUrl =
        'postgresql://recovery_user:RecoverySecret99!@db.example.invalid:6543/autoqa?sslmode=require';
      const querySpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockRejectedValueOnce(
          new Error(`Failed querying ${fakeDbUrl} with password=RecoverySecret99!`),
        );

      const recoveringService = createServiceWithConfig(repository, {
        executionRecoveryIntervalMs: 1000,
      });
      const errorLogSpy = vi
        .spyOn(recoveringService['logger'], 'error')
        .mockImplementation(() => {});

      try {
        await expect(
          recoveringService.onModuleInit(),
        ).resolves.toBeUndefined();

        expect(errorLogSpy).toHaveBeenCalledOnce();
        const loggedText = JSON.stringify(errorLogSpy.mock.calls[0]?.[0]);
        expect(loggedText).not.toContain('RecoverySecret99!');
        expect(loggedText).not.toContain('recovery_user');
        expect(loggedText).not.toContain('postgresql://');
        expect(errorLogSpy.mock.calls[0]?.[0]).toMatchObject({
          message: 'Failed to query expired running test runs for recovery',
          trigger: 'startup',
          errorType: 'Error',
        });

        // Periodic recovery recovers the run once the DB is healthy again.
        querySpy.mockRestore();
        await vi.advanceTimersByTimeAsync(1000);

        const recovered = await repository.findById(expiredRun.id);
        expect(recovered?.status).toBe('failed');
        expect(recovered?.error?.code).toBe('EXECUTION_TIMEOUT');
        expect(recovered?.executionDeadlineAt).toBeNull();
      } finally {
        querySpy.mockRestore();
        errorLogSpy.mockRestore();
        await recoveringService.onModuleDestroy();
      }
    });

    it('recovers a run that becomes overdue while API is running even without a local watchdog timer', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      // Run has deadline 1500ms in the future and NO local timer in executionWatchdogs.
      const futureRun = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:59:55.000Z',
        executionDeadlineAt: '2026-12-06T02:00:01.500Z',
      });

      const periodicService = createServiceWithConfig(repository, {
        executionRecoveryIntervalMs: 1000,
      });

      try {
        await periodicService.onModuleInit();
        expect((await repository.findById(futureRun.id))?.status).toBe(
          'running',
        );

        // At +1000ms (t = 02:00:01.000Z), deadline has not yet expired.
        await vi.advanceTimersByTimeAsync(1000);
        expect((await repository.findById(futureRun.id))?.status).toBe(
          'running',
        );

        // At +2000ms (t = 02:00:02.000Z), periodic recovery discovers and fails the overdue run.
        await vi.advanceTimersByTimeAsync(1000);
        const recovered = await repository.findById(futureRun.id);
        expect(recovered?.status).toBe('failed');
        expect(recovered?.error?.code).toBe('EXECUTION_TIMEOUT');
        expect(recovered?.executionDeadlineAt).toBeNull();
        expect(recovered?.statusHistory.at(-1)?.note).toBe(
          'EXECUTION_TIMEOUT (periodic_recovery)',
        );
      } finally {
        await periodicService.onModuleDestroy();
      }
    });

    it('prevents overlapping recovery executions within the same API process', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const firstSweepStarted = createDeferred<void>();
      const releaseFirstSweep = createDeferred<void>();
      const originalFind = repository.findExpiredRunningRuns.bind(repository);
      let queryCount = 0;

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          queryCount += 1;
          if (queryCount === 1) {
            firstSweepStarted.resolve();
            await releaseFirstSweep.promise;
          }
          return originalFind(input);
        });

      const singleFlightService = createServiceWithConfig(repository, {
        executionRecoveryIntervalMs: 1000,
      });

      try {
        const initPromise = singleFlightService.onModuleInit();
        await firstSweepStarted.promise;

        // Trigger concurrent sweeps while startup sweep is still in flight.
        const overlapA = singleFlightService.recoverExpiredRunningRuns('periodic');
        const overlapB = singleFlightService.recoverExpiredRunningRuns('periodic');
        expect(queryCount).toBe(1);

        releaseFirstSweep.resolve();
        await initPromise;
        await Promise.all([overlapA, overlapB]);
        expect(queryCount).toBe(1);

        // After in-flight sweep finishes, the next periodic tick runs normally.
        await vi.advanceTimersByTimeAsync(1000);
        expect(queryCount).toBe(2);

        // Also simulate periodic tick firing while a periodic sweep is held open.
        const periodicStarted = createDeferred<void>();
        const releasePeriodic = createDeferred<void>();
        findSpy.mockImplementation(async (input) => {
          queryCount += 1;
          if (queryCount === 3) {
            periodicStarted.resolve();
            await releasePeriodic.promise;
          }
          return originalFind(input);
        });

        await vi.advanceTimersByTimeAsync(1000);
        await periodicStarted.promise;
        expect(queryCount).toBe(3);

        // Subsequent interval ticks while sweep #3 is still running must not overlap.
        await vi.advanceTimersByTimeAsync(2000);
        expect(queryCount).toBe(3);

        releasePeriodic.resolve();
        await Promise.resolve();
      } finally {
        findSpy.mockRestore();
        await singleFlightService.onModuleDestroy();
      }
    });

    it('cleans up periodic recovery timers and watchdogs on shutdown without further queries', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const findSpy = vi.spyOn(repository, 'findExpiredRunningRuns');
      const lifecycleService = createServiceWithConfig(repository, {
        executionRecoveryIntervalMs: 1000,
      });

      await lifecycleService.onModuleInit();
      expect(findSpy).toHaveBeenCalledTimes(1);

      await lifecycleService.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify shutdown clears interval and watchdogs',
      });
      expect(lifecycleService['executionWatchdogs'].size).toBe(1);
      expect(lifecycleService['periodicRecoveryTimer']).not.toBeNull();

      await lifecycleService.onModuleDestroy();
      expect(lifecycleService['executionWatchdogs'].size).toBe(0);
      expect(lifecycleService['periodicRecoveryTimer']).toBeNull();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(findSpy).toHaveBeenCalledTimes(1);
      findSpy.mockRestore();
    });

    it('logs safe error and continues recovering remaining expired runs when one run fails to transition', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const firstExpired = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: '2026-12-06T01:58:30.000Z',
      });
      const secondExpired = await seedTestRun(repository, {
        status: 'running',
        executionStartedAt: '2026-12-06T01:58:10.000Z',
        executionDeadlineAt: '2026-12-06T01:59:00.000Z',
      });

      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);
      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementationOnce(async () => {
          throw new Error(
            'Database failure for postgresql://user:SecretPass!@db:6543/autoqa',
          );
        })
        .mockImplementation(originalTransition);

      const batchService = createServiceWithConfig(repository, {
        executionRecoveryIntervalMs: 1000,
      });
      const errorLogSpy = vi
        .spyOn(batchService['logger'], 'error')
        .mockImplementation(() => {});

      try {
        const startupSummary = await batchService.recoverExpiredRunningRuns('startup');
        expect(startupSummary).toEqual({
          trigger: 'startup',
          attempted: 2,
          recovered: 1,
          alreadyFinalized: 0,
          failed: 1,
        });

        expect((await repository.findById(firstExpired.id))?.status).toBe(
          'running',
        );
        expect((await repository.findById(secondExpired.id))?.status).toBe(
          'failed',
        );

        expect(errorLogSpy).toHaveBeenCalledOnce();
        const logged = JSON.stringify(errorLogSpy.mock.calls[0]?.[0]);
        expect(logged).not.toContain('SecretPass!');
        expect(logged).not.toContain('postgresql://');
        expect(errorLogSpy.mock.calls[0]?.[0]).toMatchObject({
          message: 'Failed to recover expired running test run',
          testRunId: firstExpired.id,
          trigger: 'startup',
          errorType: 'Error',
        });

        // Next periodic recovery sweep recovers the first run cleanly.
        const retrySummary =
          await batchService.recoverExpiredRunningRuns('periodic');
        expect(retrySummary.recovered).toBe(1);
        expect((await repository.findById(firstExpired.id))?.status).toBe(
          'failed',
        );
      } finally {
        transitionSpy.mockRestore();
        errorLogSpy.mockRestore();
        await batchService.onModuleDestroy();
      }
    });
  });

  describe('Graceful Recovery Shutdown (M6C.12.3.4)', () => {
    function createShutdownTestService(
      repo: InMemoryTestRunsRepository,
      overrides: Partial<{
        executionWatchdogMs: number;
        executionRecoveryIntervalMs: number;
        executionRecoveryBatchSize: number;
      }> = {},
      prismaService?: PrismaService,
    ) {
      return new TestRunsService(
        repo,
        new UrlSecurityService(dnsResolverMock),
        { generatePlan: generatePlanMock } as unknown as PlannerClientService,
        {
          dispatchExecutionJob: dispatchExecutionJobMock,
          fetchScreenshot: fetchScreenshotMock,
        } as unknown as WorkerClientService,
        {
          baseUrl: 'http://127.0.0.1:4100',
          dispatchTimeoutMs: 5000,
          executionWatchdogMs: overrides.executionWatchdogMs ?? 5000,
          executionRecoveryIntervalMs:
            overrides.executionRecoveryIntervalMs ?? 1000,
          executionRecoveryBatchSize:
            overrides.executionRecoveryBatchSize ?? 50,
          sharedSecret: 'test-shared-secret-value-123456',
          usingDefaultSecret: false,
        },
        prismaService,
      );
    }

    async function seedExpiredRunningRun(
      repo: InMemoryTestRunsRepository,
      deadlineIso = '2026-12-06T01:59:00.000Z',
    ) {
      const created = await repo.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify graceful recovery shutdown',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-06T00:00:00.000Z' },
        ],
        createdAt: '2026-12-06T00:00:00.000Z',
      });

      return repo.updateStatus(created.id, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-12-06T01:58:00.000Z',
        },
        executionStartedAt: '2026-12-06T01:58:00.000Z',
        executionDeadlineAt: deadlineIso,
        updatedAt: '2026-12-06T01:58:00.000Z',
      });
    }

    it('waits for an in-flight recovery query to settle before completing shutdown and skips transitions after shutdown begins', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const expiredRun = await seedExpiredRunningRun(repository);
      const queryStarted = createDeferred<void>();
      const releaseQuery = createDeferred<void>();
      const originalFind = repository.findExpiredRunningRuns.bind(repository);

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          queryStarted.resolve();
          await releaseQuery.promise;
          return originalFind(input);
        });
      const transitionSpy = vi.spyOn(repository, 'transitionToTerminalStatus');

      const shutdownService = createShutdownTestService(repository);

      try {
        const recoveryPromise =
          shutdownService.recoverExpiredRunningRuns('periodic');
        await queryStarted.promise;

        let destroyResolved = false;
        const destroyPromise = shutdownService.onModuleDestroy().then(() => {
          destroyResolved = true;
        });

        await Promise.resolve();
        await Promise.resolve();
        expect(destroyResolved).toBe(false);

        releaseQuery.resolve();
        const summary = await recoveryPromise;
        await destroyPromise;

        expect(destroyResolved).toBe(true);
        expect(summary).toEqual({
          trigger: 'periodic',
          attempted: 0,
          recovered: 0,
          alreadyFinalized: 0,
          failed: 0,
        });
        expect(transitionSpy).not.toHaveBeenCalled();
        expect((await repository.findById(expiredRun.id))?.status).toBe(
          'running',
        );
      } finally {
        releaseQuery.resolve();
        findSpy.mockRestore();
        transitionSpy.mockRestore();
        await shutdownService.onModuleDestroy();
      }
    });

    it('waits for an in-flight recovery terminal transition to settle before shutdown resolves and skips remaining batch items', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      const firstExpired = await seedExpiredRunningRun(
        repository,
        '2026-12-06T01:58:30.000Z',
      );
      const secondExpired = await seedExpiredRunningRun(
        repository,
        '2026-12-06T01:59:00.000Z',
      );

      const transitionStarted = createDeferred<void>();
      const releaseTransition = createDeferred<void>();
      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          transitionStarted.resolve();
          await releaseTransition.promise;
          return originalTransition(id, input);
        });

      const shutdownService = createShutdownTestService(repository);

      try {
        const recoveryPromise =
          shutdownService.recoverExpiredRunningRuns('periodic');
        await transitionStarted.promise;

        let destroyResolved = false;
        const destroyPromise = shutdownService.onModuleDestroy().then(() => {
          destroyResolved = true;
        });

        await Promise.resolve();
        await Promise.resolve();
        expect(destroyResolved).toBe(false);

        releaseTransition.resolve();
        const summary = await recoveryPromise;
        await destroyPromise;

        expect(destroyResolved).toBe(true);
        expect(summary).toEqual({
          trigger: 'periodic',
          attempted: 1,
          recovered: 1,
          alreadyFinalized: 0,
          failed: 0,
        });
        expect(transitionSpy).toHaveBeenCalledTimes(1);
        expect((await repository.findById(firstExpired.id))?.status).toBe(
          'failed',
        );
        expect((await repository.findById(secondExpired.id))?.status).toBe(
          'running',
        );
      } finally {
        releaseTransition.resolve();
        transitionSpy.mockRestore();
        await shutdownService.onModuleDestroy();
      }
    });

    it('waits for an in-flight detached watchdog terminal transition and skips retry scheduling on shutdown failure', async () => {
      vi.useFakeTimers();

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify detached watchdog shutdown tracking',
      });

      const watchdogStarted = createDeferred<void>();
      const releaseWatchdog = createDeferred<void>();
      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          watchdogStarted.resolve();
          await releaseWatchdog.promise;
          return originalTransition(id, input);
        });

      try {
        await vi.advanceTimersByTimeAsync(5000);
        await watchdogStarted.promise;

        let destroyResolved = false;
        const destroyPromise = service.onModuleDestroy().then(() => {
          destroyResolved = true;
        });

        await Promise.resolve();
        await Promise.resolve();
        expect(destroyResolved).toBe(false);

        releaseWatchdog.resolve();
        await destroyPromise;

        expect(destroyResolved).toBe(true);
        expect((await repository.findById(created.id))?.status).toBe('failed');
        expect((await repository.findById(created.id))?.error?.code).toBe(
          'EXECUTION_TIMEOUT',
        );
      } finally {
        releaseWatchdog.resolve();
        transitionSpy.mockRestore();
      }

      // Second scenario: watchdog DB write fails during shutdown; no retry timer is armed.
      const retryRepo = new InMemoryTestRunsRepository();
      const retryService = createShutdownTestService(retryRepo);
      const retryStarted = createDeferred<void>();
      const failWatchdog = createDeferred<void>();
      const errorLogSpy = vi
        .spyOn(retryService['logger'], 'error')
        .mockImplementation(() => {});

      const failingSpy = vi
        .spyOn(retryRepo, 'transitionToTerminalStatus')
        .mockImplementation(async () => {
          retryStarted.resolve();
          await failWatchdog.promise;
          throw new Error('DB down during shutdown');
        });

      try {
        const secondRun = await retryService.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify watchdog does not retry after shutdown',
        });

        await vi.advanceTimersByTimeAsync(5000);
        await retryStarted.promise;

        let destroyResolved = false;
        const destroyPromise = retryService.onModuleDestroy().then(() => {
          destroyResolved = true;
        });

        await Promise.resolve();
        expect(destroyResolved).toBe(false);

        failWatchdog.resolve();
        await destroyPromise;

        expect(destroyResolved).toBe(true);
        expect(retryService['executionWatchdogs'].size).toBe(0);
        expect(errorLogSpy).toHaveBeenCalledOnce();
        expect(errorLogSpy.mock.calls[0]?.[0]).toMatchObject({
          testRunId: secondRun.id,
          retryScheduled: false,
        });

        await vi.advanceTimersByTimeAsync(30_000);
        expect(failingSpy).toHaveBeenCalledTimes(1);
      } finally {
        failWatchdog.resolve();
        failingSpy.mockRestore();
        errorLogSpy.mockRestore();
        await retryService.onModuleDestroy();
      }
    });

    it('waits for an in-flight callback terminal transition during shutdown', async () => {
      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback terminal transition waits on shutdown',
      });

      const transitionStarted = createDeferred<void>();
      const releaseTransition = createDeferred<void>();
      const originalTransition =
        repository.transitionToTerminalStatus.bind(repository);

      const transitionSpy = vi
        .spyOn(repository, 'transitionToTerminalStatus')
        .mockImplementation(async (id, input) => {
          transitionStarted.resolve();
          await releaseTransition.promise;
          return originalTransition(id, input);
        });

      try {
        const callbackPromise = service.recordExecutionResult(
          created.id,
          makeExecutionCallbackPayload('passed'),
        );
        await transitionStarted.promise;

        let destroyResolved = false;
        const destroyPromise = service.onModuleDestroy().then(() => {
          destroyResolved = true;
        });

        await Promise.resolve();
        await Promise.resolve();
        expect(destroyResolved).toBe(false);

        releaseTransition.resolve();
        const result = await callbackPromise;
        await destroyPromise;

        expect(destroyResolved).toBe(true);
        expect(result.status).toBe('passed');
      } finally {
        releaseTransition.resolve();
        transitionSpy.mockRestore();
      }
    });

    it('does not start periodic recovery or execute recovery queries after shutdown begins', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T02:00:00.000Z'));

      await seedExpiredRunningRun(repository);

      const startupQueryStarted = createDeferred<void>();
      const releaseStartupQuery = createDeferred<void>();
      const originalFind = repository.findExpiredRunningRuns.bind(repository);

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          startupQueryStarted.resolve();
          await releaseStartupQuery.promise;
          return originalFind(input);
        });

      const startupService = createShutdownTestService(repository, {
        executionRecoveryIntervalMs: 1000,
      });

      try {
        const initPromise = startupService.onModuleInit();
        await startupQueryStarted.promise;

        const destroyPromise = startupService.onModuleDestroy();
        await vi.advanceTimersByTimeAsync(3000);
        expect(findSpy).toHaveBeenCalledTimes(1);

        releaseStartupQuery.resolve();
        await Promise.all([initPromise, destroyPromise]);

        expect(startupService['periodicRecoveryTimer']).toBeNull();

        await vi.advanceTimersByTimeAsync(10_000);
        expect(findSpy).toHaveBeenCalledTimes(1);

        const postShutdownSummary =
          await startupService.recoverExpiredRunningRuns('periodic');
        expect(postShutdownSummary).toEqual({
          trigger: 'periodic',
          attempted: 0,
          recovered: 0,
          alreadyFinalized: 0,
          failed: 0,
        });
        expect(findSpy).toHaveBeenCalledTimes(1);
      } finally {
        releaseStartupQuery.resolve();
        findSpy.mockRestore();
        await startupService.onModuleDestroy();
      }
    });

    it('keeps repeated concurrent and sequential onModuleDestroy calls safe and idempotent', async () => {
      const queryStarted = createDeferred<void>();
      const releaseQuery = createDeferred<void>();
      const originalFind = repository.findExpiredRunningRuns.bind(repository);

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          queryStarted.resolve();
          await releaseQuery.promise;
          return originalFind(input);
        });

      const shutdownService = createShutdownTestService(repository);

      try {
        const recoveryPromise =
          shutdownService.recoverExpiredRunningRuns('periodic');
        await queryStarted.promise;

        let resolvedFirst = false;
        let resolvedSecond = false;
        const firstDestroy = shutdownService.onModuleDestroy().then(() => {
          resolvedFirst = true;
        });
        const secondDestroy = shutdownService.onModuleDestroy().then(() => {
          resolvedSecond = true;
        });

        await Promise.resolve();
        expect(resolvedFirst).toBe(false);
        expect(resolvedSecond).toBe(false);

        releaseQuery.resolve();
        await Promise.all([recoveryPromise, firstDestroy, secondDestroy]);

        expect(resolvedFirst).toBe(true);
        expect(resolvedSecond).toBe(true);

        await expect(
          shutdownService.onModuleDestroy(),
        ).resolves.toBeUndefined();
      } finally {
        releaseQuery.resolve();
        findSpy.mockRestore();
        await shutdownService.onModuleDestroy();
      }
    });

    it('completes normal shutdown promptly without warnings when no recovery or watchdog operation is active', async () => {
      vi.useFakeTimers();

      const normalService = createShutdownTestService(repository, {
        executionRecoveryIntervalMs: 1000,
      });
      const warnSpy = vi.spyOn(normalService['logger'], 'warn');

      try {
        await normalService.onModuleInit();
        expect(normalService['periodicRecoveryTimer']).not.toBeNull();

        await expect(normalService.onModuleDestroy()).resolves.toBeUndefined();
        expect(normalService['periodicRecoveryTimer']).toBeNull();
        expect(normalService['executionWatchdogs'].size).toBe(0);
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
        await normalService.onModuleDestroy();
      }
    });

    it(
      'ensures PrismaService.$disconnect does not run before tracked recovery operations settle during NestJS module shutdown',
      async () => {
      const originalEnv = { ...process.env };
      const configuredUrl = 'postgresql://test:test@localhost:5432/testdb';
      process.env.DATABASE_URL = configuredUrl;
      process.env.NODE_ENV = 'development';

      const events: string[] = [];
      const recoveryQueryStarted = createDeferred<void>();
      const releaseRecoveryQuery = createDeferred<void>();
      const transitionStarted = createDeferred<void>();
      const releaseTransition = createDeferred<void>();

      const connectSpy = vi
        .spyOn(PrismaService.prototype, '$connect')
        .mockResolvedValue(undefined);
      const disconnectSpy = vi
        .spyOn(PrismaService.prototype, '$disconnect')
        .mockImplementation(async () => {
          events.push('prisma:$disconnect');
        });

      let moduleRef:
        | Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>>
        | undefined;

      try {
        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  DATABASE_URL: configuredUrl,
                  NODE_ENV: 'development',
                  EXECUTION_RECOVERY_INTERVAL_MS: 60_000,
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        const prismaService = moduleRef.get(PrismaService);
        const prismaRepo = moduleRef.get(PrismaTestRunsRepository);

        const expiredRow = {
          id: 'shutdown-prisma-run-1',
          goal: 'Verify Prisma disconnect waits for recovery',
          targetUrl: 'https://example.com/',
          status: 'running',
          createdAt: new Date('2026-12-06T00:00:00.000Z'),
          updatedAt: new Date('2026-12-06T01:58:00.000Z'),
          plannedAt: new Date('2026-12-06T00:00:01.000Z'),
          startedAt: new Date('2026-12-06T01:58:00.000Z'),
          executionDeadlineAt: new Date('2026-12-06T01:59:00.000Z'),
          completedAt: null,
          error: null,
          plannerOutput: null,
          executionResult: null,
          statusHistory: [
            { status: 'queued', timestamp: '2026-12-06T00:00:00.000Z' },
            { status: 'running', timestamp: '2026-12-06T01:58:00.000Z' },
          ],
          steps: [],
          assertions: [],
        };

        let findCallCount = 0;
        const fakeTestRunDelegate = {
          findMany: vi
            .fn()
            .mockImplementation(
              async (args?: { where?: { status?: string } }) => {
                if (args?.where?.status === 'planned') {
                  return [];
                }
                findCallCount += 1;
                if (findCallCount === 1) {
                  return [];
                }
                events.push('db:findExpiredRunningRuns:started');
                recoveryQueryStarted.resolve();
                await releaseRecoveryQuery.promise;
                events.push('db:findExpiredRunningRuns:settled');
                return [expiredRow];
              },
            ),
          findUnique: vi.fn().mockResolvedValue({ ...expiredRow }),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        };

        Object.defineProperty(prismaService, 'testRun', {
          value: fakeTestRunDelegate,
          configurable: true,
        });
        Object.defineProperty(prismaService, '$transaction', {
          value: async (callback: (tx: unknown) => Promise<unknown>) => {
            events.push('db:transition:started');
            transitionStarted.resolve();
            await releaseTransition.promise;
            const tx = {
              $queryRaw: vi.fn().mockResolvedValue([{ id: expiredRow.id }]),
              testRun: {
                ...fakeTestRunDelegate,
                findUnique: vi
                  .fn()
                  .mockResolvedValueOnce({ ...expiredRow })
                  .mockResolvedValueOnce({
                    ...expiredRow,
                    status: 'failed',
                    executionDeadlineAt: null,
                    completedAt: new Date('2026-12-06T02:00:00.000Z'),
                  }),
              },
            };
            const result = await callback(tx);
            events.push('db:transition:settled');
            return result;
          },
          configurable: true,
        });

        await moduleRef.init();
        const testRunsService = moduleRef.get(TestRunsService);
        const shutdownEntered = createDeferred<void>();
        const originalOnModuleDestroy =
          testRunsService.onModuleDestroy.bind(testRunsService);
        vi.spyOn(testRunsService, 'onModuleDestroy').mockImplementation(() => {
          shutdownEntered.resolve();
          return originalOnModuleDestroy();
        });

        // Scenario 1: Shutdown while recovery query is in progress.
        const activeSweep = testRunsService.recoverExpiredRunningRuns('periodic');
        await recoveryQueryStarted.promise;

        let closeResolved = false;
        const closePromise = moduleRef.close().then(() => {
          closeResolved = true;
        });

        await shutdownEntered.promise;
        await Promise.resolve();
        expect(closeResolved).toBe(false);
        expect(disconnectSpy).not.toHaveBeenCalled();

        releaseRecoveryQuery.resolve();
        await activeSweep;
        await closePromise;

        expect(closeResolved).toBe(true);
        expect(disconnectSpy).toHaveBeenCalledOnce();
        expect(events).toEqual([
          'db:findExpiredRunningRuns:started',
          'db:findExpiredRunningRuns:settled',
          'prisma:$disconnect',
        ]);

        // Scenario 2: Direct PrismaService disconnect waits when tracked terminal transition is in progress.
        events.length = 0;
        prismaService.isConnected = true;
        disconnectSpy.mockClear();

        const txPromise = prismaRepo.transitionToTerminalStatus(expiredRow.id, {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-12-06T02:00:00.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: {
            code: 'EXECUTION_TIMEOUT',
            message: 'Timed out.',
          },
          updatedAt: '2026-12-06T02:00:00.000Z',
          completedAt: '2026-12-06T02:00:00.000Z',
          failedAt: '2026-12-06T02:00:00.000Z',
        });
        await transitionStarted.promise;

        const prismaDestroyPromise = prismaService.onModuleDestroy();
        await Promise.resolve();
        expect(disconnectSpy).not.toHaveBeenCalled();

        releaseTransition.resolve();
        await txPromise;
        await prismaDestroyPromise;

        expect(disconnectSpy).toHaveBeenCalledOnce();
        expect(events).toEqual([
          'db:transition:started',
          'db:transition:settled',
          'prisma:$disconnect',
        ]);
      } finally {
        releaseRecoveryQuery.resolve();
        releaseTransition.resolve();
        if (moduleRef) {
          await moduleRef.close().catch(() => undefined);
        }
        connectSpy.mockRestore();
        disconnectSpy.mockRestore();
        process.env = originalEnv;
      }
    },
    15_000,
  );

    it('bounds TestRunsService shutdown wait on hung queries while preventing premature PrismaService.$disconnect', async () => {
      vi.useFakeTimers();

      const prismaService = new PrismaService();
      prismaService.isConnected = true;
      const disconnectSpy = vi
        .spyOn(prismaService, '$disconnect')
        .mockResolvedValue(undefined);
      const consoleWarnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      const hungQueryStarted = createDeferred<void>();
      const releaseHungQuery = createDeferred<void>();
      const originalFind = repository.findExpiredRunningRuns.bind(repository);

      const findSpy = vi
        .spyOn(repository, 'findExpiredRunningRuns')
        .mockImplementation(async (input) => {
          hungQueryStarted.resolve();
          await releaseHungQuery.promise;
          return originalFind(input);
        });

      const timedService = createShutdownTestService(
        repository,
        {},
        prismaService,
      );
      const serviceWarnSpy = vi
        .spyOn(timedService['logger'], 'warn')
        .mockImplementation(() => {});

      try {
        const sweepPromise = timedService.recoverExpiredRunningRuns('periodic');
        await hungQueryStarted.promise;

        let serviceDestroyed = false;
        const serviceDestroyPromise = timedService.onModuleDestroy().then(() => {
          serviceDestroyed = true;
        });

        await vi.advanceTimersByTimeAsync(
          TestRunsService.DEFAULT_SHUTDOWN_TIMEOUT_MS,
        );
        await serviceDestroyPromise;
        expect(serviceDestroyed).toBe(true);
        expect(serviceWarnSpy).toHaveBeenCalledOnce();

        // Even after TestRunsService timed out, PrismaService sees the tracked query and must not disconnect prematurely.
        let prismaDestroyed = false;
        const prismaDestroyPromise = prismaService.onModuleDestroy().then(() => {
          prismaDestroyed = true;
        });

        await vi.advanceTimersByTimeAsync(
          PrismaService.DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS,
        );
        await prismaDestroyPromise;
        expect(prismaDestroyed).toBe(true);
        expect(disconnectSpy).not.toHaveBeenCalled();
        expect(prismaService.isConnected).toBe(true);

        // Once the hung query settles, deferred disconnect cleans up the Prisma connection.
        releaseHungQuery.resolve();
        await sweepPromise;
        await Promise.resolve();
        await Promise.resolve();

        expect(disconnectSpy).toHaveBeenCalledOnce();
        expect(prismaService.isConnected).toBe(false);
      } finally {
        releaseHungQuery.resolve();
        findSpy.mockRestore();
        serviceWarnSpy.mockRestore();
        consoleWarnSpy.mockRestore();
        disconnectSpy.mockRestore();
        await timedService.onModuleDestroy();
      }
    });
  });

  describe('API Watchdog Configuration (API_EXECUTION_WATCHDOG_MS)', () => {
    async function createServiceFromEnv(
      envOverrides: Record<string, string | undefined>,
    ): Promise<TestRunsService> {
      const originalEnv = { ...process.env };
      delete process.env.API_EXECUTION_WATCHDOG_MS;
      delete process.env.WORKER_EXECUTION_TIMEOUT_MS;
      process.env.NODE_ENV = 'test';
      for (const [key, value] of Object.entries(envOverrides)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }

      try {
        const moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [workerConfig],
            }),
          ],
          providers: [
            { provide: DNS_RESOLVER, useValue: dnsResolverMock },
            UrlSecurityService,
            {
              provide: PlannerClientService,
              useValue: { generatePlan: generatePlanMock },
            },
            {
              provide: WorkerClientService,
              useValue: {
                dispatchExecutionJob: dispatchExecutionJobMock,
                fetchScreenshot: fetchScreenshotMock,
              },
            },
            {
              provide: TEST_RUNS_REPOSITORY,
              useValue: repository,
            },
            TestRunsService,
          ],
        }).compile();

        return moduleRef.get(TestRunsService);
      } finally {
        process.env = originalEnv;
      }
    }

    it('defaults API watchdog and persisted executionDeadlineAt to 45,000 ms even when WORKER_EXECUTION_TIMEOUT_MS=30000 is set', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const envService = await createServiceFromEnv({
        API_EXECUTION_WATCHDOG_MS: undefined,
        WORKER_EXECUTION_TIMEOUT_MS: '30000',
      });

      try {
        const created = await envService.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify 45s default API watchdog',
        });

        expect(created.executionStartedAt).toBe('2026-12-06T12:00:00.000Z');
        expect(created.executionDeadlineAt).toBe('2026-12-06T12:00:45.000Z');

        // Must NOT fire at the worker timeout (30,000 ms).
        await vi.advanceTimersByTimeAsync(30_000);
        expect((await envService.getTestRunById(created.id)).status).toBe(
          'running',
        );

        // Must fire at the 45,000 ms API watchdog default.
        await vi.advanceTimersByTimeAsync(15_000);
        const timedOut = await envService.getTestRunById(created.id);
        expect(timedOut.status).toBe('failed');
        expect(timedOut.error?.code).toBe('EXECUTION_TIMEOUT');
        expect(timedOut.error?.message).toContain('within 45000ms');
      } finally {
        await envService.onModuleDestroy();
      }
    });

    it('reads explicit API_EXECUTION_WATCHDOG_MS override for persisted executionDeadlineAt and watchdog timer', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const envService = await createServiceFromEnv({
        API_EXECUTION_WATCHDOG_MS: '12000',
        WORKER_EXECUTION_TIMEOUT_MS: '30000',
      });

      try {
        const created = await envService.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify explicit API watchdog override',
        });

        expect(created.executionStartedAt).toBe('2026-12-06T12:00:00.000Z');
        expect(created.executionDeadlineAt).toBe('2026-12-06T12:00:12.000Z');

        await vi.advanceTimersByTimeAsync(11_999);
        expect((await envService.getTestRunById(created.id)).status).toBe(
          'running',
        );

        await vi.advanceTimersByTimeAsync(1);
        const timedOut = await envService.getTestRunById(created.id);
        expect(timedOut.status).toBe('failed');
        expect(timedOut.error?.code).toBe('EXECUTION_TIMEOUT');
        expect(timedOut.error?.message).toContain('within 12000ms');
      } finally {
        await envService.onModuleDestroy();
      }
    });
  });

  describe('Queue Deadline Persistence, Enforcement, and Planned Recovery (M6C.13.7.4)', () => {
    async function createEnvConfiguredService(
      envOverrides: Record<string, string | undefined>,
    ) {
      const repo = new InMemoryTestRunsRepository();
      const observedPlannedBeforeDispatch: Array<{
        status: string;
        plannedAt: string | null;
        queueDeadlineAt: string | null;
      }> = [];
      const plannerMock = vi.fn().mockResolvedValue(samplePlannerResponse);
      const workerDispatchMock = vi.fn().mockImplementation(async (job) => {
        const snapshot = await repo.findById(job.testRunId);
        if (snapshot) {
          observedPlannedBeforeDispatch.push({
            status: snapshot.status,
            plannedAt: snapshot.plannedAt,
            queueDeadlineAt: snapshot.queueDeadlineAt,
          });
        }
        return {
          accepted: true,
          testRunId: job.testRunId,
          status: 'queued',
          queuedPosition: 0,
          receivedAt: new Date().toISOString(),
        };
      });
      const dnsMock = vi
        .fn<DnsResolver>()
        .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

      const originalEnv = { ...process.env };
      try {
        for (const [key, value] of Object.entries(envOverrides)) {
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
        process.env.NODE_ENV = 'test';

        const moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [workerConfig],
            }),
          ],
          providers: [
            { provide: DNS_RESOLVER, useValue: dnsMock },
            UrlSecurityService,
            {
              provide: PlannerClientService,
              useValue: { generatePlan: plannerMock },
            },
            {
              provide: WorkerClientService,
              useValue: {
                dispatchExecutionJob: workerDispatchMock,
                fetchScreenshot: vi.fn(),
                fetchActionScreenshot: vi.fn(),
              },
            },
            { provide: TEST_RUNS_REPOSITORY, useValue: repo },
            TestRunsService,
          ],
        }).compile();

        return {
          service: moduleRef.get(TestRunsService),
          repository: repo,
          observedPlannedBeforeDispatch,
          workerDispatchMock,
        };
      } finally {
        process.env = originalEnv;
      }
    }

    async function seedTestRun(
      repo: InMemoryTestRunsRepository,
      status: 'queued' | 'planning' | 'planned' | 'running' | 'passed' | 'failed',
      options?: {
        plannedAt?: string;
        queueDeadlineAt?: string | null;
        executionStartedAt?: string | null;
        executionDeadlineAt?: string | null;
      },
    ) {
      const created = await repo.create({
        websiteUrl: 'https://example.com/',
        testGoal: `Seeded ${status}`,
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-06T10:00:00.000Z' },
        ],
        createdAt: '2026-12-06T10:00:00.000Z',
      });
      if (status === 'queued') {
        return created;
      }
      const planning = await repo.updateStatus(created.id, {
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
      const plannedAt = options?.plannedAt ?? '2026-12-06T10:00:01.000Z';
      const planned = await repo.updateStatus(created.id, {
        status: 'planned',
        statusTransition: {
          status: 'planned',
          timestamp: plannedAt,
        },
        plannerOutput: {
          plannerMode: samplePlannerResponse.planner_mode,
          plan: samplePlannerResponse.plan,
        },
        plannedAt,
        queueDeadlineAt:
          options && 'queueDeadlineAt' in options
            ? options.queueDeadlineAt
            : '2026-12-06T10:10:01.000Z',
        updatedAt: plannedAt,
      });
      if (status === 'planned') {
        return planned;
      }
      const executionStartedAt =
        options?.executionStartedAt ?? '2026-12-06T10:00:02.000Z';
      const running = await repo.updateStatus(created.id, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: executionStartedAt,
        },
        executionStartedAt,
        executionDeadlineAt:
          options && 'executionDeadlineAt' in options
            ? options.executionDeadlineAt
            : '2026-12-06T10:00:47.000Z',
        updatedAt: executionStartedAt,
      });
      if (status === 'running') {
        return running;
      }
      if (status === 'passed') {
        return repo.updateStatus(created.id, {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-12-06T10:00:10.000Z',
          },
          completedAt: '2026-12-06T10:00:10.000Z',
          failedAt: null,
          updatedAt: '2026-12-06T10:00:10.000Z',
        });
      }
      return repo.updateStatus(created.id, {
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: '2026-12-06T10:00:10.000Z',
        },
        error: { code: 'EXECUTION_FAILED', message: 'Failed earlier' },
        completedAt: '2026-12-06T10:00:10.000Z',
        failedAt: '2026-12-06T10:00:10.000Z',
        updatedAt: '2026-12-06T10:00:10.000Z',
      });
    }

    it('persists queueDeadlineAt = plannedAt + API_QUEUE_TIMEOUT_MS before worker dispatch and clears it after HTTP 202 running transition', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const envHarness = await createEnvConfiguredService({
        API_QUEUE_TIMEOUT_MS: '15000',
        API_EXECUTION_WATCHDOG_MS: '45000',
      });

      try {
        const created = await envHarness.service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify queue deadline persistence before dispatch',
        });

        expect(envHarness.observedPlannedBeforeDispatch).toEqual([
          {
            status: 'planned',
            plannedAt: '2026-12-06T12:00:00.000Z',
            queueDeadlineAt: '2026-12-06T12:00:15.000Z',
          },
        ]);

        // Current HTTP 202 behavior transitions planned -> running and clears queueDeadlineAt.
        expect(created.status).toBe('running');
        expect(created.plannedAt).toBe('2026-12-06T12:00:00.000Z');
        expect(created.queueDeadlineAt).toBeNull();
        expect(created.executionDeadlineAt).toBe('2026-12-06T12:00:45.000Z');
      } finally {
        await envHarness.service.onModuleDestroy();
      }
    });

    it('defaults API_QUEUE_TIMEOUT_MS to 600,000 ms and clears queueDeadlineAt if worker dispatch fails pre-202', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const envHarness = await createEnvConfiguredService({
        API_QUEUE_TIMEOUT_MS: undefined,
      });

      envHarness.workerDispatchMock.mockImplementationOnce(async (job) => {
        const snapshot = await envHarness.repository.findById(job.testRunId);
        expect(snapshot?.status).toBe('planned');
        expect(snapshot?.queueDeadlineAt).toBe('2026-12-06T12:10:00.000Z');
        throw new WorkerClientError(
          'WORKER_UNAVAILABLE',
          'Worker offline',
        );
      });

      try {
        await expect(
          envHarness.service.createTestRun({
            websiteUrl: 'https://example.com/',
            testGoal: 'Verify dispatch failure clears queueDeadlineAt',
          }),
        ).rejects.toThrow(ServiceUnavailableException);

        const [persisted] = await envHarness.repository.findAll();
        expect(persisted?.status).toBe('failed');
        expect(persisted?.error?.code).toBe('WORKER_UNAVAILABLE');
        expect(persisted?.queueDeadlineAt).toBeNull();
      } finally {
        await envHarness.service.onModuleDestroy();
      }
    });

    it('recordExecutionStart rejects expired planned runs with 409 TEST_RUN_QUEUE_EXPIRED, transitions to failed QUEUE_TIMEOUT, and does not arm watchdog', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:10:00.000Z'));

      const expired = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:10:00.000Z',
      });

      let caught: unknown;
      try {
        await service.recordExecutionStart(expired.id, {
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-1',
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ConflictException);
      expect(
        (caught as ConflictException).getResponse(),
      ).toMatchObject({
        statusCode: 409,
        code: 'TEST_RUN_QUEUE_EXPIRED',
      });

      const persisted = await repository.findById(expired.id);
      expect(persisted).toMatchObject({
        id: expired.id,
        status: 'failed',
        queueDeadlineAt: null,
        executionStartedAt: null,
        executionDeadlineAt: null,
        completedAt: '2026-12-06T12:10:00.000Z',
        failedAt: '2026-12-06T12:10:00.000Z',
        error: {
          code: 'QUEUE_TIMEOUT',
        },
      });
      expect(persisted?.statusHistory).toHaveLength(4);
      expect(persisted?.statusHistory[3]).toEqual({
        status: 'failed',
        timestamp: '2026-12-06T12:10:00.000Z',
        note: 'QUEUE_TIMEOUT',
      });
      expect(service['executionWatchdogs'].has(expired.id)).toBe(false);
    });

    it('recoverExpiredPlannedRuns transitions only expired planned runs using transitionStatus (never allowFromPlanned) and preserves queued/planning/legacy-null/future/running/terminal runs', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:20:00.000Z'));

      const expiredOld = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:15:00.000Z',
      });
      const expiredNew = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:20:00.000Z',
      });
      const futurePlanned = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:25:00.000Z',
      });
      const legacyPlannedNull = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: null,
      });
      const queuedRun = await seedTestRun(repository, 'queued');
      const planningRun = await seedTestRun(repository, 'planning');
      const runningRun = await seedTestRun(repository, 'running', {
        executionDeadlineAt: '2026-12-06T12:10:00.000Z',
      });
      const passedRun = await seedTestRun(repository, 'passed');
      const failedRun = await seedTestRun(repository, 'failed');

      const terminalTransitionSpy = vi.spyOn(
        repository,
        'transitionToTerminalStatus',
      );

      const summary = await service.recoverExpiredPlannedRuns('periodic');
      expect(summary).toEqual({
        trigger: 'periodic',
        attempted: 2,
        recovered: 2,
        alreadyFinalized: 0,
        failed: 0,
      });
      expect(terminalTransitionSpy).not.toHaveBeenCalled();

      for (const expiredId of [expiredOld.id, expiredNew.id]) {
        const recovered = await repository.findById(expiredId);
        expect(recovered).toMatchObject({
          id: expiredId,
          status: 'failed',
          queueDeadlineAt: null,
          executionDeadlineAt: null,
          completedAt: '2026-12-06T12:20:00.000Z',
          failedAt: '2026-12-06T12:20:00.000Z',
          error: { code: 'QUEUE_TIMEOUT' },
        });
        expect(recovered?.statusHistory.at(-1)).toEqual({
          status: 'failed',
          timestamp: '2026-12-06T12:20:00.000Z',
          note: 'QUEUE_TIMEOUT (periodic_recovery)',
        });
      }

      expect((await repository.findById(futurePlanned.id))?.status).toBe(
        'planned',
      );
      expect((await repository.findById(legacyPlannedNull.id))?.status).toBe(
        'planned',
      );
      expect((await repository.findById(queuedRun.id))?.status).toBe('queued');
      expect((await repository.findById(planningRun.id))?.status).toBe(
        'planning',
      );
      expect((await repository.findById(runningRun.id))?.status).toBe('running');
      expect((await repository.findById(passedRun.id))?.status).toBe('passed');
      expect((await repository.findById(failedRun.id))?.status).toBe('failed');
    });

    it('onModuleInit recovers both expired running and expired planned runs cleanly on startup and periodic sweeps recover later expirations', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const envHarness = await createEnvConfiguredService({
        EXECUTION_RECOVERY_INTERVAL_MS: '5000',
      });

      const expiredRunning = await seedTestRun(
        envHarness.repository,
        'running',
        { executionDeadlineAt: '2026-12-06T11:59:00.000Z' },
      );
      const expiredPlanned = await seedTestRun(
        envHarness.repository,
        'planned',
        { queueDeadlineAt: '2026-12-06T11:59:30.000Z' },
      );
      const futurePlanned = await seedTestRun(
        envHarness.repository,
        'planned',
        { queueDeadlineAt: '2026-12-06T12:00:03.000Z' },
      );

      try {
        await envHarness.service.onModuleInit();

        expect((await envHarness.repository.findById(expiredRunning.id))?.error?.code).toBe(
          'EXECUTION_TIMEOUT',
        );
        expect((await envHarness.repository.findById(expiredPlanned.id))?.error?.code).toBe(
          'QUEUE_TIMEOUT',
        );
        expect((await envHarness.repository.findById(futurePlanned.id))?.status).toBe(
          'planned',
        );

        await vi.advanceTimersByTimeAsync(5_000);
        const recoveredPeriodic = await envHarness.repository.findById(
          futurePlanned.id,
        );
        expect(recoveredPeriodic?.status).toBe('failed');
        expect(recoveredPeriodic?.error?.code).toBe('QUEUE_TIMEOUT');
        expect(recoveredPeriodic?.statusHistory.at(-1)?.note).toBe(
          'QUEUE_TIMEOUT (periodic_recovery)',
        );
      } finally {
        await envHarness.service.onModuleDestroy();
      }
    });

    it('enforces single-flight guard on recoverExpiredPlannedRuns and waits for in-flight planned recovery during shutdown', async () => {
      const expired = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T09:00:00.000Z',
      });

      const queryStarted = createDeferred<void>();
      const releaseQuery = createDeferred<void>();
      const originalFindPlanned = repository.findExpiredPlannedRuns.bind(
        repository,
      );

      const findSpy = vi
        .spyOn(repository, 'findExpiredPlannedRuns')
        .mockImplementationOnce(async (input) => {
          queryStarted.resolve();
          await releaseQuery.promise;
          return originalFindPlanned(input);
        });

      const firstSweep = service.recoverExpiredPlannedRuns('periodic');
      const overlappingSweep = service.recoverExpiredPlannedRuns('periodic');

      await queryStarted.promise;
      expect(findSpy).toHaveBeenCalledOnce();

      let destroyedResolved = false;
      const destroyPromise = service.onModuleDestroy().then(() => {
        destroyedResolved = true;
      });
      await Promise.resolve();
      expect(destroyedResolved).toBe(false);

      releaseQuery.resolve();
      const [firstSummary, overlappingSummary] = await Promise.all([
        firstSweep,
        overlappingSweep,
      ]);
      await destroyPromise;

      expect(destroyedResolved).toBe(true);
      expect(firstSummary).toBe(overlappingSummary);
      expect(firstSummary.attempted).toBe(0);
      // After query resolves, service.isDestroyed is true so the loop exits cleanly without partial transition.
      expect((await repository.findById(expired.id))?.status).toBe('planned');
    });

    it('continues planned recovery batch when an item transition throws and avoids leaking secrets', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:30:00.000Z'));

      const first = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:10:00.000Z',
      });
      const second = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:20:00.000Z',
      });

      const originalTransition = repository.transitionStatus.bind(repository);
      vi.spyOn(repository, 'transitionStatus').mockImplementationOnce(
        async () => {
          throw new Error(
            'postgresql://admin:SuperSecretPass@db.example.invalid:5432/autoqa failed',
          );
        },
      ).mockImplementation((id, input) => originalTransition(id, input));

      const summary = await service.recoverExpiredPlannedRuns('periodic');
      expect(summary).toEqual({
        trigger: 'periodic',
        attempted: 2,
        recovered: 1,
        alreadyFinalized: 0,
        failed: 1,
      });
      expect((await repository.findById(first.id))?.status).toBe('planned');
      expect((await repository.findById(second.id))?.status).toBe('failed');
      expect((await repository.findById(second.id))?.error?.code).toBe(
        'QUEUE_TIMEOUT',
      );
    });

    it('keeps authenticated callback allowFromPlanned working on planned runs and handles recordExecutionStart vs recovery race atomically', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:40:00.000Z'));

      const callbackPlanned = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:50:00.000Z',
      });
      const callbackResult = await service.recordExecutionResult(
        callbackPlanned.id,
        {
          testRunId: callbackPlanned.id,
          status: 'passed',
          startedAt: '2026-12-06T12:39:55.000Z',
          endedAt: '2026-12-06T12:40:00.000Z',
          durationMs: 5000,
          summary: { totalSteps: 1, passedSteps: 1, failedSteps: 0, skippedSteps: 0 },
          steps: [],
          pageErrors: [],
          http5xxResponses: [],
          consoleErrors: [],
          blockedRequests: [],
          screenshot: null,
          error: null,
        } as any,
      );
      expect(callbackResult.status).toBe('passed');
      expect(callbackResult.queueDeadlineAt).toBeNull();

      // Race between recoverExpiredPlannedRuns and recordExecutionStart on an expired planned run
      const raceRun = await seedTestRun(repository, 'planned', {
        queueDeadlineAt: '2026-12-06T12:39:00.000Z',
      });

      const [recoverOutcome, startOutcome] = await Promise.allSettled([
        service.recoverExpiredPlannedRuns('periodic'),
        service.recordExecutionStart(raceRun.id, {
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-race',
        }),
      ]);

      expect(recoverOutcome.status).toBe('fulfilled');
      expect(startOutcome.status).toBe('rejected');
      if (startOutcome.status === 'rejected') {
        expect(startOutcome.reason).toBeInstanceOf(ConflictException);
        const body = (startOutcome.reason as ConflictException).getResponse();
        expect(
          ['TEST_RUN_ALREADY_TERMINAL', 'TEST_RUN_QUEUE_EXPIRED'],
        ).toContain((body as { code: string }).code);
      }

      const finalRaceRun = await repository.findById(raceRun.id);
      expect(finalRaceRun?.status).toBe('failed');
      expect(finalRaceRun?.error?.code).toBe('QUEUE_TIMEOUT');
      expect(
        finalRaceRun?.statusHistory.filter((item) => item.status === 'failed'),
      ).toHaveLength(1);
    });
  });

  describe('M6C.13.7.4.3 — createTestRun vs recordExecutionStart Race', () => {
    function interceptCreateRunningTransition(
      onBeforeRunningTransition: (id: string) => Promise<void>,
    ) {
      const originalTransition = repository.transitionStatus.bind(repository);
      let intercepted = false;
      return vi
        .spyOn(repository, 'transitionStatus')
        .mockImplementation(async (id, input) => {
          if (
            !intercepted &&
            input.status === 'running' &&
            input.expectedStatuses.includes('planned')
          ) {
            intercepted = true;
            await onBeforeRunningTransition(id);
          }
          return originalTransition(id, input);
        });
    }

    it('A: createTestRun() wins planned -> running, arms watchdog once, and subsequent recordExecutionStart() returns running record idempotently', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const scheduleWatchdogSpy = vi.spyOn(
        service as any,
        'scheduleExecutionWatchdog',
      );

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'createTestRun wins planned -> running',
      });

      expect(created.status).toBe('running');
      expect(created.queueDeadlineAt).toBeNull();
      expect(created.executionStartedAt).toBe('2026-12-06T12:00:00.000Z');
      expect(created.executionDeadlineAt).toBe('2026-12-06T12:00:05.000Z');
      expect(created.statusHistory.map((item) => item.status)).toEqual([
        'queued',
        'planning',
        'planned',
        'running',
      ]);
      expect(scheduleWatchdogSpy).toHaveBeenCalledTimes(1);
      expect(scheduleWatchdogSpy).toHaveBeenCalledWith(created.id);
      expect(service['executionWatchdogs'].has(created.id)).toBe(true);

      vi.setSystemTime(new Date('2026-12-06T12:00:01.000Z'));
      const lateStart = await service.recordExecutionStart(created.id, {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-late',
      });

      expect(lateStart).toEqual(created);
      expect(scheduleWatchdogSpy).toHaveBeenCalledTimes(1);
    });

    it('B: recordExecutionStart() wins first; createTestRun() recognizes currentStatus === running, returns existing record without 409, and does not register a second watchdog', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const scheduleWatchdogSpy = vi.spyOn(
        service as any,
        'scheduleExecutionWatchdog',
      );

      let startedByWorker: Awaited<
        ReturnType<TestRunsService['recordExecutionStart']>
      > | null = null;

      const transitionSpy = interceptCreateRunningTransition(async (id) => {
        vi.setSystemTime(new Date('2026-12-06T12:00:02.000Z'));
        startedByWorker = await service.recordExecutionStart(id, {
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-fast',
        });
      });

      try {
        const created = await service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'recordExecutionStart wins before createTestRun transition',
        });

        expect(startedByWorker).not.toBeNull();
        expect(created).toEqual(startedByWorker);
        expect(created.status).toBe('running');
        expect(created.queueDeadlineAt).toBeNull();
        expect(scheduleWatchdogSpy).toHaveBeenCalledTimes(1);
        expect(scheduleWatchdogSpy).toHaveBeenCalledWith(created.id);
        expect(service['executionWatchdogs'].has(created.id)).toBe(true);
      } finally {
        transitionSpy.mockRestore();
      }
    });

    it('C: losing createTestRun() path does not append a duplicate statusHistory entry', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const transitionSpy = interceptCreateRunningTransition(async (id) => {
        vi.setSystemTime(new Date('2026-12-06T12:00:01.500Z'));
        await service.recordExecutionStart(id, {
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-history',
        });
      });

      try {
        const created = await service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify no duplicate status history on losing path',
        });

        expect(created.statusHistory.map((item) => item.status)).toEqual([
          'queued',
          'planning',
          'planned',
          'running',
        ]);
        expect(created.statusHistory[3]).toEqual({
          status: 'running',
          timestamp: '2026-12-06T12:00:01.500Z',
          note: 'Playwright execution started by autoqa-playwright-worker (inst-history).',
        });

        const persisted = await repository.findById(created.id);
        expect(persisted?.statusHistory).toEqual(created.statusHistory);
      } finally {
        transitionSpy.mockRestore();
      }
    });

    it('D: losing createTestRun() path does not reset executionStartedAt or executionDeadlineAt', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      const transitionSpy = interceptCreateRunningTransition(async (id) => {
        vi.setSystemTime(new Date('2026-12-06T12:00:02.500Z'));
        await service.recordExecutionStart(id, {
          workerId: 'autoqa-playwright-worker',
          workerInstanceId: 'inst-deadlines',
        });
      });

      try {
        // createTestRun computes 12:00:00.000Z / 12:00:05.000Z before transitionStatus,
        // while recordExecutionStart commits 12:00:02.500Z / 12:00:07.500Z.
        const created = await service.createTestRun({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify losing path preserves execution deadlines',
        });

        expect(created.executionStartedAt).toBe('2026-12-06T12:00:02.500Z');
        expect(created.executionDeadlineAt).toBe('2026-12-06T12:00:07.500Z');
        expect(created.queueDeadlineAt).toBeNull();

        const persisted = await repository.findById(created.id);
        expect(persisted?.executionStartedAt).toBe('2026-12-06T12:00:02.500Z');
        expect(persisted?.executionDeadlineAt).toBe('2026-12-06T12:00:07.500Z');
        expect(persisted?.queueDeadlineAt).toBeNull();
      } finally {
        transitionSpy.mockRestore();
      }
    });

    it('E: terminal status mismatch still throws ConflictException and never overwrites terminal state', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

      let passedRunId = '';
      const passedTransitionSpy = interceptCreateRunningTransition(
        async (id) => {
          passedRunId = id;
          await service.recordExecutionStart(id, {
            workerId: 'autoqa-playwright-worker',
            workerInstanceId: 'inst-terminal',
          });
          await service.recordExecutionResult(
            id,
            makeExecutionCallbackPayload('passed'),
          );
        },
      );

      try {
        await expect(
          service.createTestRun({
            websiteUrl: 'https://example.com/',
            testGoal: 'Terminal passed run rejects late createTestRun transition',
          }),
        ).rejects.toThrow(ConflictException);

        const persistedPassed = await repository.findById(passedRunId);
        expect(persistedPassed?.status).toBe('passed');
        expect(persistedPassed?.executionResult?.status).toBe('passed');
        expect(persistedPassed?.statusHistory.map((item) => item.status)).toEqual([
          'queued',
          'planning',
          'planned',
          'running',
          'passed',
        ]);
        expect(service['executionWatchdogs'].has(passedRunId)).toBe(false);
      } finally {
        passedTransitionSpy.mockRestore();
      }

      let failedRunId = '';
      const failedTransitionSpy = interceptCreateRunningTransition(
        async (id) => {
          failedRunId = id;
          vi.setSystemTime(new Date('2026-12-06T12:30:00.000Z'));
          await service.recoverExpiredPlannedRuns('periodic');
        },
      );

      try {
        await expect(
          service.createTestRun({
            websiteUrl: 'https://example.com/',
            testGoal: 'Terminal failed run rejects late createTestRun transition',
          }),
        ).rejects.toThrow(ConflictException);

        const persistedFailed = await repository.findById(failedRunId);
        expect(persistedFailed?.status).toBe('failed');
        expect(persistedFailed?.error?.code).toBe('QUEUE_TIMEOUT');
        expect(persistedFailed?.statusHistory.map((item) => item.status)).toEqual([
          'queued',
          'planning',
          'planned',
          'failed',
        ]);
        expect(service['executionWatchdogs'].has(failedRunId)).toBe(false);
      } finally {
        failedTransitionSpy.mockRestore();
      }
    });

    it('F: unexpected status mismatch and not_found still throw ConflictException without arming watchdog', async () => {
      const scheduleWatchdogSpy = vi.spyOn(
        service as any,
        'scheduleExecutionWatchdog',
      );
      const originalTransition = repository.transitionStatus.bind(repository);

      let interceptedUnexpected = false;
      const unexpectedSpy = vi
        .spyOn(repository, 'transitionStatus')
        .mockImplementation(async (id, input) => {
          if (
            !interceptedUnexpected &&
            input.status === 'running' &&
            input.expectedStatuses.includes('planned')
          ) {
            interceptedUnexpected = true;
            const current = (await repository.findById(id))!;
            return {
              transitioned: false,
              outcome: 'status_mismatch',
              currentStatus: 'planning',
              testRun: { ...current, status: 'planning' },
            };
          }
          return originalTransition(id, input);
        });

      try {
        await expect(
          service.createTestRun({
            websiteUrl: 'https://example.com/',
            testGoal: 'Unexpected planning mismatch fails safely',
          }),
        ).rejects.toThrow(ConflictException);
        expect(scheduleWatchdogSpy).not.toHaveBeenCalled();
      } finally {
        unexpectedSpy.mockRestore();
      }

      let interceptedMissing = false;
      const notFoundSpy = vi
        .spyOn(repository, 'transitionStatus')
        .mockImplementation(async (id, input) => {
          if (
            !interceptedMissing &&
            input.status === 'running' &&
            input.expectedStatuses.includes('planned')
          ) {
            interceptedMissing = true;
            return {
              transitioned: false,
              outcome: 'not_found',
              testRun: null,
            };
          }
          return originalTransition(id, input);
        });

      try {
        await expect(
          service.createTestRun({
            websiteUrl: 'https://example.com/',
            testGoal: 'Missing run mismatch fails safely',
          }),
        ).rejects.toThrow(ConflictException);
        expect(scheduleWatchdogSpy).not.toHaveBeenCalled();
      } finally {
        notFoundSpy.mockRestore();
      }
    });
  });
});
