import {
  type ArgumentsHost,
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  type HttpServer,
  type INestApplication,
  IntrinsicException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../app.module.js';
import { configureApp } from '../../app.setup.js';
import { PrismaService } from '../../database/prisma.service.js';
import { PlannerClientService } from '../../test-runs/planner-client.service.js';
import {
  TEST_RUNS_REPOSITORY,
  type TestRunsRepository,
} from '../../test-runs/test-runs.repository.js';
import { WorkerClientService } from '../../test-runs/worker-client.service.js';
import {
  getSafeExceptionType,
  SafeExceptionFilter,
} from './safe-exception.filter.js';

const FAKE_DB_URL =
  'postgresql://fake_user:FakePass123!@fake-db.supabase.example.com:5432/postgres?sslmode=require';
const FAKE_POOLER_URL =
  'postgresql://fake_prisma:FakePrismaPass99!@fake-pooler.supabase.example.com:6543/postgres';
const FAKE_WIN_PATH =
  'C:\\Users\\fake_dev\\workspace\\AutoQA\\services\\api\\src\\database\\prisma.ts';
const FAKE_POSIX_PATH = '/srv/autoqa/services/api/src/database/prisma.ts';
const FAKE_BEARER = 'Bearer fake-secret-jwt-token-do-not-log';
const FAKE_UPSTREAM_BODY = '{"internalError":"raw-upstream-payload-secret"}';

const SENSITIVE_FRAGMENTS = [
  'fake_user',
  'FakePass123!',
  'fake-db.supabase.example.com',
  'fake_prisma',
  'FakePrismaPass99!',
  'fake-pooler.supabase.example.com',
  'postgresql://',
  FAKE_WIN_PATH,
  FAKE_POSIX_PATH,
  'fake-secret-jwt-token-do-not-log',
  'raw-upstream-payload-secret',
  'at SecretThrower.explode',
];

function createMockArgumentsHost(responseObj: Record<string, unknown> = {}) {
  const getResponse = vi.fn().mockReturnValue(responseObj);
  const getRequest = vi.fn().mockReturnValue({
    headers: { authorization: FAKE_BEARER },
  });
  const switchToHttp = vi.fn().mockReturnValue({
    getResponse,
    getRequest,
  });

  return {
    host: { switchToHttp } as unknown as ArgumentsHost,
    responseObj,
  };
}

function createMockApplicationRef(headersSent = false) {
  return {
    isHeadersSent: vi.fn().mockReturnValue(headersSent),
    reply: vi.fn(),
    end: vi.fn(),
  } as unknown as HttpServer & {
    isHeadersSent: ReturnType<typeof vi.fn>;
    reply: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
}

function assertNoSensitiveData(
  loggerCalls: unknown[],
  stderrOutput: string,
): void {
  const serializedCalls = JSON.stringify(loggerCalls);
  for (const fragment of SENSITIVE_FRAGMENTS) {
    expect(serializedCalls).not.toContain(fragment);
    expect(stderrOutput).not.toContain(fragment);
  }
}

async function captureStderrDuring(fn: () => Promise<void> | void): Promise<string> {
  const chunks: string[] = [];
  const stderrSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: Uint8Array | string) => {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      );
      return true;
    });

  try {
    await fn();
  } finally {
    stderrSpy.mockRestore();
  }

  return chunks.join('');
}

