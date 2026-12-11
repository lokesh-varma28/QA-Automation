import { Injectable, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { waitForOperationsToSettle } from '../common/async/wait-for-operations.util.js';

const PRISMA_ERROR_CODE_REGEX = /^P\d{4}$/;
const PRISMA_ERROR_CODE_IN_TEXT_REGEX = /\b(P[1-6]\d{3})\b/;
const SAFE_ERROR_CATEGORY_REGEX = /^[A-Za-z][A-Za-z0-9]{0,63}(?:Error|Exception)$/;
const SYSTEM_ERROR_CODE_IN_TEXT_REGEX =
  /\b(ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|EACCES)\b/;

const PRISMA_ERROR_DESCRIPTIONS: Readonly<Record<string, string>> = {
  P1000: 'Database authentication failed',
  P1001: 'Connection refused or database server unreachable',
  P1002: 'Database connection timed out',
  P1003: 'Target database does not exist',
  P1008: 'Database operation timed out',
  P1009: 'Database already exists',
  P1010: 'Database access denied',
  P1011: 'TLS/SSL database connection error',
  P1012: 'Invalid database connection configuration',
  P1013: 'Invalid database connection string',
  P1014: 'Database schema model error',
  P1015: 'Unsupported database server version',
  P1016: 'Database query parameter count mismatch',
  P1017: 'Database server closed the connection',
  ECONNREFUSED: 'Connection refused or database server unreachable',
  ETIMEDOUT: 'Database connection timed out',
  ECONNABORTED: 'Database connection aborted',
  ECONNRESET: 'Database connection closed unexpectedly',
  EPIPE: 'Database connection closed unexpectedly',
  ENOTFOUND: 'Database host resolution failed',
  EAI_AGAIN: 'Database host resolution failed',
  EHOSTUNREACH: 'Database host unreachable',
  ENETUNREACH: 'Database network unreachable',
  EACCES: 'Database network permission denied',
};

const MESSAGE_DESCRIPTION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /can't reach database server|connection refused|econnrefused/i,
    'Connection refused or database server unreachable',
  ],
  [/timed out|timeout|etimedout/i, 'Database connection timed out'],
  [
    /authentication failed|password authentication failed|invalid.*credentials/i,
    'Database authentication failed',
  ],
  [
    /denied access|permission denied|not permitted to log in/i,
    'Database access denied',
  ],
  [/tls|ssl|certificate/i, 'TLS/SSL database connection error'],
  [
    /invalid.*database string|invalid.*connection string|error validating datasource|error parsing connection/i,
    'Invalid database connection configuration',
  ],
  [/does not exist/i, 'Target database does not exist'],
  [
    /closed the connection|connection terminated|connection reset/i,
    'Database connection closed unexpectedly',
  ],
  [
    /getaddrinfo|name resolution|could not translate host/i,
    'Database host resolution failed',
  ],
  [
    /too many clients|max client|connection slots|connection pool/i,
    'Database connection limit reached',
  ],
];

