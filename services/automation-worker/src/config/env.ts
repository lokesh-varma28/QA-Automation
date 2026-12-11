import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { hasControlCharacters } from '../security/url-security.utils.js';

export const WORKER_SHARED_SECRET_HEADER = 'x-autoqa-worker-secret';
export const DEV_ONLY_DEFAULT_SHARED_SECRET =
  'dev-only-worker-shared-secret-local';
export const DEFAULT_WORKER_ID = 'autoqa-playwright-chromium-worker';
export const MAX_WORKER_IDENTIFIER_LENGTH = 128;

const DEFAULT_WORKER_PORT = 4100;
const DEFAULT_WORKER_HOST = '127.0.0.1';
const DEFAULT_API_BASE_URL = 'http://127.0.0.1:4000';
const DEFAULT_EXECUTION_TIMEOUT_MS = 30_000;
const DEFAULT_NAVIGATION_TIMEOUT_MS = 15_000;
const DEFAULT_CALLBACK_TIMEOUT_MS = 25_000;
const DEFAULT_EXECUTION_START_TIMEOUT_MS = 25_000;
const DEFAULT_EXECUTION_START_MAX_ATTEMPTS = 3;
const DEFAULT_MAX_CONCURRENT_JOBS = 1;
const DEFAULT_MAX_QUEUED_JOBS = 20;
const DEFAULT_MAX_CONCURRENT_CALLBACKS = 4;
const DEFAULT_MAX_QUEUED_CALLBACKS = 20;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_PAGES = 1;
const DEFAULT_MAX_REQUESTS_PER_JOB = 100;
const DEFAULT_MAX_DISCOVERED_ELEMENTS = 60;
const DEFAULT_MAX_INTERNAL_LINKS_TO_CHECK = 10;
const DEFAULT_LINK_CHECK_TIMEOUT_MS = 3_000;
const DEFAULT_MAX_FORMS_TO_TEST = 5;
const DEFAULT_MAX_NAVIGATION_ACTIONS = 5;
const DEFAULT_ACTION_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_INTERACTIVE_SCREENSHOTS = 4;

function normalizeHttpServiceUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL must use http:// or https://');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('URL must not contain credentials');
  }
  return parsed.toString().replace(/\/+$/, '');
}

const httpServiceUrlSchema = z
  .string()
  .trim()
  .default(DEFAULT_API_BASE_URL)
  .refine(
    (value) => {
      if (!/^https?:\/\//i.test(value)) {
        return false;
      }
      try {
        normalizeHttpServiceUrl(value);
        return true;
      } catch {
        return false;
      }
    },
    {
      message:
        'API_BASE_URL must be a valid http:// or https:// URL without embedded credentials',
    },
  )
  .transform((value) => normalizeHttpServiceUrl(value));

const booleanFromEnvSchema = z
  .union([z.boolean(), z.string()])
  .default(true)
  .transform((value, ctx) => {
    if (typeof value === 'boolean') {
      return value;
    }
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
    ctx.addIssue({
      code: 'custom',
      message: 'Boolean environment flag must be "true" or "false".',
    });
    return z.NEVER;
  });

const localTestFixtureOriginSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === '' ? undefined : value))
  .refine(
    (value) => {
      if (value === undefined) {
        return true;
      }
      try {
        const parsed = new URL(value);
        const port = Number.parseInt(parsed.port, 10);
        return (
          parsed.protocol === 'http:' &&
          parsed.hostname === '127.0.0.1' &&
          Number.isInteger(port) &&
          port >= 1024 &&
          port <= 65_535 &&
          parsed.pathname === '/' &&
          parsed.search === '' &&
          parsed.hash === '' &&
          parsed.username === '' &&
          parsed.password === ''
        );
      } catch {
        return false;
      }
    },
    {
      message:
        'LOCAL_TEST_FIXTURE_ORIGIN must strictly be http://127.0.0.1:<port> with port 1024..65535',
    },
  )
  .transform((value) => (value ? new URL(value).origin : undefined));

function createWorkerIdentifierSchema(fieldName: string) {
  return z
    .string()
    .refine(
      (value) => !hasControlCharacters(value, false),
      `${fieldName} must not contain control characters`,
    )
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, `${fieldName} must not be empty`)
        .max(
          MAX_WORKER_IDENTIFIER_LENGTH,
          `${fieldName} must be at most ${MAX_WORKER_IDENTIFIER_LENGTH} characters`,
        ),
    );
}

