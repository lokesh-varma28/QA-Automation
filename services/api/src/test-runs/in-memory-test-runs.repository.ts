import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { cloneTestRunRecord } from './dto/test-run-response.dto.js';
import {
  assertValidTerminalTransitionInput,
  isNonTerminalTestRunStatus,
  isTerminalTestRunStatus,
  type CreateTestRunPersistenceInput,
  type FindExpiredPlannedRunsInput,
  type FindExpiredRunningRunsInput,
  type NonTerminalTestRunStatus,
  type NonTerminalTransitionPersistenceInput,
  type StartExecutionPersistenceInput,
  type StartExecutionResult,
  type TerminalTransitionPersistenceInput,
  type TestRunsRepository,
  type TransitionStatusResult,
  type TransitionToTerminalStatusResult,
  type UpdateTestRunPersistenceInput,
} from './test-runs.repository.js';
import type { TestRunRecord } from './test-runs.types.js';

/**
 * Development in-memory repository for test runs.
 * NOTE: All stored test runs, planner outputs, and execution summaries live only in
 * process memory and disappear when the NestJS API process restarts.
 */
@Injectable()
export class InMemoryTestRunsRepository implements TestRunsRepository {
  private readonly store = new Map<string, TestRunRecord>();

  async create(input: CreateTestRunPersistenceInput): Promise<TestRunRecord> {
    const id = randomUUID();
    const record: TestRunRecord = {
      id,
      websiteUrl: input.websiteUrl,
      testGoal: input.testGoal,
      status: input.status,
      statusHistory: input.statusHistory.map((item) => ({ ...item })),
      plannerOutput: null,
      executionResult: null,
      error: null,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      plannedAt: null,
      queueDeadlineAt: null,
      executionStartedAt: null,
      executionDeadlineAt: null,
      completedAt: null,
      failedAt: null,
    };

    this.store.set(id, cloneTestRunRecord(record));
    return cloneTestRunRecord(record);
  }

  async updateStatus(
    id: string,
    input: UpdateTestRunPersistenceInput,
  ): Promise<TestRunRecord> {
    const existing = this.store.get(id);
    if (!existing) {
      throw new Error(`TestRun "${id}" not found in repository`);
    }

    const updated = this.applyStatusUpdate(existing, input);

    this.store.set(id, cloneTestRunRecord(updated));
    return cloneTestRunRecord(updated);
  }

  /**
   * Conditionally transitions to a non-terminal status when current status matches one of expectedStatuses.
   * Synchronously checks and updates without yielding, ensuring atomic semantics in the in-memory store.
   */
  async transitionStatus(
    id: string,
    input: NonTerminalTransitionPersistenceInput,
  ): Promise<TransitionStatusResult> {
    const existing = this.store.get(id);
    if (!existing) {
      return {
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      };
    }

    // Check if current status is one of the expected statuses
    const isExpectedStatus = input.expectedStatuses.some(
      (expected) => expected === existing.status,
    );

    if (!isExpectedStatus) {
      return {
        transitioned: false,
        outcome: 'status_mismatch',
        currentStatus: existing.status,
        testRun: cloneTestRunRecord(existing),
      };
    }

    // Perform the transition
    const updated = this.applyStatusUpdate(existing, input);

    this.store.set(id, cloneTestRunRecord(updated));
    return {
      transitioned: true,
      outcome: 'transitioned',
      testRun: cloneTestRunRecord(updated),
    };
  }

