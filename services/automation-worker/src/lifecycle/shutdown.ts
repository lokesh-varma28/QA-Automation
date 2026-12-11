import type { WorkerConfig } from '../config/env.js';
import type {
  ShutdownSummary,
  SingleConcurrencyJobQueue,
} from '../queue/job-queue.js';

export interface ClosableHttpServer {
  close(callback?: (err?: Error) => void): unknown;
}

export interface GracefulShutdownLogger {
  log(message: string): void;
  error(message: string, details?: unknown): void;
}

export interface GracefulShutdownOptions {
  server: ClosableHttpServer;
  queue: Pick<SingleConcurrencyJobQueue, 'shutdown'>;
  drainBudgetMs: number;
  onExit: (code: number) => void;
  logger?: GracefulShutdownLogger;
}

export function computeShutdownDrainBudgetMs(
  config: Pick<WorkerConfig, 'executionTimeoutMs' | 'callbackTimeoutMs'>,
): number {
  return config.executionTimeoutMs + config.callbackTimeoutMs + 2_000;
}

/**
 * Coordinates safe process shutdown: stops accepting new HTTP connections,
 * drains active browser execution and tracked callback deliveries within the
 * bounded budget, and invokes `onExit` only after draining and server close settle.
 */
export function createGracefulShutdownHandler(
  options: GracefulShutdownOptions,
): (signal: string) => Promise<ShutdownSummary | undefined> {
  const logger: GracefulShutdownLogger = options.logger ?? {
    log: (message: string) => {
      console.log(message);
    },
    error: (message: string, details?: unknown) => {
      if (details !== undefined) {
        console.error(message, details);
      } else {
        console.error(message);
      }
    },
  };

  let inFlightShutdown: Promise<ShutdownSummary | undefined> | null = null;

  return (signal: string): Promise<ShutdownSummary | undefined> => {
    if (inFlightShutdown !== null) {
      return inFlightShutdown;
    }

    inFlightShutdown = (async () => {
      logger.log(
        `[automation-worker] Received ${signal}; draining active browser execution and callback deliveries (budget=${options.drainBudgetMs}ms)...`,
      );

      const closeServerPromise = new Promise<void>((resolve) => {
        options.server.close((err?: Error) => {
          if (err) {
            logger.error(
              '[automation-worker] HTTP server close reported an error during shutdown:',
              err.message,
            );
          }
          resolve();
        });
      });

      try {
        const summary = await options.queue.shutdown(options.drainBudgetMs);
        await closeServerPromise;

        if (!summary.completedNormally) {
          logger.error(
            `[automation-worker] Shutdown completed after drain budget expired (activeJobTimedOut=${summary.activeJobWaitTimedOut}, undeliveredCallbacks=${summary.undeliveredTestRunIds.length}, unstartedJobs=${summary.unstartedPendingTestRunIds.length}).`,
          );
        } else {
          logger.log('[automation-worker] Graceful shutdown complete.');
        }

        options.onExit(0);
        return summary;
      } catch (error) {
        logger.error(
          '[automation-worker] Graceful shutdown encountered an unexpected error:',
          error instanceof Error ? error.message : 'unknown error',
        );
        options.onExit(1);
        return undefined;
      }
    })();

    return inFlightShutdown;
  };
}
