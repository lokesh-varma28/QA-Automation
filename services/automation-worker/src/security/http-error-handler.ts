import type { NextFunction, Request, Response } from 'express';

const SAFE_TYPE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_ROUTE_PATTERN = /^[A-Za-z0-9_/:.-]{1,128}$/;

const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const CLIENT_HTTP_ERROR_LABELS: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  406: 'Not Acceptable',
  408: 'Request Timeout',
  409: 'Conflict',
  411: 'Length Required',
  412: 'Precondition Failed',
  413: 'Payload Too Large',
  414: 'URI Too Long',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
};

const KNOWN_BODY_PARSER_TYPES = new Set([
  'entity.parse.failed',
  'entity.too.large',
  'charset.unsupported',
  'encoding.unsupported',
  'request.aborted',
  'request.size.invalid',
  'entity.verify.failed',
  'stream.encoding.set',
  'stream.not.readable',
]);

export interface SafeErrorResponseBody {
  statusCode: number;
  error: string;
  code: string;
  message: string;
}

export interface SafeHttpErrorLogMetadata {
  statusCode: number;
  code: string;
  errorType: string;
  method: string;
  route: string;
}

interface ClassifiedHttpError extends SafeErrorResponseBody {
  logLevel: 'warn' | 'error';
}

/**
 * Explicit HTTP rejection carrying only fixed, non-sensitive error metadata.
 */
export class WorkerHttpRequestError extends Error {
  readonly statusCode: number;
  readonly errorLabel: string;
  readonly code: string;
  readonly safeMessage: string;

  constructor(options: {
    statusCode: number;
    errorLabel: string;
    code: string;
    safeMessage: string;
  }) {
    super(options.safeMessage);
    this.name = 'WorkerHttpRequestError';
    this.statusCode = options.statusCode;
    this.errorLabel = options.errorLabel;
    this.code = options.code;
    this.safeMessage = options.safeMessage;
  }
}

/**
 * Derives a bounded, non-sensitive exception type name from the object prototype
 * without reading mutable `error.name` or raw `error.message` fields.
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

  try {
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
  } catch {
    return 'Object';
  }

  return 'Object';
}

function getSafeHttpMethod(method: unknown): string {
  if (typeof method !== 'string') {
    return 'OTHER';
  }
  const normalized = method.toUpperCase();
  return ALLOWED_HTTP_METHODS.has(normalized) ? normalized : 'OTHER';
}

function getSafeRoutePattern(req: Request): string {
  const matchedRoute = req.route as { path?: unknown } | undefined;
  const routePath = matchedRoute?.path;
  if (typeof routePath === 'string' && SAFE_ROUTE_PATTERN.test(routePath)) {
    return routePath;
  }
  return 'unmatched';
}

function getNumericErrorStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }
  const candidate = err as { status?: unknown; statusCode?: unknown };
  for (const rawStatus of [candidate.status, candidate.statusCode]) {
    if (
      typeof rawStatus === 'number' &&
      Number.isInteger(rawStatus) &&
      rawStatus >= 400 &&
      rawStatus <= 599
    ) {
      return rawStatus;
    }
  }
  return undefined;
}

function getKnownBodyParserType(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }
  const rawType = (err as { type?: unknown }).type;
  if (typeof rawType === 'string' && KNOWN_BODY_PARSER_TYPES.has(rawType)) {
    return rawType;
  }
  return undefined;
}

function isExposedClientError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'expose' in err &&
    (err as { expose?: unknown }).expose === true
  );
}

function isJsonMediaTypeHeader(rawHeader: string): boolean {
  const semiIndex = rawHeader.indexOf(';');
  const mediaType = (
    semiIndex === -1 ? rawHeader : rawHeader.slice(0, semiIndex)
  )
    .trim()
    .toLowerCase();
  return mediaType === 'application/json';
}

function hasRequestBody(req: Request): boolean {
  if (req.headers['transfer-encoding'] !== undefined) {
    return true;
  }
  const rawContentLength = req.headers['content-length'];
  if (typeof rawContentLength !== 'string') {
    return false;
  }
  const trimmed = rawContentLength.trim();
  if (!/^\d+$/.test(trimmed)) {
    return true;
  }
  return Number(trimmed) > 0;
}

function createUnsupportedMediaTypeError(): WorkerHttpRequestError {
  return new WorkerHttpRequestError({
    statusCode: 415,
    errorLabel: 'Unsupported Media Type',
    code: 'UNSUPPORTED_MEDIA_TYPE',
    safeMessage: 'Content-Type must be application/json.',
  });
}

/**
 * Rejects non-JSON Content-Type headers or un-typed non-empty payloads on JSON endpoints.
 */
export function requireJsonContentType(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const rawContentType = req.headers['content-type'];
  if (Array.isArray(rawContentType)) {
    next(createUnsupportedMediaTypeError());
    return;
  }

  if (typeof rawContentType === 'string') {
    if (!isJsonMediaTypeHeader(rawContentType)) {
      next(createUnsupportedMediaTypeError());
      return;
    }
    next();
    return;
  }

  if (hasRequestBody(req)) {
    next(createUnsupportedMediaTypeError());
    return;
  }

  next();
}

