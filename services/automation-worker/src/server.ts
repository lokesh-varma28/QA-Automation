import { readFile } from 'node:fs/promises';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ApiCallbackClient, type CallbackClient } from './callback/api-callback.client.js';
import {
  ApiExecutionStartClient,
  type ExecutionStartClient,
} from './clients/api-execution-start.client.js';
import { WORKER_SHARED_SECRET_HEADER, type WorkerConfig } from './config/env.js';
import {
  PlaywrightJobRunner,
  type BrowserLauncher,
} from './execution/playwright-runner.js';
import {
  CallbackCapacityError,
  DuplicateJobError,
  QueueCapacityError,
  SingleConcurrencyJobQueue,
  WorkerDrainingError,
  type JobExecutor,
  type JobQueueOptions,
} from './queue/job-queue.js';
import { executionJobRequestSchema } from './schemas/job.schema.js';
import {
  assertSafeTestRunId,
  ensureArtifactsDirectories,
  resolveSafeActionScreenshotPath,
  resolveSafeScreenshotPath,
} from './security/artifacts.js';
import { isValidSharedSecret } from './security/auth.js';
import {
  requireJsonContentType,
  workerErrorHandler,
  workerNotFoundHandler,
} from './security/http-error-handler.js';
import {
  defaultDnsResolver,
  UrlSecurityError,
  WorkerUrlSecurityService,
  type DnsResolver,
} from './security/url-security.js';

export interface CreateWorkerAppOptions {
  config: WorkerConfig;
  dnsResolver?: DnsResolver;
  browserLauncher?: BrowserLauncher;
  jobExecutor?: JobExecutor;
  callbackClient?: CallbackClient;
  executionStartClient?: ExecutionStartClient;
  queueOptions?: JobQueueOptions;
}

export interface WorkerAppInstance {
  app: Express;
  queue: SingleConcurrencyJobQueue;
  urlSecurityService: WorkerUrlSecurityService;
  prepare(): Promise<void>;
}