  private applyStatusUpdate(
    existing: TestRunRecord,
    input: UpdateTestRunPersistenceInput,
  ): TestRunRecord {
    return {
      ...cloneTestRunRecord(existing),
      status: input.status,
      statusHistory: [
        ...existing.statusHistory.map((item) => ({ ...item })),
        { ...input.statusTransition },
      ],
      plannerOutput:
        input.plannerOutput !== undefined
          ? input.plannerOutput
          : existing.plannerOutput,
      executionResult:
        input.executionResult !== undefined
          ? input.executionResult
          : existing.executionResult,
      error: input.error !== undefined ? input.error : existing.error,
      updatedAt: input.updatedAt,
      plannedAt:
        input.plannedAt !== undefined ? input.plannedAt : existing.plannedAt,
      queueDeadlineAt:
        input.queueDeadlineAt !== undefined
          ? input.queueDeadlineAt
          : input.status === 'running' || isTerminalTestRunStatus(input.status)
            ? null
            : existing.queueDeadlineAt,
      executionStartedAt:
        input.executionStartedAt !== undefined
          ? input.executionStartedAt
          : existing.executionStartedAt,
      executionDeadlineAt:
        input.executionDeadlineAt !== undefined
          ? input.executionDeadlineAt
          : isTerminalTestRunStatus(input.status)
            ? null
            : existing.executionDeadlineAt,
      completedAt:
        input.completedAt !== undefined
          ? input.completedAt
          : existing.completedAt,
      failedAt:
        input.failedAt !== undefined ? input.failedAt : existing.failedAt,
    };
  }

  /**
   * Synchronously checks and transitions a test run to a terminal status.
   * By default, only 'running' status can transition to terminal.
   * When allowFromPlanned is true (authenticated callbacks only), 'planned' is also eligible.
   * This ensures atomic single-winner semantics matching PrismaTestRunsRepository.
   */
  async transitionToTerminalStatus(
    id: string,
    input: TerminalTransitionPersistenceInput,
  ): Promise<TransitionToTerminalStatusResult> {
    assertValidTerminalTransitionInput(input);

    const existing = this.store.get(id);
    if (!existing) {
      return {
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      };
    }

    const allowedStatuses = input.allowFromPlanned
      ? ['running', 'planned']
      : ['running'];
    const isEligible = allowedStatuses.includes(existing.status);

    if (!isEligible) {
      return {
        transitioned: false,
        outcome: isTerminalTestRunStatus(existing.status)
          ? 'already_terminal'
          : 'not_eligible',
        currentStatus: existing.status,
        testRun: cloneTestRunRecord(existing),
      };
    }

    const nextCompletedAt =
      input.completedAt !== undefined
        ? (input.completedAt ?? (input.failedAt || null))
        : input.failedAt
          ? input.failedAt
          : existing.completedAt;

    const nextFailedAt =
      input.status === 'passed'
        ? null
        : input.failedAt !== undefined
          ? (input.failedAt ?? nextCompletedAt)
          : (nextCompletedAt ?? existing.failedAt);

    // If transitioning from planned, we never persisted executionStartedAt, so preserve null
    const nextExecutionStartedAt =
      existing.status === 'planned' ? null : existing.executionStartedAt;

    // Build status transition note with recovery context if needed
    let transitionNote = input.statusTransition.note;
    if (existing.status === 'planned' && input.allowFromPlanned) {
      transitionNote =
        transitionNote +
        ' (recovered from planned; planned->running database transition failed after worker accepted job)';
    }

    const updated: TestRunRecord = {
      ...cloneTestRunRecord(existing),
      status: input.status,
      statusHistory: [
        ...existing.statusHistory.map((item) => ({ ...item })),
        {
          ...input.statusTransition,
          note: transitionNote,
        },
      ],
      executionResult:
        input.executionResult !== undefined
          ? input.executionResult
          : existing.executionResult,
      error: input.error !== undefined ? input.error : existing.error,
      updatedAt: input.updatedAt,
      queueDeadlineAt: null,
      executionStartedAt: nextExecutionStartedAt,
      executionDeadlineAt: null,
      completedAt: nextCompletedAt,
      failedAt: nextFailedAt,
    };

    this.store.set(id, cloneTestRunRecord(updated));
    return {
      transitioned: true,
      outcome: 'transitioned',
      testRun: cloneTestRunRecord(updated),
    };
  }

