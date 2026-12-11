import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from './prisma.service.js';
import { PrismaTestRunsRepository } from './prisma-test-runs.repository.js';
import type { CreateTestRunPersistenceInput } from '../test-runs/test-runs.repository.js';

/**
 * Integration tests for PrismaTestRunsRepository.
 * These tests use an actual Prisma client but can be run with SQLite in-memory
 * for fast, isolated testing without requiring PostgreSQL.
 * 
 * To run these tests with SQLite:
 * 1. Set TEST_DATABASE_URL="file::memory:?cache=shared"
 * 2. Generate test Prisma client: npx prisma generate --schema=prisma/schema.test.prisma
 * 3. Run migrations: npx prisma migrate dev --schema=prisma/schema.test.prisma
 * 
 * Note: These tests are skipped by default if DATABASE_URL is not configured.
 */
describe('PrismaTestRunsRepository Integration Tests', () => {
  let prismaService: PrismaService;
  let repository: PrismaTestRunsRepository;
  let prismaClient: PrismaClient;
  let dbAvailable = false;

  beforeAll(async () => {
    // Use test database URL if available, otherwise skip
    const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    
    if (!databaseUrl) {
      console.log('Skipping integration tests: No DATABASE_URL configured');
      return;
    }

    // Create Prisma client for testing
    prismaClient = new PrismaClient({
      datasources: {
        db: {
          url: databaseUrl,
        },
      },
    });

    // Extend with PrismaService methods
    prismaService = Object.assign(prismaClient, PrismaService.prototype);
    
    try {
      // Connect to database
      await prismaClient.$connect();
      dbAvailable = true;
    } catch (error) {
      console.log('Could not connect to database, skipping integration tests:', error);
      await prismaClient.$disconnect().catch(() => {});
      return;
    }

    repository = new PrismaTestRunsRepository(prismaService);
  });

  afterAll(async () => {
    if (prismaClient && dbAvailable) {
      await prismaClient.$disconnect();
    }
  });

  beforeEach(async () => {
    // Only clean if we successfully connected
    if (dbAvailable && prismaService && repository) {
      // Clean database before each test
      await prismaService.cleanDatabase();
    }
  });

  describe('create and findById', () => {
    it.skipIf(!dbAvailable)('should create and retrieve a test run', async () => {
      const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Verify homepage loads successfully',
          status: 'queued',
          statusHistory: [
            {
              status: 'queued',
              timestamp: '2026-11-28T10:00:00.000Z',
            },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        expect(created.id).toBeDefined();
        expect(created.websiteUrl).toBe(input.websiteUrl);
        expect(created.testGoal).toBe(input.testGoal);
        expect(created.status).toBe(input.status);

        const retrieved = await repository.findById(created.id);

        expect(retrieved).not.toBeNull();
        expect(retrieved?.id).toBe(created.id);
        expect(retrieved?.websiteUrl).toBe(input.websiteUrl);
        expect(retrieved?.testGoal).toBe(input.testGoal);
      });
    });

    describe('updateStatus', () => {
      it.skipIf(!dbAvailable)('should update test run status and preserve data', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Test navigation flow',
          status: 'queued',
          statusHistory: [
            {
              status: 'queued',
              timestamp: '2026-11-28T10:00:00.000Z',
            },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        const updated = await repository.updateStatus(created.id, {
          status: 'planning',
          statusTransition: {
            status: 'planning',
            timestamp: '2026-11-28T10:01:00.000Z',
          },
          updatedAt: '2026-11-28T10:01:00.000Z',
        });

        expect(updated.status).toBe('planning');
        expect(updated.statusHistory).toHaveLength(2);
        expect(updated.websiteUrl).toBe(input.websiteUrl);
        expect(updated.testGoal).toBe(input.testGoal);
      });

      it.skipIf(!dbAvailable)('should handle multiple status transitions', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Multi-step test',
          status: 'queued',
          statusHistory: [
            {
              status: 'queued',
              timestamp: '2026-11-28T10:00:00.000Z',
            },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        // Transition: queued -> planning
        await repository.updateStatus(created.id, {
          status: 'planning',
          statusTransition: {
            status: 'planning',
            timestamp: '2026-11-28T10:01:00.000Z',
          },
          plannedAt: '2026-11-28T10:01:00.000Z',
          updatedAt: '2026-11-28T10:01:00.000Z',
        });

        // Transition: planning -> running
        await repository.updateStatus(created.id, {
          status: 'running',
          statusTransition: {
            status: 'running',
            timestamp: '2026-11-28T10:02:00.000Z',
          },
          executionStartedAt: '2026-11-28T10:02:00.000Z',
          updatedAt: '2026-11-28T10:02:00.000Z',
        });

        // Transition: running -> passed
        const final = await repository.updateStatus(created.id, {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:03:00.000Z',
          },
          completedAt: '2026-11-28T10:03:00.000Z',
          updatedAt: '2026-11-28T10:03:00.000Z',
        });

        expect(final.status).toBe('passed');
        expect(final.statusHistory).toHaveLength(4);
        expect(final.completedAt).toBe('2026-11-28T10:03:00.000Z');
      });

      it.skipIf(!dbAvailable)('should store and retrieve error information', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Test that will fail',
          status: 'queued',
          statusHistory: [
            {
              status: 'queued',
              timestamp: '2026-11-28T10:00:00.000Z',
            },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        const errorObj = {
          code: 'PLANNER_TIMEOUT' as const,
          message: 'Planner service did not respond within timeout',
        };

        const updated = await repository.updateStatus(created.id, {
          status: 'failed',
          statusTransition: {
            status: 'failed',
            timestamp: '2026-11-28T10:02:00.000Z',
          },
          error: errorObj,
          failedAt: '2026-11-28T10:02:00.000Z',
          updatedAt: '2026-11-28T10:02:00.000Z',
        });

        expect(updated.error).toEqual(errorObj);
        expect(updated.failedAt).toBe('2026-11-28T10:02:00.000Z');

        const retrieved = await repository.findById(created.id);
        expect(retrieved?.error).toEqual(errorObj);
      });
    });

    describe('findAll', () => {
      it.skipIf(!dbAvailable)('should return test runs in reverse chronological order', async () => {
        const inputs: CreateTestRunPersistenceInput[] = [
          {
            websiteUrl: 'https://example1.com',
            testGoal: 'First test',
            status: 'queued',
            statusHistory: [{ status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' }],
            createdAt: '2026-11-28T10:00:00.000Z',
          },
          {
            websiteUrl: 'https://example2.com',
            testGoal: 'Second test',
            status: 'queued',
            statusHistory: [{ status: 'queued', timestamp: '2026-11-28T10:01:00.000Z' }],
            createdAt: '2026-11-28T10:01:00.000Z',
          },
          {
            websiteUrl: 'https://example3.com',
            testGoal: 'Third test',
            status: 'queued',
            statusHistory: [{ status: 'queued', timestamp: '2026-11-28T10:02:00.000Z' }],
            createdAt: '2026-11-28T10:02:00.000Z',
          },
        ];

        const created = await Promise.all(inputs.map((input) => repository.create(input)));

        const all = await repository.findAll();

        expect(all).toHaveLength(3);
        // Most recent first
        expect(all[0].testGoal).toBe('Third test');
        expect(all[1].testGoal).toBe('Second test');
        expect(all[2].testGoal).toBe('First test');
      });

      it.skipIf(!dbAvailable)('should return empty array when no test runs exist', async () => {
        const all = await repository.findAll();

        expect(all).toEqual([]);
      });
    });

    describe('persistence of plannerOutput and executionResult', () => {
      it.skipIf(!dbAvailable)('should persist and retrieve plannerOutput', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Test with planner output',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        const plannerOutput = {
          plannerMode: 'ai',
          plan: {
            plan_id: 'plan-abc-123',
            target_url: 'https://example.com',
            goal: 'Test with planner output',
            strategy: 'Navigate and verify elements',
            estimated_steps: 3,
            steps: [
              {
                step_number: 1,
                action: 'navigate',
                description: 'Navigate to homepage',
                target: 'https://example.com',
                expected_result: 'Page loads successfully',
              },
              {
                step_number: 2,
                action: 'click',
                description: 'Click the main CTA button',
                target: 'button.cta',
                expected_result: 'Form appears',
              },
            ],
            assertions: ['Page title is correct', 'CTA button is visible'],
          },
        };

        const updated = await repository.updateStatus(created.id, {
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: '2026-11-28T10:01:00.000Z',
          },
          plannerOutput,
          plannedAt: '2026-11-28T10:01:00.000Z',
          updatedAt: '2026-11-28T10:01:00.000Z',
        });

        expect(updated.plannerOutput).toEqual(plannerOutput);
        expect(updated.plannedAt).toBe('2026-11-28T10:01:00.000Z');

        // Verify persistence by retrieving from database
        const retrieved = await repository.findById(created.id);
        expect(retrieved?.plannerOutput).toEqual(plannerOutput);
        expect(retrieved?.plannedAt).toBe('2026-11-28T10:01:00.000Z');
      });

      it.skipIf(!dbAvailable)('should persist and retrieve executionResult with findings', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Test with execution findings',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        const executionResult = {
          workerId: 'worker-node-1',
          status: 'passed' as const,
          startedAt: '2026-11-28T10:02:00.000Z',
          endedAt: '2026-11-28T10:03:00.000Z',
          durationMs: 60000,
          finalUrl: 'https://example.com/result',
          httpStatus: 200,
          pageTitle: 'Example Result Page',
          summary: {
            totalSteps: 2,
            passedSteps: 2,
            failedSteps: 0,
            skippedSteps: 0,
            pageErrorCount: 0,
            http5xxCount: 0,
            consoleErrorCount: 1,
            blockedRequestCount: 0,
          },
          steps: [
            {
              stepNumber: 1,
              action: 'navigate',
              description: 'Navigate to homepage',
              target: 'https://example.com',
              expectedResult: 'Page loads',
              status: 'passed' as const,
              startedAt: '2026-11-28T10:02:00.000Z',
              endedAt: '2026-11-28T10:02:30.000Z',
              durationMs: 30000,
              message: 'Navigation successful',
            },
          ],
          pageErrors: [],
          http5xxResponses: [],
          consoleErrors: [
            {
              text: 'Warning: Deprecated API usage',
              timestamp: '2026-11-28T10:02:15.000Z',
            },
          ],
          blockedRequests: [],
          screenshot: {
            fileName: 'screenshot-123.png',
            mimeType: 'image/png' as const,
            sizeBytes: 45678,
            width: 1920,
            height: 1080,
            capturedAt: '2026-11-28T10:03:00.000Z',
          },
          error: null,
          findings: [
            {
              id: 'finding-accessibility-1',
              ruleId: 'missing-alt-text',
              category: 'accessibility' as const,
              severity: 'high' as const,
              classification: 'accessibility-warning' as const,
              title: 'Image missing alternative text',
              description: 'An image element does not have an alt attribute',
              affectedUrl: 'https://example.com',
              selector: 'img.hero-image',
              elementDescription: 'Hero banner image',
              detectedAt: '2026-11-28T10:02:45.000Z',
              remediationSuggestion: 'Add descriptive alt text to the image',
              evidence: {
                src: '/images/hero.jpg',
                visible: true,
              },
            },
            {
              id: 'finding-broken-resource-1',
              ruleId: 'broken-link',
              category: 'broken-resource' as const,
              severity: 'medium' as const,
              classification: 'navigation-failure' as const,
              title: 'Broken internal link detected',
              description: 'Internal link returns 404 Not Found',
              affectedUrl: 'https://example.com',
              selector: 'a[href="/old-page"]',
              elementDescription: 'Footer navigation link',
              detectedAt: '2026-11-28T10:02:50.000Z',
              evidence: {
                href: '/old-page',
                httpStatus: 404,
              },
            },
          ],
          findingSummary: {
            total: 2,
            bySeverity: {
              critical: 0,
              high: 1,
              medium: 1,
              low: 0,
              info: 0,
            },
            byCategory: {
              accessibility: 1,
              'broken-resource': 1,
              navigation: 0,
              content: 0,
              runtime: 0,
            },
          },
          skippedChecks: [
            {
              checkType: 'dom-discovery',
              target: 'https://external.com',
              reasonCode: 'EXTERNAL_DOMAIN',
              reason: 'Skipped external domain',
            },
          ],
          interactiveTesting: {
            status: 'completed' as const,
            skipReason: null,
            durationMs: 15000,
            summary: {
              totalPlannedActions: 3,
              executedActions: 3,
              passedActions: 2,
              failedActions: 1,
              skippedActions: 0,
              formsDiscovered: 1,
              formTestsExecuted: 1,
              formTestsPassed: 0,
              formTestsFailed: 1,
              formTestsSkipped: 0,
              navigationCandidates: 2,
              navigationTestsExecuted: 2,
              navigationTestsPassed: 2,
              navigationTestsFailed: 0,
              navigationTestsSkipped: 0,
              unknownControlsSkipped: 0,
            },
            actions: [
              {
                actionId: 'action-form-1',
                actionType: 'test_form_required_fields' as const,
                category: 'form' as const,
                target: 'Contact form',
                selector: 'form#contact',
                targetDescription: 'Main contact form',
                riskLevel: 'REVERSIBLE' as const,
                reason: 'Test required field validation',
                expectedOutcome: 'Form shows validation errors',
                timeoutMs: 5000,
                status: 'failed' as const,
                startedAt: '2026-11-28T10:02:30.000Z',
                endedAt: '2026-11-28T10:02:35.000Z',
                durationMs: 5000,
                message: 'Form submitted without validation',
                failureReason: 'No validation errors displayed',
                skipReasonCode: null,
                evidence: {
                  formSubmitted: true,
                  validationErrorsShown: false,
                },
                screenshotFileName: 'form-test-failure.png',
              },
            ],
          },
        };

        const updated = await repository.updateStatus(created.id, {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:03:00.000Z',
          },
          executionResult,
          executionStartedAt: '2026-11-28T10:02:00.000Z',
          completedAt: '2026-11-28T10:03:00.000Z',
          updatedAt: '2026-11-28T10:03:00.000Z',
        });

        expect(updated.executionResult).toEqual(executionResult);
        expect(updated.executionResult?.findings).toHaveLength(2);
        expect(updated.executionResult?.findingSummary?.total).toBe(2);
        expect(updated.executionResult?.interactiveTesting?.summary.totalPlannedActions).toBe(3);

        // Verify persistence by retrieving from database
        const retrieved = await repository.findById(created.id);
        expect(retrieved?.executionResult).toEqual(executionResult);
        expect(retrieved?.executionResult?.findings).toHaveLength(2);
        expect(retrieved?.executionResult?.findings?.[0].title).toBe('Image missing alternative text');
        expect(retrieved?.executionResult?.findings?.[1].category).toBe('broken-resource');
        expect(retrieved?.executionResult?.interactiveTesting?.actions).toHaveLength(1);
        expect(retrieved?.executionResult?.interactiveTesting?.actions?.[0].screenshotFileName).toBe('form-test-failure.png');
      });

      it.skipIf(!dbAvailable)('should persist complete statusHistory through multiple updates', async () => {
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Multi-stage test run',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);
        expect(created.statusHistory).toHaveLength(1);

        // Transition 1: queued -> planning
        await repository.updateStatus(created.id, {
          status: 'planning',
          statusTransition: {
            status: 'planning',
            timestamp: '2026-11-28T10:00:30.000Z',
            note: 'Starting AI planner',
          },
          updatedAt: '2026-11-28T10:00:30.000Z',
        });

        // Transition 2: planning -> planned
        await repository.updateStatus(created.id, {
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: '2026-11-28T10:01:00.000Z',
            note: 'Plan generated successfully',
          },
          plannedAt: '2026-11-28T10:01:00.000Z',
          updatedAt: '2026-11-28T10:01:00.000Z',
        });

        // Transition 3: planned -> running
        await repository.updateStatus(created.id, {
          status: 'running',
          statusTransition: {
            status: 'running',
            timestamp: '2026-11-28T10:01:30.000Z',
            note: 'Execution started on worker-1',
          },
          executionStartedAt: '2026-11-28T10:01:30.000Z',
          updatedAt: '2026-11-28T10:01:30.000Z',
        });

        // Transition 4: running -> passed
        const final = await repository.updateStatus(created.id, {
          status: 'passed',
          statusTransition: {
            status: 'passed',
            timestamp: '2026-11-28T10:02:00.000Z',
            note: 'All steps completed successfully',
          },
          completedAt: '2026-11-28T10:02:00.000Z',
          updatedAt: '2026-11-28T10:02:00.000Z',
        });

        expect(final.statusHistory).toHaveLength(5);
        expect(final.statusHistory.map(h => h.status)).toEqual([
          'queued',
          'planning',
          'planned',
          'running',
          'passed',
        ]);
        expect(final.statusHistory[1].note).toBe('Starting AI planner');
        expect(final.statusHistory[4].note).toBe('All steps completed successfully');

        // Verify persistence survives database retrieval
        const retrieved = await repository.findById(created.id);
        expect(retrieved?.statusHistory).toHaveLength(5);
        expect(retrieved?.statusHistory[2].status).toBe('planned');
        expect(retrieved?.statusHistory[2].note).toBe('Plan generated successfully');
      });

      it.skipIf(!dbAvailable)('should maintain data integrity after repository recreation', async () => {
        // This test simulates a server restart by creating a new repository instance
        const input: CreateTestRunPersistenceInput = {
          websiteUrl: 'https://example.com',
          testGoal: 'Persistence across restart',
          status: 'queued',
          statusHistory: [
            { status: 'queued', timestamp: '2026-11-28T10:00:00.000Z' },
          ],
          createdAt: '2026-11-28T10:00:00.000Z',
        };

        const created = await repository.create(input);

        const plannerOutput = {
          plannerMode: 'ai',
          plan: {
            plan_id: 'restart-test-plan',
            target_url: 'https://example.com',
            goal: 'Persistence across restart',
            strategy: 'Simple navigation',
            estimated_steps: 1,
            steps: [],
            assertions: [],
          },
        };

        await repository.updateStatus(created.id, {
          status: 'planned',
          statusTransition: {
            status: 'planned',
            timestamp: '2026-11-28T10:01:00.000Z',
          },
          plannerOutput,
          plannedAt: '2026-11-28T10:01:00.000Z',
          updatedAt: '2026-11-28T10:01:00.000Z',
        });

        // Simulate server restart: create new repository instance
        const newRepository = new PrismaTestRunsRepository(prismaService);

        // Retrieve data with new repository instance
        const retrieved = await newRepository.findById(created.id);

        // Verify ALL data persisted correctly
        expect(retrieved).not.toBeNull();
        expect(retrieved?.id).toBe(created.id);
        expect(retrieved?.websiteUrl).toBe('https://example.com');
        expect(retrieved?.testGoal).toBe('Persistence across restart');
        expect(retrieved?.status).toBe('planned');
        expect(retrieved?.plannerOutput).toEqual(plannerOutput);
        expect(retrieved?.plannedAt).toBe('2026-11-28T10:01:00.000Z');
        expect(retrieved?.statusHistory).toHaveLength(2);
        expect(retrieved?.statusHistory[1].status).toBe('planned');
      });
    });

    describe('error handling', () => {
      it.skipIf(!dbAvailable)('should throw error when updating non-existent test run', async () => {
        await expect(
          repository.updateStatus('non-existent-id', {
            status: 'planning',
            statusTransition: {
              status: 'planning',
              timestamp: '2026-11-28T10:00:00.000Z',
            },
            updatedAt: '2026-11-28T10:00:00.000Z',
          }),
        ).rejects.toThrow('TestRun "non-existent-id" not found in repository');
      });

      it.skipIf(!dbAvailable)('should return null when finding non-existent test run', async () => {
        const result = await repository.findById('non-existent-id');

        expect(result).toBeNull();
      });
    });
});
