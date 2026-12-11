import { z } from 'zod';
import {
  SUPPORTED_PLANNER_ACTIONS,
  type SupportedPlannerAction,
} from '../test-runs.types.js';
import {
  hasControlCharacters,
  MAX_WEBSITE_URL_LENGTH,
  validateHttpUrlSyntax,
} from '../url-security.utils.js';
import { MAX_TEST_GOAL_LENGTH } from './create-test-run.dto.js';

export { SUPPORTED_PLANNER_ACTIONS, type SupportedPlannerAction };

// Limits aligned with services/automation-worker/src/schemas/job.schema.ts.
export const MAX_PLAN_STEPS = 20;
export const MAX_PLAN_ESTIMATED_STEPS = 50;
export const MAX_PLAN_ID_LENGTH = 128;
export const MAX_PLAN_STRATEGY_LENGTH = 128;
export const MAX_PLANNER_MODE_LENGTH = 128;
export const MAX_PLAN_GOAL_LENGTH = MAX_TEST_GOAL_LENGTH;
export const MAX_PLAN_STEP_DESCRIPTION_LENGTH = 500;
export const MAX_PLAN_STEP_EXPECTED_RESULT_LENGTH = 500;
export const MAX_PLAN_STEP_TARGET_LENGTH = MAX_WEBSITE_URL_LENGTH;
export const MAX_PLAN_ASSERTIONS = 50;
export const MAX_PLAN_ASSERTION_LENGTH = 500;

const DANGEROUS_TARGET_SCHEME_REGEX =
  /^(?:javascript|vbscript|data|file|ftp|gopher|blob|about):/i;
const DANGEROUS_SCRIPT_TAG_REGEX = /<script\b/i;

function createBoundedStringSchema(
  fieldLabel: string,
  maxLength: number,
  allowTabAndNewlines = false,
) {
  return z
    .string()
    .refine(
      (value) => !hasControlCharacters(value, allowTabAndNewlines),
      `${fieldLabel} must not contain control characters.`,
    )
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, `${fieldLabel} is required.`)
        .max(
          maxLength,
          `${fieldLabel} must be at most ${maxLength} characters.`,
        ),
    );
}

function createHttpUrlSchema(fieldLabel: string) {
  return z
    .string()
    .superRefine((value, ctx) => {
      const result = validateHttpUrlSyntax(value, fieldLabel);
      if (!result.valid) {
        ctx.addIssue({
          code: 'custom',
          message: result.reason,
        });
      }
    })
    .transform((value) => value.trim());
}

export const plannerStepSchema = z
  .strictObject({
    step_number: z.number().int().positive(),
    action: z.enum(SUPPORTED_PLANNER_ACTIONS),
    description: createBoundedStringSchema(
      'step.description',
      MAX_PLAN_STEP_DESCRIPTION_LENGTH,
      true,
    ),
    target: createBoundedStringSchema(
      'step.target',
      MAX_PLAN_STEP_TARGET_LENGTH,
      false,
    ),
    expected_result: createBoundedStringSchema(
      'step.expected_result',
      MAX_PLAN_STEP_EXPECTED_RESULT_LENGTH,
      true,
    ),
  })
  .superRefine((step, ctx) => {
    if (step.action === 'navigate') {
      const urlCheck = validateHttpUrlSyntax(step.target, 'step.target');
      if (!urlCheck.valid) {
        ctx.addIssue({
          code: 'custom',
          path: ['target'],
          message: urlCheck.reason,
        });
      }
      return;
    }

    if (
      DANGEROUS_TARGET_SCHEME_REGEX.test(step.target) ||
      DANGEROUS_SCRIPT_TAG_REGEX.test(step.target)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['target'],
        message: 'step.target contains disallowed protocol or script content.',
      });
      return;
    }

    if (/^https?:/i.test(step.target)) {
      const urlCheck = validateHttpUrlSyntax(step.target, 'step.target');
      if (!urlCheck.valid) {
        ctx.addIssue({
          code: 'custom',
          path: ['target'],
          message: urlCheck.reason,
        });
      }
    }
  });