export const workerEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  WORKER_ID: createWorkerIdentifierSchema('WORKER_ID').default(
    DEFAULT_WORKER_ID,
  ),
  WORKER_INSTANCE_ID:
    createWorkerIdentifierSchema('WORKER_INSTANCE_ID').optional(),
  WORKER_PORT: z.coerce
    .number()
    .int()
    .min(1)
    .max(65_535)
    .default(DEFAULT_WORKER_PORT),
  WORKER_HOST: z.string().trim().min(1).default(DEFAULT_WORKER_HOST),
  API_BASE_URL: httpServiceUrlSchema,
  WORKER_SHARED_SECRET: z.string().trim().optional(),
  WORKER_EXECUTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(300_000)
    .default(DEFAULT_EXECUTION_TIMEOUT_MS),
  WORKER_NAVIGATION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(120_000)
    .default(DEFAULT_NAVIGATION_TIMEOUT_MS),
  WORKER_CALLBACK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(60_000)
    .default(DEFAULT_CALLBACK_TIMEOUT_MS),
  WORKER_EXECUTION_START_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(60_000)
    .default(DEFAULT_EXECUTION_START_TIMEOUT_MS),
  WORKER_EXECUTION_START_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(5)
    .default(DEFAULT_EXECUTION_START_MAX_ATTEMPTS),
  WORKER_HEADLESS: booleanFromEnvSchema,
  WORKER_MAX_CONCURRENT_JOBS: z.coerce
    .number()
    .int()
    .min(1)
    .max(1)
    .default(DEFAULT_MAX_CONCURRENT_JOBS),
  WORKER_MAX_QUEUED_JOBS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_MAX_QUEUED_JOBS),
  WORKER_MAX_CONCURRENT_CALLBACKS: z.coerce
    .number()
    .int()
    .min(1)
    .max(20)
    .default(DEFAULT_MAX_CONCURRENT_CALLBACKS),
  WORKER_MAX_QUEUED_CALLBACKS: z.coerce
    .number()
    .int()
    .min(0)
    .max(200)
    .default(DEFAULT_MAX_QUEUED_CALLBACKS),
  WORKER_MAX_REDIRECTS: z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .default(DEFAULT_MAX_REDIRECTS),
  WORKER_MAX_PAGES: z.coerce
    .number()
    .int()
    .min(1)
    .max(1)
    .default(DEFAULT_MAX_PAGES),
  WORKER_MAX_REQUESTS_PER_JOB: z.coerce
    .number()
    .int()
    .min(10)
    .max(500)
    .default(DEFAULT_MAX_REQUESTS_PER_JOB),
  WORKER_MAX_DISCOVERED_ELEMENTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(DEFAULT_MAX_DISCOVERED_ELEMENTS),
  WORKER_MAX_INTERNAL_LINKS: z.coerce
    .number()
    .int()
    .min(0)
    .max(50)
    .default(DEFAULT_MAX_INTERNAL_LINKS_TO_CHECK),
  WORKER_LINK_CHECK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(15_000)
    .default(DEFAULT_LINK_CHECK_TIMEOUT_MS),
  WORKER_MAX_FORMS_TO_TEST: z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .default(DEFAULT_MAX_FORMS_TO_TEST),
  WORKER_MAX_NAVIGATION_ACTIONS: z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .default(DEFAULT_MAX_NAVIGATION_ACTIONS),
  WORKER_ACTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(30_000)
    .default(DEFAULT_ACTION_TIMEOUT_MS),
  WORKER_MAX_INTERACTIVE_SCREENSHOTS: z.coerce
    .number()
    .int()
    .min(0)
    .max(10)
    .default(DEFAULT_MAX_INTERACTIVE_SCREENSHOTS),
  WORKER_ARTIFACTS_DIR: z.string().trim().optional(),
  LOCAL_TEST_FIXTURE_ORIGIN: localTestFixtureOriginSchema,
});

export interface WorkerConfig {
  nodeEnv: 'development' | 'test' | 'production';
  workerId: string;
  workerInstanceId: string;
  port: number;
  host: string;
  apiBaseUrl: string;
  sharedSecret: string;
  usingDefaultSecret: boolean;
  executionTimeoutMs: number;
  navigationTimeoutMs: number;
  callbackTimeoutMs: number;
  executionStartTimeoutMs: number;
  executionStartMaxAttempts: number;
  headless: boolean;
  maxConcurrentJobs: 1;
  maxQueuedJobs: number;
  maxConcurrentCallbacks: number;
  maxQueuedCallbacks: number;
  maxRedirects: number;
  maxPages: 1;
  maxRequestsPerJob: number;
  maxDiscoveredElements: number;
  maxInternalLinksToCheck: number;
  linkCheckTimeoutMs: number;
  maxFormsToTest: number;
  maxNavigationActions: number;
  actionTimeoutMs: number;
  maxInteractiveScreenshots: number;
  artifactsDir: string;
  screenshotsDir: string;
  localTestFixtureOrigin?: string;
}

