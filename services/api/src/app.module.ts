import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { SafeExceptionFilter } from './common/filters/safe-exception.filter.js';
import { aiServiceConfig } from './config/ai-service.config.js';
import { envSchema } from './config/env.validation.js';
import { workerConfig } from './config/worker.config.js';
import { HealthController } from './health/health.controller.js';
import { TestRunsModule } from './test-runs/test-runs.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validationSchema: envSchema,
      load: [aiServiceConfig, workerConfig],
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
export class AppModule {}
