import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service.js';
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
} from '../test-runs/test-runs.repository.js';
import type {
  TestRunRecord,
  TestRunStatus,
} from '../test-runs/test-runs.types.js';

const TEST_RUN_RELATIONS_INCLUDE = {
  steps: {
    orderBy: { stepNumber: 'asc' as const },
  },
  assertions: true,
};

/**
 * Explicit bounded options for interactive status-transition transactions.
 * - `maxWait`: 5,000 ms (Prisma default: 2,000 ms) to tolerate transient pool/pooler wait.
 * - `timeout`: 15,000 ms (Prisma default: 5,000 ms) to tolerate remote PostgreSQL RTTs,
 *   JSONB writes, and `FOR UPDATE` row-lock serialization without spurious P2028 timeouts.
 */
const STATUS_TRANSITION_TRANSACTION_OPTIONS = {
  maxWait: 5_000,
  timeout: 15_000,
} as const;

interface PrismaTestRunWithRelations {
  id: string;
  goal: string;
  targetUrl: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  plannedAt: Date | null;
  queueDeadlineAt?: Date | null;
  startedAt: Date | null;
  executionDeadlineAt: Date | null;
  completedAt: Date | null;
  error: string | null;
  plannerOutput: unknown;
  executionResult: unknown;
  statusHistory: unknown;
  steps?: Array<{
    id: string;
    stepNumber: number;
    action: string;
    target: string | null;
    value: string | null;
    timestamp: Date;
    status: string;
    error: string | null;
    screenshot: string | null;
  }>;
  assertions?: Array<{
    id: string;
    type: string;
    expected: string;
    actual: string | null;
    passed: boolean;
    message: string | null;
    timestamp: Date;
  }>;
}

/**
 * PostgreSQL repository for test runs using Prisma ORM.
 * Stores complete TestRunRecord domain objects in relational database with JSONB columns
 * for complex nested structures (plannerOutput, executionResult, statusHistory).
 *
 * CRITICAL: This implementation does NOT use hybrid read-merge patterns. All data is
 * read from and written to the database. Never merge stale in-memory data with database values.
 */
