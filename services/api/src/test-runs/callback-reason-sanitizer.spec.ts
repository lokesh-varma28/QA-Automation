import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workerConfig } from '../config/worker.config.js';
import { PrismaService } from '../database/prisma.service.js';
import { PrismaTestRunsRepository } from '../database/prisma-test-runs.repository.js';
import {
  GENERIC_BLOCKED_REQUEST_REASON,
  GENERIC_DOM_INVENTORY_SKIP_REASON,
  GENERIC_INTERACTIVE_SKIP_REASON,
  GENERIC_SKIP_REASON_CODE,
  GENERIC_SKIP_REASON_MESSAGE,
  sanitizeExecutionResultReasons,
} from './callback-reason-sanitizer.js';
import { toTestRunResponseDto } from './dto/test-run-response.dto.js';
import { workerExecutionResultCallbackSchema } from './dto/worker-execution-result.dto.js';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import { InternalTestRunsController } from './internal-test-runs.controller.js';
import { PlannerClientService } from './planner-client.service.js';
import { TestRunsController } from './test-runs.controller.js';
import { TEST_RUNS_REPOSITORY } from './test-runs.repository.js';
import { TestRunsService } from './test-runs.service.js';
import type { ExecutionResult } from './test-runs.types.js';
import { DNS_RESOLVER, UrlSecurityService } from './url-security.service.js';
import { WorkerClientService } from './worker-client.service.js';
import {
  WORKER_SHARED_SECRET_HEADER,
  WorkerSecretGuard,
} from './worker-secret.guard.js';

const FAKE_WORKER_SECRET = 'test-worker-shared-secret-sanitize-123';
const FAKE_DB_USER = 'fake_api_db_user';
const FAKE_DB_PASS = 'FakeApiDbPassword_456!';
const FAKE_DB_HOST = 'fake-db-pooler.example.invalid';
const FAKE_DB_URL = `postgresql://${FAKE_DB_USER}:${FAKE_DB_PASS}@${FAKE_DB_HOST}:6543/fake_autoqa_db?sslmode=require&pgbouncer=true`;
const FAKE_CRED_URL =
  'https://fake_service:FakeTokenPass_789!@internal.example.invalid/api?token=FakeSecretToken123';
const FAKE_AUTH_HEADER = 'Authorization: Bearer FakeJwtHeader.FakePayload.FakeSig';
const FAKE_ENV_VALUE = 'NVIDIA_API_KEY=nvapi-fake-test-value-000';
const FAKE_UPSTREAM_BODY =
  'HTTP 502 Bad Gateway {"error":"internal","password":"FakeUpstreamPassword!"}';
const FAKE_POSIX_PATH = '/var/app/autoqa/services/automation-worker/src/runner.ts';
const FAKE_WIN_PATH = 'C:\\Users\\fake-user\\AutoQA\\.env';
const FAKE_STACK_TRACE = `Error: connect ECONNREFUSED ${FAKE_DB_URL}\n    at Socket.connect (${FAKE_POSIX_PATH}:128:11)\n    at run (${FAKE_WIN_PATH}:14:3)`;