  /**
   * Synchronously verifies status='planned' and queueDeadlineAt > now before
   * transitioning either to 'running' or, if expired, to 'failed' (QUEUE_TIMEOUT).
   */
  async startExecution(
    id: string,
    input: StartExecutionPersistenceInput,
  ): Promise<StartExecutionResult> {
    const existing = this.store.get(id);
    if (!existing) {
      return {
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      };
    }

    if (existing.status !== 'planned') {
      return {
        transitioned: false,
        outcome: 'status_mismatch',
        currentStatus: existing.status,
        testRun: cloneTestRunRecord(existing),
      };
    }

    const nowMs = Date.parse(input.now);
    const queueDeadlineMs = existing.queueDeadlineAt
      ? Date.parse(existing.queueDeadlineAt)
      : Number.NaN;

    if (
      existing.queueDeadlineAt !== null &&
      Number.isFinite(queueDeadlineMs) &&
      queueDeadlineMs <= nowMs
    ) {
      const expired = this.applyStatusUpdate(existing, {
        status: 'failed',
        statusTransition: input.expiredStatusTransition,
        error: { ...input.expiredError },
        updatedAt: input.now,
        queueDeadlineAt: null,
        executionDeadlineAt: null,
        completedAt: input.now,
        failedAt: input.now,
      });

      this.store.set(id, cloneTestRunRecord(expired));
      return {
        transitioned: false,
        outcome: 'queue_expired',
        testRun: cloneTestRunRecord(expired),
      };
    }

    const updated = this.applyStatusUpdate(existing, {
      status: 'running',
      statusTransition: input.runningStatusTransition,
      updatedAt: input.executionStartedAt,
      queueDeadlineAt: null,
      executionStartedAt: input.executionStartedAt,
      executionDeadlineAt: input.executionDeadlineAt,
    });

    this.store.set(id, cloneTestRunRecord(updated));
    return {
      transitioned: true,
      outcome: 'transitioned',
      testRun: cloneTestRunRecord(updated),
    };
  }

  async findExpiredRunningRuns(
    input: FindExpiredRunningRunsInput,
  ): Promise<TestRunRecord[]> {
    return this.findExpiredRunsByDeadlineField(
      'running',
      'executionDeadlineAt',
      input,
    );
  }

  async findExpiredPlannedRuns(
    input: FindExpiredPlannedRunsInput,
  ): Promise<TestRunRecord[]> {
    return this.findExpiredRunsByDeadlineField(
      'planned',
      'queueDeadlineAt',
      input,
    );
  }

  private findExpiredRunsByDeadlineField(
    status: 'running' | 'planned',
    deadlineField: 'executionDeadlineAt' | 'queueDeadlineAt',
    input: { now: string; limit: number },
  ): TestRunRecord[] {
    const cutoffMs = Date.parse(input.now);
    const boundedLimit = Math.max(1, Math.min(Math.trunc(input.limit), 100));

    return Array.from(this.store.values())
      .filter((record) => {
        const rawDeadline = record[deadlineField];
        if (record.status !== status || !rawDeadline) {
          return false;
        }
        const deadlineMs = Date.parse(rawDeadline);
        return Number.isFinite(deadlineMs) && deadlineMs <= cutoffMs;
      })
      .sort(
        (a, b) =>
          Date.parse(a[deadlineField]!) - Date.parse(b[deadlineField]!),
      )
      .slice(0, boundedLimit)
      .map(cloneTestRunRecord);
  }

  async findById(id: string): Promise<TestRunRecord | null> {
    const record = this.store.get(id);
    return record ? cloneTestRunRecord(record) : null;
  }

  async findAll(): Promise<TestRunRecord[]> {
    // Return newest runs first based on insertion order reversed.
    return Array.from(this.store.values())
      .reverse()
      .map(cloneTestRunRecord);
  }
}