export function loadWorkerDotenv(packageRoot: string): void {
  loadDotenv({ path: path.resolve(packageRoot, '.env'), quiet: true });
  loadDotenv({ path: path.resolve(packageRoot, '../../.env'), quiet: true });
}

export function parseWorkerConfig(
  rawEnv: Record<string, string | undefined> = process.env,
  packageRoot = path.resolve(import.meta.dirname, '../..'),
): WorkerConfig {
  const parsed = workerEnvSchema.parse(rawEnv);

  const rawSecret = parsed.WORKER_SHARED_SECRET;
  const hasExplicitSecret =
    typeof rawSecret === 'string' && rawSecret.length > 0;

  if (parsed.NODE_ENV === 'production') {
    if (!hasExplicitSecret || rawSecret.length < 32) {
      throw new Error(
        'WORKER_SHARED_SECRET must be set and at least 32 characters in production.',
      );
    }
    if (rawSecret === DEV_ONLY_DEFAULT_SHARED_SECRET) {
      throw new Error(
        'WORKER_SHARED_SECRET must not use the development default in production.',
      );
    }
    if (parsed.LOCAL_TEST_FIXTURE_ORIGIN !== undefined) {
      throw new Error(
        'LOCAL_TEST_FIXTURE_ORIGIN must not be configured in production. This setting is for development and test environments only.',
      );
    }
  } else if (hasExplicitSecret && rawSecret.length < 16) {
    throw new Error(
      'WORKER_SHARED_SECRET must be at least 16 characters when specified.',
    );
  }

  const sharedSecret = hasExplicitSecret
    ? rawSecret
    : DEV_ONLY_DEFAULT_SHARED_SECRET;

  const artifactsDir = parsed.WORKER_ARTIFACTS_DIR
    ? path.resolve(parsed.WORKER_ARTIFACTS_DIR)
    : path.resolve(packageRoot, 'artifacts');

  return {
    nodeEnv: parsed.NODE_ENV,
    workerId: parsed.WORKER_ID,
    workerInstanceId:
      parsed.WORKER_INSTANCE_ID ?? `autoqa-worker-${randomUUID()}`,
    port: parsed.WORKER_PORT,
    host: parsed.WORKER_HOST,
    apiBaseUrl: parsed.API_BASE_URL,
    sharedSecret,
    usingDefaultSecret: !hasExplicitSecret,
    executionTimeoutMs: parsed.WORKER_EXECUTION_TIMEOUT_MS,
    navigationTimeoutMs: parsed.WORKER_NAVIGATION_TIMEOUT_MS,
    callbackTimeoutMs: parsed.WORKER_CALLBACK_TIMEOUT_MS,
    executionStartTimeoutMs: parsed.WORKER_EXECUTION_START_TIMEOUT_MS,
    executionStartMaxAttempts: parsed.WORKER_EXECUTION_START_MAX_ATTEMPTS,
    headless: parsed.WORKER_HEADLESS,
    maxConcurrentJobs: 1,
    maxQueuedJobs: parsed.WORKER_MAX_QUEUED_JOBS,
    maxConcurrentCallbacks: parsed.WORKER_MAX_CONCURRENT_CALLBACKS,
    maxQueuedCallbacks: parsed.WORKER_MAX_QUEUED_CALLBACKS,
    maxRedirects: parsed.WORKER_MAX_REDIRECTS,
    maxPages: 1,
    maxRequestsPerJob: parsed.WORKER_MAX_REQUESTS_PER_JOB,
    maxDiscoveredElements: parsed.WORKER_MAX_DISCOVERED_ELEMENTS,
    maxInternalLinksToCheck: parsed.WORKER_MAX_INTERNAL_LINKS,
    linkCheckTimeoutMs: parsed.WORKER_LINK_CHECK_TIMEOUT_MS,
    maxFormsToTest: parsed.WORKER_MAX_FORMS_TO_TEST,
    maxNavigationActions: parsed.WORKER_MAX_NAVIGATION_ACTIONS,
    actionTimeoutMs: parsed.WORKER_ACTION_TIMEOUT_MS,
    maxInteractiveScreenshots: parsed.WORKER_MAX_INTERACTIVE_SCREENSHOTS,
    artifactsDir,
    screenshotsDir: path.join(artifactsDir, 'screenshots'),
    localTestFixtureOrigin: parsed.LOCAL_TEST_FIXTURE_ORIGIN,
  };
}
