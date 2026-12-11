import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { waitForOperationsToSettle } from '../common/async/wait-for-operations.util.js';
import {
  workerConfig,
  type WorkerConfig,
} from '../config/worker.config.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  MAX_TEST_GOAL_LENGTH,
  MIN_TEST_GOAL_LENGTH,
  type CreateTestRunDto,
} from './dto/create-test-run.dto.js';
import {
  toTestRunListResponseDto,
  toTestRunResponseDto,
  type TestRunListResponseDto,
  type TestRunResponseDto,
} from './dto/test-run-response.dto.js';
import {
  SAFE_SCREENSHOT_FILE_NAME_REGEX,
  SAFE_TEST_RUN_ID_REGEX,
  type WorkerExecutionResultCallbackDto,
} from './dto/worker-execution-result.dto.js';
import {
  workerExecutionStartSchema,
  type WorkerExecutionStartDto,
} from './dto/worker-execution-start.dto.js';
import { sanitizeExecutionResultReasons } from './callback-reason-sanitizer.js';
import {
  PlannerClientError,
  PlannerClientService,
} from './planner-client.service.js';
import {
  isTerminalTestRunStatus,
  TEST_RUNS_REPOSITORY,
  type TestRunsRepository,
} from './test-runs.repository.js';
import type { TestRunError, TestRunRecord } from './test-runs.types.js';
import { UrlSecurityService } from './url-security.service.js';
import { hasControlCharacters } from './url-security.utils.js';
import {
  WorkerClientError,
  WorkerClientService,
} from './worker-client.service.js';

export interface RecoverySweepSummary {
  trigger: 'startup' | 'periodic';
  attempted: number;
  recovered: number;
  alreadyFinalized: number;
  failed: number;
}

@Injectable()
export class TestRunsService implements OnModuleInit, OnModuleDestroy {
  private static readonly MAX_WATCHDOG_RETRY_ATTEMPTS = 3;
  private static readonly MAX_WATCHDOG_RETRY_DELAY_MS = 5_000;
  private static readonly DEFAULT_EXECUTION_WATCHDOG_MS = 45_000;
  private static readonly DEFAULT_API_QUEUE_TIMEOUT_MS = 600_000;
  private static readonly DEFAULT_RECOVERY_INTERVAL_MS = 10_000;
  private static readonly DEFAULT_RECOVERY_BATCH_SIZE = 50;
  static readonly DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

  private readonly logger = new Logger(TestRunsService.name);
  private readonly executionWatchdogs = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly watchdogOperationsInFlight = new Set<Promise<void>>();
  private readonly terminalTransitionsInFlight = new Set<Promise<void>>();
  private periodicRecoveryTimer: ReturnType<typeof setInterval> | null = null;
  private recoveryInFlight: Promise<RecoverySweepSummary> | null = null;
  private plannedRecoveryInFlight: Promise<RecoverySweepSummary> | null = null;
  private recoveryCycleInFlight: Promise<void> | null = null;
  private destroyPromise: Promise<void> | null = null;
  private isDestroyed = false;