@Injectable()
export class PrismaTestRunsRepository implements TestRunsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreateTestRunPersistenceInput): Promise<TestRunRecord> {
    return this.trackPrismaOperation(this.executeCreate(input));
  }

  private async executeCreate(
    input: CreateTestRunPersistenceInput,
  ): Promise<TestRunRecord> {
    const id = randomUUID();

    const testRun = await this.prisma.testRun.create({
      data: {
        id,
        goal: input.testGoal,
        targetUrl: input.websiteUrl,
        status: input.status,
        createdAt: new Date(input.createdAt),
        // Store statusHistory as JSONB array
        statusHistory: input.statusHistory as unknown as Prisma.InputJsonValue,
      },
      include: {
        steps: true,
        assertions: true,
      },
    });

    return this.mapToTestRunRecord(testRun);
  }

  async updateStatus(
    id: string,
    input: UpdateTestRunPersistenceInput,
  ): Promise<TestRunRecord> {
    return this.trackPrismaOperation(this.executeUpdateStatus(id, input));
  }

  private async executeUpdateStatus(
    id: string,
    input: UpdateTestRunPersistenceInput,
  ): Promise<TestRunRecord> {
    // First, fetch existing record to get current statusHistory
    const existing = await this.prisma.testRun.findUnique({
      where: { id },
      select: {
        statusHistory: true,
      },
    });

    if (!existing) {
      throw new Error(`TestRun "${id}" not found in repository`);
    }

    const updateData = this.buildStatusUpdateFields(
      existing.statusHistory,
      input,
    );

    // Perform the update and fetch the complete updated record
    const updated = await this.prisma.testRun.update({
      where: { id },
      data: updateData,
      include: TEST_RUN_RELATIONS_INCLUDE,
    });

    // Return the updated record directly from database (no merging with stale data)
    return this.mapToTestRunRecord(updated);
  }

  /**
   * Conditionally transitions to a non-terminal status when current status matches one of expectedStatuses.
   * Uses a transaction with row-level lock and conditional WHERE clause to ensure atomicity.
   */
  async transitionStatus(
    id: string,
    input: NonTerminalTransitionPersistenceInput,
  ): Promise<TransitionStatusResult> {
    return this.trackPrismaOperation(
      this.prisma.$transaction(
        async (tx) => {
          // Acquire row-level lock to prevent concurrent modifications
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "test_runs" WHERE "id" = ${id} FOR UPDATE
          `;

          const existing = await tx.testRun.findUnique({
            where: { id },
          });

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
              currentStatus: existing.status as TestRunStatus,
              testRun: this.mapToTestRunRecord(existing),
            };
          }

          // Build the update data
          const updateData = this.buildStatusUpdateFields(
            existing.statusHistory,
            input,
          );
          updateData.updatedAt = new Date(input.updatedAt);

          // Perform conditional update with WHERE clause checking current status
          const updateResult = await tx.testRun.updateMany({
            where: {
              id,
              status: { in: input.expectedStatuses },
            },
            data: updateData,
          });

          // If no rows were updated, another transaction changed the status
          if (updateResult.count === 0) {
            const latest = await tx.testRun.findUnique({
              where: { id },
            });

            if (!latest) {
              return {
                transitioned: false,
                outcome: 'not_found',
                testRun: null,
              };
            }

            return {
              transitioned: false,
              outcome: 'status_mismatch',
              currentStatus: latest.status as TestRunStatus,
              testRun: this.mapToTestRunRecord(latest),
            };
          }

          // Fetch the updated record
          const updated = await tx.testRun.findUnique({
            where: { id },
          });

          if (!updated) {
            throw new Error(
              `TestRun "${id}" not found after non-terminal status transition`,
            );
          }

          return {
            transitioned: true,
            outcome: 'transitioned',
            testRun: this.mapToTestRunRecord(updated),
          };
        },
        STATUS_TRANSITION_TRANSACTION_OPTIONS,
      ),
    );
  }

  /**
   * Atomically transitions a test run to a terminal status (`passed` or `failed`).
   * By default, only 'running' status can transition to terminal.
   * When allowFromPlanned is true (authenticated callbacks only), 'planned' is also eligible.
   * Acquires a row-level `FOR UPDATE` lock inside a transaction before reading `statusHistory`
   * and guards the update with conditional WHERE clause so competing callbacks or
   * watchdog timeouts cannot overwrite a winning terminal state or lose `statusHistory` entries.
   */
  async transitionToTerminalStatus(
    id: string,
    input: TerminalTransitionPersistenceInput,
  ): Promise<TransitionToTerminalStatusResult> {
    assertValidTerminalTransitionInput(input);

    return this.trackPrismaOperation(
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "test_runs" WHERE "id" = ${id} FOR UPDATE
          `;

          const existing = await tx.testRun.findUnique({
            where: { id },
          });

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
            return this.buildRejectedTerminalResult(existing);
          }

          // Build status transition note with recovery context if needed
          let transitionNote = input.statusTransition.note;
          if (existing.status === 'planned' && input.allowFromPlanned) {
            transitionNote =
              transitionNote +
              ' (recovered from planned; planned->running database transition failed after worker accepted job)';
          }

          const updatedInput = {
            ...input,
            statusTransition: {
              ...input.statusTransition,
              note: transitionNote,
            },
          };

          const updateData = this.buildStatusUpdateFields(
            existing.statusHistory,
            updatedInput,
          );
          updateData.updatedAt = new Date(input.updatedAt);
          updateData.queueDeadlineAt = null;
          updateData.executionDeadlineAt = null;

          // If transitioning from planned, we never persisted startedAt, so keep it null
          if (existing.status === 'planned') {
            updateData.startedAt = null;
          }

          const updateResult = await tx.testRun.updateMany({
            where: {
              id,
              status: { in: allowedStatuses },
            },
            data: updateData,
          });

          if (updateResult.count === 0) {
            const latest = await tx.testRun.findUnique({
              where: { id },
            });
            if (!latest) {
              return {
                transitioned: false,
                outcome: 'not_found',
                testRun: null,
              };
            }
            return this.buildRejectedTerminalResult(latest);
          }

          const updated = await tx.testRun.findUnique({
            where: { id },
          });

          if (!updated) {
            throw new Error(
              `TestRun "${id}" not found after terminal status transition`,
            );
          }

          return {
            transitioned: true,
            outcome: 'transitioned',
            testRun: this.mapToTestRunRecord(updated),
          };
        },
        STATUS_TRANSITION_TRANSACTION_OPTIONS,
      ),
    );
  }

  /**
   * Atomically transitions a planned run to 'running' when queueDeadlineAt is null or > now,
   * or transitions it to 'failed' (QUEUE_TIMEOUT) when queueDeadlineAt <= now.
   * Uses a FOR UPDATE row lock and conditional WHERE clause inside a single transaction.
   */
  async startExecution(
    id: string,
    input: StartExecutionPersistenceInput,
  ): Promise<StartExecutionResult> {
    return this.trackPrismaOperation(
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "test_runs" WHERE "id" = ${id} FOR UPDATE
          `;

          const existing = await tx.testRun.findUnique({
            where: { id },
          });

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
              currentStatus: existing.status as TestRunStatus,
              testRun: this.mapToTestRunRecord(existing),
            };
          }

          const nowDate = new Date(input.now);
          const isQueueExpired =
            existing.queueDeadlineAt !== null &&
            existing.queueDeadlineAt !== undefined &&
            existing.queueDeadlineAt.getTime() <= nowDate.getTime();

          if (isQueueExpired) {
            const expiredData = this.buildStatusUpdateFields(
              existing.statusHistory,
              {
                status: 'failed',
                statusTransition: input.expiredStatusTransition,
                error: input.expiredError,
                queueDeadlineAt: null,
                executionDeadlineAt: null,
                completedAt: input.now,
                failedAt: input.now,
              },
            );
            expiredData.updatedAt = nowDate;

            const updateResult = await tx.testRun.updateMany({
              where: {
                id,
                status: 'planned',
                queueDeadlineAt: {
                  not: null,
                  lte: nowDate,
                },
              },
              data: expiredData,
            });

            if (updateResult.count === 0) {
              return this.handleStartExecutionRaceMiss(tx, id);
            }

            const updated = await tx.testRun.findUnique({
              where: { id },
            });
            if (!updated) {
              throw new Error(
                `TestRun "${id}" not found after queue-expiration failure transition`,
              );
            }

            return {
              transitioned: false,
              outcome: 'queue_expired',
              testRun: this.mapToTestRunRecord(updated),
            };
          }

          const startedAtDate = new Date(input.executionStartedAt);
          const runningData = this.buildStatusUpdateFields(
            existing.statusHistory,
            {
              status: 'running',
              statusTransition: input.runningStatusTransition,
              queueDeadlineAt: null,
              executionStartedAt: input.executionStartedAt,
              executionDeadlineAt: input.executionDeadlineAt,
            },
          );
          runningData.updatedAt = startedAtDate;

          const updateResult = await tx.testRun.updateMany({
            where: {
              id,
              status: 'planned',
              OR: [
                { queueDeadlineAt: null },
                { queueDeadlineAt: { gt: nowDate } },
              ],
            },
            data: runningData,
          });

          if (updateResult.count === 0) {
            return this.handleStartExecutionRaceMiss(tx, id);
          }

          const updated = await tx.testRun.findUnique({
            where: { id },
          });
          if (!updated) {
            throw new Error(
              `TestRun "${id}" not found after execution-start transition`,
            );
          }

          return {
            transitioned: true,
            outcome: 'transitioned',
            testRun: this.mapToTestRunRecord(updated),
          };
        },
        STATUS_TRANSITION_TRANSACTION_OPTIONS,
      ),
    );
  }

  private async handleStartExecutionRaceMiss(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<StartExecutionResult> {
    const latest = await tx.testRun.findUnique({
      where: { id },
    });

    if (!latest) {
      return {
        transitioned: false,
        outcome: 'not_found',
        testRun: null,
      };
    }

    return {
      transitioned: false,
      outcome: 'status_mismatch',
      currentStatus: latest.status as TestRunStatus,
      testRun: this.mapToTestRunRecord(latest),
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

  private async findExpiredRunsByDeadlineField(
    status: 'running' | 'planned',
    deadlineField: 'executionDeadlineAt' | 'queueDeadlineAt',
    input: { now: string; limit: number },
  ): Promise<TestRunRecord[]> {
    const cutoff = new Date(input.now);
    const boundedLimit = Math.max(1, Math.min(Math.trunc(input.limit), 100));

    const expiredRuns = await this.trackPrismaOperation(
      this.prisma.testRun.findMany({
        where: {
          status,
          [deadlineField]: {
            not: null,
            lte: cutoff,
          },
        },
        orderBy: {
          [deadlineField]: 'asc',
        },
        take: boundedLimit,
        include: TEST_RUN_RELATIONS_INCLUDE,
      }),
    );

    return expiredRuns.map((tr) => this.mapToTestRunRecord(tr));
  }

  async findById(id: string): Promise<TestRunRecord | null> {
    const testRun = await this.trackPrismaOperation(
      this.prisma.testRun.findUnique({
        where: { id },
        include: TEST_RUN_RELATIONS_INCLUDE,
      }),
    );

    if (!testRun) {
      return null;
    }

    return this.mapToTestRunRecord(testRun);
  }

  async findAll(): Promise<TestRunRecord[]> {
    const testRuns = await this.trackPrismaOperation(
      this.prisma.testRun.findMany({
        orderBy: { createdAt: 'desc' },
        include: TEST_RUN_RELATIONS_INCLUDE,
      }),
    );

    return testRuns.map((tr) => this.mapToTestRunRecord(tr));
  }

  private trackPrismaOperation<T>(operation: Promise<T>): Promise<T> {
    if (typeof this.prisma.trackOperation === 'function') {
      return this.prisma.trackOperation(operation);
    }
    return operation;
  }

  private buildStatusUpdateFields(
    existingStatusHistory: unknown,
    input: Pick<
      UpdateTestRunPersistenceInput,
      | 'status'
      | 'statusTransition'
      | 'plannedAt'
      | 'queueDeadlineAt'
      | 'executionStartedAt'
      | 'executionDeadlineAt'
      | 'completedAt'
      | 'failedAt'
      | 'plannerOutput'
      | 'executionResult'
      | 'error'
    >,
  ): Prisma.TestRunUpdateManyMutationInput {
    const existingHistory = Array.isArray(existingStatusHistory)
      ? existingStatusHistory
      : [];
    const updatedHistory = [...existingHistory, input.statusTransition];

    const updateData: Prisma.TestRunUpdateManyMutationInput = {
      status: input.status,
      statusHistory: updatedHistory as unknown as Prisma.InputJsonValue,
    };

    if (input.plannedAt !== undefined) {
      updateData.plannedAt = input.plannedAt ? new Date(input.plannedAt) : null;
    }
    if (input.queueDeadlineAt !== undefined) {
      updateData.queueDeadlineAt = input.queueDeadlineAt
        ? new Date(input.queueDeadlineAt)
        : null;
    } else if (
      input.status === 'running' ||
      isTerminalTestRunStatus(input.status)
    ) {
      updateData.queueDeadlineAt = null;
    }
    if (input.executionStartedAt !== undefined) {
      updateData.startedAt = input.executionStartedAt
        ? new Date(input.executionStartedAt)
        : null;
    }
    if (input.executionDeadlineAt !== undefined) {
      updateData.executionDeadlineAt = input.executionDeadlineAt
        ? new Date(input.executionDeadlineAt)
        : null;
    } else if (isTerminalTestRunStatus(input.status)) {
      updateData.executionDeadlineAt = null;
    }
    // Map terminal timestamp to the single TestRun.completedAt column with explicit precedence:
    // preserve a supplied completedAt, fall back to a valid failedAt only when completedAt is absent,
    // and never let failedAt: null clear a supplied or persisted completedAt.
    if (input.completedAt) {
      updateData.completedAt = new Date(input.completedAt);
    } else if (input.failedAt) {
      updateData.completedAt = new Date(input.failedAt);
    } else if (input.completedAt !== undefined) {
      updateData.completedAt = null;
    }

    if (input.plannerOutput !== undefined) {
      updateData.plannerOutput =
        input.plannerOutput === null
          ? Prisma.DbNull
          : (input.plannerOutput as unknown as Prisma.InputJsonValue);
    }
    if (input.executionResult !== undefined) {
      updateData.executionResult =
        input.executionResult === null
          ? Prisma.DbNull
          : (input.executionResult as unknown as Prisma.InputJsonValue);
    }

    if (input.error !== undefined) {
      updateData.error = input.error ? JSON.stringify(input.error) : null;
    }

    return updateData;
  }

  private buildRejectedTerminalResult(
    existing: PrismaTestRunWithRelations,
  ): TransitionToTerminalStatusResult {
    const currentRecord = this.mapToTestRunRecord(existing);
    return {
      transitioned: false,
      outcome: isTerminalTestRunStatus(existing.status)
        ? 'already_terminal'
        : 'not_eligible',
      currentStatus: currentRecord.status,
      testRun: currentRecord,
    };
  }

  /**
   * Map Prisma database model to domain TestRunRecord.
   * Parses JSONB columns (plannerOutput, executionResult, statusHistory) back to TypeScript objects.
   * All data comes from the database - no defaults or in-memory fallbacks.
   */
  private mapToTestRunRecord(
    testRun: PrismaTestRunWithRelations,
  ): TestRunRecord {
    // Parse JSONB fields - Prisma returns them as unknown, we validate and cast
    const statusHistory = Array.isArray(testRun.statusHistory)
      ? testRun.statusHistory
      : [];

    // Determine failedAt timestamp from statusHistory if status is failed
    let failedAt: string | null = null;
    if (testRun.status === 'failed') {
      const failedTransition = statusHistory.find(
        (t: any) => t.status === 'failed',
      );
      failedAt = failedTransition?.timestamp ?? testRun.completedAt?.toISOString() ?? null;
    }

    const record: TestRunRecord = {
      id: testRun.id,
      websiteUrl: testRun.targetUrl,
      testGoal: testRun.goal,
      status: testRun.status as TestRunStatus,
      statusHistory: statusHistory as TestRunRecord['statusHistory'],
      plannerOutput: (testRun.plannerOutput as TestRunRecord['plannerOutput']) ?? null,
      executionResult: (testRun.executionResult as TestRunRecord['executionResult']) ?? null,
      error: testRun.error ? JSON.parse(testRun.error) : null,
      createdAt: testRun.createdAt.toISOString(),
      updatedAt: testRun.updatedAt.toISOString(),
      plannedAt: testRun.plannedAt?.toISOString() ?? null,
      queueDeadlineAt: testRun.queueDeadlineAt?.toISOString() ?? null,
      executionStartedAt: testRun.startedAt?.toISOString() ?? null,
      executionDeadlineAt: testRun.executionDeadlineAt?.toISOString() ?? null,
      completedAt: testRun.completedAt?.toISOString() ?? null,
      failedAt,
    };

    return record;
  }
}
