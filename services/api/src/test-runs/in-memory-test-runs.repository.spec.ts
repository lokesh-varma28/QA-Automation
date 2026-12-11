import { describe, expect, it } from 'vitest';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import type { ExecutionResult } from './test-runs.types.js';

function makeExecutionResult(
  workerId: string,
  status: 'passed' | 'failed',
): ExecutionResult {
  return {
    workerId,
    status,
    startedAt: '2026-11-28T00:00:02.000Z',
    endedAt: '2026-11-28T00:00:05.000Z',
    durationMs: 3000,
    finalUrl: 'https://example.com/',
    httpStatus: status === 'passed' ? 200 : 500,
    pageTitle: 'Example',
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
        ? { code: 'EXECUTION_FAILED', message: 'Failed' }
        : null,
  };
}

describe('InMemoryTestRunsRepository', () => {
  it('generates unique IDs, stores transitions, and lists newest-first', async () => {
    const repository = new InMemoryTestRunsRepository();

    const first = await repository.create({
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify user login flow',
      status: 'queued',
      statusHistory: [{ status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' }],
      createdAt: '2026-11-28T00:00:00.000Z',
    });

    const second = await repository.create({
      websiteUrl: 'https://example.org/',
      testGoal: 'Verify checkout form validation',
      status: 'queued',
      statusHistory: [{ status: 'queued', timestamp: '2026-11-28T00:01:00.000Z' }],
      createdAt: '2026-11-28T00:01:00.000Z',
    });

    expect(first.id).not.toBe(second.id);

    await repository.updateStatus(first.id, {
      status: 'planning',
      statusTransition: {
        status: 'planning',
        timestamp: '2026-11-28T00:00:01.000Z',
      },
      updatedAt: '2026-11-28T00:00:01.000Z',
    });

    const foundFirst = await repository.findById(first.id);
    expect(foundFirst?.status).toBe('planning');
    expect(foundFirst?.statusHistory).toHaveLength(2);

    // Mutating returned object must not affect stored state.
    foundFirst!.status = 'failed';
    const reReadFirst = await repository.findById(first.id);
    expect(reReadFirst?.status).toBe('planning');

    const all = await repository.findAll();
    expect(all.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(await repository.findById('missing-id')).toBeNull();
  });

  describe('transitionStatus', () => {
    it('transitions when current status matches one of expectedStatuses', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify conditional transition',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T00:00:01.000Z',
        },
        updatedAt: '2026-11-28T00:00:01.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.outcome).toBe('transitioned');
      expect(result.testRun.status).toBe('planning');
      expect(result.testRun.statusHistory).toHaveLength(2);
    });

    it('rejects transition when current status does not match expectedStatuses', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify status mismatch rejection',
        status: 'planning',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T00:00:01.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T00:00:02.000Z',
        },
        updatedAt: '2026-11-28T00:00:02.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('status_mismatch');
      if (!result.transitioned && result.outcome !== 'not_found') {
        expect(result.currentStatus).toBe('planning');
      }

      const unchanged = await repository.findById(created.id);
      expect(unchanged?.statusHistory).toHaveLength(2);
    });

    it('returns not_found for missing test run', async () => {
      const repository = new InMemoryTestRunsRepository();
      const result = await repository.transitionStatus('missing-id', {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: '2026-11-28T00:00:01.000Z',
        },
        updatedAt: '2026-11-28T00:00:01.000Z',
      });

      expect(result.transitioned).toBe(false);
      expect(result.outcome).toBe('not_found');
      expect(result.testRun).toBeNull();
    });

    it('prevents concurrent non-terminal transitions from overwriting terminal status', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify terminal status protection',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      await repository.updateStatus(created.id, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T00:00:01.000Z',
        },
        updatedAt: '2026-11-28T00:00:01.000Z',
      });

      // Terminal transition wins
      const terminalResult = await repository.transitionToTerminalStatus(
        created.id,
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T00:00:05.000Z',
          },
          updatedAt: '2026-11-28T00:00:05.000Z',
          completedAt: '2026-11-28T00:00:05.000Z',
          failedAt: null,
        },
      );
      expect(terminalResult.transitioned).toBe(true);

      // Late non-terminal transition is rejected
      const lateTransition = await repository.transitionStatus(created.id, {
        expectedStatuses: ['running'],
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T00:00:06.000Z',
          note: 'Late update',
        },
        updatedAt: '2026-11-28T00:00:06.000Z',
      });

      expect(lateTransition.transitioned).toBe(false);
      expect(lateTransition.outcome).toBe('status_mismatch');
      if (!lateTransition.transitioned && lateTransition.outcome !== 'not_found') {
        expect(lateTransition.currentStatus).toBe('passed');
      }

      const persisted = await repository.findById(created.id);
      expect(persisted?.status).toBe('passed');
      expect(persisted?.statusHistory).toHaveLength(3);
    });

    it('handles planning -> planned transition with planner output', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify planner output persistence',
        status: 'planning',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T00:00:01.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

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

      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['planning'],
        status: 'planned',
        statusTransition: {
          status: 'planned',
          timestamp: '2026-11-28T00:00:02.000Z',
          note: 'Test plan generated',
        },
        plannerOutput,
        plannedAt: '2026-11-28T00:00:02.000Z',
        updatedAt: '2026-11-28T00:00:02.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('planned');
      expect(result.testRun.plannerOutput).toEqual(plannerOutput);
      expect(result.testRun.plannedAt).toBe('2026-11-28T00:00:02.000Z');
    });

    it('handles planned -> running transition with execution deadline', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify execution deadline persistence',
        status: 'planned',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
          { status: 'planned', timestamp: '2026-11-28T00:00:01.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['planned'],
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T00:00:02.000Z',
        },
        executionStartedAt: '2026-11-28T00:00:02.000Z',
        executionDeadlineAt: '2026-11-28T00:00:47.000Z',
        updatedAt: '2026-11-28T00:00:02.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('running');
      expect(result.testRun.executionStartedAt).toBe('2026-11-28T00:00:02.000Z');
      expect(result.testRun.executionDeadlineAt).toBe('2026-11-28T00:00:47.000Z');
    });

    it('allows transitions to failed from multiple source statuses', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify multi-source failure transition',
        status: 'planning',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
          { status: 'planning', timestamp: '2026-11-28T00:00:01.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      const result = await repository.transitionStatus(created.id, {
        expectedStatuses: ['planning', 'planned'],
        status: 'failed',
        statusTransition: {
          status: 'failed',
          timestamp: '2026-11-28T00:00:02.000Z',
          note: 'PLANNER_TIMEOUT',
        },
        error: { code: 'PLANNER_TIMEOUT', message: 'Planner timed out' },
        failedAt: '2026-11-28T00:00:02.000Z',
        updatedAt: '2026-11-28T00:00:02.000Z',
      });

      expect(result.transitioned).toBe(true);
      expect(result.testRun.status).toBe('failed');
      expect(result.testRun.error?.code).toBe('PLANNER_TIMEOUT');
    });
  });

  describe('transitionToTerminalStatus', () => {
    it('allows only one concurrent terminal transition to succeed and preserves winner state and statusHistory', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Verify atomic terminal transition',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });
      await repository.updateStatus(created.id, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-11-28T00:00:01.000Z',
        },
        executionStartedAt: '2026-11-28T00:00:01.000Z',
        updatedAt: '2026-11-28T00:00:01.000Z',
      });

      const winnerResult = makeExecutionResult('worker-winner', 'passed');
      const [firstAttempt, secondAttempt] = await Promise.all([
        repository.transitionToTerminalStatus(created.id, {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T00:00:05.000Z',
            note: 'winner-callback',
          },
          executionResult: winnerResult,
          error: null,
          updatedAt: '2026-11-28T00:00:05.000Z',
          completedAt: '2026-11-28T00:00:05.000Z',
          failedAt: null,
        }),
        repository.transitionToTerminalStatus(created.id, {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T00:00:06.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: {
            code: 'EXECUTION_TIMEOUT',
            message: 'Timed out',
          },
          updatedAt: '2026-11-28T00:00:06.000Z',
          completedAt: '2026-11-28T00:00:06.000Z',
          failedAt: '2026-11-28T00:00:06.000Z',
        }),
      ]);

      expect(firstAttempt.transitioned).toBe(true);
      expect(firstAttempt.outcome).toBe('transitioned');
      expect(secondAttempt.transitioned).toBe(false);
      expect(secondAttempt.outcome).toBe('already_terminal');
      if (!secondAttempt.transitioned && secondAttempt.outcome !== 'not_found') {
        expect(secondAttempt.currentStatus).toBe('passed');
        expect(secondAttempt.testRun.executionResult).toEqual(winnerResult);
      }

      const persisted = await repository.findById(created.id);
      expect(persisted?.status).toBe('passed');
      expect(persisted?.executionResult).toEqual(winnerResult);
      expect(persisted?.error).toBeNull();
      expect(persisted?.failedAt).toBeNull();
      expect(persisted?.executionDeadlineAt).toBeNull();
      expect(persisted?.completedAt).toBe('2026-11-28T00:00:05.000Z');
      expect(persisted?.statusHistory).toEqual([
        { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
        { status: 'running', timestamp: '2026-11-28T00:00:01.000Z' },
        {
          status: 'passed',
          timestamp: '2026-11-28T00:00:05.000Z',
          note: 'winner-callback',
        },
      ]);
    });

    it('returns not_found for unknown runs and not_eligible for non-running runs without mutating state', async () => {
      const repository = new InMemoryTestRunsRepository();
      const missingResult = await repository.transitionToTerminalStatus(
        'missing-id',
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T00:00:05.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: { code: 'EXECUTION_TIMEOUT', message: 'Timed out' },
          updatedAt: '2026-11-28T00:00:05.000Z',
          completedAt: '2026-11-28T00:00:05.000Z',
          failedAt: '2026-11-28T00:00:05.000Z',
        },
      );
      expect(missingResult).toEqual({
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      });

      const plannedRun = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Check non-running rejection',
        status: 'planned',
        statusHistory: [
          { status: 'planned', timestamp: '2026-11-28T00:00:00.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });

      const rejected = await repository.transitionToTerminalStatus(
        plannedRun.id,
        {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T00:00:05.000Z',
          },
          executionResult: makeExecutionResult('worker-1', 'passed'),
          error: null,
          updatedAt: '2026-11-28T00:00:05.000Z',
          completedAt: '2026-11-28T00:00:05.000Z',
          failedAt: null,
        },
      );

      expect(rejected.transitioned).toBe(false);
      expect(rejected.outcome).toBe('not_eligible');
      if (!rejected.transitioned && rejected.outcome !== 'not_found') {
        expect(rejected.currentStatus).toBe('planned');
      }

      const unchanged = await repository.findById(plannedRun.id);
      expect(unchanged?.status).toBe('planned');
      expect(unchanged?.executionResult).toBeNull();
      expect(unchanged?.statusHistory).toHaveLength(1);
    });

    it('rejects non-terminal statuses at runtime', async () => {
      const repository = new InMemoryTestRunsRepository();
      await expect(
        repository.transitionToTerminalStatus('any-id', {
          status: 'running' as 'passed',
          statusTransition: {
            status: 'running',
            timestamp: '2026-11-28T00:00:05.000Z',
          },
          updatedAt: '2026-11-28T00:00:05.000Z',
        }),
      ).rejects.toThrow('Invalid terminal status');
    });
  });

  describe('executionDeadlineAt and findExpiredRunningRuns', () => {
    it('persists executionDeadlineAt, clears it on terminal transition, and finds only bounded expired running runs', async () => {
      const repository = new InMemoryTestRunsRepository();
      const createRunning = async (
        url: string,
        deadlineAt: string | null,
      ) => {
        const created = await repository.create({
          websiteUrl: url,
          testGoal: 'Check deadline query',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T00:00:00.000Z' },
          ],
          createdAt: '2026-11-28T00:00:00.000Z',
        });
        return repository.updateStatus(created.id, {
          status: 'running',
          statusTransition: {
            status: 'running',
            timestamp: '2026-11-28T00:00:01.000Z',
          },
          executionStartedAt: '2026-11-28T00:00:01.000Z',
          executionDeadlineAt: deadlineAt,
          updatedAt: '2026-11-28T00:00:01.000Z',
        });
      };

      const olderExpired = await createRunning(
        'https://older.example.com/',
        '2026-11-28T00:00:10.000Z',
      );
      const newerExpired = await createRunning(
        'https://newer.example.com/',
        '2026-11-28T00:00:20.000Z',
      );
      const exactBoundary = await createRunning(
        'https://boundary.example.com/',
        '2026-11-28T00:00:30.000Z',
      );
      await createRunning(
        'https://future.example.com/',
        '2026-11-28T00:01:00.000Z',
      );
      await createRunning('https://no-deadline.example.com/', null);

      const plannedWithPastTime = await repository.create({
        websiteUrl: 'https://planned.example.com/',
        testGoal: 'Planned run should not be recovered',
        status: 'planned',
        statusHistory: [
          { status: 'planned', timestamp: '2026-11-28T00:00:00.000Z' },
        ],
        createdAt: '2026-11-28T00:00:00.000Z',
      });
      expect(plannedWithPastTime.executionDeadlineAt).toBeNull();

      const expiredBatch = await repository.findExpiredRunningRuns({
        now: '2026-11-28T00:00:30.000Z',
        limit: 2,
      });
      expect(expiredBatch.map((r) => r.id)).toEqual([
        olderExpired.id,
        newerExpired.id,
      ]);

      const allExpired = await repository.findExpiredRunningRuns({
        now: '2026-11-28T00:00:30.000Z',
        limit: 10,
      });
      expect(allExpired.map((r) => r.id)).toEqual([
        olderExpired.id,
        newerExpired.id,
        exactBoundary.id,
      ]);

      const transitioned = await repository.transitionToTerminalStatus(
        olderExpired.id,
        {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T00:00:35.000Z',
            note: 'EXECUTION_TIMEOUT',
          },
          error: { code: 'EXECUTION_TIMEOUT', message: 'Expired' },
          updatedAt: '2026-11-28T00:00:35.000Z',
          completedAt: '2026-11-28T00:00:35.000Z',
          failedAt: '2026-11-28T00:00:35.000Z',
        },
      );
      expect(transitioned.transitioned).toBe(true);
      expect(transitioned.testRun?.executionDeadlineAt).toBeNull();
    });
  });

  describe('queueDeadlineAt, findExpiredPlannedRuns, and startExecution (M6C.13.7.4)', () => {
    it('finds only expired planned runs with non-null queueDeadlineAt <= now, ordered ascending and bounded', async () => {
      const repository = new InMemoryTestRunsRepository();
      const createPlanned = async (
        websiteUrl: string,
        queueDeadlineAt: string | null,
      ) => {
        const created = await repository.create({
          websiteUrl,
          testGoal: 'Check queue recovery query',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-12-06T00:00:00.000Z' },
          ],
          createdAt: '2026-12-06T00:00:00.000Z',
        });
        return repository.updateStatus(created.id, {
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: '2026-12-06T00:00:01.000Z',
          },
          plannedAt: '2026-12-06T00:00:01.000Z',
          queueDeadlineAt,
          updatedAt: '2026-12-06T00:00:01.000Z',
        });
      };

      const olderExpired = await createPlanned(
        'https://older-planned.example.com/',
        '2026-12-06T00:00:10.000Z',
      );
      const newerExpired = await createPlanned(
        'https://newer-planned.example.com/',
        '2026-12-06T00:00:20.000Z',
      );
      const exactBoundary = await createPlanned(
        'https://boundary-planned.example.com/',
        '2026-12-06T00:00:30.000Z',
      );
      await createPlanned(
        'https://future-planned.example.com/',
        '2026-12-06T00:01:00.000Z',
      );
      await createPlanned('https://legacy-null-planned.example.com/', null);

      await repository.create({
        websiteUrl: 'https://queued-run.example.com/',
        testGoal: 'Queued excluded',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-06T00:00:00.000Z' },
        ],
        createdAt: '2026-12-06T00:00:00.000Z',
      });

      const expiredRunning = await createPlanned(
        'https://running-excluded.example.com/',
        '2026-12-06T00:00:05.000Z',
      );
      const movedToRunning = await repository.updateStatus(expiredRunning.id, {
        status: 'running',
        statusTransition: {
          status: 'running',
          timestamp: '2026-12-06T00:00:04.000Z',
        },
        executionStartedAt: '2026-12-06T00:00:04.000Z',
        executionDeadlineAt: '2026-12-06T00:00:49.000Z',
        updatedAt: '2026-12-06T00:00:04.000Z',
      });
      expect(movedToRunning.queueDeadlineAt).toBeNull();

      const expiredBatch = await repository.findExpiredPlannedRuns({
        now: '2026-12-06T00:00:30.000Z',
        limit: 2,
      });
      expect(expiredBatch.map((r) => r.id)).toEqual([
        olderExpired.id,
        newerExpired.id,
      ]);

      const allExpired = await repository.findExpiredPlannedRuns({
        now: '2026-12-06T00:00:30.000Z',
        limit: 10,
      });
      expect(allExpired.map((r) => r.id)).toEqual([
        olderExpired.id,
        newerExpired.id,
        exactBoundary.id,
      ]);
    });

    it('startExecution atomically expires overdue planned runs and clears queueDeadlineAt when starting valid/legacy runs', async () => {
      const repository = new InMemoryTestRunsRepository();
      const seedPlanned = async (queueDeadlineAt: string | null) => {
        const created = await repository.create({
          websiteUrl: 'https://example.com/',
          testGoal: 'Verify startExecution',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-12-06T10:00:00.000Z' },
          ],
          createdAt: '2026-12-06T10:00:00.000Z',
        });
        return repository.updateStatus(created.id, {
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: '2026-12-06T10:00:01.000Z',
          },
          plannedAt: '2026-12-06T10:00:01.000Z',
          queueDeadlineAt,
          updatedAt: '2026-12-06T10:00:01.000Z',
        });
      };

      const validPlanned = await seedPlanned('2026-12-06T10:05:00.000Z');
      const legacyPlanned = await seedPlanned(null);
      const expiredPlanned = await seedPlanned('2026-12-06T10:02:00.000Z');

      const started = await repository.startExecution(validPlanned.id, {
        now: '2026-12-06T10:02:00.000Z',
        executionStartedAt: '2026-12-06T10:02:00.000Z',
        executionDeadlineAt: '2026-12-06T10:02:45.000Z',
        runningStatusTransition: {
          status: 'running',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'started',
        },
        expiredStatusTransition: {
          status: 'failed',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'QUEUE_TIMEOUT',
        },
        expiredError: { code: 'QUEUE_TIMEOUT', message: 'Expired' },
      });
      expect(started.transitioned).toBe(true);
      expect(started.testRun?.status).toBe('running');
      expect(started.testRun?.queueDeadlineAt).toBeNull();
      expect(started.testRun?.executionDeadlineAt).toBe(
        '2026-12-06T10:02:45.000Z',
      );

      const legacyStarted = await repository.startExecution(legacyPlanned.id, {
        now: '2026-12-06T10:02:00.000Z',
        executionStartedAt: '2026-12-06T10:02:00.000Z',
        executionDeadlineAt: '2026-12-06T10:02:45.000Z',
        runningStatusTransition: {
          status: 'running',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'legacy-started',
        },
        expiredStatusTransition: {
          status: 'failed',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'QUEUE_TIMEOUT',
        },
        expiredError: { code: 'QUEUE_TIMEOUT', message: 'Expired' },
      });
      expect(legacyStarted.transitioned).toBe(true);
      expect(legacyStarted.testRun?.status).toBe('running');
      expect(legacyStarted.testRun?.queueDeadlineAt).toBeNull();

      const expiredResult = await repository.startExecution(expiredPlanned.id, {
        now: '2026-12-06T10:02:00.000Z',
        executionStartedAt: '2026-12-06T10:02:00.000Z',
        executionDeadlineAt: '2026-12-06T10:02:45.000Z',
        runningStatusTransition: {
          status: 'running',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'started',
        },
        expiredStatusTransition: {
          status: 'failed',
          timestamp: '2026-12-06T10:02:00.000Z',
          note: 'QUEUE_TIMEOUT',
        },
        expiredError: { code: 'QUEUE_TIMEOUT', message: 'Expired' },
      });
      expect(expiredResult.transitioned).toBe(false);
      expect(expiredResult.outcome).toBe('queue_expired');
      expect(expiredResult.testRun?.status).toBe('failed');
      expect(expiredResult.testRun?.error?.code).toBe('QUEUE_TIMEOUT');
      expect(expiredResult.testRun?.queueDeadlineAt).toBeNull();
      expect(expiredResult.testRun?.executionDeadlineAt).toBeNull();
      expect(expiredResult.testRun?.completedAt).toBe('2026-12-06T10:02:00.000Z');
      expect(expiredResult.testRun?.failedAt).toBe('2026-12-06T10:02:00.000Z');
    });

    it('clears queueDeadlineAt during terminal transitions including allowFromPlanned callbacks', async () => {
      const repository = new InMemoryTestRunsRepository();
      const created = await repository.create({
        websiteUrl: 'https://example.com/',
        testGoal: 'Callback clears queueDeadlineAt',
        status: 'queued',
        statusHistory: [
          { status: 'queued', timestamp: '2026-12-06T10:00:00.000Z' },
        ],
        createdAt: '2026-12-06T10:00:00.000Z',
      });
      await repository.updateStatus(created.id, {
        status: 'planned',
        statusTransition: {
          status: 'planned',
          timestamp: '2026-12-06T10:00:01.000Z',
        },
        plannedAt: '2026-12-06T10:00:01.000Z',
        queueDeadlineAt: '2026-12-06T10:10:01.000Z',
        updatedAt: '2026-12-06T10:00:01.000Z',
      });

      const terminal = await repository.transitionToTerminalStatus(created.id, {
        status: 'passed',
        statusTransition: {
          status: 'passed',
          timestamp: '2026-12-06T10:00:05.000Z',
          note: 'passed',
        },
        updatedAt: '2026-12-06T10:00:05.000Z',
        completedAt: '2026-12-06T10:00:05.000Z',
        failedAt: null,
        allowFromPlanned: true,
      });

      expect(terminal.transitioned).toBe(true);
      expect(terminal.testRun?.queueDeadlineAt).toBeNull();
      expect(terminal.testRun?.executionDeadlineAt).toBeNull();
    });
  });
});