  constructor(
    @Inject(TEST_RUNS_REPOSITORY)
    private readonly repository: TestRunsRepository,
    private readonly urlSecurityService: UrlSecurityService,
    private readonly plannerClientService: PlannerClientService,
    private readonly workerClientService: WorkerClientService,
    @Optional()
    @Inject(workerConfig.KEY)
    private readonly config?: WorkerConfig,
    @Optional()
    @Inject(PrismaService)
    private readonly prismaService?: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.isDestroyed = false;
    await this.runRecoverySweepCycle('startup');
    if (!this.isDestroyed) {
      this.startPeriodicRecovery();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.isDestroyed = true;
    this.stopPeriodicRecovery();
    this.clearAllExecutionWatchdogs();

    if (this.destroyPromise !== null) {
      return this.destroyPromise;
    }

    const promise = this.drainActiveOperations().finally(() => {
      if (this.destroyPromise === promise) {
        this.destroyPromise = null;
      }
    });
    this.destroyPromise = promise;
    return promise;
  }

  async createTestRun(input: CreateTestRunDto): Promise<TestRunResponseDto> {
    const trimmedGoal = this.validateAndTrimGoal(input.testGoal);
    const validatedTarget =
      await this.urlSecurityService.validatePublicTargetUrl(input.websiteUrl);

    const queuedAt = new Date().toISOString();
    const createdRun = await this.repository.create({
      websiteUrl: validatedTarget.normalizedUrl,
      testGoal: trimmedGoal,
      status: 'queued',
      statusHistory: [
        {
          status: 'queued',
          timestamp: queuedAt,
        },
      ],
      createdAt: queuedAt,
    });

    // Transition: queued -> planning
    const planningAt = new Date().toISOString();
    const planningTransition = await this.repository.transitionStatus(
      createdRun.id,
      {
        expectedStatuses: ['queued'],
        status: 'planning',
        statusTransition: {
          status: 'planning',
          timestamp: planningAt,
        },
        updatedAt: planningAt,
      },
    );

    if (!planningTransition.transitioned) {
      this.logger.warn({
        message: 'Failed to transition test run to planning status',
        testRunId: createdRun.id,
        currentStatus:
          planningTransition.outcome === 'not_found'
            ? 'not_found'
            : planningTransition.currentStatus,
      });
      throw new ConflictException(
        'Test run could not be transitioned to planning status.',
      );
    }

    this.logger.log({
      message: 'Test run planning started',
      testRunId: createdRun.id,
      targetHost: validatedTarget.hostname,
      status: 'planning',
    });

    let plannedRun;
    try {
      const plannerResponse = await this.plannerClientService.generatePlan(
        {
          target_url: validatedTarget.normalizedUrl,
          goal: trimmedGoal,
        },
        createdRun.id,
      );

      // Transition: planning -> planned
      const plannedAtDate = new Date();
      const plannedAt = plannedAtDate.toISOString();
      const queueDeadlineAt = new Date(
        plannedAtDate.getTime() + this.getQueueTimeoutMs(),
      ).toISOString();
      const plannedTransition = await this.repository.transitionStatus(
        createdRun.id,
        {
          expectedStatuses: ['planning'],
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: plannedAt,
            note: 'Test plan generated by AI planner; dispatching to Playwright automation worker.',
          },
          plannerOutput: {
            plannerMode: plannerResponse.planner_mode,
            plan: plannerResponse.plan,
          },
          updatedAt: plannedAt,
          plannedAt,
          queueDeadlineAt,
        },
      );

      if (!plannedTransition.transitioned) {
        this.logger.warn({
          message: 'Late planner response after test run left planning status',
          testRunId: createdRun.id,
          currentStatus:
            plannedTransition.outcome === 'not_found'
              ? 'not_found'
              : plannedTransition.currentStatus,
        });
        throw new ConflictException(
          'Test run is no longer in planning status and cannot accept planner results.',
        );
      }

      plannedRun = plannedTransition.testRun;

      this.logger.log({
        message: 'Test run planned',
        testRunId: plannedRun.id,
        targetHost: validatedTarget.hostname,
        status: plannedRun.status,
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }

      const testRunError = this.toPlannerTestRunError(error);
      const failedAt = new Date().toISOString();

      // Transition: planning -> failed
      const failedTransition = await this.repository.transitionStatus(
        createdRun.id,
        {
          expectedStatuses: ['planning'],
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: failedAt,
            note: testRunError.code,
          },
          error: testRunError,
          updatedAt: failedAt,
          queueDeadlineAt: null,
          failedAt,
        },
      );

      if (!failedTransition.transitioned) {
        this.logger.warn({
          message:
            'Could not mark test run as failed after planner error; already transitioned',
          testRunId: createdRun.id,
          currentStatus:
            failedTransition.outcome === 'not_found'
              ? 'not_found'
              : failedTransition.currentStatus,
          errorCode: testRunError.code,
        });
        throw new ConflictException(
          'Test run has already transitioned to another status.',
        );
      }

      const failedRun = failedTransition.testRun;

      this.logger.warn({
        message: 'Test run planning failed',
        testRunId: failedRun.id,
        targetHost: validatedTarget.hostname,
        status: failedRun.status,
        errorCode: testRunError.code,
      });

      throw this.toHttpException(testRunError, toTestRunResponseDto(failedRun));
    }

    // Dispatch to worker first. If the worker rejects the job, we can safely fail the run.
    let workerAccepted;
    try {
      workerAccepted = await this.workerClientService.dispatchExecutionJob({
        testRunId: plannedRun.id,
        websiteUrl: plannedRun.websiteUrl,
        testGoal: plannedRun.testGoal,
        plan: plannedRun.plannerOutput!.plan,
      });
    } catch (error) {
      // Worker dispatch failed before HTTP 202. The worker never accepted the job.
      // Safe to transition planned -> failed.
      const testRunError = this.toWorkerTestRunError(error);
      const failedAt = new Date().toISOString();

      const failedTransition = await this.repository.transitionStatus(
        plannedRun.id,
        {
          expectedStatuses: ['planned'],
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: failedAt,
            note: testRunError.code,
          },
          error: testRunError,
          updatedAt: failedAt,
          queueDeadlineAt: null,
          failedAt,
        },
      );

      if (!failedTransition.transitioned) {
        this.logger.warn({
          message:
            'Could not mark test run as failed after worker dispatch error; already transitioned',
          testRunId: plannedRun.id,
          currentStatus:
            failedTransition.outcome === 'not_found'
              ? 'not_found'
              : failedTransition.currentStatus,
          errorCode: testRunError.code,
        });
        throw new ConflictException(
          'Test run has already transitioned to another status.',
        );
      }

      const failedRun = failedTransition.testRun;

      this.logger.warn({
        message: 'Test run worker dispatch failed',
        testRunId: failedRun.id,
        targetHost: validatedTarget.hostname,
        status: failedRun.status,
        errorCode: testRunError.code,
      });

      throw this.toHttpException(testRunError, toTestRunResponseDto(failedRun));
    }

