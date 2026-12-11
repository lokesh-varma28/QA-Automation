import {
  sanitizeApiClientErrorMessage,
  type CallbackClient,
} from '../callback/api-callback.client.js';
import {
  CallbackCapacityError,
  CallbackDeliveryQueue,
} from '../callback/callback-delivery.js';
import type {
  ExecutionStartAcknowledgement,
  ExecutionStartClient,
} from '../clients/api-execution-start.client.js';
import { DEFAULT_WORKER_ID } from '../config/env.js';
import { sanitizeSensitiveTextForLog } from '../security/url-security.utils.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../types/contracts.js';

export { CallbackCapacityError } from '../callback/callback-delivery.js';

export class DuplicateJobError extends Error {
  constructor(testRunId: string) {
    super(`Test run "${testRunId}" has already been accepted by this worker.`);
    this.name = 'DuplicateJobError';
  }
}

export class QueueCapacityError extends Error {
  constructor(maxQueuedJobs: number) {
    super(`Worker job queue is full (max ${maxQueuedJobs} queued jobs).`);
    this.name = 'QueueCapacityError';
  }
}

export class WorkerDrainingError extends Error {
  constructor() {
    super('Worker is shutting down and not accepting new jobs.');
    this.name = 'WorkerDrainingError';
  }
}

export interface JobExecutor {
  executeJob(job: ExecutionJobRequest): Promise<ExecutionResult>;
}

export type PendingJobReconciler = (
  unstartedJobs: ReadonlyArray<ExecutionJobRequest>,
) => Promise<void> | void;

export interface JobQueueOptions {
  maxConcurrentCallbacks?: number;
  maxQueuedCallbacks?: number;
  sharedSecretForLog?: string;
  callbackQueue?: CallbackDeliveryQueue;
  pendingJobReconciler?: PendingJobReconciler;
  workerId?: string;
}

export interface JobQueueStats {
  activeJobs: number;
  queuedJobs: number;
  draining: boolean;
  activeTestRunId: string | null;
  startingTestRunId: string | null;
  activeCallbacks: number;
  queuedCallbacks: number;
  pendingCallbacks: number;
  maxConcurrentCallbacks: number;
  maxQueuedCallbacks: number;
  callbackCapacityExhausted: boolean;
  rejectedCallbackCount: number;
  unstartedShutdownJobsCount: number;
  undeliveredShutdownCallbacksCount: number;
}

export interface ShutdownSummary {
  completedNormally: boolean;
  activeJobWaitTimedOut: boolean;
  activeTestRunIdAtStart: string | null;
  activeTestRunIdRemaining: string | null;
  completedActiveJobDuringDrain: boolean;
  unstartedPendingTestRunIds: string[];
  reconciliationDisposition:
    | 'none'
    | 'api_watchdog_reconciliation'
    | 'custom_reconciler';
  callbacksDrained: boolean;
  remainingActiveCallbacks: number;
  remainingQueuedCallbacks: number;
  undeliveredTestRunIds: string[];
}

const MAX_KNOWN_TEST_RUN_IDS = 10_000;

export class SingleConcurrencyJobQueue {
  private readonly pendingJobs: ExecutionJobRequest[] = [];
  private readonly knownTestRunIds = new Set<string>();
  private readonly knownOrder: string[] = [];
  private readonly callbackQueue: CallbackDeliveryQueue;
  private readonly pendingJobReconciler?: PendingJobReconciler;
  private readonly executionStartClient: ExecutionStartClient;
  private readonly workerId: string;
  private readonly sharedSecretForLog: string;
  private readonly shutdownAbortController = new AbortController();

  private activeTestRunId: string | null = null;
  private startingTestRunId: string | null = null;
  private activeExecutionPromise: Promise<void> | null = null;
  private isShuttingDown = false;
  private isWaitingForCallbackCapacity = false;
  private shutdownPromise: Promise<ShutdownSummary> | null = null;
  private unstartedShutdownJobsCount = 0;
  private undeliveredShutdownCallbacksCount = 0;

  constructor(
    private readonly executor: JobExecutor,
    callbackClient: CallbackClient,
    executionStartClient: ExecutionStartClient,
    private readonly maxQueuedJobs = 20,
    options: JobQueueOptions = {},
  ) {
    this.sharedSecretForLog = options.sharedSecretForLog ?? '';
    this.callbackQueue =
      options.callbackQueue ??
      new CallbackDeliveryQueue(callbackClient, {
        maxConcurrentDeliveries: options.maxConcurrentCallbacks,
        maxQueuedDeliveries: options.maxQueuedCallbacks,
        sharedSecretForLog: this.sharedSecretForLog,
      });
    this.pendingJobReconciler = options.pendingJobReconciler;
    this.executionStartClient = executionStartClient;
    this.workerId = options.workerId ?? DEFAULT_WORKER_ID;
  }