describe('getSafeExceptionType', () => {
  it('handles null, undefined, primitives, standard errors, and hostile names safely', () => {
    expect(getSafeExceptionType(null)).toBe('Null');
    expect(getSafeExceptionType(undefined)).toBe('Undefined');
    expect(getSafeExceptionType(FAKE_DB_URL)).toBe('string');
    expect(getSafeExceptionType(42)).toBe('number');
    expect(getSafeExceptionType(new Error(FAKE_DB_URL))).toBe('Error');
    expect(getSafeExceptionType(new TypeError('bad input'))).toBe('TypeError');

    class PrismaClientKnownRequestError extends Error {}
    expect(getSafeExceptionType(new PrismaClientKnownRequestError('x'))).toBe(
      'PrismaClientKnownRequestError',
    );

    const mutatedError = Object.assign(new Error('boom'), {
      name: FAKE_DB_URL,
      constructor: { name: FAKE_DB_URL },
    });
    expect(getSafeExceptionType(mutatedError)).toBe('Error');

    const hostileProtoObj = Object.setPrototypeOf(
      {},
      { constructor: { name: FAKE_DB_URL } },
    );
    expect(getSafeExceptionType(hostileProtoObj)).toBe('Object');

    expect(getSafeExceptionType(Object.create(null))).toBe('Object');
  });
});

