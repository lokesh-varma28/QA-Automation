import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKER_ID,
  DEV_ONLY_DEFAULT_SHARED_SECRET,
  loadWorkerDotenv,
  parseWorkerConfig,
} from './env.js';

describe('Worker Environment Configuration', () => {
  describe('packageRoot resolution and dotenv loading', () => {
    it('should correctly resolve packageRoot from main.ts location', () => {
      // Simulate main.ts calculation: import.meta.dirname is src/
      // packageRoot should be services/automation-worker/
      const simulatedMainDirname = path.resolve(import.meta.dirname, '..');
      const expectedPackageRoot = path.resolve(simulatedMainDirname, '..');

      expect(path.basename(expectedPackageRoot)).toBe('automation-worker');
      expect(path.basename(path.dirname(expectedPackageRoot))).toBe(
        'services',
      );
    });

    it('should resolve correct dotenv paths from packageRoot', () => {
      // From env.ts context (src/config/)
      const packageRoot = path.resolve(import.meta.dirname, '../..');

      const localEnvPath = path.resolve(packageRoot, '.env');
      const rootEnvPath = path.resolve(packageRoot, '../../.env');

      expect(path.basename(path.dirname(localEnvPath))).toBe(
        'automation-worker',
      );
      expect(path.basename(path.dirname(rootEnvPath))).toBe('AutoQA');
    });

    it('should not throw when loadWorkerDotenv is called with correct packageRoot', () => {
      const packageRoot = path.resolve(import.meta.dirname, '../..');
      expect(() => loadWorkerDotenv(packageRoot)).not.toThrow();
    });
  });

  describe('LOCAL_TEST_FIXTURE_ORIGIN protection', () => {
    it('should reject LOCAL_TEST_FIXTURE_ORIGIN in production', () => {
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'production',
          WORKER_SHARED_SECRET: 'a'.repeat(32),
          LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456',
        }),
      ).toThrow(
        'LOCAL_TEST_FIXTURE_ORIGIN must not be configured in production',
      );
    });

    it('should allow LOCAL_TEST_FIXTURE_ORIGIN in development', () => {
      const config = parseWorkerConfig({
        NODE_ENV: 'development',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456',
      });

      expect(config.localTestFixtureOrigin).toBe('http://127.0.0.1:3456');
      expect(config.nodeEnv).toBe('development');
    });

    it('should allow LOCAL_TEST_FIXTURE_ORIGIN in test environment', () => {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:5678',
      });

      expect(config.localTestFixtureOrigin).toBe('http://127.0.0.1:5678');
      expect(config.nodeEnv).toBe('test');
    });

    it('should allow production without LOCAL_TEST_FIXTURE_ORIGIN', () => {
      const config = parseWorkerConfig({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
      });

      expect(config.localTestFixtureOrigin).toBeUndefined();
      expect(config.nodeEnv).toBe('production');
    });

    it('should validate fixture origin format strictly', () => {
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'development',
          LOCAL_TEST_FIXTURE_ORIGIN: 'https://127.0.0.1:3456',
        }),
      ).toThrow('must strictly be http://127.0.0.1:<port>');

      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'development',
          LOCAL_TEST_FIXTURE_ORIGIN: 'http://localhost:3456',
        }),
      ).toThrow('must strictly be http://127.0.0.1:<port>');

      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'development',
          LOCAL_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:3456/path',
        }),
      ).toThrow('must strictly be http://127.0.0.1:<port>');
    });
  });

  describe('WORKER_SHARED_SECRET production validation', () => {
    it('should reject production without WORKER_SHARED_SECRET', () => {
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'production',
        }),
      ).toThrow('WORKER_SHARED_SECRET must be set and at least 32 characters');
    });

    it('should reject production with short WORKER_SHARED_SECRET', () => {
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'production',
          WORKER_SHARED_SECRET: 'short',
        }),
      ).toThrow('WORKER_SHARED_SECRET must be set and at least 32 characters');
    });

    it('should reject production with dev default secret', () => {
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'production',
          WORKER_SHARED_SECRET: DEV_ONLY_DEFAULT_SHARED_SECRET,
        }),
      ).toThrow(
        'WORKER_SHARED_SECRET must not use the development default in production',
      );
    });

    it('should allow development with default secret', () => {
      const config = parseWorkerConfig({
        NODE_ENV: 'development',
      });

      expect(config.sharedSecret).toBe(DEV_ONLY_DEFAULT_SHARED_SECRET);
      expect(config.usingDefaultSecret).toBe(true);
    });

    it('should allow production with valid secret', () => {
      const secret = 'a'.repeat(32);
      const config = parseWorkerConfig({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: secret,
      });

      expect(config.sharedSecret).toBe(secret);
      expect(config.usingDefaultSecret).toBe(false);
    });
  });

  describe('WORKER_CALLBACK_TIMEOUT_MS configuration and bounds', () => {
    it('defaults callbackTimeoutMs to 25,000 ms when omitted', () => {
      const devConfig = parseWorkerConfig({ NODE_ENV: 'development' });
      const testConfig = parseWorkerConfig({ NODE_ENV: 'test' });
      const prodConfig = parseWorkerConfig({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
      });

      expect(devConfig.callbackTimeoutMs).toBe(25_000);
      expect(testConfig.callbackTimeoutMs).toBe(25_000);
      expect(prodConfig.callbackTimeoutMs).toBe(25_000);
    });

    it('preserves explicit WORKER_CALLBACK_TIMEOUT_MS overrides within 250..60000 ms', () => {
      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_CALLBACK_TIMEOUT_MS: '250',
        }).callbackTimeoutMs,
      ).toBe(250);

      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_CALLBACK_TIMEOUT_MS: '15000',
        }).callbackTimeoutMs,
      ).toBe(15_000);

      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_CALLBACK_TIMEOUT_MS: '60000',
        }).callbackTimeoutMs,
      ).toBe(60_000);
    });

    it.each([
      '249',
      '60001',
      '0',
      '-500',
      '5000.5',
      'not-a-number',
      '',
      '   ',
      'Infinity',
    ])(
      'rejects invalid WORKER_CALLBACK_TIMEOUT_MS value %j',
      (invalidTimeout) => {
        expect(() =>
          parseWorkerConfig({
            NODE_ENV: 'test',
            WORKER_CALLBACK_TIMEOUT_MS: invalidTimeout,
          }),
        ).toThrow();
      },
    );
  });

  describe('WORKER_EXECUTION_TIMEOUT_MS configuration and bounds', () => {
    it('defaults executionTimeoutMs to 30,000 ms when omitted across environments', () => {
      const devConfig = parseWorkerConfig({ NODE_ENV: 'development' });
      const testConfig = parseWorkerConfig({ NODE_ENV: 'test' });
      const prodConfig = parseWorkerConfig({
        NODE_ENV: 'production',
        WORKER_SHARED_SECRET: 'a'.repeat(32),
      });

      expect(devConfig.executionTimeoutMs).toBe(30_000);
      expect(testConfig.executionTimeoutMs).toBe(30_000);
      expect(prodConfig.executionTimeoutMs).toBe(30_000);
    });

    it('keeps WORKER_EXECUTION_TIMEOUT_MS independent from API_EXECUTION_WATCHDOG_MS', () => {
      const defaulted = parseWorkerConfig({
        NODE_ENV: 'test',
        API_EXECUTION_WATCHDOG_MS: '45000',
      });
      expect(defaulted.executionTimeoutMs).toBe(30_000);

      const overridden = parseWorkerConfig({
        NODE_ENV: 'test',
        API_EXECUTION_WATCHDOG_MS: '60000',
        WORKER_EXECUTION_TIMEOUT_MS: '18000',
      });
      expect(overridden.executionTimeoutMs).toBe(18_000);
    });

    it('preserves explicit WORKER_EXECUTION_TIMEOUT_MS overrides within 500..300000 ms', () => {
      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_EXECUTION_TIMEOUT_MS: '500',
        }).executionTimeoutMs,
      ).toBe(500);

      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_EXECUTION_TIMEOUT_MS: '15000',
        }).executionTimeoutMs,
      ).toBe(15_000);

      expect(
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_EXECUTION_TIMEOUT_MS: '300000',
        }).executionTimeoutMs,
      ).toBe(300_000);
    });

    it.each([
      '499',
      '300001',
      '0',
      '-500',
      '5000.5',
      'not-a-number',
      '',
      '   ',
      'Infinity',
    ])(
      'rejects invalid WORKER_EXECUTION_TIMEOUT_MS value %j',
      (invalidTimeout) => {
        expect(() =>
          parseWorkerConfig({
            NODE_ENV: 'test',
            WORKER_EXECUTION_TIMEOUT_MS: invalidTimeout,
          }),
        ).toThrow();
      },
    );
  });

  describe('Callback delivery capacity configuration', () => {
    it('defaults maxConcurrentCallbacks to 4 and maxQueuedCallbacks to 20', () => {
      const config = parseWorkerConfig({ NODE_ENV: 'test' });
      expect(config.maxConcurrentCallbacks).toBe(4);
      expect(config.maxQueuedCallbacks).toBe(20);
    });

    it('accepts valid overrides and rejects out-of-range callback capacity values', () => {
      const overridden = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_MAX_CONCURRENT_CALLBACKS: '2',
        WORKER_MAX_QUEUED_CALLBACKS: '0',
      });
      expect(overridden.maxConcurrentCallbacks).toBe(2);
      expect(overridden.maxQueuedCallbacks).toBe(0);

      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_MAX_CONCURRENT_CALLBACKS: '0',
        }),
      ).toThrow();
      expect(() =>
        parseWorkerConfig({
          NODE_ENV: 'test',
          WORKER_MAX_QUEUED_CALLBACKS: '-1',
        }),
      ).toThrow();
    });
  });

  describe('Worker identity and execution-start configuration', () => {
    it('provides default workerId and generates a stable unique workerInstanceId per parsed config', () => {
      const first = parseWorkerConfig({ NODE_ENV: 'test' });
      const second = parseWorkerConfig({ NODE_ENV: 'test' });

      expect(first.workerId).toBe(DEFAULT_WORKER_ID);
      expect(first.workerInstanceId.length).toBeGreaterThanOrEqual(16);
      expect(first.workerInstanceId.length).toBeLessThanOrEqual(128);
      expect(second.workerInstanceId).not.toBe(first.workerInstanceId);
      expect(first.executionStartTimeoutMs).toBe(25_000);
      expect(first.executionStartMaxAttempts).toBe(3);
    });

    it('accepts valid WORKER_ID, WORKER_INSTANCE_ID, and execution-start bounds overrides', () => {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_ID: '  custom-worker-id  ',
        WORKER_INSTANCE_ID: '  instance-abc-123  ',
        WORKER_EXECUTION_START_TIMEOUT_MS: '5000',
        WORKER_EXECUTION_START_MAX_ATTEMPTS: '4',
      });

      expect(config.workerId).toBe('custom-worker-id');
      expect(config.workerInstanceId).toBe('instance-abc-123');
      expect(config.executionStartTimeoutMs).toBe(5_000);
      expect(config.executionStartMaxAttempts).toBe(4);
    });

    it('rejects invalid WORKER_ID, WORKER_INSTANCE_ID, timeout, and retry attempt values', () => {
      for (const invalidId of ['', '   ', 'bad\nid', 'a'.repeat(129)]) {
        expect(() =>
          parseWorkerConfig({ NODE_ENV: 'test', WORKER_ID: invalidId }),
        ).toThrow();
        expect(() =>
          parseWorkerConfig({
            NODE_ENV: 'test',
            WORKER_INSTANCE_ID: invalidId,
          }),
        ).toThrow();
      }

      for (const invalidTimeout of ['249', '60001', '0', 'not-a-number', '']) {
        expect(() =>
          parseWorkerConfig({
            NODE_ENV: 'test',
            WORKER_EXECUTION_START_TIMEOUT_MS: invalidTimeout,
          }),
        ).toThrow();
      }

      for (const invalidAttempts of ['0', '6', '1.5', 'abc', '']) {
        expect(() =>
          parseWorkerConfig({
            NODE_ENV: 'test',
            WORKER_EXECUTION_START_MAX_ATTEMPTS: invalidAttempts,
          }),
        ).toThrow();
      }
    });
  });
});