  enqueue(job: ExecutionJobRequest): { queuedPosition: number } {
    if (this.isShuttingDown) {
      throw new WorkerDrainingError();
    }

    if (this.knownTestRunIds.has(job.testRunId)) {
      throw new DuplicateJobError(job.testRunId);
    }

    if (this.pendingJobs.length >= this.maxQueuedJobs) {
      throw new QueueCapacityError(this.maxQueuedJobs);
    }

    if (!this.callbackQueue.hasCapacity()) {
      throw new CallbackCapacityError(
        this.callbackQueue.getStats().totalCapacity,
      );
    }

    this.recordKnownJobId(job.testRunId);
    this.pendingJobs.push(job);
    const hasInFlightJob =
      this.activeTestRunId !== null || this.startingTestRunId !== null;
    const queuedPosition = hasInFlightJob
      ? this.pendingJobs.length
      : this.pendingJobs.length - 1;

    queueMicrotask(() => {
      void this.processNext();
    });

    return { queuedPosition };
  }

  getStats(): JobQueueStats {
    const callbackStats = this.callbackQueue.getStats();
    return {
      activeJobs: this.activeTestRunId ? 1 : 0,
      queuedJobs: this.pendingJobs.length,
      draining: this.isShuttingDown,
      activeTestRunId: this.activeTestRunId,
      startingTestRunId: this.startingTestRunId,
      activeCallbacks: callbackStats.activeCallbacks,
      queuedCallbacks: callbackStats.queuedCallbacks,
      pendingCallbacks: callbackStats.pendingCallbacks,
      maxConcurrentCallbacks: callbackStats.maxConcurrentCallbacks,
      maxQueuedCallbacks: callbackStats.maxQueuedCallbacks,
      callbackCapacityExhausted: callbackStats.capacityExhausted,
      rejectedCallbackCount: callbackStats.rejectedCallbackCount,
      unstartedShutdownJobsCount: this.unstartedShutdownJobsCount,
      undeliveredShutdownCallbacksCount: this.undeliveredShutdownCallbacksCount,
    };
  }

  getCallbackDeliveryQueue(): CallbackDeliveryQueue {
    return this.callbackQueue;
  }

