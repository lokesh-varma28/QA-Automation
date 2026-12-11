import { sanitizeApiClientErrorMessage } from '../callback/api-callback.client.js';
import {
  MAX_WORKER_IDENTIFIER_LENGTH,
  WORKER_SHARED_SECRET_HEADER,
  type WorkerConfig,
} from '../config/env.js';
import { SAFE_TEST_RUN_ID_REGEX } from '../security/artifacts.js';
import {
  hasControlCharacters,
  sanitizeSensitiveTextForLog,
} from '../security/url-security.utils.js';

const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const ALLOWED_CONFLICT_CODES = new Set([
  'TEST_RUN_QUEUE_EXPIRED',
  'TEST_RUN_ALREADY_TERMINAL',
  'TEST_RUN_INVALID_STATE',
]);

export type ExecutionStartFailureReason =
  | 'conflict'
  | 'auth_error'
  | 'invalid_request'
  | 'not_found'
  | 'protocol_error'
  | 'transient_exhausted'
  | 'aborted';

export type ExecutionStartAcknowledgement =
  | {
      acknowledged: true;
      statusCode: number;
      attempts: number;
    }
  | {
      acknowledged: false;
      reason: ExecutionStartFailureReason;
      statusCode: number | null;
      attempts: number;
      retryable: boolean;
      conflictCode?: string;
    };

export interface ExecutionStartOptions {
  signal?: AbortSignal;
}

