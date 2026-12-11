import { describe, expect, it } from 'vitest';
import { executionJobRequestSchema, SUPPORTED_ACTIONS } from '../src/schemas/job.schema.js';
import type { ExecutionJobRequest } from '../src/types/contracts.js';

describe('Job Schema Validation', () => {
  describe('Action Allowlist', () => {
    it('should accept all three supported actions', () => {
      const supportedActions = ['navigate', 'assert_page_ready', 'check_runtime_errors'];
      
      for (const action of supportedActions) {
        const validJob: ExecutionJobRequest = {
          testRunId: 'test-run-123',
          websiteUrl: 'https://example.com',
          testGoal: 'Test the homepage functionality',
          plan: {
            plan_id: 'plan-abc-123',
            target_url: 'https://example.com',
            goal: 'Test the homepage',
            strategy: 'standard',
            estimated_steps: 1,
            steps: [
              {
                step_number: 1,
                action: action,
                description: `Test ${action} action`,
                target: 'https://example.com',
                expected_result: 'Action completes successfully',
              },
            ],
            assertions: ['Page loads correctly'],
          },
        };

        const result = executionJobRequestSchema.safeParse(validJob);
        expect(result.success, `Action "${action}" should be accepted`).toBe(true);
      }
    });

    it('should reject execute_javascript action', () => {
      const jobWithExecuteJs: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test the homepage functionality',
        plan: {
          plan_id: 'plan-abc-123',
          target_url: 'https://example.com',
          goal: 'Test the homepage',
          strategy: 'standard',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'execute_javascript' as any,
              description: 'Execute custom JavaScript',
              target: 'https://example.com',
              expected_result: 'Script executes',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(jobWithExecuteJs);
      expect(result.success).toBe(false);
      if (!result.success) {
        const errorMessage = result.error.issues[0].message;
        expect(errorMessage).toContain('navigate');
        expect(errorMessage).toContain('assert_page_ready');
        expect(errorMessage).toContain('check_runtime_errors');
      }
    });

    it('should reject unknown action types', () => {
      const unknownActions = [
        'verify_auth_flow',
        'verify_search_flow',
        'verify_form_validation',
        'inspect_navigation',
        'capture_layout_snapshot',
        'click_button',
        'fill_form',
        'arbitrary_action',
      ];

      for (const action of unknownActions) {
        const jobWithUnknownAction: ExecutionJobRequest = {
          testRunId: 'test-run-123',
          websiteUrl: 'https://example.com',
          testGoal: 'Test the homepage functionality',
          plan: {
            plan_id: 'plan-abc-123',
            target_url: 'https://example.com',
            goal: 'Test the homepage',
            strategy: 'standard',
            estimated_steps: 1,
            steps: [
              {
                step_number: 1,
                action: action as any,
                description: `Test ${action} action`,
                target: 'https://example.com',
                expected_result: 'Action completes',
              },
            ],
            assertions: [],
          },
        };

        const result = executionJobRequestSchema.safeParse(jobWithUnknownAction);
        expect(result.success, `Action "${action}" should be rejected`).toBe(false);
      }
    });

    it('should validate SUPPORTED_ACTIONS constant matches expected values', () => {
      expect(SUPPORTED_ACTIONS).toEqual(['navigate', 'assert_page_ready', 'check_runtime_errors']);
    });
  });

  describe('Valid Job Structures', () => {
    it('should accept a minimal valid job with navigate action', () => {
      const validJob: ExecutionJobRequest = {
        testRunId: 'valid-test-run-id',
        websiteUrl: 'https://example.com',
        testGoal: 'Navigate to the homepage',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test homepage',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate to homepage',
              target: 'https://example.com',
              expected_result: 'Homepage loads',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(validJob);
      expect(result.success).toBe(true);
    });

    it('should accept a job with all three supported actions in sequence', () => {
      const validJob: ExecutionJobRequest = {
        testRunId: 'test-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Complete navigation and verification flow',
        plan: {
          plan_id: 'plan-456',
          target_url: 'https://example.com',
          goal: 'Full test flow',
          strategy: 'comprehensive',
          estimated_steps: 3,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate to target',
              target: 'https://example.com/page',
              expected_result: 'Page loads',
            },
            {
              step_number: 2,
              action: 'assert_page_ready',
              description: 'Verify page is ready',
              target: 'https://example.com/page',
              expected_result: 'Page renders correctly',
            },
            {
              step_number: 3,
              action: 'check_runtime_errors',
              description: 'Check for JavaScript errors',
              target: 'https://example.com/page',
              expected_result: 'No runtime errors detected',
            },
          ],
          assertions: ['Page is functional', 'No errors present'],
        },
      };

      const result = executionJobRequestSchema.safeParse(validJob);
      expect(result.success).toBe(true);
    });

    it('should accept a job with maximum 20 steps', () => {
      const steps = Array.from({ length: 20 }, (_, i) => ({
        step_number: i + 1,
        action: 'navigate' as const,
        description: `Step ${i + 1} description`,
        target: `https://example.com/page${i + 1}`,
        expected_result: `Step ${i + 1} completes`,
      }));

      const validJob: ExecutionJobRequest = {
        testRunId: 'test-max-steps',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with maximum steps',
        plan: {
          plan_id: 'plan-max',
          target_url: 'https://example.com',
          goal: 'Maximum steps test',
          strategy: 'comprehensive',
          estimated_steps: 20,
          steps,
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(validJob);
      expect(result.success).toBe(true);
    });

    it('should reject a job with more than 20 steps', () => {
      const steps = Array.from({ length: 21 }, (_, i) => ({
        step_number: i + 1,
        action: 'navigate' as const,
        description: `Step ${i + 1} description`,
        target: `https://example.com/page${i + 1}`,
        expected_result: `Step ${i + 1} completes`,
      }));

      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-too-many-steps',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with too many steps',
        plan: {
          plan_id: 'plan-overflow',
          target_url: 'https://example.com',
          goal: 'Too many steps test',
          strategy: 'comprehensive',
          estimated_steps: 21,
          steps,
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });
  });

  describe('Existing Security Validations', () => {
    it('should reject testRunId with invalid characters', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test@run#123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test the homepage',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should reject websiteUrl with control characters', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com\x00malicious',
        testGoal: 'Test the homepage',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should reject testGoal shorter than 8 characters', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Short',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should reject testGoal with control characters', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test the homepage\x00with null byte',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should validate URL length constraints', () => {
      const longUrl = 'https://example.com/' + 'a'.repeat(3000);
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: longUrl,
        testGoal: 'Test with extremely long URL',
        plan: {
          plan_id: 'plan-123',
          target_url: longUrl,
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: longUrl,
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });
  });

  describe('Plan Structure Validation', () => {
    it('should require at least one step', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test without steps',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 0,
          steps: [],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should validate step_number is positive', () => {
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with invalid step number',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 0,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should enforce maximum 50 assertions', () => {
      const tooManyAssertions = Array.from({ length: 51 }, (_, i) => `Assertion ${i + 1}`);
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with too many assertions',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: tooManyAssertions,
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });
  });

  describe('Field Length Constraints', () => {
    it('should enforce description maximum length of 500 characters', () => {
      const longDescription = 'a'.repeat(501);
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with long description',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: longDescription,
              target: 'https://example.com',
              expected_result: 'Success',
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });

    it('should enforce expected_result maximum length of 500 characters', () => {
      const longExpectedResult = 'a'.repeat(501);
      const invalidJob: ExecutionJobRequest = {
        testRunId: 'test-run-123',
        websiteUrl: 'https://example.com',
        testGoal: 'Test with long expected result',
        plan: {
          plan_id: 'plan-123',
          target_url: 'https://example.com',
          goal: 'Test',
          strategy: 'basic',
          estimated_steps: 1,
          steps: [
            {
              step_number: 1,
              action: 'navigate',
              description: 'Navigate',
              target: 'https://example.com',
              expected_result: longExpectedResult,
            },
          ],
          assertions: [],
        },
      };

      const result = executionJobRequestSchema.safeParse(invalidJob);
      expect(result.success).toBe(false);
    });
  });
});