export function createWorkerApp(
  options: CreateWorkerAppOptions,
): WorkerAppInstance {
  const { config } = options;
  const urlSecurityService = new WorkerUrlSecurityService(
    options.dnsResolver ?? defaultDnsResolver,
    { localTestFixtureOrigin: config.localTestFixtureOrigin },
  );
  const runner =
    options.jobExecutor ??
    new PlaywrightJobRunner(config, urlSecurityService, {
      browserLauncher: options.browserLauncher,
    });
  const callbackClient =
    options.callbackClient ?? new ApiCallbackClient(config);
  const executionStartClient =
    options.executionStartClient ?? new ApiExecutionStartClient(config);
  const queue = new SingleConcurrencyJobQueue(
    runner,
    callbackClient,
    executionStartClient,
    config.maxQueuedJobs,
    {
      maxConcurrentCallbacks: config.maxConcurrentCallbacks,
      maxQueuedCallbacks: config.maxQueuedCallbacks,
      sharedSecretForLog: config.sharedSecret,
      workerId: config.workerId,
      ...options.queueOptions,
    },
  );

  const app = express();
  app.disable('x-powered-by');
  app.set('env', config.nodeEnv);
  app.use(express.json({ limit: '256kb' }));

  const requireSharedSecret = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    const provided = req.headers[WORKER_SHARED_SECRET_HEADER];
    if (!isValidSharedSecret(provided, config.sharedSecret)) {
      res.status(401).json({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'UNAUTHORIZED_WORKER_REQUEST',
        message: 'Missing or invalid internal worker authentication secret.',
      });
      return;
    }
    next();
  };

  app.get('/health', (_req: Request, res: Response) => {
    const stats = queue.getStats();
    const statusCode = stats.draining ? 503 : 200;
    res.status(statusCode).json({
      success: !stats.draining,
      application: 'AutoQA',
      service: 'automation-worker',
      status: stats.draining ? 'draining' : 'healthy',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      browser: 'chromium',
      headless: config.headless,
      concurrency: config.maxConcurrentJobs,
      activeJobs: stats.activeJobs,
      queuedJobs: stats.queuedJobs,
      activeCallbacks: stats.activeCallbacks,
      queuedCallbacks: stats.queuedCallbacks,
      pendingCallbacks: stats.pendingCallbacks,
      callbackCapacityExhausted: stats.callbackCapacityExhausted,
    });
  });

  app.post(
    '/internal/jobs',
    requireJsonContentType,
    requireSharedSecret,
    async (req: Request, res: Response) => {
      const parsed = executionJobRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`,
        );
        res.status(400).json({
          statusCode: 400,
          error: 'Bad Request',
          code: 'INVALID_JOB_PAYLOAD',
          message: issues,
        });
        return;
      }

      const job = parsed.data;

      try {
        const validatedWebsite =
          await urlSecurityService.validatePublicTargetUrl(job.websiteUrl);
        const validatedPlanTarget =
          await urlSecurityService.validatePublicTargetUrl(job.plan.target_url);

        if (
          new URL(validatedWebsite.normalizedUrl).origin !==
          new URL(validatedPlanTarget.normalizedUrl).origin
        ) {
          res.status(400).json({
            statusCode: 400,
            error: 'Bad Request',
            code: 'TARGET_URL_MISMATCH',
            message:
              'plan.target_url origin must match websiteUrl origin.',
          });
          return;
        }
      } catch (error) {
        if (error instanceof UrlSecurityError) {
          res.status(400).json({
            statusCode: 400,
            error: 'Bad Request',
            code: 'UNSAFE_TARGET_URL',
            message: error.message,
          });
          return;
        }
        throw error;
      }

      try {
        const { queuedPosition } = queue.enqueue(job);
        res.status(202).json({
          accepted: true,
          testRunId: job.testRunId,
          status: 'queued',
          queuedPosition,
          receivedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof DuplicateJobError) {
          res.status(409).json({
            statusCode: 409,
            error: 'Conflict',
            code: 'DUPLICATE_TEST_RUN',
            message: error.message,
          });
          return;
        }
        if (error instanceof CallbackCapacityError) {
          res.status(503).json({
            statusCode: 503,
            error: 'Service Unavailable',
            code: 'WORKER_CALLBACK_BACKPRESSURE',
            message: error.message,
          });
          return;
        }
        if (
          error instanceof QueueCapacityError ||
          error instanceof WorkerDrainingError
        ) {
          res.status(503).json({
            statusCode: 503,
            error: 'Service Unavailable',
            code:
              error instanceof WorkerDrainingError
                ? 'WORKER_DRAINING'
                : 'WORKER_QUEUE_FULL',
            message: error.message,
          });
          return;
        }
        throw error;
      }
    },
  );

  app.get(
    '/internal/jobs/:testRunId/screenshot',
    requireSharedSecret,
    async (req: Request, res: Response) => {
      const rawId = req.params.testRunId;
      const testRunId = typeof rawId === 'string' ? rawId : '';
      try {
        assertSafeTestRunId(testRunId);
      } catch {
        res.status(400).json({
          statusCode: 400,
          error: 'Bad Request',
          message: 'Invalid testRunId format.',
        });
        return;
      }

      try {
        const { absolutePath } = resolveSafeScreenshotPath(
          config.screenshotsDir,
          testRunId,
        );
        const buffer = await readFile(absolutePath);
        res
          .status(200)
          .setHeader('Content-Type', 'image/png')
          .setHeader('X-Content-Type-Options', 'nosniff')
          .setHeader('Cache-Control', 'no-store')
          .send(buffer);
      } catch {
        res.status(404).json({
          statusCode: 404,
          error: 'Not Found',
          message: `Screenshot for test run "${testRunId}" was not found.`,
        });
      }
    },
  );

  app.get(
    '/internal/jobs/:testRunId/screenshots/:fileName',
    requireSharedSecret,
    async (req: Request, res: Response) => {
      const rawId = req.params.testRunId;
      const rawFile = req.params.fileName;
      const testRunId = typeof rawId === 'string' ? rawId : '';
      const fileName = typeof rawFile === 'string' ? rawFile : '';
      try {
        assertSafeTestRunId(testRunId);
        const { absolutePath } = resolveSafeActionScreenshotPath(
          config.screenshotsDir,
          testRunId,
          fileName,
        );
        const buffer = await readFile(absolutePath);
        res
          .status(200)
          .setHeader('Content-Type', 'image/png')
          .setHeader('X-Content-Type-Options', 'nosniff')
          .setHeader('Cache-Control', 'no-store')
          .send(buffer);
      } catch (error) {
        if (
          error instanceof Error &&
          /Invalid (testRunId|interactive screenshot)/i.test(error.message)
        ) {
          res.status(400).json({
            statusCode: 400,
            error: 'Bad Request',
            message: 'Invalid testRunId or screenshot fileName format.',
          });
          return;
        }
        res.status(404).json({
          statusCode: 404,
          error: 'Not Found',
          message: `Action screenshot for test run "${testRunId}" was not found.`,
        });
      }
    },
  );

  // Return generic JSON 404 for unmatched routes and handle all errors safely.
  app.use(workerNotFoundHandler);
  app.use(workerErrorHandler);

  return {
    app,
    queue,
    urlSecurityService,
    async prepare() {
      await ensureArtifactsDirectories(
        config.artifactsDir,
        config.screenshotsDir,
      );
    },
  };
}