function classifyHttpError(err: unknown): ClassifiedHttpError {
  if (err instanceof WorkerHttpRequestError) {
    return {
      statusCode: err.statusCode,
      error: err.errorLabel,
      code: err.code,
      message: err.safeMessage,
      logLevel: err.statusCode >= 500 ? 'error' : 'warn',
    };
  }

  const status = getNumericErrorStatus(err);
  const bodyParserType = getKnownBodyParserType(err);

  if (
    bodyParserType === 'entity.parse.failed' ||
    (err instanceof SyntaxError && status === 400)
  ) {
    return {
      statusCode: 400,
      error: 'Bad Request',
      code: 'MALFORMED_JSON',
      message: 'Request body must be valid JSON.',
      logLevel: 'warn',
    };
  }

  if (
    bodyParserType === 'entity.too.large' ||
    (status === 413 && isExposedClientError(err))
  ) {
    return {
      statusCode: 413,
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the maximum allowed size.',
      logLevel: 'warn',
    };
  }

  if (bodyParserType === 'charset.unsupported') {
    return {
      statusCode: 415,
      error: 'Unsupported Media Type',
      code: 'UNSUPPORTED_CHARSET',
      message: 'Request charset is not supported.',
      logLevel: 'warn',
    };
  }

  if (bodyParserType === 'encoding.unsupported') {
    return {
      statusCode: 415,
      error: 'Unsupported Media Type',
      code: 'UNSUPPORTED_CONTENT_ENCODING',
      message: 'Request Content-Encoding is not supported.',
      logLevel: 'warn',
    };
  }

  if (err instanceof URIError && status === 400) {
    return {
      statusCode: 400,
      error: 'Bad Request',
      code: 'INVALID_REQUEST_URI',
      message: 'Request path contains invalid URL encoding.',
      logLevel: 'warn',
    };
  }

  if (
    bodyParserType === 'request.aborted' ||
    bodyParserType === 'request.size.invalid' ||
    bodyParserType === 'entity.verify.failed' ||
    (status === 400 && isExposedClientError(err))
  ) {
    return {
      statusCode: 400,
      error: 'Bad Request',
      code: 'INVALID_REQUEST_BODY',
      message: 'Request body could not be processed.',
      logLevel: 'warn',
    };
  }

  if (status === 415 && isExposedClientError(err)) {
    return {
      statusCode: 415,
      error: 'Unsupported Media Type',
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Unsupported request media type.',
      logLevel: 'warn',
    };
  }

  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    isExposedClientError(err)
  ) {
    return {
      statusCode: status,
      error: CLIENT_HTTP_ERROR_LABELS[status] ?? 'Client Error',
      code: 'CLIENT_REQUEST_ERROR',
      message: 'The request could not be processed.',
      logLevel: 'warn',
    };
  }

  return {
    statusCode: 500,
    error: 'Internal Server Error',
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected internal error occurred.',
    logLevel: 'error',
  };
}

/**
 * Responds to unmatched routes with a fixed JSON 404 payload instead of
 * Express's default HTML finalhandler response.
 */
export function workerNotFoundHandler(_req: Request, res: Response): void {
  res
    .status(404)
    .setHeader('X-Content-Type-Options', 'nosniff')
    .setHeader('Cache-Control', 'no-store')
    .json({
      statusCode: 404,
      error: 'Not Found',
      code: 'ROUTE_NOT_FOUND',
      message: 'Requested endpoint was not found.',
    } satisfies SafeErrorResponseBody);
}

/**
 * Centralized Express error handler that maps all framework, body-parser, and
 * unexpected runtime errors to fixed, generic JSON payloads while logging only
 * bounded, non-sensitive error metadata.
 */
export function workerErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const classified = classifyHttpError(err);
  const metadata: SafeHttpErrorLogMetadata = {
    statusCode: classified.statusCode,
    code: classified.code,
    errorType: getSafeExceptionType(err),
    method: getSafeHttpMethod(req.method),
    route: getSafeRoutePattern(req),
  };

  if (res.headersSent) {
    console.error(
      '[automation-worker] HTTP error occurred after headers were sent',
      metadata,
    );
    if (!res.writableEnded) {
      if (typeof res.destroy === 'function') {
        res.destroy();
      } else {
        res.end();
      }
    }
    return;
  }

  if (classified.logLevel === 'error') {
    console.error('[automation-worker] Unhandled HTTP request error', metadata);
  } else {
    console.warn('[automation-worker] Rejected HTTP request', metadata);
  }

  res
    .status(classified.statusCode)
    .setHeader('X-Content-Type-Options', 'nosniff')
    .setHeader('Cache-Control', 'no-store')
    .json({
      statusCode: classified.statusCode,
      error: classified.error,
      code: classified.code,
      message: classified.message,
    } satisfies SafeErrorResponseBody);
}
