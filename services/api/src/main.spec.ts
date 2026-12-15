import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Module,
  ShutdownSignal,
  StandardSchemaValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, HttpAdapterHost, NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from './app.module.js';
import { SafeExceptionFilter } from './common/filters/safe-exception.filter.js';
import { aiServiceConfig } from './config/ai-service.config.js';
import { workerConfig } from './config/worker.config.js';
import { PrismaTestRunsRepository } from './database/prisma-test-runs.repository.js';
import { PrismaService } from './database/prisma.service.js';
import { HealthController } from './health/health.controller.js';
import { bootstrap, isMainEntrypoint, SHUTDOWN_SIGNALS } from './main.js';
import { TestRunsModule } from './test-runs/test-runs.module.js';
import { TestRunsService } from './test-runs/test-runs.service.js';

const originalNestCreate = NestFactory.create.bind(NestFactory);

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createIsolatedAppModule(configOverrides: Record<string, unknown>) {
  @Module({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => configOverrides, aiServiceConfig, workerConfig],
      }),
      TestRunsModule,
    ],
    controllers: [HealthController],
    providers: [
      {
        provide: APP_FILTER,
        inject: [HttpAdapterHost],
        useFactory: (httpAdapterHost: HttpAdapterHost) =>
          new SafeExceptionFilter(httpAdapterHost),
      },
    ],
  })
  class IsolatedBootstrapTestModule {}

  return IsolatedBootstrapTestModule;
}

function createMockApplication(
  configValues: Record<string, unknown> = {},
  listenImpl?: (port: number) => Promise<unknown>,
) {
  const callOrder: string[] = [];
  const configGet = vi.fn((key: string) => configValues[key]);

  const setGlobalPrefix = vi.fn((prefix: string) => {
    callOrder.push(`setGlobalPrefix:${prefix}`);
    return mockApp;
  });
  const useGlobalPipes = vi.fn((...pipes: unknown[]) => {
    callOrder.push(`useGlobalPipes:${pipes.length}`);
    return mockApp;
  });
  const useBodyParser = vi.fn((...args: unknown[]) => {
    callOrder.push('useBodyParser:' + JSON.stringify(args));
    return mockApp;
  });
  const enableCors = vi.fn((options?: unknown) => {
    callOrder.push(`enableCors:${JSON.stringify(options ?? null)}`);
  });
  const enableShutdownHooks = vi.fn((signals?: string[]) => {
    callOrder.push(`enableShutdownHooks:${signals?.join(',') ?? ''}`);
    return mockApp;
  });
  const get = vi.fn((token: unknown) => {
    if (token === ConfigService) {
      return { get: configGet };
    }
    return undefined;
  });
  const listen = vi.fn(
    listenImpl ??
      (async (port: number) => {
        callOrder.push(`listen:${port}`);
        return undefined;
      }),
  );

  const mockApp = {
    useBodyParser,
    setGlobalPrefix,
    useGlobalPipes,
    enableCors,
    enableShutdownHooks,
    get,
    listen,
  } as unknown as INestApplication;

  return {
    useBodyParser,
    mockApp,
    callOrder,
    setGlobalPrefix,
    useGlobalPipes,
    enableCors,
    enableShutdownHooks,
    listen,
  };
}