  async shutdown(timeoutMs = 10_000): Promise<ShutdownSummary> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }

    const promise = this.performShutdown(timeoutMs).finally(() => {
      if (this.shutdownPromise === promise) {
        this.shutdownPromise = null;
      }
    });
    this.shutdownPromise = promise;
    return promise;
  }

  private async performShutdown(timeoutMs: number): Promise<ShutdownSummary> {
    const budgetMs = Math.max(0, timeoutMs);
    const deadlineMs = Date.now() + budgetMs;

    this.isShuttingDown = true;
    this.shutdownAbortController.abort();
    this.callbackQueue.wakeCapacityWaiters();

    const activeTestRunIdAtStart = this.activeTestRunId;
    const unstartedJobs = this.pendingJobs.splice(0);
    const unstartedPendingTestRunIds = unstartedJobs.map(
      (job) => job.testRunId,
    );

    let reconciliationDisposition: ShutdownSummary['reconciliationDisposition'] =
      'none';
    if (unstartedJobs.length > 0) {
      this.unstartedShutdownJobsCount += unstartedJobs.length;
      for (const job of unstartedJobs) {
        console.warn(
          `[automation-worker] Shutdown stopped queued job testRunId=${sanitizeSensitiveTextForLog(job.testRunId, 128)} before browser execution started; deferring to API execution watchdog reconciliation (no execution callback emitted).`,
        );
      }
      if (this.pendingJobReconciler) {
        reconciliationDisposition = 'custom_reconciler';
        try {
          const remainingForReconciler = Math.max(0, deadlineMs - Date.now());
          await this.awaitWithTimeout(
            Promise.resolve(this.pendingJobReconciler(unstartedJobs)),
            remainingForReconciler,
          );
        } catch (error) {
          console.error(
            '[automation-worker] Error in pending job shutdown reconciler:',
            sanitizeSensitiveTextForLog(
              error instanceof Error ? error.message : 'unknown error',
              500,
            ),
          );
        }
      } else {
        reconciliationDisposition = 'api_watchdog_reconciliation';
      }
    }

    let activeJobWaitTimedOut = false;
    if (this.activeExecutionPromise !== null) {
      const remainingForBrowserMs = Math.max(0, deadlineMs - Date.now());
      const browserSettled = await this.awaitWithTimeout(
        this.activeExecutionPromise,
        remainingForBrowserMs,
      );
      if (!browserSettled && this.activeExecutionPromise !== null) {
        activeJobWaitTimedOut = true;
        console.error(
          `[automation-worker] Shutdown drain budget (${budgetMs}ms) expired while browser execution was still active for testRunId=${sanitizeSensitiveTextForLog(this.activeTestRunId ?? activeTestRunIdAtStart ?? 'unknown', 128)}.`,
        );
      }
    }

    const remainingForCallbacksMs = Math.max(0, deadlineMs - Date.now());
    const callbackDrain = await this.callbackQueue.drain(
      remainingForCallbacksMs,
    );

    if (!callbackDrain.drained) {
      this.undeliveredShutdownCallbacksCount +=
        callbackDrain.undeliveredTestRunIds.length;
      console.error(
        `[automation-worker] Shutdown drain budget (${budgetMs}ms) expired with ${callbackDrain.undeliveredTestRunIds.length} undelivered callback(s): ${callbackDrain.undeliveredTestRunIds.map((id) => sanitizeSensitiveTextForLog(id, 128)).join(', ')}`,
      );
    }

    const completedActiveJobDuringDrain =
      activeTestRunIdAtStart !== null && !activeJobWaitTimedOut;

    return {
      completedNormally: !activeJobWaitTimedOut && callbackDrain.drained,
      activeJobWaitTimedOut,
      activeTestRunIdAtStart,
      activeTestRunIdRemaining: this.activeTestRunId,
      completedActiveJobDuringDrain,
      unstartedPendingTestRunIds,
      reconciliationDisposition,
      callbacksDrained: callbackDrain.drained,
      remainingActiveCallbacks: callbackDrain.remainingActive,
      remainingQueuedCallbacks: callbackDrain.remainingQueued,
      undeliveredTestRunIds: callbackDrain.undeliveredTestRunIds,
    };
  }

  private recordKnownJobId(testRunId: string): void {
    this.knownTestRunIds.add(testRunId);
    this.knownOrder.push(testRunId);

    let attempts = 0;
    const maxAttempts = this.knownOrder.length;
    while (
      this.knownOrder.length > MAX_KNOWN_TEST_RUN_IDS &&
      attempts < maxAttempts
    ) {
      attempts += 1;
      const oldest = this.knownOrder.shift();
      if (!oldest) {
        break;
      }
      if (
        oldest === this.activeTestRunId ||
        oldest === this.startingTestRunId ||
        this.pendingJobs.some((job) => job.testRunId === oldest) ||
        this.callbackQueue.hasTrackedTestRunId(oldest)
      ) {
        this.knownOrder.push(oldest);
        continue;
      }
      this.knownTestRunIds.delete(oldest);
    }
  }

  private async processNext(): Promise<void> {
    if (
      this.activeTestRunId !== null ||
      this.startingTestRunId !== null ||
      this.isShuttingDown ||
      this.isWaitingForCallbackCapacity
    ) {
      return;
    }

    const peekJob = this.pendingJobs[0];
    if (!peekJob) {
      return;
    }

    let reserved = false;
    try {
      reserved = this.callbackQueue.tryReserve(peekJob.testRunId);
    } catch (error) {
      console.error(
        `[automation-worker] Callback reservation error for testRunId=${sanitizeSensitiveTextForLog(peekJob.testRunId, 128)}:`,
        sanitizeSensitiveTextForLog(
          error instanceof Error ? error.message : 'unknown error',
          500,
        ),
      );
      this.pendingJobs.shift();
      void this.processNext();
      return;
    }

    if (!reserved) {
      this.waitForCallbackCapacityAndResume();
      return;
    }

    const nextJob = this.pendingJobs.shift();
    if (!nextJob || nextJob.testRunId !== peekJob.testRunId) {
      this.callbackQueue.releaseReservation(peekJob.testRunId);
      return;
    }

    this.startingTestRunId = nextJob.testRunId;
    const executionPromise = this.executeTrackedJob(nextJob);
    this.activeExecutionPromise = executionPromise;
    try {
      await executionPromise;
    } finally {
      if (this.activeExecutionPromise === executionPromise) {
        this.activeExecutionPromise = null;
      }
      if (this.startingTestRunId === nextJob.testRunId) {
        this.startingTestRunId = null;
      }
      if (this.activeTestRunId === nextJob.testRunId) {
        this.activeTestRunId = null;
      }
      if (!this.isShuttingDown && this.pendingJobs.length > 0) {
        void this.processNext();
      }
    }
  }

  private createExecutionStartFailureResult(message: string): ExecutionResult {
    const timestamp = new Date().toISOString();
    return {
      workerId: this.workerId,
      status: 'failed',
      startedAt: timestamp,
      endedAt: timestamp,
      durationMs: 0,
      finalUrl: null,
      httpStatus: null,
      pageTitle: null,
      summary: {
        totalSteps: 0,
        passedSteps: 0,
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
      error: {
        code: 'EXECUTION_FAILED',
        message,
      },
    };
  }

  private async executeTrackedJob(nextJob: ExecutionJobRequest): Promise<void> {
    let reservationSettled = false;

    try {
      let ack: ExecutionStartAcknowledgement;
      try {
        ack = await this.executionStartClient.notifyExecutionStart(
          nextJob.testRunId,
          { signal: this.shutdownAbortController.signal },
        );
      } catch (error) {
        console.error(
          `[automation-worker] Unexpected execution-start failure for testRunId=${sanitizeSensitiveTextForLog(nextJob.testRunId, 128)}:`,
          sanitizeApiClientErrorMessage(error, this.sharedSecretForLog),
        );
        ack = {
          acknowledged: false,
          reason: this.isShuttingDown ? 'aborted' : 'transient_exhausted',
          statusCode: null,
          attempts: 1,
          retryable: !this.isShuttingDown,
        };
      }

      if (this.startingTestRunId === nextJob.testRunId) {
        this.startingTestRunId = null;
      }

      if (!ack.acknowledged) {
        if (ack.reason === 'aborted') {
          this.unstartedShutdownJobsCount += 1;
          console.warn(
            `[automation-worker] Shutdown stopped job testRunId=${sanitizeSensitiveTextForLog(nextJob.testRunId, 128)} during execution-start before browser execution started; deferring to API execution watchdog reconciliation (no execution callback emitted).`,
          );
        }

        const shouldRecordFailureOutcome =
          ack.reason === 'transient_exhausted' && !this.isShuttingDown;

        if (shouldRecordFailureOutcome) {
          const failedResult = this.createExecutionStartFailureResult(
            'Worker failed to confirm execution start with API; browser execution was not started.',
          );
          this.callbackQueue.fulfillReservation(
            nextJob.testRunId,
            failedResult,
          );
        } else {
          this.callbackQueue.releaseReservation(nextJob.testRunId);
        }
        reservationSettled = true;
        return;
      }

      if (this.startingTestRunId === nextJob.testRunId) {
        this.startingTestRunId = null;
      }
      this.activeTestRunId = nextJob.testRunId;

      const result = await this.executor.executeJob(nextJob);
      // Release browser slot immediately once Playwright execution finishes;
      // hand off result to bounded callback delivery without awaiting retries.
      this.activeTestRunId = null;
      this.callbackQueue.fulfillReservation(nextJob.testRunId, result);
      reservationSettled = true;
    } catch (error) {
      this.activeTestRunId = null;
      if (!reservationSettled) {
        this.callbackQueue.releaseReservation(nextJob.testRunId);
        reservationSettled = true;
      }
      console.error(
        `[automation-worker] Unhandled error processing testRunId=${sanitizeSensitiveTextForLog(nextJob.testRunId, 128)}:`,
        sanitizeApiClientErrorMessage(error, this.sharedSecretForLog),
      );
    } finally {
      if (this.startingTestRunId === nextJob.testRunId) {
        this.startingTestRunId = null;
      }
      if (this.activeTestRunId === nextJob.testRunId) {
        this.activeTestRunId = null;
      }
      if (!reservationSettled) {
        this.callbackQueue.releaseReservation(nextJob.testRunId);
      }
    }
  }

  private waitForCallbackCapacityAndResume(): void {
    if (this.isWaitingForCallbackCapacity || this.isShuttingDown) {
      return;
    }
    this.isWaitingForCallbackCapacity = true;
    console.warn(
      `[automation-worker] Pausing browser execution queue due to callback backpressure (queuedJobs=${this.pendingJobs.length}, pendingCallbacks=${this.callbackQueue.getStats().pendingCallbacks}).`,
    );
    void this.callbackQueue.waitForCapacity().then(() => {
      this.isWaitingForCallbackCapacity = false;
      if (!this.isShuttingDown && this.pendingJobs.length > 0) {
        void this.processNext();
      }
    });
  }

  private async awaitWithTimeout(
    operation: Promise<unknown>,
    timeoutMs: number,
  ): Promise<boolean> {
    if (timeoutMs <= 0) {
      return false;
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) => {
          timeoutHandle = setTimeout(() => resolve(false), timeoutMs);
          timeoutHandle.unref?.();
        }),
      ]);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }
}