    // Worker returned HTTP 202 and accepted the job. The worker will execute it.
    // Attempt to persist planned -> running.
    const runningAtDate = new Date();
    const runningAt = runningAtDate.toISOString();
    const executionWatchdogMs = this.getExecutionWatchdogMs();
    const executionDeadlineAt = new Date(
      runningAtDate.getTime() + executionWatchdogMs,
    ).toISOString();

    let runningTransition;
    try {
      runningTransition = await this.repository.transitionStatus(
        plannedRun.id,
        {
          expectedStatuses: ['planned'],
          status: 'running',
          statusTransition: {
            status: 'running',
            timestamp: runningAt,
            note: `Accepted by Playwright automation worker (queue position ${workerAccepted.queuedPosition}).`,
          },
          executionStartedAt: runningAt,
          executionDeadlineAt,
          queueDeadlineAt: null,
          updatedAt: runningAt,
        },
      );
    } catch (error) {
      // Database operation failed after worker accepted the job.
      // The worker is executing the job. Do NOT transition to failed.
      // Log the database error and return the planned run, allowing the callback to recover.
      this.logger.error({
        message:
          'Database error persisting planned -> running after worker accepted job',
        testRunId: plannedRun.id,
        errorType: this.getErrorTypeSafe(error),
        errorCode: this.getPrismaErrorCodeSafe(error),
      });

      // Return the planned run. The worker's eventual callback can persist the terminal result.
      return toTestRunResponseDto(plannedRun);
    }

    if (!runningTransition.transitioned) {
      if (
        runningTransition.outcome === 'status_mismatch' &&
        runningTransition.currentStatus === 'running'
      ) {
        this.logger.log({
          message:
            'Test run already transitioned to running before worker dispatch persistence completed',
          testRunId: plannedRun.id,
          targetHost: validatedTarget.hostname,
          status: runningTransition.testRun.status,
        });

        // recordExecutionStart() already transitioned planned -> running and armed the watchdog.
        // Return the existing running state without adding a history entry or resetting deadlines.
        return toTestRunResponseDto(runningTransition.testRun);
      }

      this.logger.warn({
        message: 'Late worker acceptance after test run left planned status',
        testRunId: plannedRun.id,
        currentStatus:
          runningTransition.outcome === 'not_found'
            ? 'not_found'
            : runningTransition.currentStatus,
      });

      throw new ConflictException(
        'Test run is no longer in planned status and cannot accept worker dispatch.',
      );
    }

    const runningRun = runningTransition.testRun;

    this.scheduleExecutionWatchdog(runningRun.id);

    this.logger.log({
      message: 'Test run dispatched to automation worker',
      testRunId: runningRun.id,
      targetHost: validatedTarget.hostname,
      status: runningRun.status,
    });

