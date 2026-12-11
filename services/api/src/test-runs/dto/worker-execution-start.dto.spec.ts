import { describe, expect, it } from 'vitest';
import { testRunIdParamSchema } from './worker-execution-result.dto.js';
import {
  MAX_WORKER_IDENTIFIER_LENGTH,
  workerExecutionStartSchema,
} from './worker-execution-start.dto.js';

describe('workerExecutionStartSchema', () => {
  it('accepts valid workerId and workerInstanceId and trims surrounding whitespace', () => {
    const parsed = workerExecutionStartSchema.parse({
      workerId: '  autoqa-playwright-worker  ',
      workerInstanceId: '  unique-process-instance-id  ',
    });

    expect(parsed).toEqual({
      workerId: 'autoqa-playwright-worker',
      workerInstanceId: 'unique-process-instance-id',
    });
  });

  it('accepts exact 128-character trimmed identifiers', () => {
    const maxLen = 'w'.repeat(MAX_WORKER_IDENTIFIER_LENGTH);
    const parsed = workerExecutionStartSchema.parse({
      workerId: `  ${maxLen}  `,
      workerInstanceId: maxLen,
    });

    expect(parsed.workerId).toHaveLength(MAX_WORKER_IDENTIFIER_LENGTH);
    expect(parsed.workerInstanceId).toHaveLength(MAX_WORKER_IDENTIFIER_LENGTH);
  });

  it.each([
    {
      name: 'missing workerId',
      payload: { workerInstanceId: 'inst-1' },
    },
    {
      name: 'missing workerInstanceId',
      payload: { workerId: 'autoqa-playwright-worker' },
    },
    {
      name: 'empty workerId',
      payload: { workerId: '', workerInstanceId: 'inst-1' },
    },
    {
      name: 'whitespace-only workerId',
      payload: { workerId: '   ', workerInstanceId: 'inst-1' },
    },
    {
      name: 'whitespace-only workerInstanceId',
      payload: { workerId: 'autoqa-playwright-worker', workerInstanceId: '   ' },
    },
    {
      name: 'workerId exceeding 128 characters',
      payload: {
        workerId: 'a'.repeat(MAX_WORKER_IDENTIFIER_LENGTH + 1),
        workerInstanceId: 'inst-1',
      },
    },
    {
      name: 'workerInstanceId exceeding 128 characters',
      payload: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'b'.repeat(MAX_WORKER_IDENTIFIER_LENGTH + 1),
      },
    },
    {
      name: 'control characters in workerId',
      payload: { workerId: 'worker\n1', workerInstanceId: 'inst-1' },
    },
    {
      name: 'null byte in workerInstanceId',
      payload: { workerId: 'worker-1', workerInstanceId: 'inst\0-1' },
    },
    {
      name: 'non-string workerId',
      payload: { workerId: 123, workerInstanceId: 'inst-1' },
    },
    {
      name: 'non-string workerInstanceId',
      payload: { workerId: 'worker-1', workerInstanceId: null },
    },
    {
      name: 'empty object',
      payload: {},
    },
    {
      name: 'array payload',
      payload: ['worker-1', 'inst-1'],
    },
    {
      name: 'unknown property',
      payload: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        extraField: 'unexpected',
      },
    },
    {
      name: 'authoritative executionStartedAt override attempt',
      payload: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        executionStartedAt: '2026-12-06T00:00:00.000Z',
      },
    },
    {
      name: 'authoritative executionDeadlineAt override attempt',
      payload: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        executionDeadlineAt: '2099-12-06T00:00:00.000Z',
      },
    },
    {
      name: 'authoritative startedAt or timestamp override attempt',
      payload: {
        workerId: 'autoqa-playwright-worker',
        workerInstanceId: 'inst-1',
        startedAt: '2026-12-06T00:00:00.000Z',
      },
    },
  ])('rejects $name', ({ payload }) => {
    const result = workerExecutionStartSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });
});

describe('testRunIdParamSchema', () => {
  it('accepts valid trimmed testRunId values', () => {
    expect(testRunIdParamSchema.parse('  run_123-ABC  ')).toBe('run_123-ABC');
  });

  it.each(['', '   ', 'bad id', 'bad$id', '../secret', 'a'.repeat(65)])(
    'rejects invalid testRunId %j',
    (rawId) => {
      expect(testRunIdParamSchema.safeParse(rawId).success).toBe(false);
    },
  );
});