describe('SafeExceptionFilter (unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prevents ordinary Error credentials, stack traces, paths, headers, and bodies from leaking to logs', async () => {
    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter({ httpAdapter: appRef } as never);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const sensitiveError = Object.assign(
      new Error(
        `Database failure at ${FAKE_WIN_PATH} (${FAKE_POSIX_PATH}) using ${FAKE_DB_URL}`,
      ),
      {
        headers: { authorization: FAKE_BEARER },
        upstreamBody: FAKE_UPSTREAM_BODY,
      },
    );
    sensitiveError.stack = [
      `Error: Database failure using ${FAKE_DB_URL}`,
      `    at SecretThrower.explode (${FAKE_WIN_PATH}:42:13)`,
      `    at async RouterExecutionContext (${FAKE_POSIX_PATH}:88:5)`,
    ].join('\n');

    const stderrOutput = await captureStderrDuring(() => {
      filter.catch(sensitiveError, host);
    });

    expect(appRef.reply).toHaveBeenCalledTimes(1);
    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );

    expect(errorLoggerSpy).toHaveBeenCalledTimes(1);
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'Error',
      statusCode: 500,
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('prevents fake Prisma errors with connection URLs from leaking into logs', async () => {
    class PrismaClientKnownRequestError extends Error {
      readonly code = 'P1001';
      readonly clientVersion = '5.22.0';
      readonly meta = {
        databaseUrl: FAKE_POOLER_URL,
        sourcePath: FAKE_POSIX_PATH,
      };
    }

    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter(appRef);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const prismaError = new PrismaClientKnownRequestError(
      `Can't reach database server at ${FAKE_POOLER_URL}`,
    );
    prismaError.stack = `PrismaClientKnownRequestError: ${FAKE_POOLER_URL}\n    at SecretThrower.explode (${FAKE_POSIX_PATH}:12:9)`;

    const stderrOutput = await captureStderrDuring(() => {
      filter.catch(prismaError, host);
    });

    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
    expect(errorLoggerSpy).toHaveBeenCalledTimes(1);
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'PrismaClientKnownRequestError',
      statusCode: 500,
      prismaCode: 'P1001',
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('sanitizes thrown primitives and non-Error objects while returning generic 500', async () => {
    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter({ httpAdapter: appRef } as never);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const stderrOutput = await captureStderrDuring(() => {
      filter.catch(FAKE_DB_URL, host);
    });

    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
    expect(errorLoggerSpy).toHaveBeenCalledTimes(1);
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'string',
      statusCode: 500,
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('does not log IntrinsicException instances while preserving generic 500 response', () => {
    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter(appRef);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    filter.catch(new IntrinsicException('internal flow control'), host);

    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
    expect(errorLoggerSpy).not.toHaveBeenCalled();
  });

  it('preserves HttpException status codes and response bodies without unhandled-error logs', () => {
    const cases = [
      new BadRequestException(['websiteUrl must be valid']),
      new UnauthorizedException('Missing or invalid worker secret.'),
      new NotFoundException('Test run "abc" was not found.'),
      new ConflictException('Run is already completed'),
      new BadGatewayException('AI planner returned invalid response.'),
      new ServiceUnavailableException('Worker unreachable'),
      new GatewayTimeoutException('AI planner timed out'),
    ];

    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    for (const httpException of cases) {
      const appRef = createMockApplicationRef(false);
      const filter = new SafeExceptionFilter({ httpAdapter: appRef } as never);
      const { host, responseObj } = createMockArgumentsHost();

      filter.catch(httpException, host);

      expect(appRef.reply).toHaveBeenCalledTimes(1);
      expect(appRef.reply).toHaveBeenCalledWith(
        responseObj,
        httpException.getResponse(),
        httpException.getStatus(),
      );
    }

    expect(errorLoggerSpy).not.toHaveBeenCalled();
  });

  it('preserves string HttpException payload wrapping', () => {
    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter(appRef);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const exception = new BadRequestException('Plain string bad request');
    // Force string response as `new BadRequestException('...')` produces an object by default,
    // whereas `new HttpException('Custom plain text', 422)` returns a string from `getResponse()`.
    expect(exception.getStatus()).toBe(400);

    vi.spyOn(exception, 'getResponse').mockReturnValue('Custom string body');
    filter.catch(exception, host);

    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 400, message: 'Custom string body' },
      400,
    );
    expect(errorLoggerSpy).not.toHaveBeenCalled();
  });

  it('preserves HttpError-shaped non-HttpException responses without logging raw error message', async () => {
    const appRef = createMockApplicationRef(false);
    const filter = new SafeExceptionFilter({ httpAdapter: appRef } as never);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const payloadError = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
      expose: true,
      secretDetail: FAKE_DB_URL,
      stack: `Error: request entity too large\n    at SecretThrower.explode (${FAKE_POSIX_PATH}:99:1)`,
    });

    const stderrOutput = await captureStderrDuring(() => {
      filter.catch(payloadError, host);
    });

    expect(appRef.reply).toHaveBeenCalledWith(
      responseObj,
      { statusCode: 413, message: 'request entity too large' },
      413,
    );
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'Error',
      statusCode: 413,
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('calls end() when headers are already sent and still logs only safe metadata', async () => {
    const appRef = createMockApplicationRef(true);
    const filter = new SafeExceptionFilter({ httpAdapter: appRef } as never);
    const { host, responseObj } = createMockArgumentsHost();
    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');

    const stderrOutput = await captureStderrDuring(() => {
      filter.catch(new Error(FAKE_DB_URL), host);
    });

    expect(appRef.reply).not.toHaveBeenCalled();
    expect(appRef.end).toHaveBeenCalledWith(responseObj);
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'Error',
      statusCode: 500,
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });
});

describe('SafeExceptionFilter (AppModule HTTP integration)', () => {
  let app: INestApplication;
  const findByIdMock = vi.fn<TestRunsRepository['findById']>();
  const mockRepo: TestRunsRepository = {
    create: vi.fn(),
    updateStatus: vi.fn(),
    transitionStatus: vi.fn(),
    transitionToTerminalStatus: vi.fn(),
    startExecution: vi.fn(),
    findExpiredRunningRuns: vi.fn().mockResolvedValue([]),
    findExpiredPlannedRuns: vi.fn().mockResolvedValue([]),
    findById: findByIdMock,
    findAll: vi.fn().mockResolvedValue([]),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        onModuleInit: vi.fn(),
        onModuleDestroy: vi.fn(),
        $queryRaw: vi.fn(),
      })
      .overrideProvider(TEST_RUNS_REPOSITORY)
      .useValue(mockRepo)
      .overrideProvider(PlannerClientService)
      .useValue({ planTestRun: vi.fn() })
      .overrideProvider(WorkerClientService)
      .useValue({ dispatchExecution: vi.fn() })
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    findByIdMock.mockReset();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns generic HTTP 500 and logs only safe metadata for an ordinary Error with fake credentials', async () => {
    const err = new Error(
      `Query failed on ${FAKE_DB_URL} at ${FAKE_WIN_PATH} (${FAKE_POSIX_PATH})`,
    );
    err.stack = [
      `Error: Query failed on ${FAKE_DB_URL}`,
      `    at SecretThrower.explode (${FAKE_WIN_PATH}:10:20)`,
    ].join('\n');
    findByIdMock.mockRejectedValueOnce(err);

    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');
    let responseBody: unknown;
    let statusCode = 0;

    const stderrOutput = await captureStderrDuring(async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/test-runs/run-secret-error')
        .set('Authorization', FAKE_BEARER);
      statusCode = res.status;
      responseBody = res.body;
    });

    expect(statusCode).toBe(500);
    expect(responseBody).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(errorLoggerSpy).toHaveBeenCalledTimes(1);
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'Error',
      statusCode: 500,
    });
    expect(stderrOutput).toContain('Unhandled exception during HTTP request');
    expect(stderrOutput).toContain('Error');
    expect(stderrOutput).toContain('500');
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('returns generic HTTP 500 and sanitizes logs for a fake Prisma error containing a database URL', async () => {
    class PrismaClientInitializationError extends Error {
      readonly errorCode = 'P1001';
      readonly clientVersion = '5.22.0';
    }

    const prismaError = new PrismaClientInitializationError(
      `Invalid connection string ${FAKE_POOLER_URL}`,
    );
    prismaError.stack = `PrismaClientInitializationError: ${FAKE_POOLER_URL}\n    at SecretThrower.explode (${FAKE_POSIX_PATH}:55:9)`;
    findByIdMock.mockRejectedValueOnce(prismaError);

    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');
    let responseBody: unknown;
    let statusCode = 0;

    const stderrOutput = await captureStderrDuring(async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/v1/test-runs/run-prisma-error',
      );
      statusCode = res.status;
      responseBody = res.body;
    });

    expect(statusCode).toBe(500);
    expect(responseBody).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(errorLoggerSpy).toHaveBeenCalledWith({
      message: 'Unhandled exception during HTTP request',
      errorType: 'PrismaClientInitializationError',
      statusCode: 500,
    });
    assertNoSensitiveData(errorLoggerSpy.mock.calls, stderrOutput);
  });

  it('preserves existing 404 NotFoundException, 400 validation, 400 malformed JSON, and unmatched-route 404 behavior', async () => {
    findByIdMock.mockResolvedValueOnce(null);

    const notFoundRes = await request(app.getHttpServer()).get(
      '/api/v1/test-runs/missing-id',
    );
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body).toEqual(
      expect.objectContaining({
        statusCode: 404,
        error: 'Not Found',
      }),
    );

    const validationRes = await request(app.getHttpServer())
      .post('/api/v1/test-runs')
      .send({ websiteUrl: 'not-a-valid-url', testGoal: '' });
    expect(validationRes.status).toBe(400);
    expect(validationRes.body).toEqual(
      expect.objectContaining({
        statusCode: 400,
      }),
    );

    const errorLoggerSpy = vi.spyOn(Logger.prototype, 'error');
    let malformedStatus = 0;
    let malformedBody: unknown;
    const stderrOutput = await captureStderrDuring(async () => {
      const malformedRes = await request(app.getHttpServer())
        .post('/api/v1/test-runs')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      malformedStatus = malformedRes.status;
      malformedBody = malformedRes.body;
    });
    expect(malformedStatus).toBe(400);
    expect(malformedBody).toEqual(
      expect.objectContaining({
        statusCode: 400,
        error: 'Bad Request',
      }),
    );
    expect(errorLoggerSpy).not.toHaveBeenCalled();
    expect(stderrOutput).not.toContain('at JSON.parse');

    const unmatchedRouteRes = await request(app.getHttpServer()).get(
      '/api/v1/route-does-not-exist',
    );
    expect(unmatchedRouteRes.status).toBe(404);
    expect(unmatchedRouteRes.body).toEqual({
      statusCode: 404,
      message: 'Cannot GET /api/v1/route-does-not-exist',
      error: 'Not Found',
    });
  });
});

