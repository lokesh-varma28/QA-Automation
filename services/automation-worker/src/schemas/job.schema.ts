import { z } from 'zod';
import { SAFE_TEST_RUN_ID_REGEX } from '../security/artifacts.js';
import {
  hasControlCharacters,
  MAX_WEBSITE_URL_LENGTH,
} from '../security/url-security.utils.js';

/**
 * Explicit allowlist of executable actions.
 * 
 * These are the ONLY actions the automation worker can execute.
 * Any other action type will be rejected at job submission time.
 * 
 * Note: The Django AI planner may generate additional action types,
 * but only these three are supported by the Playwright execution engine.
 */
export const SUPPORTED_ACTIONS = [
  'navigate',
  'assert_page_ready',
  'check_runtime_errors',
] as const;

const supportedActionSchema = z.enum(SUPPORTED_ACTIONS);

const plannerStepSchema = z.strictObject({
  step_number: z.number().int().positive(),
  action: supportedActionSchema,
  description: z.string().trim().min(1).max(500),
  target: z.string().trim().min(1).max(MAX_WEBSITE_URL_LENGTH),
  expected_result: z.string().trim().min(1).max(500),
});

const plannerPlanSchema = z.strictObject({
  plan_id: z.string().trim().min(1).max(128),
  target_url: z.string().trim().min(1).max(MAX_WEBSITE_URL_LENGTH),
  goal: z.string().trim().min(1).max(500),
  strategy: z.string().trim().min(1).max(128),
  estimated_steps: z.number().int().nonnegative().max(50),
  steps: z.array(plannerStepSchema).min(1).max(20),
  assertions: z.array(z.string().trim().min(1).max(500)).max(50),
});

export const executionJobRequestSchema = z.strictObject({
  testRunId: z
    .string()
    .trim()
    .regex(
      SAFE_TEST_RUN_ID_REGEX,
      'testRunId must be 1..64 alphanumeric, hyphen, or underscore characters',
    ),
  websiteUrl: z
    .string()
    .trim()
    .min(1, 'websiteUrl is required')
    .max(MAX_WEBSITE_URL_LENGTH)
    .refine(
      (value) => !hasControlCharacters(value, false),
      'websiteUrl must not contain control characters',
    ),
  testGoal: z
    .string()
    .trim()
    .min(8, 'testGoal must contain at least 8 trimmed characters')
    .max(500, 'testGoal must be at most 500 characters')
    .refine(
      (value) => !hasControlCharacters(value, true),
      'testGoal must not contain control characters',
    ),
  plan: plannerPlanSchema,
});

export type ValidatedExecutionJobRequest = z.infer<
  typeof executionJobRequestSchema
>;
