import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  aiServiceConfig,
  type AiServiceConfig,
} from '../config/ai-service.config.js';
import {
  workerConfig,
  type WorkerConfig,
} from '../config/worker.config.js';
import { PrismaModule } from '../database/prisma.module.js';
import { PrismaTestRunsRepository } from '../database/prisma-test-runs.repository.js';
import { InMemoryTestRunsRepository } from './in-memory-test-runs.repository.js';
import { InternalTestRunsController } from './internal-test-runs.controller.js';
import { PlannerClientService } from './planner-client.service.js';
import { TestRunsController } from './test-runs.controller.js';
import { TEST_RUNS_REPOSITORY } from './test-runs.repository.js';
import { TestRunsService } from './test-runs.service.js';
import {
  defaultDnsResolver,
  DNS_RESOLVER,
  URL_SECURITY_OPTIONS,
  UrlSecurityService,
} from './url-security.service.js';
import { WorkerClientService } from './worker-client.service.js';
import { WorkerSecretGuard } from './worker-secret.guard.js';

@Module({
  imports: [
    ConfigModule.forFeature(aiServiceConfig),
    ConfigModule.forFeature(workerConfig),
    HttpModule.registerAsync({
      imports: [ConfigModule.forFeature(aiServiceConfig)],
      inject: [aiServiceConfig.KEY],
      useFactory: (config: AiServiceConfig) => ({
        timeout: config.timeoutMs,
        maxRedirects: 0,
      }),
    }),
    PrismaModule,
  ],
  controllers: [TestRunsController, InternalTestRunsController],
  providers: [
    {
      provide: DNS_RESOLVER,
      useValue: defaultDnsResolver,
    },
    {
      provide: URL_SECURITY_OPTIONS,
      inject: [workerConfig.KEY],
      useFactory: (config: WorkerConfig) => ({
        localTestFixtureOrigin: config.localTestFixtureOrigin,
      }),
    },
    UrlSecurityService,
    PlannerClientService,
    WorkerClientService,
    WorkerSecretGuard,
    // Provide both repository implementations
    InMemoryTestRunsRepository,
    PrismaTestRunsRepository,
    {
      provide: TEST_RUNS_REPOSITORY,
      inject: [
        ConfigService,
        InMemoryTestRunsRepository,
        PrismaTestRunsRepository,
      ],
      useFactory: (
        configService: ConfigService,
        inMemoryRepo: InMemoryTestRunsRepository,
        prismaRepo: PrismaTestRunsRepository,
      ) => {
        const databaseUrl = configService.get<string>('DATABASE_URL');
        const nodeEnv =
          configService.get<string>('NODE_ENV')?.trim() || 'development';
        const isProduction = nodeEnv === 'production';

        // Always use PrismaTestRunsRepository when DATABASE_URL is configured.
        // PrismaService.onModuleInit() validates the connection on startup and fails
        // fast in all environments when PostgreSQL is unreachable.
        if (databaseUrl && databaseUrl.trim().length > 0) {
          console.log('✓ Using PrismaTestRunsRepository (DATABASE_URL configured)');
          return prismaRepo;
        }

        // Development/test: select in-memory repository when DATABASE_URL is not configured.
        // Production: startup fails via envSchema validation and PrismaService.onModuleInit().
        if (!isProduction) {
          console.log('ℹ️  Using InMemoryTestRunsRepository (DATABASE_URL not configured)');
        }

        return inMemoryRepo;
      },
    },
    TestRunsService,
  ],
  exports: [TestRunsService],
})
export class TestRunsModule {}