function buildValidCallbackBase(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status: 'passed',
    startedAt: '2026-12-05T10:00:00.000Z',
    endedAt: '2026-12-05T10:00:03.000Z',
    durationMs: 3000,
    finalUrl: 'https://example.com/',
    httpStatus: 200,
    pageTitle: 'Example Domain',
    summary: {
      totalSteps: 2,
      passedSteps: 2,
      failedSteps: 0,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: 0,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [
      {
        stepNumber: 1,
        action: 'navigate',
        description: 'Navigate to target application entry URL',
        target: 'https://example.com/',
        expectedResult: 'HTTP < 400',
        status: 'passed',
        startedAt: '2026-12-05T10:00:00.000Z',
        endedAt: '2026-12-05T10:00:01.000Z',
        durationMs: 1000,
        message: 'Navigated successfully (HTTP 200).',
        httpStatus: 200,
        finalUrl: 'https://example.com/',
      },
    ],
    pageErrors: [],
    http5xxResponses: [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: null,
    error: null,
    ...overrides,
  };
}

function buildEmptyCountsByType() {
  return {
    button: 0,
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
  };
}

function buildEmptyLinkCheckSummary() {
  return {
    totalCandidates: 0,
    checkedCount: 0,
    workingCount: 0,
    brokenCount: 0,
    skippedCount: 0,
  };
}

function buildEmptyInteractiveSummary() {
  return {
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
  };
}

async function createTestHarness() {
  const repository = new InMemoryTestRunsRepository();
  const generatePlanMock = vi.fn().mockResolvedValue({
    success: true,
    planner_mode: 'deterministic',
    plan: {
      plan_id: 'plan-sanitize-1',
      target_url: 'https://example.com/',
      goal: 'Verify page safely',
      strategy: 'deterministic-baseline',
      estimated_steps: 2,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate',
          target: 'https://example.com/',
          expected_result: 'HTTP < 400',
        },
        {
          step_number: 2,
          action: 'assert_page_ready',
          description: 'Verify ready',
          target: 'main, body',
          expected_result: 'Visible content',
        },
      ],
      assertions: ['HTTP < 400'],
    },
  });

  const dispatchExecutionJobMock = vi.fn().mockResolvedValue({
    accepted: true,
    testRunId: 'run-id',
    status: 'queued',
    queuedPosition: 0,
    receivedAt: '2026-12-05T10:00:00.000Z',
  });

  const moduleRef = await Test.createTestingModule({
    controllers: [TestRunsController, InternalTestRunsController],
    providers: [
      {
        provide: DNS_RESOLVER,
        useValue: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
      },
      UrlSecurityService,
      {
        provide: PlannerClientService,
        useValue: { generatePlan: generatePlanMock },
      },
      {
        provide: WorkerClientService,
        useValue: {
          dispatchExecutionJob: dispatchExecutionJobMock,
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
          executionWatchdogMs: 45_000,
          sharedSecret: FAKE_WORKER_SECRET,
        },
      },
      WorkerSecretGuard,
      TestRunsService,
    ],
  }).compile();

  const service = moduleRef.get(TestRunsService);
  const app: INestApplication<App> = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  await app.init();

  return { app, service, repository };
}

