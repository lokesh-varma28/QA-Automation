import path from 'node:path';
import { loadWorkerDotenv, parseWorkerConfig } from './config/env.js';
import {
  computeShutdownDrainBudgetMs,
  createGracefulShutdownHandler,
} from './lifecycle/shutdown.js';
import { createWorkerApp } from './server.js';

async function bootstrap(): Promise<void> {
  const packageRoot = path.resolve(import.meta.dirname, '..');
  loadWorkerDotenv(packageRoot);

  const config = parseWorkerConfig(process.env, packageRoot);
  if (config.usingDefaultSecret) {
    console.warn(
      '[automation-worker] WARNING: Using development fallback WORKER_SHARED_SECRET. Set WORKER_SHARED_SECRET in environment for non-local use.',
    );
  }

  const workerApp = createWorkerApp({ config });
  await workerApp.prepare();

  const server = workerApp.app.listen(config.port, config.host, () => {
    console.log(
      `AutoQA Automation Worker listening on http://${config.host}:${config.port} (headless=${config.headless}, concurrency=${config.maxConcurrentJobs})`,
    );
  });

  const handleShutdown = createGracefulShutdownHandler({
    server,
    queue: workerApp.queue,
    drainBudgetMs: computeShutdownDrainBudgetMs(config),
    onExit: (code) => {
      process.exit(code);
    },
  });

  process.on('SIGINT', () => {
    void handleShutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void handleShutdown('SIGTERM');
  });
}

void bootstrap();
