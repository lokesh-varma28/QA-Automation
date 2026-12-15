import { z } from 'zod';

const DEFAULT_PORT = 4000;
const DEFAULT_CORS_ORIGIN = 'http://localhost:5173';
const DEFAULT_AI_SERVICE_BASE_URL = 'http://127.0.0.1:8000';
const DEFAULT_AI_SERVICE_TIMEOUT_MS = 5000;
const DEFAULT_WORKER_BASE_URL = 'http://127.0.0.1:4100';
const DEFAULT_WORKER_DISPATCH_TIMEOUT_MS = 5000;
const DEFAULT_API_EXECUTION_WATCHDOG_MS = 45_000;
// Default FIFO queue budget covers up to WORKER_MAX_QUEUED_JOBS (20) * WORKER_EXECUTION_TIMEOUT_MS (30s).
const DEFAULT_API_QUEUE_TIMEOUT_MS = 600_000;
const DEFAULT_EXECUTION_RECOVERY_INTERVAL_MS = 10_000;
const DEFAULT_EXECUTION_RECOVERY_BATCH_SIZE = 50;
export const DEV_ONLY_DEFAULT_SHARED_SECRET =
  'dev-only-worker-shared-secret-local';

function normalizeHttpServiceUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Service URL must use http:// or https://');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Service URL must not contain credentials');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function createHttpServiceUrlSchema(
  defaultUrl: string,
  envName: string,
) {
  return z
    .string()
    .trim()
    .default(defaultUrl)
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
        message: `${envName} must be a valid http:// or https:// URL without embedded credentials`,
      },
    )
    .transform((value) => normalizeHttpServiceUrl(value));
}

export const aiServiceBaseUrlSchema = createHttpServiceUrlSchema(
  DEFAULT_AI_SERVICE_BASE_URL,
  'AI_SERVICE_BASE_URL',
);

export const workerBaseUrlSchema = createHttpServiceUrlSchema(
  DEFAULT_WORKER_BASE_URL,
  'WORKER_BASE_URL',
);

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

function validateProductionSecret(secret: string): boolean {
  if (secret.length < 32) {
    return false;
  }

  const uniqueChars = new Set(secret).size;
  if (uniqueChars < 10) {
    return false;
  }

  const forbiddenPatterns = [
    /^\s+|\s+$/,
    // oxlint-disable-next-line no-control-regex -- Reject control characters in secrets.
    /[\x00-\x1F\x7F]/,
    /placeholder/i,
    /example/i,
    /test-secret/i,
    /change[-_]?me/i,
    /^x+$/i,
    /^a+$/i,
  ];

  return !forbiddenPatterns.some((pattern) => pattern.test(secret));
}

export const aiServiceEnvSchema = z.object({
  AI_SERVICE_BASE_URL: aiServiceBaseUrlSchema,
  AI_SERVICE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60_000)
    .default(DEFAULT_AI_SERVICE_TIMEOUT_MS),
  AI_SERVICE_SHARED_SECRET: z
    .string()
    .trim()
    .min(1, {
      message:
        'AI_SERVICE_SHARED_SECRET must not be empty or whitespace-only when provided',
    })
    .optional()
    .or(z.literal('').transform(() => undefined)),
});

