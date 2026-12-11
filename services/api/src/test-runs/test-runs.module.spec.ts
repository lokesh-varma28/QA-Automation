import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TestRunsModule } from './test-runs.module.js';
import { TEST_RUNS_REPOSITORY } from './test-runs.repository.js';
import { PrismaTestRunsRepository } from '../database/prisma-test-runs.repository.js';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import { PrismaService } from '../database/prisma.service.js';

async function getUnusedLocalPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  return port;
}

describe('TestRunsModule - Repository Selection', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let moduleRef: TestingModule | undefined;

  beforeEach(() => {
    originalEnv = { ...process.env };
    moduleRef = undefined;
  });

  afterEach(async () => {
    if (moduleRef) {
      await moduleRef.close();
      moduleRef = undefined;
    }
    vi.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('DATABASE_URL absent in development (real PrismaService)', () => {
    it(
      'should select InMemoryTestRunsRepository and not insert a placeholder into process.env',
      async () => {
        delete process.env.DATABASE_URL;
        process.env.NODE_ENV = 'development';

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  NODE_ENV: 'development',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(
          Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL'),
        ).toBe(false);

        await moduleRef.init();

        const repository = moduleRef.get(TEST_RUNS_REPOSITORY);
        const prismaService = moduleRef.get(PrismaService);

        expect(prismaService).toBeInstanceOf(PrismaService);
        expect(repository).toBeInstanceOf(InMemoryTestRunsRepository);
        expect(prismaService.isConnected).toBe(false);
        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(await repository.findAll()).toEqual([]);
      },
      15_000,
    );

    it(
      'should select InMemoryTestRunsRepository when DATABASE_URL is whitespace-only in development',
      async () => {
        process.env.DATABASE_URL = '   ';
        process.env.NODE_ENV = 'development';

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  NODE_ENV: 'development',
                  DATABASE_URL: '   ',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        await moduleRef.init();

        const repository = moduleRef.get(TEST_RUNS_REPOSITORY);
        const prismaService = moduleRef.get(PrismaService);

        expect(repository).toBeInstanceOf(InMemoryTestRunsRepository);
        expect(prismaService.isConnected).toBe(false);
        expect(process.env.DATABASE_URL).toBe('   ');
      },
      15_000,
    );
  });

  describe('DATABASE_URL configured and reachable (real PrismaService constructor)', () => {
    it(
      'should select PrismaTestRunsRepository and set isConnected to true in development',
      async () => {
        const configuredUrl = 'postgresql://test:test@localhost:5432/testdb';
        process.env.DATABASE_URL = configuredUrl;
        process.env.NODE_ENV = 'development';

        const connectSpy = vi
          .spyOn(PrismaService.prototype, '$connect')
          .mockResolvedValue(undefined);
        const disconnectSpy = vi
          .spyOn(PrismaService.prototype, '$disconnect')
          .mockResolvedValue(undefined);
        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredRunningRuns',
        ).mockResolvedValue([]);
        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredPlannedRuns',
        ).mockResolvedValue([]);

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  DATABASE_URL: configuredUrl,
                  NODE_ENV: 'development',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        await moduleRef.init();

        const repository = moduleRef.get(TEST_RUNS_REPOSITORY);
        const prismaService = moduleRef.get(PrismaService);

        expect(prismaService).toBeInstanceOf(PrismaService);
        expect(repository).toBeInstanceOf(PrismaTestRunsRepository);
        expect(prismaService.isConnected).toBe(true);
        expect(connectSpy).toHaveBeenCalledOnce();
        expect(process.env.DATABASE_URL).toBe(configuredUrl);

        await moduleRef.close();
        moduleRef = undefined;
        expect(disconnectSpy).toHaveBeenCalledOnce();
      },
      15_000,
    );

    it(
      'should select PrismaTestRunsRepository and set isConnected to true in production',
      async () => {
        const configuredUrl = 'postgresql://test:test@localhost:5432/testdb';
        process.env.DATABASE_URL = configuredUrl;
        process.env.NODE_ENV = 'production';
        process.env.WORKER_SHARED_SECRET = 'a'.repeat(32);
        process.env.AI_SERVICE_SHARED_SECRET = 'ai-secret-32chars-unique-12345678';
        delete process.env.LOCAL_TEST_FIXTURE_ORIGIN;

        const connectSpy = vi
          .spyOn(PrismaService.prototype, '$connect')
          .mockResolvedValue(undefined);
        vi.spyOn(PrismaService.prototype, '$disconnect').mockResolvedValue(
          undefined,
        );
        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredRunningRuns',
        ).mockResolvedValue([]);
        vi.spyOn(
          PrismaTestRunsRepository.prototype,
          'findExpiredPlannedRuns',
        ).mockResolvedValue([]);

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  DATABASE_URL: configuredUrl,
                  NODE_ENV: 'production',
                  WORKER_SHARED_SECRET: 'a'.repeat(32),
                  AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        await moduleRef.init();

        const repository = moduleRef.get(TEST_RUNS_REPOSITORY);
        const prismaService = moduleRef.get(PrismaService);

        expect(repository).toBeInstanceOf(PrismaTestRunsRepository);
        expect(prismaService.isConnected).toBe(true);
        expect(connectSpy).toHaveBeenCalledOnce();
      },
      15_000,
    );
  });

  describe('DATABASE_URL configured but PostgreSQL unreachable (real PrismaService)', () => {
    it(
      'should reject initialization in development and prevent application startup',
      async () => {
        const unreachablePort = await getUnusedLocalPort();
        const unreachableUrl = `postgresql://postgres:postgres@127.0.0.1:${unreachablePort}/testdb`;
        process.env.DATABASE_URL = unreachableUrl;
        process.env.NODE_ENV = 'development';

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  DATABASE_URL: unreachableUrl,
                  NODE_ENV: 'development',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        const repository = moduleRef.get(TEST_RUNS_REPOSITORY);
        const prismaService = moduleRef.get(PrismaService);
        expect(repository).toBeInstanceOf(PrismaTestRunsRepository);

        await expect(moduleRef.init()).rejects.toThrow(
          'Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required.',
        );
        expect(prismaService.isConnected).toBe(false);
      },
      15_000,
    );

    it(
      'should reject initialization in production and prevent application startup',
      async () => {
        const unreachablePort = await getUnusedLocalPort();
        const unreachableUrl = `postgresql://postgres:postgres@127.0.0.1:${unreachablePort}/testdb`;
        process.env.DATABASE_URL = unreachableUrl;
        process.env.NODE_ENV = 'production';
        process.env.WORKER_SHARED_SECRET = 'a'.repeat(32);
        process.env.AI_SERVICE_SHARED_SECRET = 'ai-secret-32chars-unique-12345678';
        delete process.env.LOCAL_TEST_FIXTURE_ORIGIN;

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  DATABASE_URL: unreachableUrl,
                  NODE_ENV: 'production',
                  WORKER_SHARED_SECRET: 'a'.repeat(32),
                  AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        const prismaService = moduleRef.get(PrismaService);

        await expect(moduleRef.init()).rejects.toThrow(
          'Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required.',
        );
        expect(prismaService.isConnected).toBe(false);
      },
      15_000,
    );
  });

  describe('DATABASE_URL absent in production (real PrismaService)', () => {
    it(
      'should fail startup without inserting placeholder DATABASE_URL',
      async () => {
        delete process.env.DATABASE_URL;
        process.env.NODE_ENV = 'production';
        process.env.WORKER_SHARED_SECRET = 'a'.repeat(32);
        process.env.AI_SERVICE_SHARED_SECRET = 'ai-secret-32chars-unique-12345678';
        delete process.env.LOCAL_TEST_FIXTURE_ORIGIN;

        moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              load: [
                () => ({
                  NODE_ENV: 'production',
                  WORKER_SHARED_SECRET: 'a'.repeat(32),
                  AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
                }),
              ],
            }),
            TestRunsModule,
          ],
        }).compile();

        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(
          Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL'),
        ).toBe(false);

        const prismaService = moduleRef.get(PrismaService);

        await expect(moduleRef.init()).rejects.toThrow(
          'DATABASE_URL is not configured. Production mode requires a PostgreSQL database connection.',
        );
        expect(prismaService.isConnected).toBe(false);
      },
      15_000,
    );
  });

  describe('LOCAL_TEST_FIXTURE_ORIGIN production rejection regression test', () => {
    it(
      'should reject production module initialization when LOCAL_TEST_FIXTURE_ORIGIN is explicitly configured',
      async () => {
        const configuredUrl = 'postgresql://test:test@localhost:5432/testdb';
        process.env.DATABASE_URL = configuredUrl;
        process.env.NODE_ENV = 'production';
        process.env.WORKER_SHARED_SECRET = 'a'.repeat(32);
        process.env.AI_SERVICE_SHARED_SECRET = 'ai-secret-32chars-unique-12345678';
        process.env.LOCAL_TEST_FIXTURE_ORIGIN = 'http://127.0.0.1:3456';

        await expect(
          Test.createTestingModule({
            imports: [
              ConfigModule.forRoot({
                isGlobal: true,
                ignoreEnvFile: true,
                load: [
                  () => ({
                    DATABASE_URL: configuredUrl,
                    NODE_ENV: 'production',
                    WORKER_SHARED_SECRET: 'a'.repeat(32),
                    AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
                    LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456',
                  }),
                ],
              }),
              TestRunsModule,
            ],
          }).compile(),
        ).rejects.toThrow(
          'LOCAL_TEST_FIXTURE_ORIGIN must not be configured in production',
        );
      },
      15_000,
    );
  });
});
