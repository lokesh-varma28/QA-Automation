import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service.js';
import { PrismaTestRunsRepository } from './prisma-test-runs.repository.js';
import type {
  CreateTestRunPersistenceInput,
  TerminalTransitionPersistenceInput,
  UpdateTestRunPersistenceInput,
} from '../test-runs/test-runs.repository.js';
import type {
  ExecutionResult,
  TestRunStatusTransition,
} from '../test-runs/test-runs.types.js';

/**
 * Converts domain status transitions to Prisma.JsonArray because TestRunStatusTransition
 * is an interface without a string index signature required by Prisma.JsonObject.
 */
function toPrismaStatusHistory(
  statusHistory: TestRunStatusTransition[],
): Prisma.JsonArray {
  return statusHistory.map((entry): Prisma.JsonObject => {
    const jsonEntry: Prisma.JsonObject = {
      status: entry.status,
      timestamp: entry.timestamp,
    };
    if (entry.note !== undefined) {
      jsonEntry.note = entry.note;
    }
    return jsonEntry;
  });
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTestExecutionResult(
  workerId: string,
  status: 'passed' | 'failed' = 'passed',
): ExecutionResult {
  return {
    workerId,
    status,
    startedAt: '2026-11-28T10:03:00.000Z',
    endedAt: '2026-11-28T10:04:00.000Z',
    durationMs: 60000,
    finalUrl: 'https://example.com/',
    httpStatus: status === 'passed' ? 200 : 500,
    pageTitle: 'Example Page',
    summary: {
      totalSteps: 1,
      passedSteps: status === 'passed' ? 1 : 0,
      failedSteps: status === 'passed' ? 0 : 1,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: status === 'passed' ? 0 : 1,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [],
    pageErrors: [],
    http5xxResponses: [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: null,
    error:
      status === 'failed'
        ? { code: 'EXECUTION_FAILED', message: 'Browser execution failed.' }
        : null,
  };
}

describe('PrismaTestRunsRepository', () => {
  let repository: PrismaTestRunsRepository;
  let prismaService: PrismaService;

  beforeEach(() => {
    // Create a mock PrismaService
    prismaService = {
      testRun: {
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
      $queryRaw: vi.fn(),
      $transaction: vi.fn(),
    } as unknown as PrismaService;

    repository = new PrismaTestRunsRepository(prismaService);
  });

  describe('create', () => {
    it('should create a new test run record with statusHistory', async () => {
      const input: CreateTestRunPersistenceInput = {
        websiteUrl: 'https://example.com',
        testGoal: 'Verify homepage loads',
        status: 'queued',
        statusHistory: [
          {
            status: 'queued',
            timestamp: '2026-11-28T10:00:00.000Z',
          },
        ],
        createdAt: '2026-11-28T10:00:00.000Z',
      };

      const mockDbResult = {
        id: 'test-run-123',
        goal: input.testGoal,
        targetUrl: input.websiteUrl,
        status: input.status,
        createdAt: new Date(input.createdAt),
        updatedAt: new Date(input.createdAt),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: toPrismaStatusHistory(input.statusHistory),
        steps: [],
        assertions: [],
      };

      const createSpy = vi.spyOn(prismaService.testRun, 'create');
      createSpy.mockResolvedValue(mockDbResult);

      const result = await repository.create(input);

      expect(result).toMatchObject({
        id: 'test-run-123',
        websiteUrl: input.websiteUrl,
        testGoal: input.testGoal,
        status: input.status,
        statusHistory: input.statusHistory,
        plannerOutput: null,
        executionResult: null,
        error: null,
        createdAt: input.createdAt,
        plannedAt: null,
        executionStartedAt: null,
        completedAt: null,
        failedAt: null,
      });

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: expect.any(String),
            goal: input.testGoal,
            targetUrl: input.websiteUrl,
            status: input.status,
            createdAt: expect.any(Date),
            statusHistory: input.statusHistory,
          }),
          include: {
            steps: true,
            assertions: true,
          },
        }),
      );
    });
  });

  describe('updateStatus', () => {
    it('should update an existing test run status and append to statusHistory', async () => {
      const testRunId = 'test-run-123';
      
      const existingDbRecord = {
        id: testRunId,
        goal: 'Verify homepage loads',
        targetUrl: 'https://example.com',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          {
            status: 'queued',
            timestamp: '2026-11-28T10:00:00.000Z',
          },
        ],
        steps: [],
        assertions: [],
      };

      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:01:00.000Z',
        },
        updatedAt: '2026-11-28T10:01:00.000Z',
      };

      const updatedDbRecord = {
        ...existingDbRecord,
        status: 'planning',
        updatedAt: new Date('2026-11-28T10:01:00.000Z'),
        statusHistory: [
          ...existingDbRecord.statusHistory,
          updateInput.statusTransition,
        ],
      };

      // Mock findUnique call to get statusHistory
      const findUniqueMock = vi.mocked(prismaService.testRun.findUnique);
      findUniqueMock.mockResolvedValue({
        statusHistory: existingDbRecord.statusHistory,
      } as any);
      
      const updateMock = vi.mocked(prismaService.testRun.update);
      updateMock.mockResolvedValue(updatedDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(result.status).toBe('planning');
      expect(result.statusHistory).toHaveLength(2);
      expect(result.statusHistory[1]).toEqual(updateInput.statusTransition);

      expect(findUniqueMock).toHaveBeenCalledWith({
        where: { id: testRunId },
        select: { statusHistory: true },
      });

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: testRunId },
          data: expect.objectContaining({
            status: 'planning',
            statusHistory: [
              ...existingDbRecord.statusHistory,
              updateInput.statusTransition,
            ],
          }),
        }),
      );
    });

    it('should throw error if test run not found', async () => {
      const testRunId = 'non-existent-id';
      
      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:01:00.000Z',
        },
        updatedAt: '2026-11-28T10:01:00.000Z',
      };

      vi.mocked(prismaService.testRun.findUnique).mockResolvedValue(null);

      await expect(
        repository.updateStatus(testRunId, updateInput),
      ).rejects.toThrow(`TestRun "${testRunId}" not found in repository`);
    });

    it('should persist plannerOutput when provided', async () => {
      const testRunId = 'test-run-123';
      
      const plannerOutput = {
        plannerMode: 'ai',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Verify homepage',
          strategy: 'Direct navigation',
          estimated_steps: 3,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate to homepage',
              target: 'https://example.com',
              expected_result: 'Page loads successfully',
            },
          ],
          assertions: ['Page title should be correct'],
        },
      };

      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'planned',
        statusTransition: {
          status: 'planned',
          timestamp: '2026-11-28T10:02:00.000Z',
        },
        plannerOutput,
        plannedAt: '2026-11-28T10:02:00.000Z',
        updatedAt: '2026-11-28T10:02:00.000Z',
      };

      const updatedDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com',
        status: 'planned',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:02:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const findUniqueMock = vi.mocked(prismaService.testRun.findUnique);
      findUniqueMock.mockResolvedValue({
        statusHistory: [{ status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' }],
      } as any);
      
      const updateMock = vi.mocked(prismaService.testRun.update);
      updateMock.mockResolvedValue(updatedDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(result.status).toBe('planned');
      expect(result.plannerOutput).toEqual(plannerOutput);
      expect(result.plannedAt).toBe('2026-11-28T10:02:00.000Z');

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            plannerOutput,
            plannedAt: expect.any(Date),
          }),
        }),
      );
    });

    it('should persist executionResult with findings when provided', async () => {
      const testRunId = 'test-run-123';
      
      const executionResult = {
        workerId: 'worker-1',
        status: 'passed' as const,
        startedAt: '2026-11-28T10:03:00.000Z',
        endedAt: '2026-11-28T10:04:00.000Z',
        durationMs: 60000,
        finalUrl: 'https://example.com',
        httpStatus: 200,
        pageTitle: 'Example Page',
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
        findings: [
          {
            id: 'finding-1',
            ruleId: 'missing-alt-text',
            category: 'accessibility' as const,
            severity: 'high' as const,
            classification: 'accessibility-warning' as const,
            title: 'Image missing alt text',
            description: 'Image element does not have alt attribute',
            affectedUrl: 'https://example.com',
            selector: 'img.logo',
            elementDescription: 'Logo image',
            detectedAt: '2026-11-28T10:03:30.000Z',
            evidence: { src: '/logo.png' },
          },
        ],
        findingSummary: {
          total: 1,
          bySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
          byCategory: {
            accessibility: 1,
            'broken-resource': 0,
            navigation: 0,
            content: 0,
            runtime: 0,
          },
        },
      };

      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:00.000Z',
        },
        executionResult,
        completedAt: '2026-11-28T10:04:00.000Z',
        updatedAt: '2026-11-28T10:04:00.000Z',
      };

      const updatedDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com',
        status: 'passed',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:04:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        queueDeadlineAt: null,
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: null,
        completedAt: new Date('2026-11-28T10:04:00.000Z'),
        error: null,
        plannerOutput: { plannerMode: 'ai', plan: {} },
        executionResult,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'passed', timestamp: '2026-11-28T10:04:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const findUniqueMock = vi.mocked(prismaService.testRun.findUnique);
      findUniqueMock.mockResolvedValue({
        statusHistory: [{ status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' }],
      } as any);
      
      const updateMock = vi.mocked(prismaService.testRun.update);
      updateMock.mockResolvedValue(updatedDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(result.status).toBe('passed');
      expect(result.executionResult).toEqual(executionResult);
      expect(result.executionResult?.findings).toHaveLength(1);
      expect(result.executionResult?.findingSummary?.total).toBe(1);
      expect(result.completedAt).toBe('2026-11-28T10:04:00.000Z');

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            executionResult,
            completedAt: expect.any(Date),
          }),
        }),
      );
    });

    const setupStatefulUpdateMock = (
      baseDbRecord: Record<string, any>,
      onUpdate?: (data: Record<string, unknown>) => void,
    ) => {
      const findUniqueMock = vi.mocked(prismaService.testRun.findUnique);
      findUniqueMock.mockResolvedValue({
        statusHistory: baseDbRecord.statusHistory,
      } as any);

      vi.mocked(prismaService.testRun.update).mockImplementation((({ data }: any) => {
        onUpdate?.(data);
        return Promise.resolve({
          ...baseDbRecord,
          status: data.status,
          statusHistory: data.statusHistory,
          executionResult:
            data.executionResult !== undefined
              ? data.executionResult
              : baseDbRecord.executionResult,
          error: data.error !== undefined ? data.error : baseDbRecord.error,
          completedAt:
            data.completedAt !== undefined
              ? data.completedAt
              : baseDbRecord.completedAt,
          executionDeadlineAt:
            data.executionDeadlineAt !== undefined
              ? data.executionDeadlineAt
              : baseDbRecord.executionDeadlineAt,
        });
      }) as any);
    };

    it('should update error field when provided', async () => {
      const testRunId = 'test-run-123';
      
      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: '2026-11-28T10:02:00.000Z',
        },
        error: {
          code: 'PLANNER_TIMEOUT',
          message: 'Planner service timed out',
        },
        failedAt: '2026-11-28T10:02:00.000Z',
        updatedAt: '2026-11-28T10:02:00.000Z',
      };

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:02:00.000Z'),
        plannedAt: null,
        startedAt: null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      setupStatefulUpdateMock(baseDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(result.status).toBe('failed');
      expect(result.error).toEqual(updateInput.error);
      expect(result.completedAt).toBe('2026-11-28T10:02:00.000Z');
      expect(result.failedAt).toBe('2026-11-28T10:02:00.000Z');

      expect(prismaService.testRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'failed',
            error: JSON.stringify(updateInput.error),
            completedAt: new Date('2026-11-28T10:02:00.000Z'),
          }),
        }),
      );
    });

    it('should preserve completedAt when failedAt is null for passed execution results', async () => {
      const testRunId = 'test-run-passed-1';
      const endedAt = '2026-11-28T10:04:00.000Z';
      const updatedAt = '2026-11-28T10:04:01.000Z';

      const executionResult = {
        workerId: 'worker-1',
        status: 'passed' as const,
        startedAt: '2026-11-28T10:03:00.000Z',
        endedAt,
        durationMs: 60000,
        finalUrl: 'https://example.com/',
        httpStatus: 200,
        pageTitle: 'Example Page',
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

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com/',
        status: 'running',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date(updatedAt),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: new Date('2026-11-28T10:03:45.000Z') as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: null as unknown,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: updatedAt,
          note: 'Playwright execution passed (1 passed, 0 skipped in 60000ms).',
        },
        executionResult,
        error: null,
        updatedAt,
        completedAt: endedAt,
        failedAt: null,
      };

      setupStatefulUpdateMock(baseDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(prismaService.testRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'passed',
            completedAt: new Date(endedAt),
            executionDeadlineAt: null,
          }),
        }),
      );
      expect(result.status).toBe('passed');
      expect(result.completedAt).toBe(endedAt);
      expect(result.failedAt).toBeNull();
      expect(result.executionDeadlineAt).toBeNull();
    });

    it('should persist executionDeadlineAt when transitioning to running and read it back via findById', async () => {
      const testRunId = 'test-run-deadline-1';
      const runningAt = '2026-11-28T10:03:00.000Z';
      const deadlineAt = '2026-11-28T10:03:45.000Z';

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify execution deadline persistence',
        targetUrl: 'https://example.com/',
        status: 'planned',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:02:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        startedAt: null as Date | null,
        executionDeadlineAt: null as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const findUniqueMock = vi.mocked(prismaService.testRun.findUnique);
      findUniqueMock.mockResolvedValue({
        statusHistory: baseDbRecord.statusHistory,
      } as any);
      vi.mocked(prismaService.testRun.update).mockImplementation((({ data }: any) => {
        baseDbRecord.status = data.status;
        baseDbRecord.statusHistory = data.statusHistory;
        baseDbRecord.startedAt = data.startedAt;
        baseDbRecord.executionDeadlineAt = data.executionDeadlineAt;
        return Promise.resolve({ ...baseDbRecord });
      }) as any);

      const updated = await repository.updateStatus(testRunId, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: runningAt,
        },
        executionStartedAt: runningAt,
        executionDeadlineAt: deadlineAt,
        updatedAt: runningAt,
      });

      expect(updated.executionDeadlineAt).toBe(deadlineAt);
      expect(prismaService.testRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'running',
            startedAt: new Date(runningAt),
            executionDeadlineAt: new Date(deadlineAt),
          }),
        }),
      );

      findUniqueMock.mockResolvedValue({
        ...baseDbRecord,
      } as any);
      const readBack = await repository.findById(testRunId);
      expect(readBack?.executionDeadlineAt).toBe(deadlineAt);
    });

    it('should preserve failure timestamp when both completedAt and failedAt are supplied for failed runs', async () => {
      const testRunId = 'test-run-failed-1';
      const endedAt = '2026-11-28T10:05:00.000Z';
      const updatedAt = '2026-11-28T10:05:01.000Z';

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com/',
        status: 'running',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date(updatedAt),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: new Date('2026-11-28T10:03:45.000Z') as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const updateInput: UpdateTestRunPersistenceInput = {
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: updatedAt,
          note: 'EXECUTION_RUNTIME_ERRORS',
        },
        error: {
          code: 'EXECUTION_RUNTIME_ERRORS',
          message: 'Detected 1 HTTP 5xx response(s).',
        },
        updatedAt,
        completedAt: endedAt,
        failedAt: endedAt,
      };

      setupStatefulUpdateMock(baseDbRecord);

      const result = await repository.updateStatus(testRunId, updateInput);

      expect(prismaService.testRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'failed',
            completedAt: new Date(endedAt),
          }),
        }),
      );
      expect(result.status).toBe('failed');
      expect(result.completedAt).toBe(endedAt);
      expect(result.failedAt).toBe(updatedAt);
    });

    it('should not overwrite persisted completedAt with null when failedAt is null and completedAt is omitted', async () => {
      const testRunId = 'test-run-preserve-existing';
      const existingCompletedAt = new Date('2026-11-28T10:04:00.000Z');

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com/',
        status: 'passed',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:04:01.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        completedAt: existingCompletedAt,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      let capturedData: Record<string, unknown> | undefined;
      setupStatefulUpdateMock(baseDbRecord, (data) => {
        capturedData = data;
      });

      const result = await repository.updateStatus(testRunId, {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:01.000Z',
        },
        updatedAt: '2026-11-28T10:04:01.000Z',
        failedAt: null,
      });

      expect(capturedData).not.toHaveProperty('completedAt');
      expect(result.completedAt).toBe('2026-11-28T10:04:00.000Z');
      expect(result.failedAt).toBeNull();
    });

    it('should persist failedAt into completedAt when completedAt is null and failedAt is provided', async () => {
      const testRunId = 'test-run-failed-null-completed-at';
      const failedAt = '2026-11-28T10:02:00.000Z';

      const baseDbRecord = {
        id: testRunId,
        goal: 'Verify homepage',
        targetUrl: 'https://example.com/',
        status: 'planning',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date(failedAt),
        plannedAt: null,
        startedAt: null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      setupStatefulUpdateMock(baseDbRecord);

      const result = await repository.updateStatus(testRunId, {
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: failedAt,
        },
        error: {
          code: 'PLANNER_TIMEOUT',
          message: 'Planner service timed out',
        },
        completedAt: null,
        failedAt,
        updatedAt: failedAt,
      });

      expect(prismaService.testRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            completedAt: new Date(failedAt),
          }),
        }),
      );
      expect(result.completedAt).toBe(failedAt);
      expect(result.failedAt).toBe(failedAt);
    });
  });

  describe('findById', () => {
    it('should return test run record when found', async () => {
      const testRunId = 'test-run-123';
      
      const mockDbResult = {
        id: testRunId,
        goal: 'Verify homepage loads',
        targetUrl: 'https://example.com',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      vi.mocked(prismaService.testRun.findUnique).mockResolvedValue(mockDbResult);

      const result = await repository.findById(testRunId);

      expect(result).not.toBeNull();
      expect(result?.id).toBe(testRunId);
      expect(result?.websiteUrl).toBe('https://example.com');
      expect(result?.testGoal).toBe('Verify homepage loads');
      expect(result?.status).toBe('queued');
      expect(result?.statusHistory).toHaveLength(1);

      expect(prismaService.testRun.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: testRunId },
          include: {
            steps: { orderBy: { stepNumber: 'asc' } },
            assertions: true,
          },
        }),
      );
    });

    it('should return null when test run not found', async () => {
      const testRunId = 'non-existent-id';
      
      vi.mocked(prismaService.testRun.findUnique).mockResolvedValue(null);

      const result = await repository.findById(testRunId);

      expect(result).toBeNull();
    });

    it('should parse error field when present', async () => {
      const testRunId = 'test-run-123';
      const errorObj = {
        code: 'PLANNER_TIMEOUT',
        message: 'Planner service timed out',
      };
      
      const mockDbResult = {
        id: testRunId,
        goal: 'Verify homepage loads',
        targetUrl: 'https://example.com',
        status: 'failed',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:02:00.000Z'),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: new Date('2026-11-28T10:02:00.000Z'),
        error: JSON.stringify(errorObj),
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'failed', timestamp: '2026-11-28T10:02:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      vi.mocked(prismaService.testRun.findUnique).mockResolvedValue(mockDbResult);

      const result = await repository.findById(testRunId);

      expect(result?.error).toEqual(errorObj);
      expect(result?.failedAt).toBe('2026-11-28T10:02:00.000Z');
    });

    it('should retrieve persisted plannerOutput and executionResult', async () => {
      const testRunId = 'test-run-123';
      
      const plannerOutput = {
        plannerMode: 'ai',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test navigation',
          strategy: 'Direct',
          estimated_steps: 2,
          steps: [],
          assertions: [],
        },
      };

      const executionResult = {
        workerId: 'worker-1',
        status: 'passed' as const,
        startedAt: '2026-11-28T10:03:00.000Z',
        endedAt: '2026-11-28T10:04:00.000Z',
        durationMs: 60000,
        finalUrl: 'https://example.com',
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
      
      const mockDbResult = {
        id: testRunId,
        goal: 'Test navigation',
        targetUrl: 'https://example.com',
        status: 'passed',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:04:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        queueDeadlineAt: null,
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: null,
        completedAt: new Date('2026-11-28T10:04:00.000Z'),
        error: null,
        plannerOutput,
        executionResult,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
          { status: 'passed', timestamp: '2026-11-28T10:04:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      vi.mocked(prismaService.testRun.findUnique).mockResolvedValue(mockDbResult);

      const result = await repository.findById(testRunId);

      expect(result?.plannerOutput).toEqual(plannerOutput);
      expect(result?.executionResult).toEqual(executionResult);
      expect(result?.statusHistory).toHaveLength(4);
      expect(result?.plannedAt).toBe('2026-11-28T10:02:00.000Z');
      expect(result?.completedAt).toBe('2026-11-28T10:04:00.000Z');
    });
  });

  describe('findAll', () => {
    it('should return all test runs ordered by creation date desc', async () => {
      const mockDbResults = [
        {
          id: 'test-run-2',
          goal: 'Second test',
          targetUrl: 'https://example2.com',
          status: 'queued',
          createdAt: new Date('2026-11-28T10:02:00.000Z'),
          updatedAt: new Date('2026-11-28T10:02:00.000Z'),
          plannedAt: null,
          queueDeadlineAt: null,
          startedAt: null,
          executionDeadlineAt: null,
          completedAt: null,
          error: null,
          plannerOutput: null,
          executionResult: null,
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:02:00.000Z' },
          ],
          steps: [],
          assertions: [],
        },
        {
          id: 'test-run-1',
          goal: 'First test',
          targetUrl: 'https://example1.com',
          status: 'passed',
          createdAt: new Date('2026-11-28T10:00:00.000Z'),
          updatedAt: new Date('2026-11-28T10:01:00.000Z'),
          plannedAt: new Date('2026-11-28T10:00:30.000Z'),
          queueDeadlineAt: null,
          startedAt: new Date('2026-11-28T10:00:40.000Z'),
          executionDeadlineAt: null,
          completedAt: new Date('2026-11-28T10:01:00.000Z'),
          error: null,
          plannerOutput: null,
          executionResult: null,
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
            { status: 'passed', timestamp: '2026-11-28T10:01:00.000Z' },
          ],
          steps: [],
          assertions: [],
        },
      ];

      vi.mocked(prismaService.testRun.findMany).mockResolvedValue(mockDbResults);

      const result = await repository.findAll();

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('test-run-2');
      expect(result[1].id).toBe('test-run-1');

      expect(prismaService.testRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'desc' },
          include: {
            steps: { orderBy: { stepNumber: 'asc' } },
            assertions: true,
          },
        }),
      );
    });

    it('should return empty array when no test runs exist', async () => {
      vi.mocked(prismaService.testRun.findMany).mockResolvedValue([]);

      const result = await repository.findAll();

      expect(result).toEqual([]);
    });
  });

  describe('transitionToTerminalStatus', () => {
    function createTransactionalHarness(
      initialRow: {
        id: string;
        goal: string;
        targetUrl: string;
        status: string;
        createdAt: Date;
        updatedAt: Date;
        plannedAt: Date | null;
        startedAt: Date | null;
        executionDeadlineAt?: Date | null;
        completedAt: Date | null;
        error: string | null;
        plannerOutput: unknown;
        executionResult: unknown;
        statusHistory: unknown[];
        steps?: unknown[];
        assertions?: unknown[];
      } | null,
      options: {
        simulateRowLock?: boolean;
        onBeforeLock?: (callIndex: number) => Promise<void>;
        onAfterRead?: (callIndex: number) => Promise<void>;
        onBeforeUpdateMany?: (callIndex: number) => Promise<void>;
      } = {},
    ) {
      let row = initialRow
        ? {
            ...initialRow,
            statusHistory: [...initialRow.statusHistory],
          }
        : null;
      let lockQueue = Promise.resolve();
      let transactionCounter = 0;

      const transactionOptionsCalls: unknown[] = [];
      const queryRawCalls: Array<{ sql: string; values: unknown[] }> = [];
      const findUniqueCalls: Array<Record<string, unknown>> = [];
      const updateManyCalls: Array<Record<string, unknown>> = [];

      const txMock = {
        $transaction: vi.fn().mockImplementation(async (callback, txOptions) => {
          transactionOptionsCalls.push(txOptions);
          const callIndex = ++transactionCounter;
          await options.onBeforeLock?.(callIndex);

          if (options.simulateRowLock === false) {
            return callback(createTxClient(callIndex));
          }

          let releaseLock!: () => void;
          const lockAcquired = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          const previousLock = lockQueue;
          lockQueue = lockQueue.then(() => lockAcquired);

          let locked = false;
          const txClient = {
            $queryRaw: vi.fn().mockImplementation(async (strings, ...values) => {
              queryRawCalls.push({
                sql: Array.isArray(strings) ? strings.join('?') : String(strings),
                values,
              });
              await previousLock;
              locked = true;
              return row && values[0] === row.id ? [{ id: row.id }] : [];
            }),
            testRun: {
              findUnique: vi.fn().mockImplementation(async (args) => {
                findUniqueCalls.push(args);
                const { where } = args;
                const result =
                  row && where.id === row.id
                    ? { ...row, statusHistory: [...row.statusHistory] }
                    : null;
                await options.onAfterRead?.(callIndex);
                return result;
              }),
              updateMany: vi.fn().mockImplementation(async (args) => {
                updateManyCalls.push(args);
                await options.onBeforeUpdateMany?.(callIndex);
                if (
                  !row ||
                  args.where.id !== row.id
                ) {
                  return { count: 0 };
                }
                
                // Check status condition - handles both single status and status.in array
                const whereStatus = args.where.status;
                let statusMatches = false;
                if (typeof whereStatus === 'string') {
                  statusMatches = row.status === whereStatus;
                } else if (whereStatus?.in && Array.isArray(whereStatus.in)) {
                  statusMatches = whereStatus.in.includes(row.status);
                } else {
                  // No status constraint, matches any
                  statusMatches = true;
                }
                
                if (!statusMatches) {
                  return { count: 0 };
                }
                
                row = {
                  ...row,
                  status: args.data.status,
                  statusHistory: [...args.data.statusHistory],
                  updatedAt: args.data.updatedAt ?? row.updatedAt,
                  startedAt:
                    args.data.startedAt !== undefined
                      ? args.data.startedAt
                      : row.startedAt,
                  completedAt:
                    args.data.completedAt !== undefined
                      ? args.data.completedAt
                      : row.completedAt,
                  executionDeadlineAt:
                    args.data.executionDeadlineAt !== undefined
                      ? args.data.executionDeadlineAt
                      : row.executionDeadlineAt,
                  executionResult:
                    args.data.executionResult !== undefined
                      ? args.data.executionResult
                      : row.executionResult,
                  error:
                    args.data.error !== undefined ? args.data.error : row.error,
                };
                return { count: 1 };
              }),
            },
          };

          try {
            return await callback(txClient);
          } finally {
            if (!locked) {
              await previousLock;
            }
            releaseLock();
          }
        }),
      };

      function createTxClient(callIndex: number) {
        return {
          $queryRaw: vi.fn().mockImplementation(async (strings, ...values) => {
            queryRawCalls.push({
              sql: Array.isArray(strings) ? strings.join('?') : String(strings),
              values,
            });
            return row && values[0] === row.id ? [{ id: row.id }] : [];
          }),
          testRun: {
            findUnique: vi.fn().mockImplementation(async (args) => {
              findUniqueCalls.push(args);
              const { where } = args;
              const result =
                row && where.id === row.id
                  ? { ...row, statusHistory: [...row.statusHistory] }
                  : null;
              await options.onAfterRead?.(callIndex);
              return result;
            }),
            updateMany: vi.fn().mockImplementation(async (args) => {
              updateManyCalls.push(args);
              await options.onBeforeUpdateMany?.(callIndex);
              if (
                !row ||
                args.where.id !== row.id
              ) {
                return { count: 0 };
              }
              
              // Check status condition - handles both single status and status.in array
              const whereStatus = args.where.status;
              let statusMatches = false;
              if (typeof whereStatus === 'string') {
                statusMatches = row.status === whereStatus;
              } else if (whereStatus?.in && Array.isArray(whereStatus.in)) {
                statusMatches = whereStatus.in.includes(row.status);
              } else {
                // No status constraint, matches any
                statusMatches = true;
              }
              
              if (!statusMatches) {
                return { count: 0 };
              }
              
              row = {
                ...row,
                status: args.data.status,
                statusHistory: [...args.data.statusHistory],
                updatedAt: args.data.updatedAt ?? row.updatedAt,
                completedAt:
                  args.data.completedAt !== undefined
                    ? args.data.completedAt
                    : row.completedAt,
                executionDeadlineAt:
                  args.data.executionDeadlineAt !== undefined
                    ? args.data.executionDeadlineAt
                    : row.executionDeadlineAt,
                executionResult:
                  args.data.executionResult !== undefined
                    ? args.data.executionResult
                    : row.executionResult,
                error:
                  args.data.error !== undefined ? args.data.error : row.error,
              };
              return { count: 1 };
            }),
          },
        };
      }

      const repo = new PrismaTestRunsRepository(
        txMock as unknown as PrismaService,
      );

      return {
        repo,
        getRow: () => (row ? { ...row, statusHistory: [...row.statusHistory] } : null),
        transactionOptionsCalls,
        queryRawCalls,
        findUniqueCalls,
        updateManyCalls,
      };
    }

    function makeRunningRow(id = 'run-1', status = 'running') {
      return {
        id,
        goal: 'Verify homepage loads',
        targetUrl: 'https://example.com/',
        status,
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:03:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: new Date('2026-11-28T10:03:45.000Z') as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: null as unknown,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:01:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };
    }

    it('acquires FOR UPDATE lock, updates conditionally on status=running, and appends statusHistory atomically', async () => {
      const harness = createTransactionalHarness(makeRunningRow('run-1'));
      const executionResult = makeTestExecutionResult('worker-1', 'passed');

      const result = await harness.repo.transitionToTerminalStatus('run-1', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:01.000Z',
          note: 'Passed',
        },
        executionResult,
        error: null,
        updatedAt: '2026-11-28T10:04:01.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
      });

      expect(result.transitioned).toBe(true);
      expect(result.outcome).toBe('transitioned');
      expect(result.testRun?.status).toBe('passed');
      expect(result.testRun?.executionResult).toEqual(executionResult);
      expect(result.testRun?.completedAt).toBe('2026-11-28T10:04:00.000Z');
      expect(result.testRun?.failedAt).toBeNull();
      expect(result.testRun?.executionDeadlineAt).toBeNull();
      expect(result.testRun?.statusHistory).toHaveLength(5);
      expect(result.testRun?.statusHistory[4]).toEqual({
        status: 'passed',
        timestamp: '2026-11-28T10:04:01.000Z',
        note: 'Passed',
      });

      expect(harness.transactionOptionsCalls).toEqual([
        { maxWait: 5_000, timeout: 15_000 },
      ]);
      expect(harness.queryRawCalls).toHaveLength(1);
      expect(harness.queryRawCalls[0]?.sql).toContain('FOR UPDATE');
      expect(harness.queryRawCalls[0]?.values).toEqual(['run-1']);
      expect(harness.findUniqueCalls).toEqual([
        { where: { id: 'run-1' } },
        { where: { id: 'run-1' } },
      ]);
      for (const call of harness.findUniqueCalls) {
        expect(call).not.toHaveProperty('include');
      }
      
      // Verify the conditional update WITHOUT allowFromPlanned only checks running status
      const updateCall = harness.updateManyCalls[0];
      expect(updateCall?.where.id).toBe('run-1');
      expect(updateCall?.where.status).toEqual({ in: ['running'] });
      expect(updateCall?.data).toMatchObject({
        status: 'passed',
        executionDeadlineAt: null,
      });
    });

    it('omits unused relation includes, passes bounded tx options, and maps rows when steps/assertions are absent', async () => {
      const { steps: _steps, assertions: _assertions, ...scalarOnlyRow } =
        makeRunningRow('run-scalar-only');
      const harness = createTransactionalHarness(scalarOnlyRow);
      const executionResult = makeTestExecutionResult('worker-1', 'passed');

      const result = await harness.repo.transitionToTerminalStatus(
        'run-scalar-only',
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:01.000Z',
            note: 'Scalar only',
          },
          executionResult,
          error: null,
          updatedAt: '2026-11-28T10:04:01.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        },
      );

      expect(result.transitioned).toBe(true);
      expect(result.outcome).toBe('transitioned');
      expect(result.testRun).toMatchObject({
        id: 'run-scalar-only',
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify homepage loads',
        status: 'passed',
        executionResult,
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
        executionDeadlineAt: null,
      });
      expect(harness.transactionOptionsCalls).toEqual([
        { maxWait: 5_000, timeout: 15_000 },
      ]);
      expect(harness.findUniqueCalls).toEqual([
        { where: { id: 'run-scalar-only' } },
        { where: { id: 'run-scalar-only' } },
      ]);
      for (const call of harness.findUniqueCalls) {
        expect(call).not.toHaveProperty('include');
      }
    });

    it('preserves already_terminal outcome without issuing updateMany or relation includes', async () => {
      const existingExecutionResult = makeTestExecutionResult(
        'worker-winner',
        'passed',
      );
      const { steps: _steps, assertions: _assertions, ...terminalRow } = {
        ...makeRunningRow('run-already-terminal', 'passed'),
        executionDeadlineAt: null,
        completedAt: new Date('2026-11-28T10:04:00.000Z'),
        executionResult: existingExecutionResult,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
          { status: 'passed', timestamp: '2026-11-28T10:04:00.000Z' },
        ],
      };

      const harness = createTransactionalHarness(terminalRow);
      const result = await harness.repo.transitionToTerminalStatus(
        'run-already-terminal',
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T10:05:00.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: { code: 'EXECUTION_TIMEOUT', message: 'Timed out' },
          updatedAt: '2026-11-28T10:05:00.000Z',
          completedAt: '2026-11-28T10:05:00.000Z',
          failedAt: '2026-11-28T10:05:00.000Z',
          allowFromPlanned: true,
        },
      );

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('already_terminal');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('passed');
        expect(result.testRun.executionResult).toEqual(existingExecutionResult);
        expect(result.testRun.statusHistory).toHaveLength(3);
      }
      expect(harness.transactionOptionsCalls).toEqual([
        { maxWait: 5_000, timeout: 15_000 },
      ]);
      expect(harness.queryRawCalls[0]?.sql).toContain('FOR UPDATE');
      expect(harness.findUniqueCalls).toEqual([
        { where: { id: 'run-already-terminal' } },
      ]);
      expect(harness.updateManyCalls).toHaveLength(0);
    });

    it('serializes two concurrent terminal transitions via FOR UPDATE so only one wins and statusHistory has no lost updates', async () => {
      const bothEntered = createDeferred<void>();
      const releaseFirst = createDeferred<void>();
      let enteredCount = 0;

      const harness = createTransactionalHarness(makeRunningRow('run-race'), {
        simulateRowLock: true,
        onBeforeLock: async () => {
          enteredCount += 1;
          if (enteredCount === 2) {
            bothEntered.resolve();
          }
          await bothEntered.promise;
        },
        onBeforeUpdateMany: async (callIndex) => {
          if (callIndex === 1) {
            await releaseFirst.promise;
          }
        },
      });

      const firstExecution = makeTestExecutionResult('worker-first', 'passed');
      const secondExecution = makeTestExecutionResult('worker-second', 'passed');

      const firstPromise = harness.repo.transitionToTerminalStatus('run-race', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:01.000Z',
          note: 'first',
        },
        executionResult: firstExecution,
        error: null,
        updatedAt: '2026-11-28T10:04:01.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
      });

      const secondPromise = harness.repo.transitionToTerminalStatus(
        'run-race',
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:02.000Z',
            note: 'second',
          },
          executionResult: secondExecution,
          error: null,
          updatedAt: '2026-11-28T10:04:02.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        },
      );

      await bothEntered.promise;
      releaseFirst.resolve();

      const [firstResult, secondResult] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);

      expect(firstResult.transitioned).toBe(true);
      expect(secondResult.transitioned).toBe(false);
      expect(secondResult.outcome).toBe('already_terminal');
      if (!secondResult.transitioned && secondResult.outcome !== 'not_found') {
        expect(secondResult.currentStatus).toBe('passed');
        expect(secondResult.testRun.executionResult).toEqual(firstExecution);
      }

      // Second call saw already-terminal after acquiring lock and never issued updateMany.
      expect(harness.updateManyCalls).toHaveLength(1);
      const persisted = harness.getRow();
      expect(persisted?.status).toBe('passed');
      expect(persisted?.executionResult).toEqual(firstExecution);
      expect(persisted?.statusHistory).toHaveLength(5);
      expect(persisted?.statusHistory[4]).toEqual({
        status: 'passed',
        timestamp: '2026-11-28T10:04:01.000Z',
        note: 'first',
      });
    });

    it('rejects losing concurrent writer via conditional updateMany(status=running) even if two transactions read running concurrently', async () => {
      const bothReadRunning = createDeferred<void>();
      const firstCommitted = createDeferred<void>();
      let readCount = 0;

      const harness = createTransactionalHarness(makeRunningRow('run-cond'), {
        simulateRowLock: false,
        onAfterRead: async (callIndex) => {
          if (callIndex <= 2) {
            readCount += 1;
            if (readCount === 2) {
              bothReadRunning.resolve();
            }
            await bothReadRunning.promise;
          }
        },
        onBeforeUpdateMany: async (callIndex) => {
          if (callIndex === 2) {
            await firstCommitted.promise;
          }
        },
      });

      const winnerResult = makeTestExecutionResult('worker-winner', 'passed');
      const firstPromise = harness.repo
        .transitionToTerminalStatus('run-cond', {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:01.000Z',
            note: 'winner',
          },
          executionResult: winnerResult,
          error: null,
          updatedAt: '2026-11-28T10:04:01.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        })
        .then((res) => {
          firstCommitted.resolve();
          return res;
        });

      const secondPromise = harness.repo.transitionToTerminalStatus(
        'run-cond',
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T10:04:02.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: {
            code: 'EXECUTION_TIMEOUT',
            message: 'Timed out',
          },
          updatedAt: '2026-11-28T10:04:02.000Z',
          completedAt: '2026-11-28T10:04:02.000Z',
          failedAt: '2026-11-28T10:04:02.000Z',
        },
      );

      const [firstResult, secondResult] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);

      expect(firstResult.transitioned).toBe(true);
      expect(secondResult.transitioned).toBe(false);
      expect(secondResult.outcome).toBe('already_terminal');
      if (!secondResult.transitioned && secondResult.outcome !== 'not_found') {
        expect(secondResult.currentStatus).toBe('passed');
        expect(secondResult.testRun.executionResult).toEqual(winnerResult);
        expect(secondResult.testRun.statusHistory).toHaveLength(5);
      }

      const persisted = harness.getRow();
      expect(persisted?.status).toBe('passed');
      expect(persisted?.error).toBeNull();
      expect(persisted?.executionResult).toEqual(winnerResult);
    });

    it('returns not_found and not_eligible without modifying non-running records', async () => {
      const missingHarness = createTransactionalHarness(null);
      const missingResult = await missingHarness.repo.transitionToTerminalStatus(
        'missing-id',
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T10:04:00.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: { code: 'EXECUTION_TIMEOUT', message: 'Timed out' },
          updatedAt: '2026-11-28T10:04:00.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: '2026-11-28T10:04:00.000Z',
        },
      );
      expect(missingResult).toEqual({
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      });

      const plannedHarness = createTransactionalHarness(
        makeRunningRow('run-planned', 'planned'),
      );
      const rejected = await plannedHarness.repo.transitionToTerminalStatus(
        'run-planned',
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:00.000Z',
          },
          executionResult: makeTestExecutionResult('worker-1', 'passed'),
          error: null,
          updatedAt: '2026-11-28T10:04:00.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        },
      );

      expect(rejected.transitioned).toBe(false);
      expect(rejected.outcome).toBe('not_eligible');
      if (!rejected.transitioned && rejected.outcome !== 'not_found') {
        expect(rejected.currentStatus).toBe('planned');
        expect(rejected.testRun.status).toBe('planned');
      }
      expect(plannedHarness.updateManyCalls).toHaveLength(0);
      const untouched = plannedHarness.getRow();
      expect(untouched?.status).toBe('planned');
    });

    it('M6C.12.4.3 — rejects planned->terminal without allowFromPlanned flag', async () => {
      const plannedRow = makeRunningRow('run-planned', 'planned');
      plannedRow.startedAt = null;
      plannedRow.executionDeadlineAt = null;
      plannedRow.statusHistory = [
        { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        { status: 'planning', timestamp: '2026-11-28T10:01:00.000Z' },
        { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
      ];

      const harness = createTransactionalHarness(plannedRow);

      const result = await harness.repo.transitionToTerminalStatus('run-planned', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:00.000Z',
          note: 'Passed',
        },
        executionResult: makeTestExecutionResult('worker-1', 'passed'),
        error: null,
        updatedAt: '2026-11-28T10:04:00.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
        // allowFromPlanned defaults to false
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('not_eligible');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('planned');
      }
      expect(harness.updateManyCalls).toHaveLength(0);
    });

    it('M6C.12.4.3 — allows planned->terminal with allowFromPlanned=true and adds recovery note', async () => {
      const plannedRow = makeRunningRow('run-planned', 'planned');
      plannedRow.startedAt = null;
      plannedRow.executionDeadlineAt = null;
      plannedRow.statusHistory = [
        { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        { status: 'planning', timestamp: '2026-11-28T10:01:00.000Z' },
        { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
      ];

      const harness = createTransactionalHarness(plannedRow);

      const result = await harness.repo.transitionToTerminalStatus('run-planned', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:00.000Z',
          note: 'Playwright execution passed',
        },
        executionResult: makeTestExecutionResult('worker-1', 'passed'),
        error: null,
        updatedAt: '2026-11-28T10:04:00.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
        allowFromPlanned: true,
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun?.status).toBe('passed');
      expect(result.testRun?.executionStartedAt).toBeNull(); // Never persisted
      expect(result.testRun?.completedAt).toBe('2026-11-28T10:04:00.000Z');
      expect(result.testRun?.statusHistory).toHaveLength(4);
      expect(result.testRun?.statusHistory[3]?.status).toBe('passed');
      expect(result.testRun?.statusHistory[3]?.note).toContain('Playwright execution passed');
      expect(result.testRun?.statusHistory[3]?.note).toContain(
        'recovered from planned; planned->running database transition failed after worker accepted job',
      );

      expect(harness.updateManyCalls).toHaveLength(1);
      expect(harness.updateManyCalls[0]?.where).toEqual({
        id: 'run-planned',
        status: { in: ['running', 'planned'] },
      });
      expect(harness.updateManyCalls[0]?.data).toMatchObject({
        status: 'passed',
        startedAt: null,
        executionDeadlineAt: null,
      });
    });

    it('M6C.12.4.3 — allows planned->failed with allowFromPlanned=true', async () => {
      const plannedRow = makeRunningRow('run-planned-fail', 'planned');
      plannedRow.startedAt = null;
      plannedRow.executionDeadlineAt = null;
      plannedRow.statusHistory = [
        { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        { status: 'planning', timestamp: '2026-11-28T10:01:00.000Z' },
        { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
      ];

      const harness = createTransactionalHarness(plannedRow);

      const result = await harness.repo.transitionToTerminalStatus('run-planned-fail', {
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: '2026-11-28T10:04:00.000Z',
          note: 'EXECUTION_RUNTIME_ERRORS',
        },
        executionResult: makeTestExecutionResult('worker-1', 'failed'),
        error: {
          code: 'EXECUTION_RUNTIME_ERRORS',
          message: 'Detected errors',
        },
        updatedAt: '2026-11-28T10:04:00.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: '2026-11-28T10:04:00.000Z',
        allowFromPlanned: true,
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun?.status).toBe('failed');
      expect(result.testRun?.executionStartedAt).toBeNull();
      expect(result.testRun?.completedAt).toBe('2026-11-28T10:04:00.000Z');
      expect(result.testRun?.failedAt).toBe('2026-11-28T10:04:00.000Z');
      expect(result.testRun?.error?.code).toBe('EXECUTION_RUNTIME_ERRORS');
      expect(result.testRun?.statusHistory[3]?.note).toContain('recovered from planned');
    });

    it('M6C.12.4.3 — concurrent callbacks with allowFromPlanned still serialize and only one wins', async () => {
      const plannedRow = makeRunningRow('run-planned-race', 'planned');
      plannedRow.startedAt = null;
      plannedRow.executionDeadlineAt = null;
      plannedRow.statusHistory = [
        { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        { status: 'planning', timestamp: '2026-11-28T10:01:00.000Z' },
        { status: 'planned', timestamp: '2026-11-28T10:02:00.000Z' },
      ];

      const bothEntered = createDeferred<void>();
      const releaseFirst = createDeferred<void>();
      let enteredCount = 0;

      const harness = createTransactionalHarness(plannedRow, {
        simulateRowLock: true,
        onBeforeLock: async () => {
          enteredCount += 1;
          if (enteredCount === 2) {
            bothEntered.resolve();
          }
          await bothEntered.promise;
        },
        onBeforeUpdateMany: async (callIndex) => {
          if (callIndex === 1) {
            await releaseFirst.promise;
          }
        },
      });

      const firstExecution = makeTestExecutionResult('worker-first', 'passed');
      const secondExecution = makeTestExecutionResult('worker-second', 'passed');

      const firstPromise = harness.repo.transitionToTerminalStatus('run-planned-race', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:01.000Z',
          note: 'first',
        },
        executionResult: firstExecution,
        error: null,
        updatedAt: '2026-11-28T10:04:01.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
        allowFromPlanned: true,
      });

      const secondPromise = harness.repo.transitionToTerminalStatus('run-planned-race', {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-11-28T10:04:02.000Z',
          note: 'second',
        },
        executionResult: secondExecution,
        error: null,
        updatedAt: '2026-11-28T10:04:02.000Z',
        completedAt: '2026-11-28T10:04:00.000Z',
        failedAt: null,
        allowFromPlanned: true,
      });

      await bothEntered.promise;
      releaseFirst.resolve();

      const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);

      expect(firstResult.transitioned).toBe(true);
      expect(secondResult.transitioned).toBe(false);
      expect(secondResult.outcome).toBe('already_terminal');
      if (!secondResult.transitioned && secondResult.outcome !== 'not_found') {
        expect(secondResult.currentStatus).toBe('passed');
        expect(secondResult.testRun.executionResult).toEqual(firstExecution);
      }

      const persisted = harness.getRow();
      expect(persisted?.status).toBe('passed');
      expect(persisted?.executionResult).toEqual(firstExecution);
      expect(persisted?.statusHistory).toHaveLength(4);
      expect(persisted?.statusHistory[3]).toMatchObject({
        status: 'passed',
        timestamp: '2026-11-28T10:04:01.000Z',
      });
    });

    it('returns not_found and not_eligible without modifying non-running records', async () => {
      const missingHarness = createTransactionalHarness(null);
      const missingResult = await missingHarness.repo.transitionToTerminalStatus(
        'missing-id',
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T10:04:00.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: { code: 'EXECUTION_TIMEOUT', message: 'Timed out' },
          updatedAt: '2026-11-28T10:04:00.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: '2026-11-28T10:04:00.000Z',
        },
      );
      expect(missingResult).toEqual({
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      });

      const plannedHarness = createTransactionalHarness(
        makeRunningRow('run-planned', 'planned'),
      );
      const rejected = await plannedHarness.repo.transitionToTerminalStatus(
        'run-planned',
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:00.000Z',
          },
          executionResult: makeTestExecutionResult('worker-1', 'passed'),
          error: null,
          updatedAt: '2026-11-28T10:04:00.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        },
      );

      expect(rejected.transitioned).toBe(false);
      expect(rejected.outcome).toBe('not_eligible');
      if (!rejected.transitioned && rejected.outcome !== 'not_found') {
        expect(rejected.currentStatus).toBe('planned');
        expect(rejected.testRun.status).toBe('planned');
      }
      expect(plannedHarness.updateManyCalls).toHaveLength(0);
      const untouched = plannedHarness.getRow();
      expect(untouched?.status).toBe('planned');
    });

    it('rejects non-terminal statuses and propagates transaction errors without corrupting state', async () => {
      const harness = createTransactionalHarness(makeRunningRow('run-err'));
      const nonTerminalInput: TerminalTransitionPersistenceInput = {
        status: 'running' as 'passed',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T10:04:00.000Z',
        },
        updatedAt: '2026-11-28T10:04:00.000Z',
      };

      await expect(
        harness.repo.transitionToTerminalStatus('run-err', nonTerminalInput),
      ).rejects.toThrow('Invalid terminal status');

      vi.mocked(prismaService.$transaction).mockRejectedValueOnce(
        new Error('Connection terminated unexpectedly'),
      );
      await expect(
        repository.transitionToTerminalStatus('run-err', {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:04:00.000Z',
          },
          executionResult: makeTestExecutionResult('worker-1', 'passed'),
          error: null,
          updatedAt: '2026-11-28T10:04:00.000Z',
          completedAt: '2026-11-28T10:04:00.000Z',
          failedAt: null,
        }),
      ).rejects.toThrow('Connection terminated unexpectedly');
    });
  });

  describe('findExpiredRunningRuns', () => {
    it('queries bounded expired running runs using status, executionDeadlineAt, ascending order, and clamped limit', async () => {
      const now = '2026-11-28T10:05:00.000Z';
      const mockExpiredRow = {
        id: 'expired-run-1',
        goal: 'Expired run',
        targetUrl: 'https://example.com/',
        status: 'running',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:03:00.000Z'),
        plannedAt: new Date('2026-11-28T10:02:00.000Z'),
        queueDeadlineAt: null,
        startedAt: new Date('2026-11-28T10:03:00.000Z'),
        executionDeadlineAt: new Date('2026-11-28T10:03:45.000Z'),
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:03:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      vi.mocked(prismaService.testRun.findMany).mockResolvedValue([mockExpiredRow]);

      const result = await repository.findExpiredRunningRuns({
        now,
        limit: 250,
      });

      expect(prismaService.testRun.findMany).toHaveBeenCalledWith({
        where: {
          status: 'running',
          executionDeadlineAt: {
            not: null,
            lte: new Date(now),
          },
        },
        orderBy: {
          executionDeadlineAt: 'asc',
        },
        take: 100,
        include: {
          steps: { orderBy: { stepNumber: 'asc' } },
          assertions: true,
        },
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.id).toBe('expired-run-1');
      expect(result[0]?.executionDeadlineAt).toBe('2026-11-28T10:03:45.000Z');
    });
  });

  describe('transitionStatus', () => {
    function createConditionalTransitionHarness(existingRow: any) {
      const repo = repository;
      const transactionOptionsCalls: unknown[] = [];
      const txMock = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: existingRow.id }]),
        testRun: {
          findUnique: vi.fn(),
          updateMany: vi.fn(),
        },
      };

      vi.mocked(prismaService.$transaction).mockImplementation(
        async (callback: any, txOptions?: unknown) => {
          transactionOptionsCalls.push(txOptions);
          return callback(txMock);
        },
      );

      return {
        repo,
        txMock,
        transactionOptionsCalls,
        existingRow,
        setExistingRow(row: any) {
          txMock.testRun.findUnique.mockResolvedValue(row);
        },
        setUpdateResult(count: number, updatedRow?: any) {
          txMock.testRun.updateMany.mockResolvedValue({ count });
          if (count > 0 && updatedRow) {
            txMock.testRun.findUnique.mockResolvedValueOnce(existingRow);
            txMock.testRun.findUnique.mockResolvedValueOnce(updatedRow);
          } else if (count === 0) {
            txMock.testRun.findUnique.mockResolvedValueOnce(existingRow);
            const latestRow = updatedRow || existingRow;
            txMock.testRun.findUnique.mockResolvedValueOnce(latestRow);
          }
        },
      };
    }

    it('transitions when current status matches one of expectedStatuses', async () => {
      const queuedRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
      };

      const planningRow = {
        ...queuedRow,
        status: 'planning',
        updatedAt: new Date('2026-11-28T10:00:01.000Z'),
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
        ],
      };

      const harness = createConditionalTransitionHarness(queuedRow);
      harness.setExistingRow(queuedRow);
      harness.setUpdateResult(1, planningRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:00:01.000Z',
        },
        updatedAt: '2026-11-28T10:00:01.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.outcome).toBe('transitioned');
      expect(result.testRun.status).toBe('planning');
      expect(result.testRun.statusHistory).toHaveLength(2);

      expect(harness.transactionOptionsCalls).toEqual([
        { maxWait: 5_000, timeout: 15_000 },
      ]);

      expect(harness.txMock.$queryRaw).toHaveBeenCalledTimes(1);
      const [rawStrings, ...rawValues] =
        harness.txMock.$queryRaw.mock.calls[0]!;
      expect(
        Array.isArray(rawStrings) ? rawStrings.join('?') : String(rawStrings),
      ).toContain('FOR UPDATE');
      expect(rawValues).toEqual(['run-123']);

      expect(harness.txMock.testRun.findUnique.mock.calls).toEqual([
        [{ where: { id: 'run-123' } }],
        [{ where: { id: 'run-123' } }],
      ]);
      for (const [findArgs] of harness.txMock.testRun.findUnique.mock.calls) {
        expect(findArgs).not.toHaveProperty('include');
      }

      expect(harness.txMock.testRun.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'run-123',
          status: { in: ['queued'] },
        },
        data: expect.objectContaining({
          status: 'planning',
          statusHistory: expect.arrayContaining([
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
            { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
          ]),
        }),
      });
    });

    it('rejects transition when current status does not match expectedStatuses', async () => {
      const planningRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'planning',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:01.000Z'),
        plannedAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const harness = createConditionalTransitionHarness(planningRow);
      harness.setExistingRow(planningRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:00:02.000Z',
        },
        updatedAt: '2026-11-28T10:00:02.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('status_mismatch');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('planning');
      }

      expect(harness.txMock.testRun.updateMany).not.toHaveBeenCalled();
    });

    it('returns not_found for missing test run', async () => {
      const harness = createConditionalTransitionHarness({});
      harness.setExistingRow(null);

      const result = await harness.repo.transitionStatus('missing-id', {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:00:01.000Z',
        },
        updatedAt: '2026-11-28T10:00:01.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('not_found');
      expect(result.testRun).toBeNull();
    });

    it('handles concurrent modification where updateMany returns 0 rows', async () => {
      const queuedRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        plannedAt: null,
        queueDeadlineAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const planningRow = {
        ...queuedRow,
        status: 'planning',
        updatedAt: new Date('2026-11-28T10:00:01.000Z'),
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
        ],
      };

      const harness = createConditionalTransitionHarness(queuedRow);
      harness.setExistingRow(queuedRow);
      // Another transaction changed it to planning before updateMany executed
      harness.setUpdateResult(0, planningRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T10:00:01.000Z',
        },
        updatedAt: '2026-11-28T10:00:01.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('status_mismatch');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('planning');
      }
    });

    it('prevents non-terminal transition from overwriting terminal status', async () => {
      const passedRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'passed',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:05.000Z'),
        plannedAt: new Date('2026-11-28T10:00:02.000Z'),
        startedAt: new Date('2026-11-28T10:00:03.000Z'),
        executionDeadlineAt: null,
        completedAt: new Date('2026-11-28T10:00:05.000Z'),
        error: null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: makeTestExecutionResult('worker-1', 'passed'),
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:00:02.000Z' },
          { status: 'running', timestamp: '2026-11-28T10:00:03.000Z' },
          { status: 'passed', timestamp: '2026-11-28T10:00:05.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const harness = createConditionalTransitionHarness(passedRow);
      harness.setExistingRow(passedRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['running'],
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T10:00:06.000Z',
          note: 'Late update',
        },
        updatedAt: '2026-11-28T10:00:06.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('status_mismatch');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('passed');
      }

      expect(harness.txMock.testRun.updateMany).not.toHaveBeenCalled();
    });

    it('handles planning -> planned transition with planner output', async () => {
      const planningRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'planning',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:01.000Z'),
        plannedAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const plannerOutput = {
        plannerMode: 'deterministic',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com/',
          goal: 'Test goal',
          strategy: 'baseline',
          estimated_steps: 2,
          steps: [],
          assertions: [],
        },
      };

      const plannedRow = {
        ...planningRow,
        status: 'planned',
        plannedAt: new Date('2026-11-28T10:00:02.000Z'),
        updatedAt: new Date('2026-11-28T10:00:02.000Z'),
        plannerOutput,
        statusHistory: [
          ...planningRow.statusHistory,
          {
            status: 'planned',
            timestamp: '2026-11-28T10:00:02.000Z',
            note: 'Test plan generated',
          },
        ],
      };

      const harness = createConditionalTransitionHarness(planningRow);
      harness.setExistingRow(planningRow);
      harness.setUpdateResult(1, plannedRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['planning'],
        status: 'planned',
        statusTransition: {
          status: 'planned',
          timestamp: '2026-11-28T10:00:02.000Z',
          note: 'Test plan generated',
        },
        plannerOutput,
        plannedAt: '2026-11-28T10:00:02.000Z',
        updatedAt: '2026-11-28T10:00:02.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('planned');
      expect(result.testRun.plannerOutput).toEqual(plannerOutput);
      expect(result.testRun.plannedAt).toBe('2026-11-28T10:00:02.000Z');
    });

    it('handles planned -> running transition with execution deadline', async () => {
      const plannedRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'planned',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:02.000Z'),
        plannedAt: new Date('2026-11-28T10:00:02.000Z'),
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: { plannerMode: 'deterministic', plan: {} },
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T10:00:02.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const runningRow = {
        ...plannedRow,
        status: 'running',
        startedAt: new Date('2026-11-28T10:00:03.000Z'),
        executionDeadlineAt: new Date('2026-11-28T10:00:48.000Z'),
        updatedAt: new Date('2026-11-28T10:00:03.000Z'),
        statusHistory: [
          ...plannedRow.statusHistory,
          { status: 'running', timestamp: '2026-11-28T10:00:03.000Z' },
        ],
      };

      const harness = createConditionalTransitionHarness(plannedRow);
      harness.setExistingRow(plannedRow);
      harness.setUpdateResult(1, runningRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['planned'],
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T10:00:03.000Z',
        },
        executionStartedAt: '2026-11-28T10:00:03.000Z',
        executionDeadlineAt: '2026-11-28T10:00:48.000Z',
        updatedAt: '2026-11-28T10:00:03.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('running');
      expect(result.testRun.executionStartedAt).toBe('2026-11-28T10:00:03.000Z');
      expect(result.testRun.executionDeadlineAt).toBe('2026-11-28T10:00:48.000Z');
    });

    it('allows transitions to failed from multiple source statuses', async () => {
      const planningRow = {
        id: 'run-123',
        goal: 'Test goal',
        targetUrl: 'https://example.com/',
        status: 'planning',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:01.000Z'),
        plannedAt: null,
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T10:00:01.000Z' },
        ],
        steps: [],
        assertions: [],
      };

      const failedRow = {
        ...planningRow,
        status: 'failed',
        completedAt: new Date('2026-11-28T10:00:02.000Z'),
        error: JSON.stringify({
          code: 'PLANNER_TIMEOUT',
          message: 'Planner timed out',
        }),
        updatedAt: new Date('2026-11-28T10:00:02.000Z'),
        statusHistory: [
          ...planningRow.statusHistory,
          {
            status: 'failed',
            timestamp: '2026-11-28T10:00:02.000Z',
            note: 'PLANNER_TIMEOUT',
          },
        ],
      };

      const harness = createConditionalTransitionHarness(planningRow);
      harness.setExistingRow(planningRow);
      harness.setUpdateResult(1, failedRow);

      const result = await harness.repo.transitionStatus('run-123', {
        expectedStatuses: ['planning', 'planned'],
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: '2026-11-28T10:00:02.000Z',
          note: 'PLANNER_TIMEOUT',
        },
        error: { code: 'PLANNER_TIMEOUT', message: 'Planner timed out' },
        failedAt: '2026-11-28T10:00:02.000Z',
        updatedAt: '2026-11-28T10:00:02.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('failed');
      expect(result.testRun.error?.code).toBe('PLANNER_TIMEOUT');
    });

    it('serializes concurrent transitionStatus calls via FOR UPDATE and preserves atomic statusHistory without relation includes', async () => {
      let row = {
        id: 'run-concurrent-non-terminal',
        goal: 'Concurrent non-terminal check',
        targetUrl: 'https://example.com/',
        status: 'queued',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        plannedAt: null as Date | null,
        startedAt: null as Date | null,
        executionDeadlineAt: null as Date | null,
        completedAt: null as Date | null,
        error: null as string | null,
        plannerOutput: null as unknown,
        executionResult: null as unknown,
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
        ],
      };

      const bothEntered = createDeferred<void>();
      const releaseFirst = createDeferred<void>();
      let enteredCount = 0;
      let lockQueue = Promise.resolve();
      let txCounter = 0;
      const txOptionsCalls: unknown[] = [];
      const findUniqueCalls: unknown[] = [];
      const updateManyCalls: unknown[] = [];

      const concurrentPrismaMock = {
        $transaction: vi.fn().mockImplementation(async (callback, txOptions) => {
          txOptionsCalls.push(txOptions);
          const callIndex = ++txCounter;
          enteredCount += 1;
          if (enteredCount === 2) {
            bothEntered.resolve();
          }
          await bothEntered.promise;

          let releaseLock!: () => void;
          const lockHeld = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          const previousLock = lockQueue;
          lockQueue = lockQueue.then(() => lockHeld);

          const txClient = {
            $queryRaw: vi.fn().mockImplementation(async () => {
              await previousLock;
              return [{ id: row.id }];
            }),
            testRun: {
              findUnique: vi.fn().mockImplementation(async (args) => {
                findUniqueCalls.push(args);
                return { ...row, statusHistory: [...row.statusHistory] };
              }),
              updateMany: vi.fn().mockImplementation(async (args) => {
                updateManyCalls.push(args);
                if (callIndex === 1) {
                  await releaseFirst.promise;
                }
                if (!args.where.status.in.includes(row.status)) {
                  return { count: 0 };
                }
                row = {
                  ...row,
                  status: args.data.status,
                  statusHistory: [...args.data.statusHistory],
                  updatedAt: args.data.updatedAt ?? row.updatedAt,
                };
                return { count: 1 };
              }),
            },
          };

          try {
            return await callback(txClient);
          } finally {
            releaseLock();
          }
        }),
      } as unknown as PrismaService;

      const concurrentRepo = new PrismaTestRunsRepository(concurrentPrismaMock);

      const firstPromise = concurrentRepo.transitionStatus(
        'run-concurrent-non-terminal',
        {
          expectedStatuses: ['queued'],
          status: 'planning',
          statusTransition: {
            status: 'planning',
            timestamp: '2026-11-28T10:00:01.000Z',
            note: 'first-worker',
          },
          updatedAt: '2026-11-28T10:00:01.000Z',
        },
      );

      const secondPromise = concurrentRepo.transitionStatus(
        'run-concurrent-non-terminal',
        {
          expectedStatuses: ['queued'],
          status: 'planning',
          statusTransition: {
            status: 'planning',
            timestamp: '2026-11-28T10:00:02.000Z',
            note: 'second-worker',
          },
          updatedAt: '2026-11-28T10:00:02.000Z',
        },
      );

      await bothEntered.promise;
      releaseFirst.resolve();

      const [firstResult, secondResult] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);

      expect(firstResult.transitioned).toBe(true);
      expect(secondResult.transitioned).toBe(false);
      expect(secondResult.outcome).toBe('status_mismatch');
      if (!secondResult.transitioned && secondResult.outcome !== 'not_found') {
        expect(secondResult.currentStatus).toBe('planning');
        expect(secondResult.testRun.statusHistory).toEqual([
          { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          {
            status: 'planning',
            timestamp: '2026-11-28T10:00:01.000Z',
            note: 'first-worker',
          },
        ]);
      }

      expect(txOptionsCalls).toEqual([
        { maxWait: 5_000, timeout: 15_000 },
        { maxWait: 5_000, timeout: 15_000 },
      ]);
      expect(updateManyCalls).toHaveLength(1);
      expect(findUniqueCalls).toEqual([
        { where: { id: 'run-concurrent-non-terminal' } },
        { where: { id: 'run-concurrent-non-terminal' } },
        { where: { id: 'run-concurrent-non-terminal' } },
      ]);
      expect(row.statusHistory).toHaveLength(2);
    });
  });

  describe('queueDeadlineAt, findExpiredPlannedRuns, and startExecution (M6C.13.7.4)', () => {
    function buildPrismaRow(overrides: Record<string, unknown> = {}) {
      return {
        id: 'run-queue-1',
        goal: 'Queue deadline test',
        targetUrl: 'https://example.com/',
        status: 'planned',
        createdAt: new Date('2026-12-06T10:00:00.000Z'),
        updatedAt: new Date('2026-12-06T10:00:01.000Z'),
        plannedAt: new Date('2026-12-06T10:00:01.000Z'),
        queueDeadlineAt: new Date('2026-12-06T10:10:01.000Z'),
        startedAt: null,
        executionDeadlineAt: null,
        completedAt: null,
        error: null,
        plannerOutput: null,
        executionResult: null,
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-06T10:00:00.000Z' },
          { status: 'planned', timestamp: '2026-12-06T10:00:01.000Z' },
        ],
        steps: [],
        assertions: [],
        ...overrides,
      };
    }

    it('findExpiredPlannedRuns queries status=planned, non-null queueDeadlineAt<=cutoff, ascending order, clamped limit, and maps ISO deadline', async () => {
      const now = '2026-12-06T10:15:00.000Z';
      const expiredRow = buildPrismaRow({
        id: 'expired-planned-1',
        queueDeadlineAt: new Date('2026-12-06T10:12:00.000Z'),
      });

      const findManySpy = vi
        .spyOn(prismaService.testRun, 'findMany')
        .mockResolvedValue([expiredRow]);

      const result = await repository.findExpiredPlannedRuns({
        now,
        limit: 250,
      });

      expect(findManySpy).toHaveBeenCalledWith({
        where: {
          status: 'planned',
          queueDeadlineAt: {
            not: null,
            lte: new Date(now),
          },
        },
        orderBy: {
          queueDeadlineAt: 'asc',
        },
        take: 100,
        include: {
          steps: { orderBy: { stepNumber: 'asc' } },
          assertions: true,
        },
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.id).toBe('expired-planned-1');
      expect(result[0]?.queueDeadlineAt).toBe('2026-12-06T10:12:00.000Z');
    });

    it('startExecution atomically transitions planned -> running and clears queueDeadlineAt when queueDeadlineAt > now or null', async () => {
      for (const initialDeadline of [
        new Date('2026-12-06T10:10:01.000Z'),
        null,
      ]) {
        const plannedRow = buildPrismaRow({
          id: initialDeadline ? 'run-valid-queue' : 'run-legacy-null-queue',
          queueDeadlineAt: initialDeadline,
        });
        const runningRow = buildPrismaRow({
          id: plannedRow.id,
          status: 'running',
          queueDeadlineAt: null,
          startedAt: new Date('2026-12-06T10:05:00.000Z'),
          executionDeadlineAt: new Date('2026-12-06T10:05:45.000Z'),
          updatedAt: new Date('2026-12-06T10:05:00.000Z'),
          statusHistory: [
            ...plannedRow.statusHistory,
            {
              status: 'running',
              timestamp: '2026-12-06T10:05:00.000Z',
              note: 'started',
            },
          ],
        });

        const txOptionsCalls: unknown[] = [];
        const updateManyMock = vi.fn().mockResolvedValue({ count: 1 });
        const findUniqueMock = vi
          .fn()
          .mockResolvedValueOnce(plannedRow)
          .mockResolvedValueOnce(runningRow);
        const queryRawMock = vi.fn().mockResolvedValue([{ id: plannedRow.id }]);

        const txPrisma = {
          $transaction: vi.fn(
            async (cb: (tx: unknown) => Promise<unknown>, opts: unknown) => {
              txOptionsCalls.push(opts);
              return cb({
                $queryRaw: queryRawMock,
                testRun: {
                  findUnique: findUniqueMock,
                  updateMany: updateManyMock,
                },
              });
            },
          ),
        } as unknown as PrismaService;

        const localRepo = new PrismaTestRunsRepository(txPrisma);
        const now = '2026-12-06T10:05:00.000Z';
        const result = await localRepo.startExecution(plannedRow.id, {
          now,
          executionStartedAt: now,
          executionDeadlineAt: '2026-12-06T10:05:45.000Z',
          runningStatusTransition: {
            status: 'running',
            timestamp: now,
            note: 'started',
          },
          expiredStatusTransition: {
            status: 'failed',
            timestamp: now,
            note: 'QUEUE_TIMEOUT',
          },
          expiredError: { code: 'QUEUE_TIMEOUT', message: 'Expired' },
        });

        expect(result.transitioned).toBe(true);
        expect(result.testRun?.status).toBe('running');
        expect(result.testRun?.queueDeadlineAt).toBeNull();
        expect(result.testRun?.executionDeadlineAt).toBe(
          '2026-12-06T10:05:45.000Z',
        );
        expect(txOptionsCalls).toEqual([{ maxWait: 5_000, timeout: 15_000 }]);
        expect(queryRawMock).toHaveBeenCalledOnce();
        expect(updateManyMock).toHaveBeenCalledWith({
          where: {
            id: plannedRow.id,
            status: 'planned',
            OR: [
              { queueDeadlineAt: null },
              { queueDeadlineAt: { gt: new Date(now) } },
            ],
          },
          data: expect.objectContaining({
            status: 'running',
            queueDeadlineAt: null,
            startedAt: new Date(now),
            executionDeadlineAt: new Date('2026-12-06T10:05:45.000Z'),
          }),
        });
      }
    });

    it('startExecution atomically transitions planned -> failed with QUEUE_TIMEOUT when queueDeadlineAt <= now', async () => {
      const now = '2026-12-06T10:10:01.000Z';
      const plannedRow = buildPrismaRow({
        id: 'run-expired-queue',
        queueDeadlineAt: new Date('2026-12-06T10:10:01.000Z'),
      });
      const failedRow = buildPrismaRow({
        id: 'run-expired-queue',
        status: 'failed',
        queueDeadlineAt: null,
        executionDeadlineAt: null,
        completedAt: new Date(now),
        updatedAt: new Date(now),
        error: JSON.stringify({
          code: 'QUEUE_TIMEOUT',
          message: 'Queue expired',
        }),
        statusHistory: [
          ...plannedRow.statusHistory,
          { status: 'failed', timestamp: now, note: 'QUEUE_TIMEOUT' },
        ],
      });

      const updateManyMock = vi.fn().mockResolvedValue({ count: 1 });
      const findUniqueMock = vi
        .fn()
        .mockResolvedValueOnce(plannedRow)
        .mockResolvedValueOnce(failedRow);

      const txPrisma = {
        $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            $queryRaw: vi.fn().mockResolvedValue([{ id: plannedRow.id }]),
            testRun: {
              findUnique: findUniqueMock,
              updateMany: updateManyMock,
            },
          }),
        ),
      } as unknown as PrismaService;

      const localRepo = new PrismaTestRunsRepository(txPrisma);
      const result = await localRepo.startExecution(plannedRow.id, {
        now,
        executionStartedAt: now,
        executionDeadlineAt: '2026-12-06T10:10:46.000Z',
        runningStatusTransition: {
          status: 'running',
          timestamp: now,
          note: 'started',
        },
        expiredStatusTransition: {
          status: 'failed',
          timestamp: now,
          note: 'QUEUE_TIMEOUT',
        },
        expiredError: { code: 'QUEUE_TIMEOUT', message: 'Queue expired' },
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('queue_expired');
      expect(result.testRun?.status).toBe('failed');
      expect(result.testRun?.queueDeadlineAt).toBeNull();
      expect(result.testRun?.executionDeadlineAt).toBeNull();
      expect(result.testRun?.error).toEqual({
        code: 'QUEUE_TIMEOUT',
        message: 'Queue expired',
      });
      expect(updateManyMock).toHaveBeenCalledWith({
        where: {
          id: plannedRow.id,
          status: 'planned',
          queueDeadlineAt: {
            not: null,
            lte: new Date(now),
          },
        },
        data: expect.objectContaining({
          status: 'failed',
          queueDeadlineAt: null,
          executionDeadlineAt: null,
          completedAt: new Date(now),
        }),
      });
    });

    it('serializes concurrent startExecution and recover transitionStatus under FOR UPDATE lock with single winner', async () => {
      let row = buildPrismaRow({
        id: 'run-concurrent-queue-race',
        queueDeadlineAt: new Date('2026-12-06T10:00:05.000Z'),
      });
      let lockQueue = Promise.resolve();
      const firstStarted = createDeferred<void>();
      const releaseFirst = createDeferred<void>();
      let txCount = 0;

      const concurrentPrisma = {
        $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
          const previous = lockQueue;
          let releaseLock!: () => void;
          lockQueue = new Promise<void>((res) => {
            releaseLock = res;
          });
          await previous;

          txCount += 1;
          const callNo = txCount;
          if (callNo === 1) {
            firstStarted.resolve();
            await releaseFirst.promise;
          }

          const txClient = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: row.id }]),
            testRun: {
              findUnique: vi.fn().mockImplementation(async () => ({ ...row })),
              updateMany: vi.fn().mockImplementation(async (args: any) => {
                const expectedStatuses = Array.isArray(args.where.status?.in)
                  ? args.where.status.in
                  : [args.where.status];
                if (!expectedStatuses.includes(row.status)) {
                  return { count: 0 };
                }
                row = {
                  ...row,
                  status: args.data.status,
                  queueDeadlineAt:
                    args.data.queueDeadlineAt !== undefined
                      ? args.data.queueDeadlineAt
                      : row.queueDeadlineAt,
                  executionDeadlineAt:
                    args.data.executionDeadlineAt !== undefined
                      ? args.data.executionDeadlineAt
                      : row.executionDeadlineAt,
                  completedAt:
                    args.data.completedAt !== undefined
                      ? args.data.completedAt
                      : row.completedAt,
                  error:
                    args.data.error !== undefined ? args.data.error : row.error,
                  statusHistory: [...args.data.statusHistory],
                  updatedAt: args.data.updatedAt ?? row.updatedAt,
                };
                return { count: 1 };
              }),
            },
          };

          try {
            return await cb(txClient);
          } finally {
            releaseLock();
          }
        }),
      } as unknown as PrismaService;

      const concurrentRepo = new PrismaTestRunsRepository(concurrentPrisma);
      const recoverNow = '2026-12-06T10:00:10.000Z';

      const recoveryPromise = concurrentRepo.transitionStatus(row.id, {
        expectedStatuses: ['planned'],
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: recoverNow,
          note: 'QUEUE_TIMEOUT (periodic_recovery)',
        },
        error: { code: 'QUEUE_TIMEOUT', message: 'Expired in queue' },
        updatedAt: recoverNow,
        queueDeadlineAt: null,
        executionDeadlineAt: null,
        completedAt: recoverNow,
        failedAt: recoverNow,
      });

      await firstStarted.promise;

      const startPromise = concurrentRepo.startExecution(row.id, {
        now: recoverNow,
        executionStartedAt: recoverNow,
        executionDeadlineAt: '2026-12-06T10:00:55.000Z',
        runningStatusTransition: {
          status: 'running',
          timestamp: recoverNow,
          note: 'started',
        },
        expiredStatusTransition: {
          status: 'failed',
          timestamp: recoverNow,
          note: 'QUEUE_TIMEOUT',
        },
        expiredError: { code: 'QUEUE_TIMEOUT', message: 'Expired in queue' },
      });

      releaseFirst.resolve();

      const [recoverRes, startRes] = await Promise.all([
        recoveryPromise,
        startPromise,
      ]);

      expect(recoverRes.transitioned).toBe(true);
      expect(startRes.transitioned).toBe(false);
      expect(startRes.outcome).toBe('status_mismatch');
      if (!startRes.transitioned && startRes.outcome === 'status_mismatch') {
        expect(startRes.currentStatus).toBe('failed');
      }
      expect(row.statusHistory).toHaveLength(3);
    });
  });
});


