import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { TestRunResponseDto } from './dto/test-run-response.dto.js';
import {
  workerExecutionStartSchema,
  type WorkerExecutionStartDto,
} from './dto/worker-execution-start.dto.js';
import {
  testRunIdParamSchema,
  workerExecutionResultCallbackSchema,
  type WorkerExecutionResultCallbackDto,
} from './dto/worker-execution-result.dto.js';
import { TestRunsService } from './test-runs.service.js';
import { WorkerSecretGuard } from './worker-secret.guard.js';

@Controller('internal/test-runs')
@UseGuards(WorkerSecretGuard)
export class InternalTestRunsController {
  constructor(private readonly testRunsService: TestRunsService) {}

  @Post(':id/execution-start')
  @HttpCode(HttpStatus.OK)
  recordExecutionStart(
    @Param('id', { schema: testRunIdParamSchema }) id: string,
    @Body({ schema: workerExecutionStartSchema })
    body: WorkerExecutionStartDto,
  ): Promise<TestRunResponseDto> {
    return this.testRunsService.recordExecutionStart(id, body);
  }

  @Post(':id/execution-result')
  @HttpCode(HttpStatus.OK)
  recordExecutionResult(
    @Param('id', { schema: testRunIdParamSchema }) id: string,
    @Body({ schema: workerExecutionResultCallbackSchema })
    body: WorkerExecutionResultCallbackDto,
  ): Promise<TestRunResponseDto> {
    return this.testRunsService.recordExecutionResult(id, body);
  }
}
