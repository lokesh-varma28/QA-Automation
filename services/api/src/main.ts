import { ShutdownSignal, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

export const SHUTDOWN_SIGNALS: readonly ShutdownSignal[] = [
  ShutdownSignal.SIGINT,
  ShutdownSignal.SIGTERM,
];

function resolveEntrypointPath(candidate: string): string {
  const absolute = resolve(candidate);
  for (const suffix of ['', '.js', '.mjs', '.cjs', '.ts']) {
    const candidatePath = `${absolute}${suffix}`;
    try {
      if (statSync(candidatePath).isFile()) {
        return realpathSync(candidatePath);
      }
    } catch {
      // Probe next extension when Node invokes an extensionless entrypoint (e.g. `node dist/main`).
    }
  }
  return absolute;
}

/**
 * Returns true when `main` is executed as the process entrypoint rather than imported by tests.
 */
export function isMainEntrypoint(
  entryArg: string | undefined = process.argv[1],
  moduleUrl: string = import.meta.url,
): boolean {
  if (!entryArg) {
    return false;
  }

  let currentFilePath: string;
  try {
    currentFilePath = realpathSync(fileURLToPath(moduleUrl));
  } catch {
    currentFilePath = fileURLToPath(moduleUrl);
  }

  const entryFilePath = resolveEntrypointPath(entryArg);
  if (process.platform === 'win32') {
    return currentFilePath.toLowerCase() === entryFilePath.toLowerCase();
  }
  return currentFilePath === entryFilePath;
}

/**
 * Creates, configures, and starts the AutoQA NestJS HTTP application with OS shutdown hooks enabled.
 */
export async function bootstrap(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.useBodyParser('json', { limit: '1mb' });
  configureApp(app);
  app.enableShutdownHooks([...SHUTDOWN_SIGNALS]);

  const configService = app.get(ConfigService);
  const port = configService.get<number>('PORT') ?? 4000;

  await app.listen(port);

  console.log(`AutoQA API running at http://localhost:${port}/api/v1`);

  return app;
}

if (isMainEntrypoint()) {
  void bootstrap();
}