export const workerEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    WORKER_BASE_URL: workerBaseUrlSchema,
    WORKER_DISPATCH_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60_000)
      .default(DEFAULT_WORKER_DISPATCH_TIMEOUT_MS),
    API_EXECUTION_WATCHDOG_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(360_000)
      .default(DEFAULT_API_EXECUTION_WATCHDOG_MS),
    API_QUEUE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(1_800_000)
      .default(DEFAULT_API_QUEUE_TIMEOUT_MS),
    EXECUTION_RECOVERY_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(300_000)
      .default(DEFAULT_EXECUTION_RECOVERY_INTERVAL_MS),
    EXECUTION_RECOVERY_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(DEFAULT_EXECUTION_RECOVERY_BATCH_SIZE),
    WORKER_SHARED_SECRET: z.string().trim().optional(),
    LOCAL_TEST_FIXTURE_ORIGIN: localTestFixtureOriginSchema,
  })
  .superRefine((data, ctx) => {
    const rawSecret = data.WORKER_SHARED_SECRET;
    const hasExplicitSecret =
      typeof rawSecret === 'string' && rawSecret.length > 0;

    if (data.NODE_ENV === 'production') {
      if (
        !hasExplicitSecret ||
        rawSecret.length < 32 ||
        rawSecret === DEV_ONLY_DEFAULT_SHARED_SECRET
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['WORKER_SHARED_SECRET'],
          message:
            'WORKER_SHARED_SECRET must be set to a non-default secret of at least 32 characters in production',
        });
      }

      if (data.LOCAL_TEST_FIXTURE_ORIGIN !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['LOCAL_TEST_FIXTURE_ORIGIN'],
          message:
            'LOCAL_TEST_FIXTURE_ORIGIN must not be configured in production. This setting is for development and test environments only.',
        });
      }
    } else if (hasExplicitSecret && rawSecret.length < 16) {
      ctx.addIssue({
        code: 'custom',
        path: ['WORKER_SHARED_SECRET'],
        message:
          'WORKER_SHARED_SECRET must be at least 16 characters when specified',
      });
    }
  });

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65_535).default(DEFAULT_PORT),
    CORS_ORIGIN: z.string().trim().min(1).default(DEFAULT_CORS_ORIGIN),
    DATABASE_URL: z
      .string()
      .trim()
      .optional()
      .refine(
        (value) => {
          // DATABASE_URL is optional for development but recommended for production
          // Format: postgresql://user:password@host:port/database
          if (!value) return true;
          return /^postgresql:\/\/.+:.+@.+:\d+\/.+$/.test(value);
        },
        {
          message:
            'DATABASE_URL must be a valid PostgreSQL connection string (postgresql://user:password@host:port/database)',
        },
      ),
    DIRECT_URL: z
      .string()
      .trim()
      .optional()
      .refine(
        (value) => {
          // DIRECT_URL is optional; used for Prisma migrations with Supabase pooler
          // Format: postgresql://user:password@host:port/database
          if (!value) return true;
          return /^postgresql:\/\/.+:.+@.+:\d+\/.+$/.test(value);
        },
        {
          message:
            'DIRECT_URL must be a valid PostgreSQL connection string (postgresql://user:password@host:port/database)',
        },
      ),
    AI_SERVICE_BASE_URL: aiServiceEnvSchema.shape.AI_SERVICE_BASE_URL,
    AI_SERVICE_TIMEOUT_MS: aiServiceEnvSchema.shape.AI_SERVICE_TIMEOUT_MS,
    AI_SERVICE_SHARED_SECRET: aiServiceEnvSchema.shape.AI_SERVICE_SHARED_SECRET,
  })
  .and(workerEnvSchema)
  .superRefine((data, ctx) => {
    // In production, DATABASE_URL must be configured
    if (data.NODE_ENV === 'production') {
      if (!data.DATABASE_URL || data.DATABASE_URL.trim().length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message:
            'DATABASE_URL must be configured in production. Production mode requires a PostgreSQL database connection.',
        });
      }
    }

    // AI_SERVICE_SHARED_SECRET validation
    const rawSecret = data.AI_SERVICE_SHARED_SECRET;
    const hasExplicitSecret =
      typeof rawSecret === 'string' && rawSecret.length > 0;

    if (data.NODE_ENV === 'production') {
      if (!hasExplicitSecret) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_SERVICE_SHARED_SECRET'],
          message:
            'AI_SERVICE_SHARED_SECRET must be configured in production',
        });
      } else if (!validateProductionSecret(rawSecret)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_SERVICE_SHARED_SECRET'],
          message:
            'AI_SERVICE_SHARED_SECRET must be at least 32 characters with at least 10 unique characters in production',
        });
      }
    } else if (hasExplicitSecret && rawSecret.length < 16) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_SERVICE_SHARED_SECRET'],
        message:
          'AI_SERVICE_SHARED_SECRET must be at least 16 characters when specified',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;