describe('NestJS Worker Callback Reason Sanitization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves normal supported skip reasons, status, counts, and check names in DTO schema validation', () => {
    const coverageCheck = {
      status: 'complete' as const,
      planned: 2,
      executed: 2,
      passed: 2,
      failed: 0,
      skipped: 0,
      reasonCodes: [],
    };

    const coverage = {
      overallStatus: 'partial' as const,
      checks: {
        page_loading: coverageCheck,
        runtime: coverageCheck,
        accessibility: {
          ...coverageCheck,
          status: 'partial' as const,
          reasonCodes: ['DOM_DISCOVERY_PARTIAL'],
        },
        broken_links: coverageCheck,
        performance: {
          status: 'not_measured' as const,
          planned: 0,
          executed: 0,
          passed: 0,
          failed: 0,
          skipped: 0,
          reasonCodes: ['PERFORMANCE_NOT_IMPLEMENTED'],
        },
        responsiveness: coverageCheck,
        interactive_testing: coverageCheck,
        checkout_flow: coverageCheck,
      },
    };

    const payload = buildValidCallbackBase({
      domInventory: {
        status: 'skipped',
        skipReason:
          'DOM discovery was skipped because browser execution timed out.',
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 0,
        storedElementCount: 0,
        truncated: false,
        countsByType: buildEmptyCountsByType(),
        linkCheckSummary: buildEmptyLinkCheckSummary(),
        elements: [],
      },
      skippedChecks: [
        {
          checkType: 'internal-link',
          target: 'https://external.example.org/docs',
          reasonCode: 'EXTERNAL_ORIGIN',
          reason:
            'Excluded external-origin target from same-origin verification.',
        },
        {
          checkType: 'interactive-form',
          target: '#checkout-form',
          reasonCode: 'PAYMENT_OR_ORDER_FORM_SKIPPED',
          reason:
            'Skipped form classified as payment, billing, checkout, or order submission.',
        },
      ],
      interactiveTesting: {
        status: 'skipped',
        skipReason:
          'Interactive testing was skipped because remaining execution timeout budget was insufficient.',
        durationMs: 0,
        summary: buildEmptyInteractiveSummary(),
        actions: [],
      },
      coverage,
    });

    const parsed = workerExecutionResultCallbackSchema.parse(payload);
    expect(parsed.status).toBe('passed');
    expect(parsed.summary.passedSteps).toBe(2);
    expect(parsed.domInventory?.skipReason).toBe(
      'DOM discovery was skipped because browser execution timed out.',
    );
    expect(parsed.skippedChecks).toEqual([
      {
        checkType: 'internal-link',
        target: 'https://external.example.org/docs',
        reasonCode: 'EXTERNAL_ORIGIN',
        reason:
          'Excluded external-origin target from same-origin verification.',
      },
      {
        checkType: 'interactive-form',
        target: '#checkout-form',
        reasonCode: 'PAYMENT_OR_ORDER_FORM_SKIPPED',
        reason:
          'Skipped form classified as payment, billing, checkout, or order submission.',
      },
    ]);
    expect(parsed.interactiveTesting?.skipReason).toBe(
      'Interactive testing was skipped because remaining execution timeout budget was insufficient.',
    );
    expect(parsed.coverage?.overallStatus).toBe('partial');
    expect(parsed.coverage?.checks.accessibility.status).toBe('partial');
    expect(parsed.coverage?.checks.performance.status).toBe('not_measured');
    expect(parsed.coverage?.checks.performance.reasonCodes).toEqual([
      'PERFORMANCE_NOT_IMPLEMENTED',
    ]);
  });

  it('sanitizes arbitrary exceptions, fake DB URLs, credentials, stack traces, paths, and unknown reason codes before persistence and does not log raw rejected values', async () => {
    const { app, service, repository } = await createTestHarness();
    try {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      const loggerErrorSpy = vi.fn();
      const loggerWarnSpy = vi.fn();
      const loggerLogSpy = vi.fn();
      service['logger'].error = loggerErrorSpy;
      service['logger'].warn = loggerWarnSpy;
      service['logger'].log = loggerLogSpy;

      const created = await service.createTestRun({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify callback sanitization before persistence',
      });

      const coverageCheck = {
        status: 'complete' as const,
        planned: 1,
        executed: 1,
        passed: 1,
        failed: 0,
        skipped: 0,
        reasonCodes: [],
      };

      const unsafeCoverage = {
        overallStatus: 'partial' as const,
        checks: {
          page_loading: coverageCheck,
          runtime: coverageCheck,
          accessibility: {
            ...coverageCheck,
            status: 'partial' as const,
            reasonCodes: [`UNEXPECTED_CODE_${FAKE_DB_USER}`],
          },
          broken_links: coverageCheck,
          performance: {
            status: 'not_measured' as const,
            planned: 0,
            executed: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            reasonCodes: [
              `UNEXPECTED_CODE_${FAKE_DB_USER}`,
              'PERFORMANCE_NOT_IMPLEMENTED',
            ],
          },
          responsiveness: coverageCheck,
          interactive_testing: coverageCheck,
          checkout_flow: coverageCheck,
        },
      };

      const unsafeCallback = buildValidCallbackBase({
        summary: {
          totalSteps: 2,
          passedSteps: 2,
          failedSteps: 0,
          skippedSteps: 0,
          pageErrorCount: 0,
          http5xxCount: 0,
          consoleErrorCount: 0,
          blockedRequestCount: 1,
        },
        blockedRequests: [
          {
            url: 'https://example.com/blocked',
            resourceType: 'fetch',
            reason: `${FAKE_AUTH_HEADER} | ${FAKE_DB_URL} | ${FAKE_POSIX_PATH}`,
            timestamp: '2026-12-05T10:00:01.500Z',
          },
        ],
        domInventory: {
          status: 'skipped',
          skipReason: `DOM discovery skipped due to inspection error: ${FAKE_STACK_TRACE}`,
          pageUrl: 'https://example.com/',
          totalElementsDiscovered: 0,
          storedElementCount: 0,
          truncated: false,
          countsByType: buildEmptyCountsByType(),
          linkCheckSummary: buildEmptyLinkCheckSummary(),
          elements: [],
        },
        skippedChecks: [
          {
            checkType: 'dom-discovery',
            target: 'https://example.com/',
            reasonCode: 'DISCOVERY_ERROR',
            reason: `Upstream failure ${FAKE_UPSTREAM_BODY} with ${FAKE_ENV_VALUE}`,
          },
          {
            checkType: 'internal-link',
            target: 'https://example.com/hidden',
            reasonCode: `UNEXPECTED_CODE_${FAKE_DB_USER}`,
            reason: `Arbitrary exception via ${FAKE_CRED_URL} at ${FAKE_WIN_PATH}`,
          },
          {
            checkType: 'interactive-control',
            target: '#btn-safe',
            reasonCode: 'UNKNOWN_CONTROL_SKIPPED',
            reason: 'Unknown control skipped',
          },
        ],
        interactiveTesting: {
          status: 'skipped',
          skipReason: `TypeError: failed at ${FAKE_WIN_PATH} (${FAKE_CRED_URL})`,
          durationMs: 25,
          summary: {
            ...buildEmptyInteractiveSummary(),
            totalPlannedActions: 1,
            executedActions: 1,
            failedActions: 1,
            formsDiscovered: 1,
            formTestsExecuted: 1,
            formTestsFailed: 1,
          },
          actions: [
            {
              actionId: 'act-form-1',
              actionType: 'test_form_required_fields',
              category: 'form',
              target: '#signup',
              selector: '#signup',
              targetDescription: '<form#signup>',
              riskLevel: 'REVERSIBLE',
              reason: `Planned with ${FAKE_ENV_VALUE}`,
              expectedOutcome: 'Blocks invalid submission',
              timeoutMs: 3000,
              status: 'failed',
              startedAt: '2026-12-05T10:00:01.000Z',
              endedAt: '2026-12-05T10:00:01.200Z',
              durationMs: 200,
              message: `Error: ${FAKE_DB_URL}`,
              failureReason: FAKE_STACK_TRACE,
              skipReasonCode: 'ARBITRARY_SECRET_CODE',
              evidence: { requiredFieldCount: 1 },
              screenshotFileName: null,
            },
          ],
        },
        coverage: unsafeCoverage,
      });

      const callbackRes = await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${created.id}/execution-result`)
        .set(WORKER_SHARED_SECRET_HEADER, FAKE_WORKER_SECRET)
        .send(unsafeCallback)
        .expect(200);

      // 1. Verify sanitization occurred BEFORE repository persistence
      const persisted = await repository.findById(created.id);
      expect(persisted).not.toBeNull();
      expect(persisted?.status).toBe('passed');
      expect(persisted?.executionResult?.summary.blockedRequestCount).toBe(1);
      expect(persisted?.executionResult?.domInventory?.skipReason).toBe(
        'DOM discovery was skipped due to an internal inspection error.',
      );
      expect(persisted?.executionResult?.interactiveTesting?.skipReason).toBe(
        GENERIC_INTERACTIVE_SKIP_REASON,
      );
      expect(persisted?.executionResult?.blockedRequests[0]?.reason).toBe(
        GENERIC_BLOCKED_REQUEST_REASON,
      );
      expect(persisted?.executionResult?.skippedChecks).toEqual([
        {
          checkType: 'dom-discovery',
          target: 'https://example.com/',
          reasonCode: 'DISCOVERY_ERROR',
          reason:
            'DOM discovery was skipped due to an internal inspection error.',
        },
        {
          checkType: 'internal-link',
          target: 'https://example.com/hidden',
          reasonCode: GENERIC_SKIP_REASON_CODE,
          reason: GENERIC_SKIP_REASON_MESSAGE,
        },
        {
          checkType: 'interactive-control',
          target: '#btn-safe',
          reasonCode: 'UNKNOWN_CONTROL_SKIPPED',
          reason:
            'Skipped standalone control because its runtime behavior is unknown and cannot be assumed safe.',
        },
      ]);
      expect(
        persisted?.executionResult?.interactiveTesting?.actions[0]?.skipReasonCode,
      ).toBe(GENERIC_SKIP_REASON_CODE);
      expect(
        persisted?.executionResult?.interactiveTesting?.actions[0]?.failureReason,
      ).toBe('Interactive action failed due to an internal error.');

      expect(
        persisted?.executionResult?.coverage?.checks.accessibility.reasonCodes,
      ).toEqual(['UNKNOWN_COVERAGE_REASON']);

      expect(
        persisted?.executionResult?.coverage?.checks.performance.reasonCodes,
      ).toEqual([
        'UNKNOWN_COVERAGE_REASON',
        'PERFORMANCE_NOT_IMPLEMENTED',
      ]);

      // 2. Verify GET /:id and GET / list responses do not expose unsafe reasons
      const getByIdRes = await request(app.getHttpServer())
        .get(`/api/v1/test-runs/${created.id}`)
        .expect(200);
      const listRes = await request(app.getHttpServer())
        .get('/api/v1/test-runs')
        .expect(200);

      for (const serialized of [
        JSON.stringify(persisted),
        JSON.stringify(callbackRes.body),
        JSON.stringify(getByIdRes.body),
        JSON.stringify(listRes.body),
      ]) {
        for (const leaked of [
          FAKE_DB_USER,
          FAKE_DB_PASS,
          FAKE_DB_HOST,
          FAKE_DB_URL,
          FAKE_CRED_URL,
          FAKE_AUTH_HEADER,
          FAKE_ENV_VALUE,
          FAKE_UPSTREAM_BODY,
          FAKE_POSIX_PATH,
          FAKE_WIN_PATH,
          'FakeJwtHeader',
          'FakeSecretToken123',
          'FakeUpstreamPassword!',
          'UNEXPECTED_CODE_',
          'ARBITRARY_SECRET_CODE',
        ]) {
          expect(serialized).not.toContain(leaked);
        }
      }

      // 3. Verify raw rejected reason values were never logged
      const allLogs = JSON.stringify([
        consoleErrorSpy.mock.calls,
        consoleWarnSpy.mock.calls,
        loggerErrorSpy.mock.calls,
        loggerWarnSpy.mock.calls,
        loggerLogSpy.mock.calls,
      ]);
      for (const leaked of [
        FAKE_DB_PASS,
        FAKE_CRED_URL,
        FAKE_POSIX_PATH,
        FAKE_WIN_PATH,
        FAKE_UPSTREAM_BODY,
        FAKE_ENV_VALUE,
      ]) {
        expect(allLogs).not.toContain(leaked);
      }
    } finally {
      await app.close();
    }
  });

  it('sanitizes direct TestRunsService.recordExecutionResult calls before PrismaTestRunsRepository persistence', async () => {
    const dbState: {
      id: string;
      goal: string;
      targetUrl: string;
      status: string;
      createdAt: Date;
      updatedAt: Date;
      plannedAt: Date | null;
      startedAt: Date | null;
      completedAt: Date | null;
      error: string | null;
      plannerOutput: unknown;
      executionResult: unknown;
      statusHistory: unknown[];
      steps: unknown[];
      assertions: unknown[];
    } = {
      id: 'run-prisma-1',
      goal: 'Verify direct service sanitization',
      targetUrl: 'https://example.com/',
      status: 'queued',
      createdAt: new Date('2026-12-05T10:00:00.000Z'),
      updatedAt: new Date('2026-12-05T10:00:00.000Z'),
      plannedAt: null,
      startedAt: null,
      completedAt: null,
      error: null,
      plannerOutput: null,
      executionResult: null,
      statusHistory: [{ status: 'queued', timestamp: '2026-12-05T10:00:00.000Z' }],
      steps: [],
      assertions: [],
    };

    const prismaUpdateMock = vi.fn().mockImplementation(async ({ data }) => {
      dbState.status = data.status;
      dbState.statusHistory = data.statusHistory;
      dbState.updatedAt = new Date('2026-12-05T10:00:02.000Z');
      if (data.plannedAt !== undefined) {
        dbState.plannedAt = data.plannedAt;
      }
      if (data.startedAt !== undefined) {
        dbState.startedAt = data.startedAt;
      }
      if (data.completedAt !== undefined) {
        dbState.completedAt = data.completedAt;
      }
      if (data.plannerOutput !== undefined) {
        dbState.plannerOutput = data.plannerOutput;
      }
      if (data.executionResult !== undefined) {
        dbState.executionResult = data.executionResult;
      }
      if (data.error !== undefined) {
        dbState.error = data.error;
      }
      return { ...dbState };
    });

    const prismaUpdateManyMock = vi
      .fn()
      .mockImplementation(async ({ where, data }) => {
        // Handle terminal transitions: WHERE id = X AND status = 'running'
        if (where.status === 'running' && dbState.id === where.id) {
          if (dbState.status !== 'running') {
            return { count: 0 };
          }
          await prismaUpdateMock({ data });
          return { count: 1 };
        }

        // Handle non-terminal transitions: WHERE id = X AND status IN [...]
        if (where.status?.in && Array.isArray(where.status.in) && where.id === dbState.id) {
          if (!where.status.in.includes(dbState.status)) {
            return { count: 0 };
          }
          await prismaUpdateMock({ data });
          return { count: 1 };
        }

        // Fallback
        if (where.id !== dbState.id) {
          return { count: 0 };
        }
        await prismaUpdateMock({ data });
        return { count: 1 };
      });

    const prismaServiceMock = {
      testRun: {
        create: vi.fn().mockImplementation(async ({ data }) => {
          dbState.goal = data.goal;
          dbState.targetUrl = data.targetUrl;
          dbState.status = data.status;
          dbState.statusHistory = data.statusHistory;
          return { ...dbState };
        }),
        findUnique: vi.fn().mockImplementation(async () => ({ ...dbState })),
        update: prismaUpdateMock,
        updateMany: prismaUpdateManyMock,
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: dbState.id }]),
      $transaction: vi.fn().mockImplementation(async (callback) => {
        const txClient = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: dbState.id }]),
          testRun: prismaServiceMock.testRun,
        };
        return callback(txClient);
      }),
    } as unknown as PrismaService;

    const prismaRepository = new PrismaTestRunsRepository(prismaServiceMock);
    const dnsMock = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const urlSecurity = new UrlSecurityService(dnsMock);
    const service = new TestRunsService(
      prismaRepository,
      urlSecurity,
      {
        generatePlan: vi.fn().mockResolvedValue({
          success: true,
          planner_mode: 'deterministic',
          plan: {
            plan_id: 'plan-1',
            target_url: 'https://example.com/',
            goal: 'Verify direct service sanitization',
            strategy: 'deterministic',
            estimated_steps: 1,
            steps: [
              {
                step_number: 1,
                action: 'navigate',
                description: 'Navigate',
                target: 'https://example.com/',
                expected_result: 'HTTP 200',
              },
            ],
            assertions: ['HTTP < 400'],
          },
        }),
      } as unknown as PlannerClientService,
      {
        dispatchExecutionJob: vi.fn().mockResolvedValue({
          accepted: true,
          testRunId: 'run-prisma-1',
          status: 'queued',
          queuedPosition: 0,
          receivedAt: '2026-12-05T10:00:01.000Z',
        }),
      } as unknown as WorkerClientService,
    );

    const created = await service.createTestRun({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify direct service sanitization',
    });

    const directPayload = buildValidCallbackBase({
      domInventory: {
        status: 'skipped',
        skipReason: `Unchecked exception: ${FAKE_DB_URL}`,
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 0,
        storedElementCount: 0,
        truncated: false,
        countsByType: buildEmptyCountsByType(),
        linkCheckSummary: buildEmptyLinkCheckSummary(),
        elements: [],
      },
      skippedChecks: [
        {
          checkType: 'dom-discovery',
          target: 'https://example.com/',
          reasonCode: 'RAW_UNKNOWN_REASON',
          reason: FAKE_STACK_TRACE,
        },
      ],
    }) as unknown as ExecutionResult;

    await service.recordExecutionResult(created.id, directPayload);

    const lastUpdateCall = prismaUpdateMock.mock.calls.at(-1)?.[0];
    const persistedJson = lastUpdateCall?.data?.executionResult as ExecutionResult;
    expect(persistedJson.domInventory?.skipReason).toBe(
      GENERIC_DOM_INVENTORY_SKIP_REASON,
    );
    expect(persistedJson.skippedChecks?.[0]).toEqual({
      checkType: 'dom-discovery',
      target: 'https://example.com/',
      reasonCode: GENERIC_SKIP_REASON_CODE,
      reason: GENERIC_SKIP_REASON_MESSAGE,
    });
    expect(JSON.stringify(persistedJson)).not.toContain(FAKE_DB_PASS);
    expect(JSON.stringify(persistedJson)).not.toContain(FAKE_POSIX_PATH);
  });

  it('defensively sanitizes legacy stored executionResult during GET DTO mapping', () => {
    const legacyRecord = {
      id: 'legacy-run-1',
      websiteUrl: 'https://example.com/',
      testGoal: 'Legacy check',
      status: 'passed' as const,
      statusHistory: [
        { status: 'passed' as const, timestamp: '2026-12-05T10:00:00.000Z' },
      ],
      plannerOutput: null,
      executionResult: sanitizeExecutionResultReasons(
        buildValidCallbackBase() as unknown as ExecutionResult,
      ),
      error: null,
      createdAt: '2026-12-05T10:00:00.000Z',
      updatedAt: '2026-12-05T10:00:01.000Z',
      plannedAt: null,
      queueDeadlineAt: null,
      executionStartedAt: null,
      executionDeadlineAt: null,
      completedAt: '2026-12-05T10:00:01.000Z',
      failedAt: null,
    };
    legacyRecord.executionResult = {
      ...(buildValidCallbackBase() as unknown as ExecutionResult),
      domInventory: {
        status: 'skipped',
        skipReason: `Legacy leak: ${FAKE_DB_URL}`,
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 0,
        storedElementCount: 0,
        truncated: false,
        countsByType: buildEmptyCountsByType(),
        linkCheckSummary: buildEmptyLinkCheckSummary(),
        elements: [],
      },
      skippedChecks: [
        {
          checkType: 'dom-discovery',
          target: 'https://example.com/',
          reasonCode: 'LEGACY_RAW_CODE',
          reason: FAKE_STACK_TRACE,
        },
      ],
    };

    const dto = toTestRunResponseDto(legacyRecord);
    expect(dto.executionResult?.domInventory?.skipReason).toBe(
      GENERIC_DOM_INVENTORY_SKIP_REASON,
    );
    expect(dto.executionResult?.skippedChecks?.[0]).toEqual({
      checkType: 'dom-discovery',
      target: 'https://example.com/',
      reasonCode: GENERIC_SKIP_REASON_CODE,
      reason: GENERIC_SKIP_REASON_MESSAGE,
    });
  });

  it('accepts valid and missing blockedRequests categories in DTO validation, rejects invalid categories, and preserves backward compatibility', async () => {
    const validPayload = buildValidCallbackBase({
      blockedRequests: [
        {
          url: 'http://169.254.169.254/latest',
          resourceType: 'fetch',
          reason:
            'Target URL must not target loopback, private network, link-local, or reserved IP addresses.',
          category: 'security_policy',
          timestamp: '2026-12-05T10:00:01.000Z',
        },
        {
          url: 'https://example.com/popup',
          resourceType: 'popup',
          reason: 'PAGE_LIMIT_EXCEEDED',
          category: 'safety_guard',
          timestamp: '2026-12-05T10:00:01.100Z',
        },
        {
          url: 'https://payments.example.com/chunk.js',
          resourceType: 'script',
          reason: 'Request limit of 100 exceeded.',
          category: 'execution_budget',
          timestamp: '2026-12-05T10:00:01.200Z',
        },
        {
          url: 'https://legacy.example.com/old',
          resourceType: 'image',
          reason: 'Redirect destination failed security policy.',
          timestamp: '2026-12-05T10:00:01.300Z',
        },
      ],
    });

    const parsedValid = workerExecutionResultCallbackSchema.parse(validPayload);
    expect(parsedValid.blockedRequests.map((item) => item.category)).toEqual([
      'security_policy',
      'safety_guard',
      'execution_budget',
      undefined,
    ]);
    expect('category' in (parsedValid.blockedRequests[3] ?? {})).toBe(false);

    for (const badCategory of ['invalid_category', '', null, 123]) {
      const invalidPayload = buildValidCallbackBase({
        blockedRequests: [
          {
            url: 'https://example.com/asset.js',
            resourceType: 'script',
            reason: 'Request limit of 100 exceeded.',
            category: badCategory,
            timestamp: '2026-12-05T10:00:01.000Z',
          },
        ],
      });
      expect(() =>
        workerExecutionResultCallbackSchema.parse(invalidPayload),
      ).toThrow();
    }

    const { app, repository } = await createTestHarness();
    try {
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify blockedRequests category persistence',
        status: 'running',
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-05T10:00:00.000Z' },
          { status: 'running', timestamp: '2026-12-05T10:00:00.500Z' },
        ],
        createdAt: '2026-12-05T10:00:00.000Z',
      });

      // Reject invalid category at the HTTP NestJS validation pipe boundary
      await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${created.id}/execution-result`)
        .set(WORKER_SHARED_SECRET_HEADER, FAKE_WORKER_SECRET)
        .send(
          buildValidCallbackBase({
            blockedRequests: [
              {
                url: 'https://example.com/asset.js',
                resourceType: 'script',
                reason: 'Request limit of 100 exceeded.',
                category: 'bogus_category',
                timestamp: '2026-12-05T10:00:01.000Z',
              },
            ],
          }),
        )
        .expect(400);

      // Accept valid categories and missing legacy category through HTTP callback -> persistence -> GET DTO
      const callbackRes = await request(app.getHttpServer())
        .post(`/api/v1/internal/test-runs/${created.id}/execution-result`)
        .set(WORKER_SHARED_SECRET_HEADER, FAKE_WORKER_SECRET)
        .send(validPayload)
        .expect(200);

      expect(
        callbackRes.body.executionResult.blockedRequests.map(
          (item: { category?: string }) => item.category,
        ),
      ).toEqual(['security_policy', 'safety_guard', 'execution_budget', undefined]);

      const getRes = await request(app.getHttpServer())
        .get(`/api/v1/test-runs/${created.id}`)
        .expect(200);

      expect(
        getRes.body.executionResult.blockedRequests.map(
          (item: { category?: string }) => item.category,
        ),
      ).toEqual(['security_policy', 'safety_guard', 'execution_budget', undefined]);
    } finally {
      await app.close();
    }
  });
});
