import { sanitizeSensitiveTextForLog } from '../security/url-security.utils.js';
import type { ExecutionResult } from '../types/contracts.js';
import {
  sanitizeCallbackErrorMessage,
  type CallbackClient,
} from './api-callback.client.js';

export const DEFAULT_MAX_CONCURRENT_CALLBACKS = 4;
export const DEFAULT_MAX_QUEUED_CALLBACKS = 20;

export class CallbackCapacityError extends Error {
  constructor(maxCapacity: number) {
    super(
      `Worker callback delivery queue is at capacity (max ${maxCapacity} tracked callbacks).`,
    );
    this.name = 'CallbackCapacityError';
  }
}

export class DuplicateCallbackError extends Error {
  constructor(testRunId: string) {
    super(
      `Callback delivery for test run "${testRunId}" is already tracked by this worker.`,
    );
    this.name = 'DuplicateCallbackError';
  }
}

export interface CallbackDeliveryQueueOptions {
  maxConcurrentDeliveries?: number;
  maxQueuedDeliveries?: number;
  sharedSecretForLog?: string;
}

export interface CallbackDeliveryStats {
  activeCallbacks: number;
  queuedCallbacks: number;
  reservedCallbacks: number;
  pendingCallbacks: number;
  maxConcurrentCallbacks: number;
  maxQueuedCallbacks: number;
  totalCapacity: number;
  capacityExhausted: boolean;
  rejectedCallbackCount: number;
}

export interface CallbackDrainResult {
  drained: boolean;
  remainingActive: number;
  remainingQueued: number;
  undeliveredTestRunIds: string[];
}

interface QueuedCallbackEntry {
  testRunId: string;
  result: ExecutionResult;
}

function normalizePositiveInt(value: number | undefined, fallback: number, min: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < min) {
    throw new Error(
      `Callback delivery capacity option must be an integer >= ${min}.`,
    );
  }
  return value;
}

/**
 * Bounded in-memory dispatcher that tracks API callback deliveries independently
 * from the single-concurrency browser execution queue.
 */
export class CallbackDeliveryQueue {
  private readonly maxConcurrentDeliveries: number;
  private readonly maxQueuedDeliveries: number;
  private readonly totalCapacity: number;
  private readonly sharedSecretForLog: string;

  private readonly activeDeliveries = new Map<string, Promise<void>>();
  private readonly queuedDeliveries: QueuedCallbackEntry[] = [];
  private readonly reservations = new Set<string>();

  private capacityWaiters: Array<() => void> = [];
  private drainWaiters: Array<() => void> = [];
  private rejectedCallbackCount = 0;

  constructor(
    private readonly callbackClient: CallbackClient,
    options: CallbackDeliveryQueueOptions = {},
  ) {
    this.maxConcurrentDeliveries = normalizePositiveInt(
      options.maxConcurrentDeliveries,
      DEFAULT_MAX_CONCURRENT_CALLBACKS,
      1,
    );
    this.maxQueuedDeliveries = normalizePositiveInt(
      options.maxQueuedDeliveries,
      DEFAULT_MAX_QUEUED_CALLBACKS,
      0,
    );
    this.totalCapacity =
      this.maxConcurrentDeliveries + this.maxQueuedDeliveries;
    this.sharedSecretForLog = options.sharedSecretForLog ?? '';
  }

  hasCapacity(): boolean {
    return this.getTrackedCount() < this.totalCapacity;
  }

  hasTrackedTestRunId(testRunId: string): boolean {
    if (
      this.activeDeliveries.has(testRunId) ||
      this.reservations.has(testRunId)
    ) {
      return true;
    }
    return this.queuedDeliveries.some((entry) => entry.testRunId === testRunId);
  }

  tryReserve(testRunId: string): boolean {
    if (this.hasTrackedTestRunId(testRunId)) {
      throw new DuplicateCallbackError(testRunId);
    }
    if (!this.hasCapacity()) {
      return false;
    }
    this.reservations.add(testRunId);
    return true;
  }

  releaseReservation(testRunId: string): void {
    const removed = this.reservations.delete(testRunId);
    if (removed) {
      this.notifyCapacityWaiters();
    }
  }

  fulfillReservation(testRunId: string, result: ExecutionResult): void {
    const hadReservation = this.reservations.delete(testRunId);
    this.acceptDelivery(testRunId, result, hadReservation);
  }

  enqueue(testRunId: string, result: ExecutionResult): void {
    this.acceptDelivery(testRunId, result, false);
  }

