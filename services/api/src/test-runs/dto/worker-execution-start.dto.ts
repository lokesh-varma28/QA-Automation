import { z } from 'zod';
import { hasControlCharacters } from '../url-security.utils.js';

export const MAX_WORKER_IDENTIFIER_LENGTH = 128;

function createWorkerIdentifierSchema(fieldLabel: string) {
  return z
    .string()
    .refine(
      (value) => !hasControlCharacters(value, false),
      `${fieldLabel} must not contain control characters`,
    )
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, `${fieldLabel} is required`)
        .max(
          MAX_WORKER_IDENTIFIER_LENGTH,
          `${fieldLabel} must be at most ${MAX_WORKER_IDENTIFIER_LENGTH} characters`,
        ),
    );
}

export const workerExecutionStartSchema = z.strictObject({
  workerId: createWorkerIdentifierSchema('workerId'),
  workerInstanceId: createWorkerIdentifierSchema('workerInstanceId'),
});

export type WorkerExecutionStartDto = z.infer<
  typeof workerExecutionStartSchema
>;
