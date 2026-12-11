import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import {
  createTestRunSchema,
  type CreateTestRunDto,
} from './dto/create-test-run.dto.js';
import type {
  TestRunListResponseDto,
  TestRunResponseDto,
} from './dto/test-run-response.dto.js';
import { TestRunsService } from './test-runs.service.js';

@Controller('test-runs')
export class TestRunsController {
  constructor(private readonly testRunsService: TestRunsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Body({ schema: createTestRunSchema }) body: CreateTestRunDto,
  ): Promise<TestRunResponseDto> {
    return this.testRunsService.createTestRun(body);
  }

  @Get()
  findAll(): Promise<TestRunListResponseDto> {
    return this.testRunsService.listTestRuns();
  }

  @Get(':id')
  findOne(@Param('id') id: string): Promise<TestRunResponseDto> {
    return this.testRunsService.getTestRunById(id);
  }

  @Get(':id/screenshot')
  @Header('Content-Type', 'image/png')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  async getScreenshot(@Param('id') id: string): Promise<StreamableFile> {
    const buffer = await this.testRunsService.getRunScreenshot(id);
    return new StreamableFile(buffer);
  }

  @Get(':id/screenshots/:fileName')
  @Header('Content-Type', 'image/png')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  async getActionScreenshot(
    @Param('id') id: string,
    @Param('fileName') fileName: string,
  ): Promise<StreamableFile> {
    const buffer = await this.testRunsService.getRunActionScreenshot(
      id,
      fileName,
    );
    return new StreamableFile(buffer);
  }
}
