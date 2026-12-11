import { z } from 'zod';
import {
  hasControlCharacters,
  MAX_WEBSITE_URL_LENGTH,
} from '../url-security.utils.js';

export const MIN_TEST_GOAL_LENGTH = 8;
export const MAX_TEST_GOAL_LENGTH = 500;

export const createTestRunSchema = z.strictObject({
  websiteUrl: z
    .string()
    .trim()
    .min(1, 'websiteUrl is required')
    .max(
      MAX_WEBSITE_URL_LENGTH,
      `websiteUrl must be at most ${MAX_WEBSITE_URL_LENGTH} characters`,
    )
    .refine(
      (value) => !hasControlCharacters(value, false),
      'websiteUrl must not contain control characters',
    ),
  testGoal: z
    .string()
    .trim()
    .min(
      MIN_TEST_GOAL_LENGTH,
      `testGoal must contain at least ${MIN_TEST_GOAL_LENGTH} trimmed characters`,
    )
    .max(
      MAX_TEST_GOAL_LENGTH,
      `testGoal must be at most ${MAX_TEST_GOAL_LENGTH} characters`,
    )
    .refine(
      (value) => !hasControlCharacters(value, true),
      'testGoal must not contain control characters',
    ),
});

export type CreateTestRunDto = z.infer<typeof createTestRunSchema>;