  getStats(): CallbackDeliveryStats {
    const activeCallbacks = this.activeDeliveries.size;
    const queuedCallbacks = this.queuedDeliveries.length;
    const reservedCallbacks = this.reservations.size;
    const pendingCallbacks = activeCallbacks + queuedCallbacks;
    return {
      activeCallbacks,
      queuedCallbacks,
      reservedCallbacks,
      pendingCallbacks,
      maxConcurrentCallbacks: this.maxConcurrentDeliveries,
      maxQueuedCallbacks: this.maxQueuedDeliveries,
      totalCapacity: this.totalCapacity,
      capacityExhausted: !this.hasCapacity(),
      rejectedCallbackCount: this.rejectedCallbackCount,
    };
  }

  getPendingTestRunIds(): string[] {
    return [
      ...this.activeDeliveries.keys(),
      ...this.queuedDeliveries.map((entry) => entry.testRunId),
    ];
  }

  waitForCapacity(): Promise<void> {
    if (this.hasCapacity()) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.capacityWaiters.push(resolve);
    });
  }

  wakeCapacityWaiters(): void {
    const waiters = this.capacityWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  async drain(timeoutMs: number): Promise<CallbackDrainResult> {
    if (this.isIdle()) {
      return {
        drained: true,
        remainingActive: 0,
        remainingQueued: 0,
        undeliveredTestRunIds: [],
      };
    }

    const boundedMs = Math.max(0, timeoutMs);
    if (boundedMs > 0) {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let idleResolver: (() => void) | undefined;

      const idlePromise = new Promise<void>((resolve) => {
        idleResolver = resolve;
        this.drainWaiters.push(resolve);
      });

      const timeoutPromise = new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(resolve, boundedMs);
        timeoutHandle.unref?.();
      });

      try {
        await Promise.race([idlePromise, timeoutPromise]);
      } finally {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        if (idleResolver !== undefined) {
          this.removeDrainWaiter(idleResolver);
        }
      }
    }

    const undeliveredTestRunIds = this.getPendingTestRunIds();
    return {
      drained: undeliveredTestRunIds.length === 0,
      remainingActive: this.activeDeliveries.size,
      remainingQueued: this.queuedDeliveries.length,
      undeliveredTestRunIds,
    };
  }

  private getTrackedCount(): number {
    return (
      this.activeDeliveries.size +
      this.queuedDeliveries.length +
      this.reservations.size
    );
  }

  private isIdle(): boolean {
    return (
      this.activeDeliveries.size === 0 && this.queuedDeliveries.length === 0
    );
  }

  private acceptDelivery(
    testRunId: string,
    result: ExecutionResult,
    hadReservation: boolean,
  ): void {
    if (this.hasTrackedTestRunId(testRunId)) {
      throw new DuplicateCallbackError(testRunId);
    }

    if (!hadReservation && !this.hasCapacity()) {
      this.rejectedCallbackCount += 1;
      console.error(
        `[automation-worker] Callback delivery capacity exhausted (${this.getTrackedCount()}/${this.totalCapacity}); refusing callback enqueue for testRunId=${sanitizeSensitiveTextForLog(testRunId, 128)}.`,
      );
      throw new CallbackCapacityError(this.totalCapacity);
    }

    if (this.activeDeliveries.size < this.maxConcurrentDeliveries) {
      this.startDelivery(testRunId, result);
    } else {
      this.queuedDeliveries.push({ testRunId, result });
    }
  }

  private startDelivery(testRunId: string, result: ExecutionResult): void {
    const deliveryPromise = Promise.resolve()
      .then(() => this.callbackClient.reportResult(testRunId, result))
      .catch((error: unknown) => {
        console.error(
          `[automation-worker] Unhandled error delivering callback for testRunId=${sanitizeSensitiveTextForLog(testRunId, 128)}:`,
          sanitizeCallbackErrorMessage(error, this.sharedSecretForLog),
        );
      })
      .finally(() => {
        this.activeDeliveries.delete(testRunId);
        this.pumpNext();
        this.notifyCapacityWaiters();
        this.notifyDrainWaitersIfIdle();
      });

    this.activeDeliveries.set(testRunId, deliveryPromise);
  }

  private pumpNext(): void {
    while (
      this.activeDeliveries.size < this.maxConcurrentDeliveries &&
      this.queuedDeliveries.length > 0
    ) {
      const next = this.queuedDeliveries.shift();
      if (!next) {
        break;
      }
      this.startDelivery(next.testRunId, next.result);
    }
  }

  private notifyCapacityWaiters(): void {
    if (this.hasCapacity()) {
      const waiters = this.capacityWaiters.splice(0);
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private notifyDrainWaitersIfIdle(): void {
    if (this.isIdle()) {
      const waiters = this.drainWaiters.splice(0);
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private removeDrainWaiter(target: () => void): void {
    const idx = this.drainWaiters.indexOf(target);
    if (idx !== -1) {
      this.drainWaiters.splice(idx, 1);
    }
  }
}
