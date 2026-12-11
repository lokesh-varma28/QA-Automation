import {
  WORKER_SHARED_SECRET_HEADER,
  type WorkerConfig,
} from '../config/env.js';
import { sanitizeExecutionResultReasons } from '../security/callback-reason-sanitizer.js';
import { sanitizeSensitiveTextForLog } from '../security/url-security.utils.js';
import type { ExecutionResult } from '../types/contracts.js';

export interface CallbackClient {
  reportResult(testRunId: string, result: ExecutionResult): Promise<void>;
}

const MAX_ATTEMPTS = 3;

/**
 * Strips secrets, database URLs, credentials, and multi-line stack details from
 * outbound API client error messages before logging.
 */
export function sanitizeApiClientErrorMessage(
  error: unknown,
  sharedSecret = '',
): string {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const rawMessage = error.message || error.name || 'unknown error';
  const firstLine = rawMessage.trim().split(/\r?\n/, 1)[0] ?? 'unknown error';
  const withoutSecret =
    sharedSecret.length > 0
      ? firstLine.replaceAll(sharedSecret, '[REDACTED]')
      : firstLine;
  const withoutDbUrls = withoutSecret.replace(
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/[^\s'"`<>)]+/gi,
    (match) => `${(match.split(':', 1)[0] ?? 'db').toLowerCase()}:[REDACTED]`,
  );
  const sanitized = sanitizeSensitiveTextForLog(withoutDbUrls, 500).trim();
  return sanitized.length > 0 ? sanitized : 'unknown error';
}

export const sanitizeCallbackErrorMessage = sanitizeApiClientErrorMessage;

export class ApiCallbackClient implements CallbackClient {
  constructor(private readonly config: WorkerConfig) {}

  async reportResult(
    testRunId: string,
    result: ExecutionResult,
  ): Promise<void> {
    const endpoint = `${this.config.apiBaseUrl}/api/v1/internal/test-runs/${encodeURIComponent(testRunId)}/execution-result`;

    const sanitizedResult = sanitizeExecutionResultReasons(result);
    const requestBody = JSON.stringify(sanitizedResult);
    console.info(`[automation-worker] Execution callback payload size=${new TextEncoder().encode(requestBody).byteLength} bytes`);

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            [WORKER_SHARED_SECRET_HEADER]: this.config.sharedSecret,
          },
          body: requestBody,
          signal: AbortSignal.timeout(this.config.callbackTimeoutMs),
        });

        if (response.ok) {
          return;
        }

        // Do not retry client errors (400/401/404/409) as they are deterministic.
        if (response.status >= 400 && response.status < 500) {
          console.error(
            `[automation-worker] Callback rejected for testRunId=${sanitizeSensitiveTextForLog(testRunId, 128)} status=${response.status}`,
          );
          return;
        }

        lastError = new Error(`Callback returned HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }

      if (attempt < MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      }
    }

    console.error(
      `[automation-worker] Failed to deliver execution callback for testRunId=${sanitizeSensitiveTextForLog(testRunId, 128)}:`,
      sanitizeCallbackErrorMessage(lastError, this.config.sharedSecret),
    );
  }
}
