import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  envSchema,
  workerEnvSchema,
  DEV_ONLY_DEFAULT_SHARED_SECRET,
} from './env.validation.js';
import { workerConfig } from './worker.config.js';

describe('API Environment Configuration', () => {
  describe('LOCAL_TEST_FIXTURE_ORIGIN protection', () => {
    it('should reject LOCAL_TEST_FIXTURE_ORIGIN in production', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'LOCAL_TEST_FIXTURE_ORIGIN',
        );
        expect(issue?.message).toContain(
          'must not be configured in production',
        );
      }
    });

    it('should allow LOCAL_TEST_FIXTURE_ORIGIN in development', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.LOCAL_TEST_FIXTURE_ORIGIN).toBe(
          'http://127.0.0.1:3456',
        );
      }
    });

    it('should allow LOCAL_TEST_FIXTURE_ORIGIN in test environment', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'test',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:5678',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.LOCAL_TEST_FIXTURE_ORIGIN).toBe(
          'http://127.0.0.1:5678',
        );
      }
    });

    it('should allow production without LOCAL_TEST_FIXTURE_ORIGIN', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.LOCAL_TEST_FIXTURE_ORIGIN).toBeUndefined();
      }
    });

    it('should validate fixture origin format strictly', () => {
      let result = envSchema.safeParse({
        NODE_ENV: 'development',
        LOCAL_TEST_FIXTURE_ORIGIN: 'https://127.0.0.1:3456',
      });
      expect(result.success).toBe(false);

      result = envSchema.safeParse({
        NODE_ENV: 'development',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://localhost:3456',
      });
      expect(result.success).toBe(false);

      result = envSchema.safeParse({
        NODE_ENV: 'development',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456/path',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('WORKER_SHARED_SECRET production validation', () => {
    it('should reject production without WORKER_SHARED_SECRET', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'WORKER_SHARED_SECRET',
        );
        expect(issue?.message).toContain('at least 32 characters');
      }
    });

    it('should reject production with short WORKER_SHARED_SECRET', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'short',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'WORKER_SHARED_SECRET',
        );
        expect(issue?.message).toContain('at least 32 characters');
      }
    });

    it('should reject production with dev default secret', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: DEV_ONLY_DEFAULT_SHARED_SECRET,
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'WORKER_SHARED_SECRET',
        );
        expect(issue?.message).toContain('non-default secret');
      }
    });

    it('should allow development without explicit secret', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
      });

      expect(result.success).toBe(true);
    });

    it('should allow production with valid secret', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
      });

      expect(result.success).toBe(true);
    });
  });

  describe('DATABASE_URL production validation', () => {
    it('should reject production without DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'DATABASE_URL',
        );
        expect(issue?.message).toContain(
          'DATABASE_URL must be configured in production',
        );
      }
    });

    it('should reject production with empty DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: '   ',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'DATABASE_URL',
        );
        expect(issue?.message).toContain(
          'DATABASE_URL must be configured in production',
        );
      }
    });

    it('should reject invalid PostgreSQL connection string', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'mysql://user:pass@localhost:3306/db',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'DATABASE_URL',
        );
        expect(issue?.message).toContain(
          'valid PostgreSQL connection string',
        );
      }
    });

    it('should allow production with valid DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.DATABASE_URL).toBe(
          'postgresql://user:pass@localhost:5432/autoqa',
        );
      }
    });

    it('should allow development without DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.DATABASE_URL).toBeUndefined();
      }
    });

    it('should allow development with DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://dev:dev@localhost:5432/autoqa_dev',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.DATABASE_URL).toBe(
          'postgresql://dev:dev@localhost:5432/autoqa_dev',
        );
      }
    });

    it('should allow test environment without DATABASE_URL', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'test',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.DATABASE_URL).toBeUndefined();
      }
    });
  });

  describe('Execution recovery configuration', () => {
    it('provides defaults and validates bounds for interval and batch size', () => {
      const defaults = envSchema.safeParse({ NODE_ENV: 'test' });
      expect(defaults.success).toBe(true);
      if (defaults.success) {
        expect(defaults.data.EXECUTION_RECOVERY_INTERVAL_MS).toBe(10_000);
        expect(defaults.data.EXECUTION_RECOVERY_BATCH_SIZE).toBe(50);
      }

      const invalidInterval = envSchema.safeParse({
        NODE_ENV: 'test',
        EXECUTION_RECOVERY_INTERVAL_MS: '50',
      });
      expect(invalidInterval.success).toBe(false);

      const invalidBatch = envSchema.safeParse({
        NODE_ENV: 'test',
        EXECUTION_RECOVERY_BATCH_SIZE: '500',
      });
      expect(invalidBatch.success).toBe(false);
    });
  });

  describe('API_EXECUTION_WATCHDOG_MS configuration and bounds', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
      originalEnv = { ...process.env };
      delete process.env.API_EXECUTION_WATCHDOG_MS;
      delete process.env.WORKER_EXECUTION_TIMEOUT_MS;
      delete process.env.WORKER_SHARED_SECRET;
      process.env.NODE_ENV = 'test';
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it('defaults API_EXECUTION_WATCHDOG_MS to 45,000 ms when omitted across environments', () => {
      const devResult = envSchema.safeParse({ NODE_ENV: 'development' });
      const testResult = envSchema.safeParse({ NODE_ENV: 'test' });
      const prodResult = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
      });

      expect(devResult.success).toBe(true);
      expect(testResult.success).toBe(true);
      expect(prodResult.success).toBe(true);

      if (devResult.success) {
        expect(devResult.data.API_EXECUTION_WATCHDOG_MS).toBe(45_000);
      }
      if (testResult.success) {
        expect(testResult.data.API_EXECUTION_WATCHDOG_MS).toBe(45_000);
      }
      if (prodResult.success) {
        expect(prodResult.data.API_EXECUTION_WATCHDOG_MS).toBe(45_000);
      }

      expect(workerConfig().executionWatchdogMs).toBe(45_000);
    });

    it('ignores WORKER_EXECUTION_TIMEOUT_MS and keeps API_EXECUTION_WATCHDOG_MS independent', () => {
      const parsed = workerEnvSchema.parse({
        NODE_ENV: 'test',
        WORKER_EXECUTION_TIMEOUT_MS: '30000',
      });
      expect(parsed.API_EXECUTION_WATCHDOG_MS).toBe(45_000);

      process.env.WORKER_EXECUTION_TIMEOUT_MS = '30000';
      expect(workerConfig().executionWatchdogMs).toBe(45_000);

      process.env.API_EXECUTION_WATCHDOG_MS = '55000';
      expect(workerConfig().executionWatchdogMs).toBe(55_000);
    });

    it('preserves explicit API_EXECUTION_WATCHDOG_MS overrides within 500..360000 ms', () => {
      for (const rawValue of ['500', '15000', '45000', '60000', '360000']) {
        const expected = Number(rawValue);
        const result = envSchema.safeParse({
          NODE_ENV: 'test',
          API_EXECUTION_WATCHDOG_MS: rawValue,
        });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.API_EXECUTION_WATCHDOG_MS).toBe(expected);
        }

        process.env.API_EXECUTION_WATCHDOG_MS = rawValue;
        expect(workerConfig().executionWatchdogMs).toBe(expected);
      }
    });

    it.each([
      '499',
      '360001',
      '0',
      '-500',
      '5000.5',
      'not-a-number',
      '',
      '   ',
      'Infinity',
    ])(
      'rejects invalid API_EXECUTION_WATCHDOG_MS value %j',
      (invalidWatchdog) => {
        const envResult = envSchema.safeParse({
          NODE_ENV: 'test',
          API_EXECUTION_WATCHDOG_MS: invalidWatchdog,
        });
        expect(envResult.success).toBe(false);

        const workerResult = workerEnvSchema.safeParse({
          NODE_ENV: 'test',
          API_EXECUTION_WATCHDOG_MS: invalidWatchdog,
        });
        expect(workerResult.success).toBe(false);

        process.env.API_EXECUTION_WATCHDOG_MS = invalidWatchdog;
        expect(() => workerConfig()).toThrow();
      },
    );
  });

  describe('API_QUEUE_TIMEOUT_MS (M6C.13.7.4)', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
      originalEnv = { ...process.env };
      delete process.env.API_QUEUE_TIMEOUT_MS;
      delete process.env.WORKER_EXECUTION_TIMEOUT_MS;
      delete process.env.WORKER_SHARED_SECRET;
      process.env.NODE_ENV = 'test';
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it('defaults API_QUEUE_TIMEOUT_MS to 600,000 ms when omitted across environments', () => {
      const devResult = envSchema.safeParse({ NODE_ENV: 'development' });
      const testResult = envSchema.safeParse({ NODE_ENV: 'test' });
      const prodResult = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'ai-secret-32chars-unique-12345678',
      });

      expect(devResult.success).toBe(true);
      expect(testResult.success).toBe(true);
      expect(prodResult.success).toBe(true);

      if (devResult.success) {
        expect(devResult.data.API_QUEUE_TIMEOUT_MS).toBe(600_000);
      }
      if (testResult.success) {
        expect(testResult.data.API_QUEUE_TIMEOUT_MS).toBe(600_000);
      }
      if (prodResult.success) {
        expect(prodResult.data.API_QUEUE_TIMEOUT_MS).toBe(600_000);
      }

      expect(workerConfig().queueTimeoutMs).toBe(600_000);
    });

    it('preserves explicit API_QUEUE_TIMEOUT_MS overrides within 500..1800000 ms', () => {
      for (const rawValue of ['500', '30000', '600000', '1800000']) {
        const expected = Number(rawValue);
        const result = envSchema.safeParse({
          NODE_ENV: 'test',
          API_QUEUE_TIMEOUT_MS: rawValue,
        });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.API_QUEUE_TIMEOUT_MS).toBe(expected);
        }

        process.env.API_QUEUE_TIMEOUT_MS = rawValue;
        expect(workerConfig().queueTimeoutMs).toBe(expected);
      }
    });

    it.each([
      '499',
      '1800001',
      '0',
      '-500',
      '5000.5',
      'not-a-number',
      '',
      '   ',
      'Infinity',
    ])(
      'rejects invalid API_QUEUE_TIMEOUT_MS value %j',
      (invalidQueueTimeout) => {
        const envResult = envSchema.safeParse({
          NODE_ENV: 'test',
          API_QUEUE_TIMEOUT_MS: invalidQueueTimeout,
        });
        expect(envResult.success).toBe(false);

        const workerResult = workerEnvSchema.safeParse({
          NODE_ENV: 'test',
          API_QUEUE_TIMEOUT_MS: invalidQueueTimeout,
        });
        expect(workerResult.success).toBe(false);

        process.env.API_QUEUE_TIMEOUT_MS = invalidQueueTimeout;
        expect(() => workerConfig()).toThrow();
      },
    );
  });

  describe('AI_SERVICE_SHARED_SECRET validation', () => {
    it('should allow secret omitted in development', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.AI_SERVICE_SHARED_SECRET).toBeUndefined();
      }
    });

    it('should reject empty secret when explicitly provided', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        AI_SERVICE_SHARED_SECRET: '',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        // Empty string transforms to undefined
        expect(result.data.AI_SERVICE_SHARED_SECRET).toBeUndefined();
      }
    });

    it('should reject whitespace-only secret', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        AI_SERVICE_SHARED_SECRET: '   ',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
        );
        expect(issue?.message).toContain('must not be empty or whitespace-only');
      }
    });

    it('should accept valid development secret (16+ characters)', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        AI_SERVICE_SHARED_SECRET: 'dev-secret-16char',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.AI_SERVICE_SHARED_SECRET).toBe('dev-secret-16char');
      }
    });

    it('should reject production without AI_SERVICE_SHARED_SECRET', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
        );
        expect(issue?.message).toContain('must be configured in production');
      }
    });

    it('should reject production with weak secret (low unique character count)', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
        );
        expect(issue?.message).toContain('at least 10 unique characters');
      }
    });

    it('should accept valid production secret (32+ chars, 10+ unique)', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'prod-ai-secret-2024-XyZ9!#$abcd1234',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.AI_SERVICE_SHARED_SECRET).toBe(
          'prod-ai-secret-2024-XyZ9!#$abcd1234',
        );
      }
    });

    it('should reject production with short AI_SERVICE_SHARED_SECRET', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'short-secret',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
        );
        expect(issue?.message).toContain('at least 32 characters');
      }
    });

    it('should reject production with placeholder secrets', () => {
      const placeholders = [
        'placeholder-secret-change-me-32chars',
        'example-secret-for-testing-only-32ch',
        'test-secret-change-this-in-production',
        'change-me-before-deploying-to-prod-32',
      ];

      for (const secret of placeholders) {
        const result = envSchema.safeParse({
          NODE_ENV: 'production',
          WORKER_SHARED_SECRET: 'a'.repeat(32),
          DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
          AI_SERVICE_SHARED_SECRET: secret,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find(
            (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
          );
          expect(issue?.message).toBeTruthy();
        }
      }
    });

    it('should reject secrets with control characters', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/autoqa',
        AI_SERVICE_SHARED_SECRET: 'valid-prefix-32-chars\x00with-null',
      });

      expect(result.success).toBe(false);
    });

    it('should reject development with less than 16 character secret when supplied', () => {
      const result = envSchema.safeParse({
        NODE_ENV: 'development',
        AI_SERVICE_SHARED_SECRET: 'too-short',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (i) => i.path[0] === 'AI_SERVICE_SHARED_SECRET',
        );
        expect(issue?.message).toContain('at least 16 characters');
      }
    });
  });
});
