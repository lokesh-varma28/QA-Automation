import type {
  ExecutionResult,
  TestRunError,
  TestRunPlannerOutput,
  TestRunRecord,
  TestRunStatus,
  TestRunStatusTransition,
} from './test-runs.types.js';

export const TEST_RUNS_REPOSITORY = Symbol('TEST_RUNS_REPOSITORY');

export type TerminalTestRunStatus = 'passed' | 'failed';

export function isTerminalTestRunStatus(
  status: string,
): status is TerminalTestRunStatus {
  return status === 'passed' || status === 'failed';
}

export interface CreateTestRunPersistenceInput {
  websiteUrl: string;
  testGoal: string;
  status: TestRunStatus;
  statusHistory: TestRunStatusTransition[];
  createdAt: string;
}

export interface UpdateTestRunPersistenceInput {
  status: TestRunStatus;
  statusTransition: TestRunStatusTransition;
  plannerOutput?: TestRunPlannerOutput | null;
  executionResult?: ExecutionResult | null;
  error?: TestRunError | null;
  updatedAt: string;
  plannedAt?: string | null;
  queueDeadlineAt?: string | null;
  executionStartedAt?: string | null;
  executionDeadlineAt?: string | null;
  completedAt?: string | null;
  failedAt?: string | null;
}

export interface FindExpiredRunningRunsInput {
  now: string;
  limit: number;
}

export interface FindExpiredPlannedRunsInput {
  now: string;
  limit: number;
}

export type NonTerminalTestRunStatus =
  | 'queued'
  | 'planning'
  | 'planned'
  | 'running';

export function isNonTerminalTestRunStatus(
  status: string,
): status is NonTerminalTestRunStatus {
  return (
    status === 'queued' ||
    status === 'planning' ||
    status === 'planned' ||
    status === 'running'
  );
}

export interface NonTerminalTransitionPersistenceInput {
  expectedStatuses: NonTerminalTestRunStatus[];
  status: TestRunStatus;
  statusTransition: TestRunStatusTransition;
  plannerOutput?: TestRunPlannerOutput | null;
  executionResult?: ExecutionResult | null;
  error?: TestRunError | null;
  updatedAt: string;
  plannedAt?: string | null;
  queueDeadlineAt?: string | null;
  executionStartedAt?: string | null;
  executionDeadlineAt?: string | null;
  completedAt?: string | null;
  failedAt?: string | null;
}

export type TransitionStatusResult =
  | {
      transitioned: true;
      outcome: 'transitioned';
      testRun: TestRunRecord;
    }
  | {
      transitioned: false;
      outcome: 'not_found';
      testRun: null;
    }
  | {
      transitioned: false;
      outcome: 'status_mismatch';
      currentStatus: TestRunStatus;
      testRun: TestRunRecord;
    };

export interface StartExecutionPersistenceInput {
  now: string;
  executionStartedAt: string;
  executionDeadlineAt: string;
  runningStatusTransition: TestRunStatusTransition;
  expiredStatusTransition: TestRunStatusTransition;
  expiredError: TestRunError;
}

export type StartExecutionResult =
  | {
      transitioned: true;
      outcome: 'transitioned';
      testRun: TestRunRecord;
    }
  | {
      transitioned: false;
      outcome: 'queue_expired';
      testRun: TestRunRecord;
    }
  | {
      transitioned: false;
      outcome: 'not_found';
      testRun: null;
    }
  | {
      transitioned: false;
      outcome: 'status_mismatch';
      currentStatus: TestRunStatus;
      testRun: TestRunRecord;
    };

export interface TerminalTransitionPersistenceInput {
  status: TerminalTestRunStatus;
  statusTransition: TestRunStatusTransition;
  executionResult?: ExecutionResult | null;
  error?: TestRunError | null;
  updatedAt: string;
  completedAt?: string | null;
  failedAt?: string | null;
  /**
   * When true, allows transition from 'planned' status.
   * This supports authenticated worker callbacks that arrive after a database failure
   * prevented persisting planned -> running but the worker accepted and executed the job.
   * MUST ONLY be set by authenticated callback handlers, never by watchdog or recovery.
   */
  allowFromPlanned?: boolean;
}

export type TransitionToTerminalStatusResult =
  | {
      transitioned: true;
      outcome: 'transitioned';
      testRun: TestRunRecord;
    }
  | {
      transitioned: false;
      outcome: 'not_found';
      testRun: null;
    }
  | {
      transitioned: false;
      outcome: 'already_terminal' | 'not_eligible';
      currentStatus: TestRunStatus;
      testRun: TestRunRecord;
    };

export function assertValidTerminalTransitionInput(
  input: TerminalTransitionPersistenceInput,
): void {
  if (!isTerminalTestRunStatus(input.status)) {
    throw new Error(
      `Invalid terminal status "${String(input.status)}". Expected "passed" or "failed".`,
    );
  }
  if (input.statusTransition.status !== input.status) {
    throw new Error(
      `Terminal statusTransition.status "${String(input.statusTransition.status)}" must match target status "${input.status}".`,
    );
  }
}

/**
 * Persistence boundary for test runs.
 * Async methods allow swapping the development in-memory adapter
 * for a PostgreSQL repository in a later milestone without changing service logic.
 */
export interface TestRunsRepository {
  create(input: CreateTestRunPersistenceInput): Promise<TestRunRecord>;
  updateStatus(
    id: string,
    input: UpdateTestRunPersistenceInput,
  ): Promise<TestRunRecord>;
  transitionStatus(
    id: string,
    input: NonTerminalTransitionPersistenceInput,
  ): Promise<TransitionStatusResult>;
  transitionToTerminalStatus(
    id: string,
    input: TerminalTransitionPersistenceInput,
  ): Promise<TransitionToTerminalStatusResult>;
  startExecution(
    id: string,
    input: StartExecutionPersistenceInput,
  ): Promise<StartExecutionResult>;
  findExpiredRunningRuns(
    input: FindExpiredRunningRunsInput,
  ): Promise<TestRunRecord[]>;
  findExpiredPlannedRuns(
    input: FindExpiredPlannedRunsInput,
  ): Promise<TestRunRecord[]>;
  findById(id: string): Promise<TestRunRecord | null>;
  findAll(): Promise<TestRunRecord[]>;
}