function stripSensitiveSubstringsForClassification(rawMessage: string): string {
  return rawMessage
    .replace(/[a-zA-Z][a-zA-Z\d+.-]*:\/\/[^\s'"`<>)]+/g, ' [REDACTED] ')
    .replace(/\b[A-Za-z0-9_.-]+\s*=\s*[^\s&'"`<>{};,]+/g, ' [REDACTED] ')
    .replace(
      /\b(?:database_url|direct_url|connection_string|password|passwd|pwd|user|username|host|hostname|dsn|url|uri)\s*:\s*[^\s'"`<>{};,]+/gi,
      ' [REDACTED] ',
    )
    .replace(/\?[^\s'"`<>{}]+/g, ' [REDACTED] ')
    .replace(/`[^`]*`/g, ' [REDACTED] ')
    .replace(/"[^"]*"/g, ' [REDACTED] ')
    .replace(/(^|[\s(:=])'[^']*'/g, '$1 [REDACTED] ')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, ' [REDACTED] ')
    .replace(/\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+:\d+\b/g, ' [REDACTED] ');
}

function extractErrorCategory(error: unknown): string {
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return 'PrismaClientInitializationError';
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return 'PrismaClientKnownRequestError';
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return 'PrismaClientUnknownRequestError';
  }
  if (error instanceof Prisma.PrismaClientRustPanicError) {
    return 'PrismaClientRustPanicError';
  }
  if (error instanceof Prisma.PrismaClientValidationError) {
    return 'PrismaClientValidationError';
  }
  if (error instanceof Error) {
    return typeof error.name === 'string' &&
      SAFE_ERROR_CATEGORY_REGEX.test(error.name)
      ? error.name
      : 'Error';
  }
  return 'UnknownError';
}

function isSafeErrorCode(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return (
    PRISMA_ERROR_CODE_REGEX.test(trimmed) ||
    Object.prototype.hasOwnProperty.call(PRISMA_ERROR_DESCRIPTIONS, trimmed)
  );
}

function extractErrorCode(
  error: unknown,
  strippedMessage: string,
): string | undefined {
  if (typeof error === 'object' && error !== null) {
    const candidateErrorCode = (error as { errorCode?: unknown }).errorCode;
    if (isSafeErrorCode(candidateErrorCode)) {
      return candidateErrorCode.trim();
    }

    const candidateCode = (error as { code?: unknown }).code;
    if (isSafeErrorCode(candidateCode)) {
      return candidateCode.trim();
    }
  }

  const prismaCodeMatch = PRISMA_ERROR_CODE_IN_TEXT_REGEX.exec(strippedMessage);
  if (prismaCodeMatch) {
    return prismaCodeMatch[1];
  }

  const systemCodeMatch = SYSTEM_ERROR_CODE_IN_TEXT_REGEX.exec(strippedMessage);
  if (systemCodeMatch) {
    return systemCodeMatch[1];
  }

  return undefined;
}

function classifyFailureDescription(
  category: string,
  code: string | undefined,
  strippedMessage: string,
): string {
  if (
    code &&
    Object.prototype.hasOwnProperty.call(PRISMA_ERROR_DESCRIPTIONS, code)
  ) {
    return PRISMA_ERROR_DESCRIPTIONS[code];
  }

  if (category === 'PrismaClientRustPanicError') {
    return 'Prisma query engine encountered an internal error';
  }
  if (category === 'PrismaClientValidationError') {
    return 'Invalid Prisma client configuration or query';
  }

  for (const [pattern, description] of MESSAGE_DESCRIPTION_RULES) {
    if (pattern.test(strippedMessage)) {
      return description;
    }
  }

  return 'Database connection failed';
}

/**
 * Produces a credential-free summary for Prisma database connection failures.
 * Never returns raw error messages, connection strings, hostnames, usernames,
 * passwords, or query parameters.
 */
export function sanitizePrismaConnectionError(error: unknown): string {
  const category = extractErrorCategory(error);
  const rawMessage = error instanceof Error ? error.message : '';
  const strippedMessage = rawMessage
    ? stripSensitiveSubstringsForClassification(rawMessage)
    : '';
  const code = extractErrorCode(error, strippedMessage);
  const description = classifyFailureDescription(
    category,
    code,
    strippedMessage,
  );

  return code
    ? `[${category} | ${code}] ${description}`
    : `[${category}] ${description}`;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  static readonly DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

  public isConnected = false;
  private shouldConnect = false;
  private nodeEnv: string;
  private trackedOperations?: Set<Promise<void>>;
  private destroyPromise: Promise<void> | null = null;
  private disconnectPromise: Promise<void> | null = null;
  private isShuttingDown = false;
  private deferredDisconnectArmed = false;

  constructor(@Optional() configService?: ConfigService) {
    // Check if DATABASE_URL is configured before initializing Prisma.
    // Prefer ConfigService when provided so module-level config overrides and
    // ignoreEnvFile/ignoreEnvVars settings are respected consistently.
    const rawDatabaseUrl = configService
      ? configService.get<string>('DATABASE_URL')
      : process.env.DATABASE_URL;
    const databaseUrl =
      typeof rawDatabaseUrl === 'string' ? rawDatabaseUrl.trim() : '';
    const rawNodeEnv = configService
      ? configService.get<string>('NODE_ENV')
      : process.env.NODE_ENV;
    const nodeEnv =
      typeof rawNodeEnv === 'string' && rawNodeEnv.trim().length > 0
        ? rawNodeEnv.trim()
        : 'development';

    const hadProcessDatabaseUrl = Object.prototype.hasOwnProperty.call(
      process.env,
      'DATABASE_URL',
    );

    if (!databaseUrl) {
      super();
      this.shouldConnect = false;
    } else {
      super({ datasources: { db: { url: databaseUrl } } });
      this.shouldConnect = true;
    }

    // PrismaClient's constructor invokes dotenv against schema-relative .env files;
    // restore absence if DATABASE_URL was not set prior to instantiation so
    // unset or ignored DATABASE_URL configurations do not leak from local .env files.
    if (
      !hadProcessDatabaseUrl &&
      Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL')
    ) {
      delete process.env.DATABASE_URL;
    }

    this.nodeEnv = nodeEnv;
  }

  async onModuleInit() {
    this.isShuttingDown = false;
    this.deferredDisconnectArmed = false;
    const isProduction = this.nodeEnv === 'production';

    console.log(`[PrismaService] onModuleInit - shouldConnect: ${this.shouldConnect}, isProduction: ${isProduction}`);

    // Only connect if DATABASE_URL is properly configured
    if (!this.shouldConnect) {
      console.log('[PrismaService] DATABASE_URL not configured, skipping connection');
      if (isProduction) {
        throw new Error(
          'DATABASE_URL is not configured. Production mode requires a PostgreSQL database connection.',
        );
      }
      // Development: DATABASE_URL missing is acceptable
      return;
    }

    console.log('[PrismaService] Attempting to connect to PostgreSQL...');
    try {
      // Connect to the database when the module is initialized
      await this.$connect();
      this.isConnected = true;
      console.log('[PrismaService] ✓ Successfully connected to PostgreSQL');
    } catch (error) {
      // Connection failure is fatal in ALL environments when DATABASE_URL is configured
      const sanitizedError = sanitizePrismaConnectionError(error);
      console.error(`[PrismaService] ✗ Failed to connect to PostgreSQL: ${sanitizedError}`);
      
      throw new Error(
        `Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required. Error: ${sanitizedError}`,
      );
    }
  }

  /**
   * Registers an active database operation so shutdown waits for it to settle
   * before disconnecting the Prisma client.
   */
  trackOperation<T>(operation: Promise<T>): Promise<T> {
    const trackedOperations = this.getTrackedOperations();
    let tracked!: Promise<void>;
    const cleanup = (): void => {
      trackedOperations.delete(tracked);
      if (
        this.isShuttingDown &&
        this.deferredDisconnectArmed &&
        trackedOperations.size === 0
      ) {
        void this.disconnectAfterDrain();
      }
    };
    tracked = operation.then(cleanup, cleanup);
    trackedOperations.add(tracked);
    return operation;
  }

  getActiveOperationCount(): number {
    return this.getTrackedOperations().size;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyPromise !== null) {
      return this.destroyPromise;
    }

    const promise = this.performDestroy().finally(() => {
      if (this.destroyPromise === promise) {
        this.destroyPromise = null;
      }
    });
    this.destroyPromise = promise;
    return promise;
  }

  private getTrackedOperations(): Set<Promise<void>> {
    if (!this.trackedOperations) {
      this.trackedOperations = new Set<Promise<void>>();
    }
    return this.trackedOperations;
  }

  private async performDestroy(): Promise<void> {
    this.isShuttingDown = true;
    this.deferredDisconnectArmed = false;

    if (!this.isConnected) {
      return;
    }

    const trackedOperations = this.getTrackedOperations();
    const outcome = await waitForOperationsToSettle(
      () => Array.from(trackedOperations),
      PrismaService.DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS,
    );

    if (outcome === 'timed_out' || trackedOperations.size > 0) {
      this.deferredDisconnectArmed = true;
      console.warn(
        `[PrismaService] Shutdown drain timed out with ${trackedOperations.size} active database operation(s); deferring $disconnect until tracked operations settle.`,
      );
      return;
    }

    await this.disconnectSafely();
  }

  private async disconnectSafely(): Promise<void> {
    const trackedOperations = this.getTrackedOperations();
    if (trackedOperations.size > 0 || !this.isConnected) {
      return;
    }
    if (this.disconnectPromise !== null) {
      return this.disconnectPromise;
    }

    const promise = this.executeDisconnect().finally(() => {
      if (this.disconnectPromise === promise) {
        this.disconnectPromise = null;
      }
    });
    this.disconnectPromise = promise;
    return promise;
  }

  private async executeDisconnect(): Promise<void> {
    await this.$disconnect();
    this.isConnected = false;
    this.deferredDisconnectArmed = false;
  }

  private async disconnectAfterDrain(): Promise<void> {
    try {
      await this.disconnectSafely();
    } catch (error) {
      const sanitizedError = sanitizePrismaConnectionError(error);
      console.error(
        `[PrismaService] Failed to disconnect deferred PostgreSQL connection: ${sanitizedError}`,
      );
    }
  }

  /**
   * Clean all data from the database (useful for testing)
   */
  async cleanDatabase() {
    if (!this.isConnected) {
      throw new Error('Cannot clean database: not connected');
    }

    // Delete in correct order to respect foreign key constraints
    await this.testAssertion.deleteMany();
    await this.testStep.deleteMany();
    await this.testRun.deleteMany();
  }

  /**
   * Reset the database to a clean state
   */
  async resetDatabase() {
    await this.cleanDatabase();
  }
}
