import { registerAs } from '@nestjs/config';
import {
  DEV_ONLY_DEFAULT_SHARED_SECRET,
  workerEnvSchema,
} from './env.validation.js';

export interface WorkerConfig {
  baseUrl: string;
  dispatchTimeoutMs: number;
  executionWatchdogMs: number;
  queueTimeoutMs?: number;
  executionRecoveryIntervalMs?: number;
  executionRecoveryBatchSize?: number;
  sharedSecret: string;
  usingDefaultSecret: boolean;
  localTestFixtureOrigin?: string;
}

export const workerConfig = registerAs('worker', (): WorkerConfig => {
  const parsed = workerEnvSchema.parse(process.env);
  const rawSecret = parsed.WORKER_SHARED_SECRET;
  const hasExplicitSecret =
    typeof rawSecret === 'string' && rawSecret.length > 0;

  return {
    baseUrl: parsed.WORKER_BASE_URL,
    dispatchTimeoutMs: parsed.WORKER_DISPATCH_TIMEOUT_MS,
    executionWatchdogMs: parsed.API_EXECUTION_WATCHDOG_MS,
    queueTimeoutMs: parsed.API_QUEUE_TIMEOUT_MS,
    executionRecoveryIntervalMs: parsed.EXECUTION_RECOVERY_INTERVAL_MS,
    executionRecoveryBatchSize: parsed.EXECUTION_RECOVERY_BATCH_SIZE,
    sharedSecret: hasExplicitSecret
      ? rawSecret
      : DEV_ONLY_DEFAULT_SHARED_SECRET,
    usingDefaultSecret: !hasExplicitSecret,
    localTestFixtureOrigin: parsed.LOCAL_TEST_FIXTURE_ORIGIN,
  };
});
