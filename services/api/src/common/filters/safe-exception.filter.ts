import {
  type ArgumentsHost,
  Catch,
  HttpException,
  type HttpServer,
  HttpStatus,
  Inject,
  IntrinsicException,
  Logger,
  Optional,
} from '@nestjs/common';
import {
  AbstractHttpAdapter,
  BaseExceptionFilter,
  HttpAdapterHost,
} from '@nestjs/core';

const SAFE_TYPE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UNHANDLED_EXCEPTION_MESSAGE = 'Unhandled exception during HTTP request';
const INTERNAL_SERVER_ERROR_MESSAGE = 'Internal server error';

type ApplicationRef = AbstractHttpAdapter | HttpServer;

/**
 * Derive a bounded, non-sensitive exception type name without reading
 * mutable `error.name` or attacker-controlled `error.message` fields.
 */
export function getSafeExceptionType(exception: unknown): string {
  if (exception === null) {
    return 'Null';
  }
  if (exception === undefined) {
    return 'Undefined';
  }
  if (typeof exception !== 'object') {
    return typeof exception;
  }

  const prototype = Object.getPrototypeOf(exception) as {
    constructor?: { name?: unknown };
  } | null;
  const constructorName = prototype?.constructor?.name;

  if (
    typeof constructorName === 'string' &&
    SAFE_TYPE_NAME_PATTERN.test(constructorName)
  ) {
    return constructorName;
  }

  return 'Object';
}

/**
 * Return only a validated Prisma known-request error code.
 * Read an own data property to avoid invoking an untrusted getter.
 */
function getSafePrismaErrorCode(exception: unknown): string | undefined {
  if (
    getSafeExceptionType(exception) !== 'PrismaClientKnownRequestError' ||
    exception === null ||
    typeof exception !== 'object'
  ) {
    return undefined;
  }

  const descriptor = Object.getOwnPropertyDescriptor(exception, 'code');
  const code = descriptor?.value;

  return typeof code === 'string' && /^P\d{4}$/.test(code)
    ? code
    : undefined;
}

/**
 * Global exception filter that preserves NestJS HTTP error responses while
 * logging only fixed metadata instead of raw exception objects or stack traces.
 */
@Catch()
export class SafeExceptionFilter extends BaseExceptionFilter<unknown> {
  private readonly safeLogger = new Logger(SafeExceptionFilter.name);

  constructor(
    @Optional()
    @Inject(HttpAdapterHost)
    private readonly adapterHostOrRef?: HttpAdapterHost | ApplicationRef,
  ) {
    super();
  }

  private resolveApplicationRef(): ApplicationRef | undefined {
    if (this.applicationRef) {
      return this.applicationRef;
    }

    if (this.adapterHostOrRef) {
      if ('httpAdapter' in this.adapterHostOrRef) {
        return this.adapterHostOrRef.httpAdapter;
      }
      return this.adapterHostOrRef;
    }

    return this.httpAdapterHost?.httpAdapter;
  }

  private sendHttpReply(
    host: ArgumentsHost,
    applicationRef: ApplicationRef,
    body: unknown,
    statusCode: number,
  ): void {
    const response = host.switchToHttp().getResponse();
    if (!applicationRef.isHeadersSent(response)) {
      applicationRef.reply(response, body, statusCode);
    } else {
      applicationRef.end(response);
    }
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    const applicationRef = this.resolveApplicationRef();
    if (!applicationRef) {
      super.catch(exception, host);
      return;
    }

    if (!(exception instanceof HttpException)) {
      this.handleUnknownError(exception, host, applicationRef);
      return;
    }

    const res = exception.getResponse();
    const statusCode = exception.getStatus();
    const errorCode = (exception as { errorCode?: unknown }).errorCode;
    const message =
      res !== null && typeof res === 'object'
        ? res
        : {
            statusCode,
            message: res,
            ...(errorCode !== undefined && { errorCode }),
          };

    this.sendHttpReply(host, applicationRef, message, statusCode);
  }

  override handleUnknownError(
    exception: unknown,
    host: ArgumentsHost,
    applicationRef: ApplicationRef,
  ): void {
    const isHttpErr = this.isHttpError(exception);
    const statusCode = isHttpErr
      ? exception.statusCode
      : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = isHttpErr
      ? {
          statusCode,
          message: this.getHttpErrorMessage(exception),
        }
      : {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: INTERNAL_SERVER_ERROR_MESSAGE,
        };

    this.sendHttpReply(host, applicationRef, body, statusCode);

    if (!(exception instanceof IntrinsicException)) {
      const prismaCode = getSafePrismaErrorCode(exception);

      this.safeLogger.error({
        message: UNHANDLED_EXCEPTION_MESSAGE,
        errorType: getSafeExceptionType(exception),
        statusCode,
        ...(prismaCode !== undefined && { prismaCode }),
      });
    }
  }
}