describe('API bootstrap and OS shutdown hooks (main.ts)', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let activeApp: INestApplication | undefined;

  beforeEach(() => {
    originalEnv = { ...process.env };
    delete process.env.DATABASE_URL;
    process.env.NODE_ENV = 'development';
    process.env.EXECUTION_RECOVERY_INTERVAL_MS = '60000';
    activeApp = undefined;
  });

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close().catch(() => undefined);
      activeApp = undefined;
    }
    vi.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('bootstrap() unit behavior', () => {
    it('enables shutdown hooks for SIGINT and SIGTERM during bootstrap and preserves default startup order', async () => {
      const {
        mockApp,
        callOrder,
        setGlobalPrefix,
        useGlobalPipes,
        useBodyParser,
        enableCors,
        enableShutdownHooks,
        listen,
      } = createMockApplication();

      const createSpy = vi
        .spyOn(NestFactory, 'create')
        .mockResolvedValue(mockApp);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const returnedApp = await bootstrap();

      expect(returnedApp).toBe(mockApp);
      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy).toHaveBeenCalledWith(AppModule, { bodyParser: false });

      expect(enableShutdownHooks).toHaveBeenCalledOnce();
      const [configuredSignals] = enableShutdownHooks.mock.calls[0];
      expect(configuredSignals).toEqual([
        ShutdownSignal.SIGINT,
        ShutdownSignal.SIGTERM,
      ]);
      expect(configuredSignals).toContain('SIGINT');
      expect(configuredSignals).toContain('SIGTERM');

      expect(useBodyParser).toHaveBeenCalledWith('json', { limit: '1mb' });
      expect(setGlobalPrefix).toHaveBeenCalledWith('api/v1');
      expect(useGlobalPipes).toHaveBeenCalledOnce();
      expect(useGlobalPipes.mock.calls[0][0]).toBeInstanceOf(
        StandardSchemaValidationPipe,
      );
      expect(enableCors).toHaveBeenCalledWith({
        origin: ['http://localhost:5173'],
      });
      expect(listen).toHaveBeenCalledWith(4000);
      expect(logSpy).toHaveBeenCalledWith(
        'AutoQA API running at http://localhost:4000/api/v1',
      );

      expect(callOrder).toEqual([
        'useBodyParser:["json",{\"limit":\"1mb\"}]',
        'setGlobalPrefix:api/v1',
        'useGlobalPipes:1',
        'enableCors:{"origin":["http://localhost:5173"]}',
        'enableShutdownHooks:SIGINT,SIGTERM',
        'listen:4000',
      ]);
    });

    it('uses configured PORT and CORS_ORIGIN values from ConfigService', async () => {
      const { mockApp, enableCors, enableShutdownHooks, listen } =
        createMockApplication({
          PORT: 4567,
          CORS_ORIGIN: 'https://app.autoqa.example',
        });

      vi.spyOn(NestFactory, 'create').mockResolvedValue(mockApp);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await bootstrap();

      expect(enableCors).toHaveBeenCalledWith({
        origin: ['https://app.autoqa.example'],
      });
      expect(enableShutdownHooks).toHaveBeenCalledWith([...SHUTDOWN_SIGNALS]);
      expect(listen).toHaveBeenCalledWith(4567);
      expect(logSpy).toHaveBeenCalledWith(
        'AutoQA API running at http://localhost:4567/api/v1',
      );
    });

    it('propagates listen failures without swallowing startup errors', async () => {
      const listenError = new Error('EADDRINUSE: port already bound');
      const { mockApp } = createMockApplication(
        { PORT: 4000 },
        async () => {
          throw listenError;
        },
      );

      vi.spyOn(NestFactory, 'create').mockResolvedValue(mockApp);

      await expect(bootstrap()).rejects.toThrow(listenError);
    });
  });

  describe('isMainEntrypoint()', () => {
    it('returns true only when executed as the entrypoint (with or without .ts/.js extension)', () => {
      const mainUrl = new URL('./main.ts', import.meta.url).href;
      const mainPathWithExt = fileURLToPath(mainUrl);
      const mainPathExtensionless = mainPathWithExt.replace(/\.ts$/, '');

      expect(isMainEntrypoint(mainPathWithExt, mainUrl)).toBe(true);
      expect(isMainEntrypoint(mainPathExtensionless, mainUrl)).toBe(true);
      expect(isMainEntrypoint(undefined, mainUrl)).toBe(false);
      expect(
        isMainEntrypoint(resolve(import.meta.dirname, 'vitest.mjs'), mainUrl),
      ).toBe(false);
    });
  });

  describe('Real NestJS bootstrap & OS signal lifecycle integration (no DB connection)', () => {
    it(
      'preserves global prefix, CORS, validation, SafeExceptionFilter, and registers only SIGINT/SIGTERM listeners',
      async () => {
        const baselineSigintCount = process.listenerCount('SIGINT');
        const baselineSigtermCount = process.listenerCount('SIGTERM');
        const baselineSighupCount = process.listenerCount('SIGHUP');

        const connectSpy = vi
          .spyOn(PrismaService.prototype, '$connect')
          .mockResolvedValue(undefined);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        const isolatedModule = createIsolatedAppModule({
          PORT: 0,
          NODE_ENV: 'development',
          CORS_ORIGIN: 'http://localhost:5173',
          EXECUTION_RECOVERY_INTERVAL_MS: 60_000,
        });

        vi.spyOn(NestFactory, 'create').mockImplementation(
          async (requestedModule) => {
            expect(requestedModule).toBe(AppModule);
            return originalNestCreate(isolatedModule, { logger: false });
          },
        );

        activeApp = await bootstrap();

        expect(connectSpy).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledWith(
          'AutoQA API running at http://localhost:0/api/v1',
        );

        expect(process.listenerCount('SIGINT')).toBe(baselineSigintCount + 1);
        expect(process.listenerCount('SIGTERM')).toBe(
          baselineSigtermCount + 1,
        );
        expect(process.listenerCount('SIGHUP')).toBe(baselineSighupCount);

        const httpServer = activeApp.getHttpServer();

        // Global prefix + HealthController + CORS preserved
        const healthRes = await request(httpServer)
          .get('/api/v1/health')
          .set('Origin', 'http://localhost:5173')
          .expect(200);
        expect(healthRes.headers['access-control-allow-origin']).toBe(
          'http://localhost:5173',
        );
        expect(healthRes.body).toMatchObject({
          success: true,
          application: 'AutoQA',
          status: 'healthy',
        });

        await request(httpServer).get('/health').expect(404);

        // Global StandardSchemaValidationPipe preserved
        await request(httpServer)
          .post('/api/v1/test-runs')
          .send({ websiteUrl: 'not-a-valid-url', testGoal: '' })
          .expect(400);

        // SafeExceptionFilter error handling preserved without leaking raw message
        const testRunsService = activeApp.get(TestRunsService);
        vi.spyOn(testRunsService, 'listTestRuns').mockRejectedValueOnce(
          new Error('postgresql://fake_user:FakePass123@db.internal:5432/prod'),
        );
        const errorRes = await request(httpServer)
          .get('/api/v1/test-runs')
          .expect(500);
        expect(errorRes.body).toEqual({
          statusCode: 500,
          message: 'Internal server error',
        });

        await activeApp.close();
        activeApp = undefined;

        expect(process.listenerCount('SIGINT')).toBe(baselineSigintCount);
        expect(process.listenerCount('SIGTERM')).toBe(baselineSigtermCount);
      },
      15_000,
    );

    it.each([ShutdownSignal.SIGTERM, ShutdownSignal.SIGINT])(
      'invokes TestRunsService.onModuleDestroy() before PrismaService.onModuleDestroy() when %s is received',
      async (signal) => {
        const configuredUrl = 'postgresql://test:test@localhost:5432/testdb';
        process.env.DATABASE_URL = configuredUrl;

        const events: string[] = [];
        const recoveryQueryStarted = createDeferred<void>();
        const releaseRecoveryQuery = createDeferred<void>();

        const connectSpy = vi
          .spyOn(PrismaService.prototype, '$connect')
          .mockResolvedValue(undefined);
        const disconnectSpy = vi
          .spyOn(PrismaService.prototype, '$disconnect')
          .mockImplementation(async () => {
            events.push('prisma:$disconnect');
          });

        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredPlannedRuns',
        ).mockResolvedValue([]);

        let findCalls = 0;
        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredRunningRuns',
        ).mockImplementation(async () => {
          findCalls += 1;
          if (findCalls === 1) {
            return [];
          }
          events.push('db:findExpiredRunningRuns:started');
          recoveryQueryStarted.resolve();
          await releaseRecoveryQuery.promise;
          events.push('db:findExpiredRunningRuns:settled');
          return [];
        });

        vi.spyOn(console, 'log').mockImplementation(() => {});

        const isolatedModule = createIsolatedAppModule({
          PORT: 0,
          NODE_ENV: 'development',
          DATABASE_URL: configuredUrl,
          EXECUTION_RECOVERY_INTERVAL_MS: 60_000,
        });

        vi.spyOn(NestFactory, 'create').mockImplementation(
          async (requestedModule) => {
            expect(requestedModule).toBe(AppModule);
            return originalNestCreate(isolatedModule, { logger: false });
          },
        );

        const beforeSigintListeners = process.listeners('SIGINT');
        const beforeSigtermListeners = process.listeners('SIGTERM');

        activeApp = await bootstrap();
        expect(connectSpy).toHaveBeenCalledOnce();

        const testRunsService = activeApp.get(TestRunsService);
        const prismaService = activeApp.get(PrismaService);
        expect(prismaService.isConnected).toBe(true);

        const testRunsDestroyStarted = createDeferred<void>();
        const originalTestRunsDestroy =
          testRunsService.onModuleDestroy.bind(testRunsService);
        vi.spyOn(testRunsService, 'onModuleDestroy').mockImplementation(
          async () => {
            events.push('testRunsService:onModuleDestroy:start');
            testRunsDestroyStarted.resolve();
            await originalTestRunsDestroy();
            events.push('testRunsService:onModuleDestroy:end');
          },
        );

        const originalPrismaDestroy =
          prismaService.onModuleDestroy.bind(prismaService);
        const prismaDestroySpy = vi
          .spyOn(prismaService, 'onModuleDestroy')
          .mockImplementation(async () => {
            events.push('prismaService:onModuleDestroy:start');
            await originalPrismaDestroy();
            events.push('prismaService:onModuleDestroy:end');
          });

        const processKillDone = createDeferred<void>();
        const killSpy = vi
          .spyOn(process, 'kill')
          .mockImplementation((_pid, receivedSignal) => {
            events.push(`process:kill:${String(receivedSignal)}`);
            processKillDone.resolve();
            return true;
          });

        // Pick the exact NestJS signal listener attached during bootstrap() so Vitest's own
        // signal listeners (if any) are not disturbed.
        const beforeListeners =
          signal === ShutdownSignal.SIGINT
            ? beforeSigintListeners
            : beforeSigtermListeners;
        const registeredListener = process
          .listeners(signal)
          .find((listener) => !beforeListeners.includes(listener));
        expect(registeredListener).toBeTypeOf('function');

        const activeSweep =
          testRunsService.recoverExpiredRunningRuns('periodic');
        try {
          await recoveryQueryStarted.promise;

          // Simulate OS signal delivery while recovery work is active.
          (registeredListener as (sig: NodeJS.Signals) => void)(signal);

          await testRunsDestroyStarted.promise;
          await Promise.resolve();

          expect(prismaDestroySpy).not.toHaveBeenCalled();
          expect(disconnectSpy).not.toHaveBeenCalled();
          expect(killSpy).not.toHaveBeenCalled();
        } finally {
          releaseRecoveryQuery.resolve();
        }

        await activeSweep;
        await processKillDone.promise;

        expect(killSpy).toHaveBeenCalledOnce();
        expect(killSpy).toHaveBeenCalledWith(process.pid, signal);
        expect(disconnectSpy).toHaveBeenCalledOnce();
        expect(prismaService.isConnected).toBe(false);
        expect(events).toEqual([
          'db:findExpiredRunningRuns:started',
          'testRunsService:onModuleDestroy:start',
          'db:findExpiredRunningRuns:settled',
          'testRunsService:onModuleDestroy:end',
          'prismaService:onModuleDestroy:start',
          'prisma:$disconnect',
          'prismaService:onModuleDestroy:end',
          `process:kill:${signal}`,
        ]);

        // NestJS unsubscribes its process signal listeners during shutdown.
        expect(process.listeners('SIGINT')).toEqual(beforeSigintListeners);
        expect(process.listeners('SIGTERM')).toEqual(beforeSigtermListeners);
        activeApp = undefined;
      },
      15_000,
    );
  });
});