export interface ExecutionStartClient {
  notifyExecutionStart(
    testRunId: string,
    options?: ExecutionStartOptions,
  ): Promise<ExecutionStartAcknowledgement>;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface ApiExecutionStartClientOptions {
  workerId?: string;
  workerInstanceId?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  fetchFn?: FetchLike;
}

function assertValidWorkerIdentifier(rawValue: string, label: string): string {
  if (typeof rawValue !== 'string' || hasControlCharacters(rawValue, false)) {
    throw new Error(`${label} must not contain control characters.`);
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WORKER_IDENTIFIER_LENGTH) {
    throw new Error(
      `${label} must be 1..${MAX_WORKER_IDENTIFIER_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function sleepWithAbort(
  delayMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) {
    return false;
  }
  if (delayMs <= 0) {
    return true;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), delayMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function validateAcknowledgedPayload(
  response: Response,
  expectedTestRunId: string,
): Promise<boolean> {
  let rawBody: string;
  try {
    rawBody = await response.text();
  } catch {
    return false;
  }

  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return true;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return false;
  }

  if (!isPlainRecord(parsed)) {
    return false;
  }
  if (typeof parsed.id === 'string' && parsed.id !== expectedTestRunId) {
    return false;
  }
  if (typeof parsed.status === 'string' && parsed.status !== 'running') {
    return false;
  }
  return true;
}

async function extractAllowlistedConflictCode(
  response: Response,
): Promise<string | undefined> {
  try {
    const rawBody = await response.text();
    if (!rawBody.trim()) {
      return undefined;
    }
    const parsed = JSON.parse(rawBody) as unknown;
    if (
      isPlainRecord(parsed) &&
      typeof parsed.code === 'string' &&
      ALLOWED_CONFLICT_CODES.has(parsed.code)
    ) {
      return parsed.code;
    }
  } catch {
    // Ignore malformed/non-JSON conflict bodies without leaking raw text.
  }
  return undefined;
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Authenticated HTTP client that notifies the NestJS API when a dequeued job
 * is about to launch Playwright execution. Fails closed on conflicts, auth
 * failures, invalid requests, or exhausted bounded retries.
 */
export class ApiExecutionStartClient implements ExecutionStartClient {
  private readonly workerId: string;
  private readonly workerInstanceId: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchFn?: FetchLike;

  constructor(
    private readonly config: WorkerConfig,
    options: ApiExecutionStartClientOptions = {},
  ) {
    this.workerId = assertValidWorkerIdentifier(
      options.workerId ?? config.workerId,
      'workerId',
    );
    this.workerInstanceId = assertValidWorkerIdentifier(
      options.workerInstanceId ?? config.workerInstanceId,
      'workerInstanceId',
    );

    const timeoutMs = options.timeoutMs ?? config.executionStartTimeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new Error('executionStartTimeoutMs must be a positive integer.');
    }
    this.timeoutMs = timeoutMs;

    const maxAttempts = options.maxAttempts ?? config.executionStartMaxAttempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
      throw new Error(
        'executionStartMaxAttempts must be an integer between 1 and 5.',
      );
    }
    this.maxAttempts = maxAttempts;

    const retryBaseDelayMs =
      options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    if (!Number.isInteger(retryBaseDelayMs) || retryBaseDelayMs < 0) {
      throw new Error(
        'retryBaseDelayMs must be a non-negative integer.',
      );
    }
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.fetchFn = options.fetchFn;
  }

  getIdentity(): { workerId: string; workerInstanceId: string } {
    return {
      workerId: this.workerId,
      workerInstanceId: this.workerInstanceId,
    };
  }

  async notifyExecutionStart(
    testRunId: string,
    options: ExecutionStartOptions = {},
  ): Promise<ExecutionStartAcknowledgement> {
    const trimmedTestRunId =
      typeof testRunId === 'string' ? testRunId.trim() : '';
    const safeRunId = sanitizeSensitiveTextForLog(
      trimmedTestRunId || 'unknown',
      128,
    );

    if (!SAFE_TEST_RUN_ID_REGEX.test(trimmedTestRunId)) {
      console.error(
        `[automation-worker] Refusing execution-start notification for invalid testRunId=${safeRunId}`,
      );
      return {
        acknowledged: false,
        reason: 'invalid_request',
        statusCode: null,
        attempts: 0,
        retryable: false,
      };
    }

    if (options.signal?.aborted) {
      return {
        acknowledged: false,
        reason: 'aborted',
        statusCode: null,
        attempts: 0,
        retryable: false,
      };
    }

    const endpoint = `${this.config.apiBaseUrl}/api/v1/internal/test-runs/${encodeURIComponent(trimmedTestRunId)}/execution-start`;
    const body = JSON.stringify({
      workerId: this.workerId,
      workerInstanceId: this.workerInstanceId,
    });

    let lastError: unknown;
    let lastStatusCode: number | null = null;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      if (options.signal?.aborted) {
        return {
          acknowledged: false,
          reason: 'aborted',
          statusCode: lastStatusCode,
          attempts: attempt - 1,
          retryable: false,
        };
      }

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const signal = options.signal
        ? AbortSignal.any([timeoutSignal, options.signal])
        : timeoutSignal;

      try {
        const fetchImpl = this.fetchFn ?? globalThis.fetch;
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            [WORKER_SHARED_SECRET_HEADER]: this.config.sharedSecret,
          },
          body,
          redirect: 'manual',
          signal,
        });

        if (response.ok) {
          const validPayload = await validateAcknowledgedPayload(
            response,
            trimmedTestRunId,
          );
          if (validPayload) {
            return {
              acknowledged: true,
              statusCode: response.status,
              attempts: attempt,
            };
          }

          console.error(
            `[automation-worker] Execution-start returned invalid acknowledgement payload for testRunId=${safeRunId} status=${response.status}`,
          );
          return {
            acknowledged: false,
            reason: 'protocol_error',
            statusCode: response.status,
            attempts: attempt,
            retryable: false,
          };
        }

        if (response.status === 409) {
          const conflictCode = await extractAllowlistedConflictCode(response);
          console.warn(
            `[automation-worker] Execution-start state conflict for testRunId=${safeRunId} status=409${conflictCode ? ` code=${conflictCode}` : ''}; skipping browser execution.`,
          );
          return {
            acknowledged: false,
            reason: 'conflict',
            statusCode: 409,
            attempts: attempt,
            retryable: false,
            ...(conflictCode !== undefined ? { conflictCode } : {}),
          };
        }

        if (response.status === 401 || response.status === 403) {
          console.error(
            `[automation-worker] Execution-start authentication failed for testRunId=${safeRunId} status=${response.status}`,
          );
          return {
            acknowledged: false,
            reason: 'auth_error',
            statusCode: response.status,
            attempts: attempt,
            retryable: false,
          };
        }

        if (response.status === 404) {
          console.error(
            `[automation-worker] Execution-start target test run not found for testRunId=${safeRunId} status=404`,
          );
          return {
            acknowledged: false,
            reason: 'not_found',
            statusCode: 404,
            attempts: attempt,
            retryable: false,
          };
        }

        if (
          response.type === 'opaqueredirect' ||
          (response.status >= 300 && response.status < 400)
        ) {
          console.error(
            `[automation-worker] Execution-start rejected unexpected redirect for testRunId=${safeRunId} status=${response.status}`,
          );
          return {
            acknowledged: false,
            reason: 'protocol_error',
            statusCode: response.status,
            attempts: attempt,
            retryable: false,
          };
        }

        if (!isTransientHttpStatus(response.status)) {
          console.error(
            `[automation-worker] Execution-start rejected request for testRunId=${safeRunId} status=${response.status}`,
          );
          return {
            acknowledged: false,
            reason: 'invalid_request',
            statusCode: response.status,
            attempts: attempt,
            retryable: false,
          };
        }

        lastStatusCode = response.status;
        lastError = new Error(
          `Execution-start returned HTTP ${response.status}`,
        );
      } catch (error) {
        if (options.signal?.aborted) {
          return {
            acknowledged: false,
            reason: 'aborted',
            statusCode: lastStatusCode,
            attempts: attempt,
            retryable: false,
          };
        }
        lastStatusCode = null;
        lastError = error;
      }

      if (attempt < this.maxAttempts) {
        const delayMs = attempt * this.retryBaseDelayMs;
        const completedSleep = await sleepWithAbort(delayMs, options.signal);
        if (!completedSleep) {
          return {
            acknowledged: false,
            reason: 'aborted',
            statusCode: lastStatusCode,
            attempts: attempt,
            retryable: false,
          };
        }
      }
    }

    console.error(
      `[automation-worker] Failed to confirm execution start for testRunId=${safeRunId} after ${this.maxAttempts} attempt(s):`,
      sanitizeApiClientErrorMessage(lastError, this.config.sharedSecret),
    );
    return {
      acknowledged: false,
      reason: 'transient_exhausted',
      statusCode: lastStatusCode,
      attempts: this.maxAttempts,
      retryable: true,
    };
  }
}