    return toTestRunResponseDto(runningRun);
  }

  async recordExecutionStart(
    testRunId: string,
    payload: WorkerExecutionStartDto,
  ): Promise<TestRunResponseDto> {
    const normalizedId = this.assertValidTestRunId(testRunId);
    const parsedPayload = workerExecutionStartSchema.safeParse(payload);
    if (!parsedPayload.success) {
      throw new BadRequestException('Invalid execution-start payload.');
    }

    const { workerId, workerInstanceId } = parsedPayload.data;

    const startedAtDate = new Date();
    const executionStartedAt = startedAtDate.toISOString();
    const executionWatchdogMs = this.getExecutionWatchdogMs();
    const executionDeadlineAt = new Date(
      startedAtDate.getTime() + executionWatchdogMs,
    ).toISOString();

    const startResult = await this.repository.startExecution(normalizedId, {
      now: executionStartedAt,
      executionStartedAt,
      executionDeadlineAt,
      runningStatusTransition: {
        status: 'running',
        timestamp: executionStartedAt,
        note: `Playwright execution started by ${workerId} (${workerInstanceId}).`,
      },
      expiredStatusTransition: {
        status: 'failed',
        timestamp: executionStartedAt,
        note: 'QUEUE_TIMEOUT',
      },
      expiredError: {
        code: 'QUEUE_TIMEOUT',
        message:
          'Test run queue deadline expired before Playwright execution started.',
      },
    });

    if (!startResult.transitioned) {
      if (startResult.outcome === 'not_found') {
        throw new NotFoundException(
          `Test run "${normalizedId}" was not found.`,
        );
      }

      if (startResult.outcome === 'queue_expired') {
        this.clearExecutionWatchdog(normalizedId);
        this.logger.warn({
          message: 'Rejected execution start after queue deadline expired',
          testRunId: normalizedId,
          failedAt: startResult.testRun.failedAt,
        });
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: `Test run "${normalizedId}" queue deadline expired before Playwright execution started.`,
          code: 'TEST_RUN_QUEUE_EXPIRED',
        });
      }

      const existingRun = startResult.testRun;
      if (existingRun.status === 'running') {
        return toTestRunResponseDto(existingRun);
      }

      if (isTerminalTestRunStatus(existingRun.status)) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: `Test run "${normalizedId}" is already finalized with status "${existingRun.status}".`,
          code: 'TEST_RUN_ALREADY_TERMINAL',
        });
      }

      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message: `Test run "${normalizedId}" is in status "${existingRun.status}" and cannot start execution.`,
        code: 'TEST_RUN_INVALID_STATE',
      });
    }

    const runningRun = startResult.testRun;
    this.scheduleExecutionWatchdog(runningRun.id);

    this.logger.log({
      message: 'Test run execution started by automation worker',
      testRunId: runningRun.id,
      executionDeadlineAt: runningRun.executionDeadlineAt,
    });

    return toTestRunResponseDto(runningRun);
  }

  async recordExecutionResult(
    id: string,
    result: WorkerExecutionResultCallbackDto,
  ): Promise<TestRunResponseDto> {
    const normalizedId = this.assertValidTestRunId(id);
    const sanitizedResult = sanitizeExecutionResultReasons(result);

    const updatedAt = new Date().toISOString();
    const completedAt = sanitizedResult.endedAt;
    const isPassed = sanitizedResult.status === 'passed';
    const nextError: TestRunError | null = isPassed
      ? null
      : (sanitizedResult.error ?? {
          code: 'EXECUTION_FAILED',
          message: 'Browser test execution failed.',
        });

    const findingNote =
      sanitizedResult.findingSummary !== undefined
        ? `; ${sanitizedResult.findingSummary.total} finding(s)`
        : '';

    const note = isPassed
      ? `Playwright execution passed (${sanitizedResult.summary.passedSteps} passed, ${sanitizedResult.summary.skippedSteps} skipped in ${sanitizedResult.durationMs}ms${findingNote}).`
      : (nextError?.code ?? 'EXECUTION_FAILED');

    const transitionResult = await this.trackInFlightOperation(
      this.terminalTransitionsInFlight,
      this.repository.transitionToTerminalStatus(normalizedId, {
        status: sanitizedResult.status,
        statusTransition: {
          status: sanitizedResult.status,
          timestamp: updatedAt,
          note,
        },
        executionResult: sanitizedResult,
        error: nextError,
        updatedAt,
        completedAt,
        failedAt: isPassed ? null : completedAt,
        allowFromPlanned: true, // Authenticated callback can recover from planned
      }),
    );

    if (!transitionResult.transitioned) {
      if (transitionResult.outcome === 'not_found') {
        throw new NotFoundException(
          `Test run "${normalizedId}" was not found.`,
        );
      }

      if (transitionResult.outcome === 'already_terminal') {
        this.clearExecutionWatchdog(normalizedId);
        throw new ConflictException(
          `Test run "${normalizedId}" is already finalized with status "${transitionResult.currentStatus}".`,
        );
      }

      throw new ConflictException(
        `Test run "${normalizedId}" is in status "${transitionResult.currentStatus}" and cannot accept execution results.`,
      );
    }

    // Only clear the watchdog after the terminal database transition has committed.
    this.clearExecutionWatchdog(normalizedId);

    const updatedRun = transitionResult.testRun;

    this.logger.log({
      message: 'Test run execution result recorded',
      testRunId: updatedRun.id,
      status: updatedRun.status,
      durationMs: sanitizedResult.durationMs,
      passedSteps: sanitizedResult.summary.passedSteps,
      failedSteps: sanitizedResult.summary.failedSteps,
      skippedSteps: sanitizedResult.summary.skippedSteps,
    });

    return toTestRunResponseDto(updatedRun);
  }

  async getRunScreenshot(id: string): Promise<Buffer> {
    const normalizedId = this.assertValidTestRunId(id);
    const record = await this.repository.findById(normalizedId);
    if (!record) {
      throw new NotFoundException(`Test run "${normalizedId}" was not found.`);
    }
    if (!record.executionResult?.screenshot) {
      throw new NotFoundException(
        `Screenshot for test run "${normalizedId}" is not available.`,
      );
    }

    try {
      return await this.workerClientService.fetchScreenshot(normalizedId);
    } catch (error) {
      if (
        error instanceof WorkerClientError &&
        error.code === 'WORKER_REJECTED'
      ) {
        throw new NotFoundException(
          `Screenshot artifact for test run "${normalizedId}" was not found on worker.`,
        );
      }
      throw new ServiceUnavailableException(
        'Automation worker screenshot artifact is currently unavailable.',
      );
    }
  }

  async getRunActionScreenshot(
    id: string,
    fileName: string,
  ): Promise<Buffer> {
    const normalizedId = this.assertValidTestRunId(id);
    const trimmedFile = typeof fileName === 'string' ? fileName.trim() : '';
    if (
      !SAFE_SCREENSHOT_FILE_NAME_REGEX.test(trimmedFile) ||
      !trimmedFile.startsWith(`${normalizedId}-`)
    ) {
      throw new BadRequestException('Invalid action screenshot fileName format.');
    }

    const record = await this.repository.findById(normalizedId);
    if (!record) {
      throw new NotFoundException(`Test run "${normalizedId}" was not found.`);
    }

    const hasActionScreenshot =
      record.executionResult?.interactiveTesting?.actions.some(
        (action) => action.screenshotFileName === trimmedFile,
      ) ?? false;
    if (!hasActionScreenshot) {
      throw new NotFoundException(
        `Action screenshot "${trimmedFile}" for test run "${normalizedId}" is not available.`,
      );
    }

    try {
      return await this.workerClientService.fetchActionScreenshot(
        normalizedId,
        trimmedFile,
      );
    } catch (error) {
      if (
        error instanceof WorkerClientError &&
        error.code === 'WORKER_REJECTED'
      ) {
        throw new NotFoundException(
          `Action screenshot artifact "${trimmedFile}" was not found on worker.`,
        );
      }
      throw new ServiceUnavailableException(
        'Automation worker screenshot artifact is currently unavailable.',
      );
    }
  }

  async listTestRuns(): Promise<TestRunListResponseDto> {
    const records = await this.repository.findAll();
    return toTestRunListResponseDto(records);
  }

  async getTestRunById(id: string): Promise<TestRunResponseDto> {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) {
      throw new NotFoundException('Test run was not found.');
    }

    const record = await this.repository.findById(normalizedId);
    if (!record) {
      throw new NotFoundException(`Test run "${normalizedId}" was not found.`);
    }

    return toTestRunResponseDto(record);
  }

  private createEmptyRecoverySummary(
    trigger: 'startup' | 'periodic',
  ): RecoverySweepSummary {
    return {
      trigger,
      attempted: 0,
      recovered: 0,
      alreadyFinalized: 0,
      failed: 0,
    };
  }

  private async runRecoverySweepCycle(
    trigger: 'startup' | 'periodic',
  ): Promise<void> {
    if (this.isDestroyed) {
      return;
    }

    if (this.recoveryCycleInFlight !== null) {
      return this.recoveryCycleInFlight;
    }

    const cyclePromise = (async () => {
      await this.recoverExpiredRunningRuns(trigger);
      if (!this.isDestroyed) {
        await this.recoverExpiredPlannedRuns(trigger);
      }
    })().finally(() => {
      if (this.recoveryCycleInFlight === cyclePromise) {
        this.recoveryCycleInFlight = null;
      }
    });

    this.recoveryCycleInFlight = cyclePromise;
    return cyclePromise;
  }

  /**
   * Finds bounded batches of expired `running` test runs and transitions them to `failed`
   * using the atomic M6C.12.2 terminal transition.
   *
   * `queued` and `planning` lack persisted phase deadlines; expired `planned` runs are
   * recovered separately via `recoverExpiredPlannedRuns`.
   */
  async recoverExpiredRunningRuns(
    trigger: 'startup' | 'periodic' = 'periodic',
  ): Promise<RecoverySweepSummary> {
    if (this.isDestroyed) {
      return this.createEmptyRecoverySummary(trigger);
    }

    if (this.recoveryInFlight !== null) {
      return this.recoveryInFlight;
    }

    const sweepPromise = this.trackDatabaseOperation(
      this.executeRecoverySweep(trigger),
    ).finally(() => {
      if (this.recoveryInFlight === sweepPromise) {
        this.recoveryInFlight = null;
      }
    });

    this.recoveryInFlight = sweepPromise;
    return sweepPromise;
  }

  /**
   * Finds bounded batches of expired `planned` test runs (`queueDeadlineAt <= now`)
   * and atomically transitions only `planned -> failed` with error code `QUEUE_TIMEOUT`.
   */
  async recoverExpiredPlannedRuns(
    trigger: 'startup' | 'periodic' = 'periodic',
  ): Promise<RecoverySweepSummary> {
    if (this.isDestroyed) {
      return this.createEmptyRecoverySummary(trigger);
    }

    if (this.plannedRecoveryInFlight !== null) {
      return this.plannedRecoveryInFlight;
    }

    const sweepPromise = this.trackDatabaseOperation(
      this.executePlannedRecoverySweep(trigger),
    ).finally(() => {
      if (this.plannedRecoveryInFlight === sweepPromise) {
        this.plannedRecoveryInFlight = null;
      }
    });

    this.plannedRecoveryInFlight = sweepPromise;
    return sweepPromise;
  }

  private async executeRecoverySweep(
    trigger: 'startup' | 'periodic',
  ): Promise<RecoverySweepSummary> {
    return this.executeRecoveryBatch(
      'running',
      trigger,
      (query) => this.repository.findExpiredRunningRuns(query),
      async (run) => {
        const recoveredAt = new Date().toISOString();
        const transitionResult =
          await this.repository.transitionToTerminalStatus(run.id, {
            status: 'failed',
            statusTransition: {
              status: 'failed',
              timestamp: recoveredAt,
              note: `EXECUTION_TIMEOUT (${trigger}_recovery)`,
            },
            error: {
              code: 'EXECUTION_TIMEOUT',
              message:
                'Test run execution deadline expired before the automation worker reported results.',
            },
            updatedAt: recoveredAt,
            completedAt: recoveredAt,
            failedAt: recoveredAt,
          });

        if (!transitionResult.transitioned) {
          if (transitionResult.outcome === 'already_terminal') {
            this.clearExecutionWatchdog(run.id);
          }
          return false;
        }

        this.clearExecutionWatchdog(run.id);
        this.logger.warn({
          message: 'Recovered expired running test run as failed',
          testRunId: run.id,
          trigger,
          executionDeadlineAt: run.executionDeadlineAt,
        });
        return true;
      },
    );
  }

  private async executePlannedRecoverySweep(
    trigger: 'startup' | 'periodic',
  ): Promise<RecoverySweepSummary> {
    return this.executeRecoveryBatch(
      'planned',
      trigger,
      (query) => this.repository.findExpiredPlannedRuns(query),
      async (run) => {
        const recoveredAt = new Date().toISOString();
        const transitionResult = await this.repository.transitionStatus(
          run.id,
          {
            expectedStatuses: ['planned'],
            status: 'failed',
            statusTransition: {
              status: 'failed',
              timestamp: recoveredAt,
              note: `QUEUE_TIMEOUT (${trigger}_recovery)`,
            },
            error: {
              code: 'QUEUE_TIMEOUT',
              message:
                'Test run queue deadline expired before Playwright execution started.',
            },
            updatedAt: recoveredAt,
            queueDeadlineAt: null,
            executionDeadlineAt: null,
            completedAt: recoveredAt,
            failedAt: recoveredAt,
          },
        );

        if (!transitionResult.transitioned) {
          return false;
        }

        this.clearExecutionWatchdog(run.id);
        this.logger.warn({
          message: 'Recovered expired planned test run as failed',
          testRunId: run.id,
          trigger,
          queueDeadlineAt: run.queueDeadlineAt,
        });
        return true;
      },
    );
  }

  private async executeRecoveryBatch(
    kind: 'running' | 'planned',
    trigger: 'startup' | 'periodic',
    findExpired: (query: {
      now: string;
      limit: number;
    }) => Promise<TestRunRecord[]>,
    recoverOne: (run: TestRunRecord) => Promise<boolean>,
  ): Promise<RecoverySweepSummary> {
    const summary = this.createEmptyRecoverySummary(trigger);

    if (this.isDestroyed) {
      return summary;
    }

    const batchSize = this.getRecoveryBatchSize();
    const nowIso = new Date().toISOString();

    let expiredRuns: TestRunRecord[];
    try {
      expiredRuns = await findExpired({
        now: nowIso,
        limit: batchSize,
      });
    } catch (error) {
      this.logger.error({
        message: `Failed to query expired ${kind} test runs for recovery`,
        trigger,
        errorType: this.getErrorTypeSafe(error),
        errorCode: this.getPrismaErrorCodeSafe(error),
      });
      

      return summary;
    }

    for (const run of expiredRuns) {
      if (this.isDestroyed) {
        break;
      }
      summary.attempted += 1;

      try {
        const recovered = await recoverOne(run);
        if (!recovered) {
          summary.alreadyFinalized += 1;
          continue;
        }
        summary.recovered += 1;
      } catch (error) {
        summary.failed += 1;
        this.logger.error({
          message: `Failed to recover expired ${kind} test run`,
          testRunId: run.id,
          trigger,
          errorType: this.getErrorTypeSafe(error),
        errorCode: this.getPrismaErrorCodeSafe(error),
        });
      }
    }

    return summary;
  }

  private startPeriodicRecovery(): void {
    if (this.isDestroyed || this.periodicRecoveryTimer !== null) {
      return;
    }
    const intervalMs = this.getRecoveryIntervalMs();
    const timer = setInterval(() => {
      void this.runRecoverySweepCycle('periodic');
    }, intervalMs);
    timer.unref();
    this.periodicRecoveryTimer = timer;
  }

  private stopPeriodicRecovery(): void {
    if (this.periodicRecoveryTimer !== null) {
      clearInterval(this.periodicRecoveryTimer);
      this.periodicRecoveryTimer = null;
    }
  }

  private getExecutionWatchdogMs(): number {
    return (
      this.config?.executionWatchdogMs ??
      TestRunsService.DEFAULT_EXECUTION_WATCHDOG_MS
    );
  }

  private getQueueTimeoutMs(): number {
    return (
      this.config?.queueTimeoutMs ??
      TestRunsService.DEFAULT_API_QUEUE_TIMEOUT_MS
    );
  }

  private getRecoveryIntervalMs(): number {
    return (
      this.config?.executionRecoveryIntervalMs ??
      TestRunsService.DEFAULT_RECOVERY_INTERVAL_MS
    );
  }

  private getRecoveryBatchSize(): number {
    return (
      this.config?.executionRecoveryBatchSize ??
      TestRunsService.DEFAULT_RECOVERY_BATCH_SIZE
    );
  }

  private scheduleExecutionWatchdog(
    testRunId: string,
    delayMs?: number,
    retryAttempt = 0,
  ): void {
    if (this.isDestroyed) {
      return;
    }
    this.clearExecutionWatchdog(testRunId);
    const timeoutMs = this.getExecutionWatchdogMs();
    const effectiveDelayMs = delayMs ?? timeoutMs;
    const timer = setTimeout(() => {
      if (this.executionWatchdogs.get(testRunId) === timer) {
        this.executionWatchdogs.delete(testRunId);
      }
      if (this.isDestroyed) {
        return;
      }
      void this.handleExecutionWatchdogTimeout(
        testRunId,
        timeoutMs,
        retryAttempt,
      );
    }, effectiveDelayMs);
    timer.unref?.();
    this.executionWatchdogs.set(testRunId, timer);
  }

  private clearAllExecutionWatchdogs(): void {
    for (const timer of this.executionWatchdogs.values()) {
      clearTimeout(timer);
    }
    this.executionWatchdogs.clear();
  }

  private clearExecutionWatchdog(testRunId: string): void {
    const existingTimer = this.executionWatchdogs.get(testRunId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.executionWatchdogs.delete(testRunId);
    }
  }

  private handleExecutionWatchdogTimeout(
    testRunId: string,
    timeoutMs: number,
    retryAttempt = 0,
  ): Promise<void> {
    if (this.isDestroyed) {
      return Promise.resolve();
    }

    return this.trackInFlightOperation(
      this.watchdogOperationsInFlight,
      this.executeWatchdogTimeout(testRunId, timeoutMs, retryAttempt),
    );
  }

  private async executeWatchdogTimeout(
    testRunId: string,
    timeoutMs: number,
    retryAttempt = 0,
  ): Promise<void> {
    try {
      const timedOutAt = new Date().toISOString();
      const transitionResult =
        await this.repository.transitionToTerminalStatus(testRunId, {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: timedOutAt,
            note: 'EXECUTION_TIMEOUT',
          },
          error: {
            code: 'EXECUTION_TIMEOUT',
            message: `Automation worker did not report execution results within ${timeoutMs}ms.`,
          },
          updatedAt: timedOutAt,
          completedAt: timedOutAt,
          failedAt: timedOutAt,
        });

      if (!transitionResult.transitioned) {
        return;
      }

      this.logger.warn({
        message: 'Test run marked failed after worker execution timeout',
        testRunId,
        timeoutMs,
      });
    } catch (error) {
      const canRetry =
        !this.isDestroyed &&
        retryAttempt < TestRunsService.MAX_WATCHDOG_RETRY_ATTEMPTS &&
        !this.executionWatchdogs.has(testRunId);

      if (canRetry) {
        const retryDelayMs = Math.min(
          timeoutMs,
          TestRunsService.MAX_WATCHDOG_RETRY_DELAY_MS * 2 ** retryAttempt,
        );
        this.scheduleExecutionWatchdog(
          testRunId,
          retryDelayMs,
          retryAttempt + 1,
        );
      }

      this.logger.error({
        message: 'Failed to mark timed-out test run as failed',
        testRunId,
        errorType: this.getErrorTypeSafe(error),
        errorCode: this.getPrismaErrorCodeSafe(error),
        retryScheduled: canRetry,
        attempt: retryAttempt + 1,
      });
    }
  }

  private trackDatabaseOperation<T>(operation: Promise<T>): Promise<T> {
    if (
      this.prismaService &&
      typeof this.prismaService.trackOperation === 'function'
    ) {
      return this.prismaService.trackOperation(operation);
    }
    return operation;
  }

  private trackInFlightOperation<T>(
    bucket: Set<Promise<void>>,
    operation: Promise<T>,
  ): Promise<T> {
    let monitored!: Promise<void>;
    const cleanup = (): void => {
      bucket.delete(monitored);
    };
    monitored = this.trackDatabaseOperation(operation).then(cleanup, cleanup);
    bucket.add(monitored);
    return operation;
  }

  private getActiveShutdownOperations(): Promise<unknown>[] {
    const pending: Array<Promise<unknown>> = [];
    if (this.recoveryCycleInFlight !== null) {
      pending.push(this.recoveryCycleInFlight);
    }
    if (this.recoveryInFlight !== null) {
      pending.push(this.recoveryInFlight);
    }
    if (this.plannedRecoveryInFlight !== null) {
      pending.push(this.plannedRecoveryInFlight);
    }
    for (const watchdogOp of this.watchdogOperationsInFlight) {
      pending.push(watchdogOp);
    }
    for (const transitionOp of this.terminalTransitionsInFlight) {
      pending.push(transitionOp);
    }
    return pending;
  }

  private async drainActiveOperations(): Promise<void> {
    const outcome = await waitForOperationsToSettle(
      () => this.getActiveShutdownOperations(),
      TestRunsService.DEFAULT_SHUTDOWN_TIMEOUT_MS,
    );

    if (outcome === 'timed_out') {
      const pendingCount = this.getActiveShutdownOperations().length;
      this.logger.warn({
        message:
          'Timed out waiting for in-flight recovery or watchdog operations during shutdown',
        pendingCount,
      });
    }
  }

  private getPrismaErrorCodeSafe(error: unknown): string {
    if (error === null || typeof error !== 'object') {
      return 'UNKNOWN';
    }

    const code = (error as { code?: unknown }).code;

    return typeof code === 'string' && /^P\d{4}$/.test(code)
      ? code
      : 'UNKNOWN';
  }
  private getErrorTypeSafe(error: unknown): string {
    if (error === null || error === undefined) {
      return 'NullError';
    }
    if (typeof error === 'object') {
      const constructor = (error as object).constructor;
      if (constructor && typeof constructor.name === 'string') {
        return constructor.name;
      }
      return 'Object';
    }
    return typeof error;
  }

  private assertValidTestRunId(rawId: string): string {
    const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
    if (!SAFE_TEST_RUN_ID_REGEX.test(trimmed)) {
      throw new BadRequestException('Invalid testRunId format.');
    }
    return trimmed;
  }

  private validateAndTrimGoal(rawGoal: string): string {
    if (typeof rawGoal !== 'string') {
      throw new BadRequestException('testGoal must be a string.');
    }
    const trimmed = rawGoal.trim();
    if (trimmed.length < MIN_TEST_GOAL_LENGTH) {
      throw new BadRequestException(
        `testGoal must contain at least ${MIN_TEST_GOAL_LENGTH} trimmed characters.`,
      );
    }
    if (trimmed.length > MAX_TEST_GOAL_LENGTH) {
      throw new BadRequestException(
        `testGoal must be at most ${MAX_TEST_GOAL_LENGTH} characters.`,
      );
    }
    if (hasControlCharacters(trimmed, true)) {
      throw new BadRequestException(
        'testGoal must not contain control characters.',
      );
    }
    return trimmed;
  }

  private toPlannerTestRunError(error: unknown): TestRunError {
    if (error instanceof PlannerClientError) {
      return {
        code: error.code,
        message: error.message,
      };
    }
    return {
      code: 'PLANNER_UPSTREAM_ERROR',
      message: 'Unexpected error while generating the test plan.',
    };
  }

  private toWorkerTestRunError(error: unknown): TestRunError {
    if (error instanceof WorkerClientError) {
      return {
        code: error.code,
        message: error.message,
      };
    }
    return {
      code: 'WORKER_UPSTREAM_ERROR',
      message: 'Unexpected error while dispatching job to automation worker.',
    };
  }

  private toHttpException(
    error: TestRunError,
    failedRun: TestRunResponseDto,
  ) {
    const basePayload = {
      message: error.message,
      code: error.code,
      testRunId: failedRun.id,
      status: failedRun.status,
      testRun: failedRun,
    };

    if (error.code === 'PLANNER_TIMEOUT' || error.code === 'WORKER_TIMEOUT') {
      return new GatewayTimeoutException({
        statusCode: 504,
        error: 'Gateway Timeout',
        ...basePayload,
      });
    }

    if (
      error.code === 'PLANNER_UNAVAILABLE' ||
      error.code === 'WORKER_UNAVAILABLE'
    ) {
      return new ServiceUnavailableException({
        statusCode: 503,
        error: 'Service Unavailable',
        ...basePayload,
      });
    }

    return new BadGatewayException({
      statusCode: 502,
      error: 'Bad Gateway',
      ...basePayload,
    });
  }
}

