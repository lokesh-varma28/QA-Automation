import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  PrismaService,
  sanitizePrismaConnectionError,
} from './prisma.service.js';

describe('PrismaService', () => {
  let prismaService: PrismaService;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    // Save original environment
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    // Restore original environment
    process.env = originalEnv;
  });

  describe('Development Mode', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    describe('without DATABASE_URL', () => {
      it('should not attempt to connect and must not insert a placeholder into process.env', async () => {
        delete process.env.DATABASE_URL;

        const configService = new ConfigService({
          NODE_ENV: 'development',
        });
        prismaService = new PrismaService(configService);
        const connectSpy = vi.spyOn(prismaService, '$connect');

        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(
          Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL'),
        ).toBe(false);

        await prismaService.onModuleInit();

        expect(connectSpy).not.toHaveBeenCalled();
        expect(prismaService.isConnected).toBe(false);
        expect(process.env.DATABASE_URL).toBeUndefined();
      });

      it('should not insert a placeholder URL into process.env when ConfigService is omitted', async () => {
        delete process.env.DATABASE_URL;

        prismaService = new PrismaService();
        const connectSpy = vi.spyOn(prismaService, '$connect');

        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(
          Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL'),
        ).toBe(false);

        await prismaService.onModuleInit();

        expect(connectSpy).not.toHaveBeenCalled();
        expect(prismaService.isConnected).toBe(false);
        expect(process.env.DATABASE_URL).toBeUndefined();
      });

      it('should treat whitespace-only DATABASE_URL as unconfigured without modifying process.env', async () => {
        process.env.DATABASE_URL = '   ';

        const configService = new ConfigService({
          NODE_ENV: 'development',
          DATABASE_URL: '   ',
        });
        prismaService = new PrismaService(configService);
        const connectSpy = vi.spyOn(prismaService, '$connect');

        await prismaService.onModuleInit();

        expect(connectSpy).not.toHaveBeenCalled();
        expect(prismaService.isConnected).toBe(false);
        expect(process.env.DATABASE_URL).toBe('   ');
      });
    });

    describe('with DATABASE_URL but unavailable PostgreSQL', () => {
      it('should throw error on connection failure', async () => {
        process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
        
        const configService = new ConfigService({
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);
        
        // Mock connection failure
        vi.spyOn(prismaService, '$connect').mockRejectedValue(
          new Error('Connection refused'),
        );
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(prismaService.onModuleInit()).rejects.toThrow(
          'Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required.',
        );
        expect(prismaService.isConnected).toBe(false);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Failed to connect to PostgreSQL'),
        );
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Connection refused'),
        );
        
        consoleErrorSpy.mockRestore();
      });

      it('should not log misleading fallback message', async () => {
        process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
        
        const configService = new ConfigService({
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);
        
        // Mock connection failure
        vi.spyOn(prismaService, '$connect').mockRejectedValue(
          new Error('Connection refused'),
        );
        const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        await expect(prismaService.onModuleInit()).rejects.toThrow();
        
        // Should NOT mention in-memory fallback
        expect(consoleWarnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('Falling back to InMemoryTestRunsRepository'),
        );
        
        consoleWarnSpy.mockRestore();
      });
    });

    describe('with successful PostgreSQL connection', () => {
      it('should connect successfully without modifying DATABASE_URL', async () => {
        process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
        
        const configService = new ConfigService({
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);
        
        vi.spyOn(prismaService, '$connect').mockResolvedValue(undefined);

        await prismaService.onModuleInit();

        expect(prismaService.$connect).toHaveBeenCalledOnce();
        expect(prismaService.isConnected).toBe(true);
        expect(process.env.DATABASE_URL).toBe(
          'postgresql://test:test@localhost:5432/testdb',
        );
      });

      it('should connect using ConfigService DATABASE_URL without mutating unset process.env', async () => {
        delete process.env.DATABASE_URL;

        const configService = new ConfigService({
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);

        vi.spyOn(prismaService, '$connect').mockResolvedValue(undefined);

        await prismaService.onModuleInit();

        expect(prismaService.$connect).toHaveBeenCalledOnce();
        expect(prismaService.isConnected).toBe(true);
        expect(process.env.DATABASE_URL).toBeUndefined();
      });
    });
  });

  describe('Production Mode', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    describe('without DATABASE_URL', () => {
      it('should throw error on module init', async () => {
        delete process.env.DATABASE_URL;
        
        const configService = new ConfigService({
          NODE_ENV: 'production',
        });
        prismaService = new PrismaService(configService);

        await expect(prismaService.onModuleInit()).rejects.toThrow(
          'DATABASE_URL is not configured. Production mode requires a PostgreSQL database connection.',
        );
        expect(prismaService.isConnected).toBe(false);
      });
    });

    describe('with DATABASE_URL but unavailable PostgreSQL', () => {
      it('should throw error on connection failure', async () => {
        process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
        
        const configService = new ConfigService({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);
        
        // Mock connection failure
        vi.spyOn(prismaService, '$connect').mockRejectedValue(
          new Error('Connection refused'),
        );
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(prismaService.onModuleInit()).rejects.toThrow(
          'Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required.',
        );
        expect(prismaService.isConnected).toBe(false);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Failed to connect to PostgreSQL'),
        );
        
        consoleErrorSpy.mockRestore();
      });
    });

    describe('with successful PostgreSQL connection', () => {
      it('should connect successfully', async () => {
        process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
        
        const configService = new ConfigService({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
        });
        prismaService = new PrismaService(configService);
        
        vi.spyOn(prismaService, '$connect').mockResolvedValue(undefined);

        await prismaService.onModuleInit();

        expect(prismaService.$connect).toHaveBeenCalledOnce();
        expect(prismaService.isConnected).toBe(true);
      });
    });
  });

  describe('onModuleDestroy', () => {
    let disconnectSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
      process.env.NODE_ENV = 'development';
      
      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
      });
      prismaService = new PrismaService(configService);
      
      disconnectSpy = vi
        .spyOn(prismaService, '$disconnect')
        .mockResolvedValue(undefined);
    });

    it('should disconnect from the database if connected', async () => {
      prismaService.isConnected = true;
      
      await prismaService.onModuleDestroy();

      expect(prismaService.$disconnect).toHaveBeenCalledOnce();
      expect(prismaService.isConnected).toBe(false);
    });

    it('should not disconnect if not connected', async () => {
      prismaService.isConnected = false;
      
      await prismaService.onModuleDestroy();

      expect(prismaService.$disconnect).not.toHaveBeenCalled();
    });

    it('should wait for tracked operations to settle before disconnecting', async () => {
      prismaService.isConnected = true;

      let resolveOp!: () => void;
      const opPromise = new Promise<void>((resolve) => {
        resolveOp = resolve;
      });
      const tracked = prismaService.trackOperation(opPromise);

      let destroyResolved = false;
      const destroyPromise = prismaService.onModuleDestroy().then(() => {
        destroyResolved = true;
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(destroyResolved).toBe(false);
      expect(disconnectSpy).not.toHaveBeenCalled();
      expect(prismaService.isConnected).toBe(true);
      expect(prismaService.getActiveOperationCount()).toBe(1);

      resolveOp();
      await tracked;
      await destroyPromise;

      expect(destroyResolved).toBe(true);
      expect(disconnectSpy).toHaveBeenCalledOnce();
      expect(prismaService.isConnected).toBe(false);
      expect(prismaService.getActiveOperationCount()).toBe(0);
    });

    it('should handle rejected tracked operations without blocking or skipping disconnect', async () => {
      prismaService.isConnected = true;

      let rejectOp!: (reason?: unknown) => void;
      const opPromise = new Promise<void>((_, reject) => {
        rejectOp = reject;
      });
      const tracked = prismaService.trackOperation(opPromise).catch(() => undefined);

      let destroyResolved = false;
      const destroyPromise = prismaService.onModuleDestroy().then(() => {
        destroyResolved = true;
      });

      await Promise.resolve();
      expect(destroyResolved).toBe(false);
      expect(disconnectSpy).not.toHaveBeenCalled();

      rejectOp(new Error('Query aborted'));
      await tracked;
      await destroyPromise;

      expect(destroyResolved).toBe(true);
      expect(disconnectSpy).toHaveBeenCalledOnce();
      expect(prismaService.isConnected).toBe(false);
      expect(prismaService.getActiveOperationCount()).toBe(0);
    });

    it('should keep repeated concurrent and sequential onModuleDestroy calls idempotent', async () => {
      prismaService.isConnected = true;

      let resolveOp!: () => void;
      const opPromise = new Promise<void>((resolve) => {
        resolveOp = resolve;
      });
      const tracked = prismaService.trackOperation(opPromise);

      const firstDestroy = prismaService.onModuleDestroy();
      const secondDestroy = prismaService.onModuleDestroy();

      await Promise.resolve();
      expect(disconnectSpy).not.toHaveBeenCalled();

      resolveOp();
      await tracked;
      await Promise.all([firstDestroy, secondDestroy]);
      await prismaService.onModuleDestroy();

      expect(disconnectSpy).toHaveBeenCalledOnce();
      expect(prismaService.isConnected).toBe(false);
    });

    it('should stop waiting after shutdown drain timeout without disconnecting while tracked operations remain active, then disconnect after drain', async () => {
      vi.useFakeTimers();
      prismaService.isConnected = true;

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let resolveOp!: () => void;
      const opPromise = new Promise<void>((resolve) => {
        resolveOp = resolve;
      });
      const tracked = prismaService.trackOperation(opPromise);

      let destroyResolved = false;
      const destroyPromise = prismaService.onModuleDestroy().then(() => {
        destroyResolved = true;
      });

      await vi.advanceTimersByTimeAsync(
        PrismaService.DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS - 1,
      );
      expect(destroyResolved).toBe(false);
      expect(disconnectSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await destroyPromise;

      expect(destroyResolved).toBe(true);
      expect(disconnectSpy).not.toHaveBeenCalled();
      expect(prismaService.isConnected).toBe(true);
      expect(warnSpy).toHaveBeenCalledOnce();

      resolveOp();
      await tracked;
      await Promise.resolve();
      await Promise.resolve();

      expect(disconnectSpy).toHaveBeenCalledOnce();
      expect(prismaService.isConnected).toBe(false);
      warnSpy.mockRestore();
    });
  });

  describe('cleanDatabase', () => {
    beforeEach(() => {
      process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
      process.env.NODE_ENV = 'development';
      
      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
      });
      prismaService = new PrismaService(configService);
      
      // Mock delegate methods
      prismaService.testAssertion = {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      } as any;
      prismaService.testStep = {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      } as any;
      prismaService.testRun = {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      } as any;
    });

    it('should delete all data in correct order', async () => {
      prismaService.isConnected = true;
      
      await prismaService.cleanDatabase();

      // Verify deletion order respects foreign key constraints
      expect(prismaService.testAssertion.deleteMany).toHaveBeenCalled();
      expect(prismaService.testStep.deleteMany).toHaveBeenCalled();
      expect(prismaService.testRun.deleteMany).toHaveBeenCalled();
    });

    it('should throw error if not connected', async () => {
      prismaService.isConnected = false;

      await expect(prismaService.cleanDatabase()).rejects.toThrow(
        'Cannot clean database: not connected',
      );
    });
  });

  describe('resetDatabase', () => {
    beforeEach(() => {
      process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
      process.env.NODE_ENV = 'development';
      
      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb',
      });
      prismaService = new PrismaService(configService);
    });

    it('should clean the database', async () => {
      prismaService.isConnected = true;
      const cleanSpy = vi.spyOn(prismaService, 'cleanDatabase').mockResolvedValue();

      await prismaService.resetDatabase();

      expect(cleanSpy).toHaveBeenCalledOnce();
    });
  });

  describe('Connection Error Sanitization', () => {
    it('should strip fake URL, password, username, host, and query params while preserving Prisma error code and category', async () => {
      const fakeUsername = 'fake_db_user_987';
      const fakePassword = 'FakeSuperSecretPassword_xyz789!';
      const fakeHost = 'db.fake-internal-pooler.example.com';
      const fakeQueryParams =
        'sslmode=require&pgbouncer=true&connection_limit=15&custom_token=tok_fake_123';
      const fakeUrl = `postgresql://${fakeUsername}:${fakePassword}@${fakeHost}:6543/fake_app_db?${fakeQueryParams}`;

      process.env.DATABASE_URL = fakeUrl;
      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: fakeUrl,
      });
      prismaService = new PrismaService(configService);

      const prismaError = new Prisma.PrismaClientInitializationError(
        `Can't reach database server at \`${fakeHost}:6543\` using ${fakeUrl} (DIRECT_URL=${fakeUrl})`,
        '5.22.0',
        'P1001',
      );
      vi.spyOn(prismaService, '$connect').mockRejectedValue(prismaError);

      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      let caughtError: unknown;
      try {
        await prismaService.onModuleInit();
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(Error);
      const thrownMessage = (caughtError as Error).message;
      expect(thrownMessage).toContain(
        'Failed to connect to PostgreSQL database. When DATABASE_URL is configured, a working database connection is required.',
      );
      expect(prismaService.isConnected).toBe(false);

      const capturedLogs = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
        ...consoleWarnSpy.mock.calls.flat(),
      ]
        .map((entry) => String(entry))
        .join('\n');

      for (const secret of [
        fakePassword,
        fakeUsername,
        fakeUrl,
        fakeHost,
        fakeQueryParams,
        'sslmode=require',
        'pgbouncer=true',
        'connection_limit=15',
        'custom_token=tok_fake_123',
        'postgresql://',
        'DIRECT_URL',
      ]) {
        expect(capturedLogs).not.toContain(secret);
        expect(thrownMessage).not.toContain(secret);
      }

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('PrismaClientInitializationError'),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('P1001'),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Connection refused or database server unreachable'),
      );
      expect(thrownMessage).toContain('PrismaClientInitializationError');
      expect(thrownMessage).toContain('P1001');
      expect(thrownMessage).toContain(
        'Connection refused or database server unreachable',
      );
    });

    it('should sanitize Prisma P1000 authentication failures containing fake credentials and hostnames', async () => {
      const fakeUrl =
        'postgresql://fake_user:FakePass123!@fake-host.example.net:5432/fake_db';
      const fakeAuthUser = 'postgres.fake_tenant_user';
      const fakeAuthHost = 'aws-0-fake-region.pooler.example.net';
      const fakeAuthPassword = 'FakeAuthSecret_456!';

      const configService = new ConfigService({
        NODE_ENV: 'production',
        DATABASE_URL: fakeUrl,
      });
      prismaService = new PrismaService(configService);

      const authError = new Prisma.PrismaClientInitializationError(
        `Authentication failed against database server at \`${fakeAuthHost}\`, the provided database credentials for \`${fakeAuthUser}\` are not valid (password=${fakeAuthPassword}, ?sslmode=verify-full).`,
        '5.22.0',
        'P1000',
      );
      vi.spyOn(prismaService, '$connect').mockRejectedValue(authError);

      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      let caughtError: unknown;
      try {
        await prismaService.onModuleInit();
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(Error);
      expect(prismaService.isConnected).toBe(false);

      const thrownMessage = (caughtError as Error).message;
      const capturedLogs = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ]
        .map((entry) => String(entry))
        .join('\n');

      for (const secret of [
        fakeAuthUser,
        fakeAuthHost,
        fakeAuthPassword,
        'sslmode=verify-full',
      ]) {
        expect(capturedLogs).not.toContain(secret);
        expect(thrownMessage).not.toContain(secret);
      }

      expect(capturedLogs).toContain('PrismaClientInitializationError');
      expect(capturedLogs).toContain('P1000');
      expect(capturedLogs).toContain('Database authentication failed');
      expect(thrownMessage).toContain('PrismaClientInitializationError');
      expect(thrownMessage).toContain('P1000');
      expect(thrownMessage).toContain('Database authentication failed');
    });

    it('should sanitize plain Error and system error codes without leaking DIRECT_URL or connection params', async () => {
      const fakeDirectUser = 'fake_direct_user';
      const fakeDirectPass = 'FakeDirectPass_999!';
      const fakeDirectHost = 'direct.fake.internal';
      const fakeDirectUrl = `postgres://${fakeDirectUser}:${fakeDirectPass}@${fakeDirectHost}:5432/postgres?pgbouncer=false&application_name=autoqa_fake`;

      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: fakeDirectUrl,
      });
      prismaService = new PrismaService(configService);

      const networkError = Object.assign(
        new Error(
          `connect ECONNREFUSED 10.20.30.40:5432 for DIRECT_URL=${fakeDirectUrl}`,
        ),
        { code: 'ECONNREFUSED' },
      );
      vi.spyOn(prismaService, '$connect').mockRejectedValue(networkError);

      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      let caughtError: unknown;
      try {
        await prismaService.onModuleInit();
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(Error);
      expect(prismaService.isConnected).toBe(false);

      const thrownMessage = (caughtError as Error).message;
      const capturedLogs = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ]
        .map((entry) => String(entry))
        .join('\n');

      for (const secret of [
        fakeDirectUser,
        fakeDirectPass,
        fakeDirectHost,
        fakeDirectUrl,
        '10.20.30.40',
        'pgbouncer=false',
        'application_name=autoqa_fake',
        'DIRECT_URL',
        'postgres://',
      ]) {
        expect(capturedLogs).not.toContain(secret);
        expect(thrownMessage).not.toContain(secret);
      }

      expect(capturedLogs).toContain('[Error | ECONNREFUSED]');
      expect(capturedLogs).toContain(
        'Connection refused or database server unreachable',
      );
      expect(thrownMessage).toContain('[Error | ECONNREFUSED]');
    });

    it('should safely handle non-Error rejections containing raw connection strings', async () => {
      const fakeRawUrl =
        'postgresql://raw_fake_user:RawFakePass_111@raw.fake.host:5432/fakedb?sslmode=require&schema=secret_schema';
      const configService = new ConfigService({
        NODE_ENV: 'development',
        DATABASE_URL: fakeRawUrl,
      });
      prismaService = new PrismaService(configService);

      vi.spyOn(prismaService, '$connect').mockRejectedValue(fakeRawUrl);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(prismaService.onModuleInit()).rejects.toThrow(
        '[UnknownError] Database connection failed',
      );
      expect(prismaService.isConnected).toBe(false);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[UnknownError] Database connection failed'),
      );

      const capturedErrorLog = String(consoleErrorSpy.mock.calls[0]?.[0] ?? '');
      expect(capturedErrorLog).not.toContain('raw_fake_user');
      expect(capturedErrorLog).not.toContain('RawFakePass_111');
      expect(capturedErrorLog).not.toContain('raw.fake.host');
      expect(capturedErrorLog).not.toContain('sslmode=require');
      expect(capturedErrorLog).not.toContain('schema=secret_schema');
    });

    it('should sanitize malformed error names, unsafe error codes, and extract codes only outside URLs', () => {
      const unsafeNameAndCodeError = Object.assign(
        new Error('postgresql://u_fake:p_fake@h_fake:5432/db?code=P1001&password=P1002'),
        {
          name: 'postgresql://u_fake:p_fake@h_fake/db',
          code: 'FAKE_SECRET_CODE',
        },
      );

      const sanitizedUnsafe = sanitizePrismaConnectionError(
        unsafeNameAndCodeError,
      );
      expect(sanitizedUnsafe).toBe('[Error] Database connection failed');
      expect(sanitizedUnsafe).not.toContain('u_fake');
      expect(sanitizedUnsafe).not.toContain('p_fake');
      expect(sanitizedUnsafe).not.toContain('P1001');
      expect(sanitizedUnsafe).not.toContain('FAKE_SECRET_CODE');

      const knownRequestError = new Prisma.PrismaClientKnownRequestError(
        'Server closed connection for postgresql://fake_u:fake_p@fake_h:5432/fake_db?pgbouncer=true',
        { code: 'P1017', clientVersion: '5.22.0' },
      );
      expect(sanitizePrismaConnectionError(knownRequestError)).toBe(
        '[PrismaClientKnownRequestError | P1017] Database server closed the connection',
      );

      const codeInTextError = new Error(
        'Prisma P1002 timeout while connecting to postgresql://fake_u:fake_p@fake_h:5432/fake_db?connect_timeout=5',
      );
      expect(sanitizePrismaConnectionError(codeInTextError)).toBe(
        '[Error | P1002] Database connection timed out',
      );
    });
  });
});