export const plannerPlanSchema = z
  .strictObject({
    plan_id: createBoundedStringSchema(
      'plan.plan_id',
      MAX_PLAN_ID_LENGTH,
      false,
    ),
    target_url: createHttpUrlSchema('plan.target_url'),
    goal: createBoundedStringSchema('plan.goal', MAX_PLAN_GOAL_LENGTH, true),
    strategy: createBoundedStringSchema(
      'plan.strategy',
      MAX_PLAN_STRATEGY_LENGTH,
      false,
    ),
    estimated_steps: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_PLAN_ESTIMATED_STEPS),
    steps: z.array(plannerStepSchema).min(1).max(MAX_PLAN_STEPS),
    assertions: z
      .array(
        createBoundedStringSchema(
          'plan.assertions[]',
          MAX_PLAN_ASSERTION_LENGTH,
          true,
        ),
      )
      .max(MAX_PLAN_ASSERTIONS),
  })
  .superRefine((plan, ctx) => {
    plan.steps.forEach((step, index) => {
      const expectedStepNumber = index + 1;
      if (step.step_number !== expectedStepNumber) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'step_number'],
          message: `step_number must be ${expectedStepNumber}.`,
        });
      }
    });
  });

export const djangoPlannerResponseSchema = z.strictObject({
  success: z.literal(true),
  planner_mode: createBoundedStringSchema(
    'planner_mode',
    MAX_PLANNER_MODE_LENGTH,
    false,
  ),
  plan: plannerPlanSchema,
});

export type DjangoPlannerResponseDto = z.infer<
  typeof djangoPlannerResponseSchema
>;

export type PlannerResponseValidationResult =
  | { valid: true; data: DjangoPlannerResponseDto }
  | { valid: false; issuePaths: string[] };

function formatIssuePath(path: PropertyKey[]): string {
  if (path.length === 0) {
    return 'root';
  }
  return path
    .map((segment) =>
      typeof segment === 'number' || /^[a-zA-Z0-9_]+$/.test(String(segment))
        ? String(segment)
        : '[redacted]',
    )
    .join('.');
}

/**
 * Validates raw planner payloads against structural, length, action allowlist,
 * URL syntax, and target-origin consistency rules without mutating or dropping steps.
 */
export function validatePlannerResponse(
  rawData: unknown,
  expectedTargetUrl?: string,
): PlannerResponseValidationResult {
  let parsed: ReturnType<typeof djangoPlannerResponseSchema.safeParse>;
  try {
    parsed = djangoPlannerResponseSchema.safeParse(rawData);
  } catch {
    return { valid: false, issuePaths: ['root'] };
  }

  if (!parsed.success) {
    return {
      valid: false,
      issuePaths: parsed.error.issues.map((issue) =>
        formatIssuePath(issue.path),
      ),
    };
  }

  if (expectedTargetUrl !== undefined) {
    const expectedSyntax = validateHttpUrlSyntax(
      expectedTargetUrl,
      'request.target_url',
    );
    if (!expectedSyntax.valid) {
      return { valid: false, issuePaths: ['request.target_url'] };
    }

    const expectedOrigin = expectedSyntax.url.origin;
    const invalidOriginPaths: string[] = [];

    const planUrlSyntax = validateHttpUrlSyntax(
      parsed.data.plan.target_url,
      'plan.target_url',
    );
    if (!planUrlSyntax.valid || planUrlSyntax.url.origin !== expectedOrigin) {
      invalidOriginPaths.push('plan.target_url');
    }

    parsed.data.plan.steps.forEach((step, index) => {
      if (step.action === 'navigate' || /^https?:/i.test(step.target)) {
        const stepUrlSyntax = validateHttpUrlSyntax(
          step.target,
          'step.target',
        );
        if (
          !stepUrlSyntax.valid ||
          stepUrlSyntax.url.origin !== expectedOrigin
        ) {
          invalidOriginPaths.push(`plan.steps.${index}.target`);
        }
      }
    });

    if (invalidOriginPaths.length > 0) {
      return { valid: false, issuePaths: invalidOriginPaths };
    }
  }

  return { valid: true, data: parsed.data };
}
