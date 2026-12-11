import type { BrowserContext, Page, Worker } from 'playwright';

export type BrowserEvalFieldValue = string | number | readonly string[];

export type BrowserEvalObjectArg = Readonly<
  Record<string, BrowserEvalFieldValue>
>;

export type BrowserEvalArg = string | BrowserEvalObjectArg;

const DISALLOWED_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function validateObjectFieldValue(
  key: string,
  value: unknown,
): BrowserEvalFieldValue {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `Browser evaluation argument field "${key}" must be a finite number.`,
      );
    }
    return value;
  }

  if (Array.isArray(value)) {
    const validatedItems: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        throw new TypeError(
          `Browser evaluation argument array "${key}" must not be sparse.`,
        );
      }
      const item: unknown = value[i];
      if (typeof item !== 'string') {
        throw new TypeError(
          `Browser evaluation argument array "${key}[${i}]" must contain only strings.`,
        );
      }
      validatedItems.push(item);
    }
    return validatedItems;
  }

  throw new TypeError(
    `Unsupported browser evaluation argument field type for "${key}".`,
  );
}

function serializeBrowserArg(arg: BrowserEvalArg): string {
  if (typeof arg === 'string') {
    return JSON.stringify(arg);
  }

  if (!isPlainObject(arg)) {
    throw new TypeError(
      'Browser evaluation argument must be a string or a plain object.',
    );
  }

  if (Object.getOwnPropertySymbols(arg).length > 0) {
    throw new TypeError(
      'Browser evaluation argument must not contain symbol properties.',
    );
  }

  const sanitized: Record<string, BrowserEvalFieldValue> = {};
  for (const key of Object.keys(arg)) {
    if (DISALLOWED_OBJECT_KEYS.has(key)) {
      throw new TypeError(
        `Disallowed browser evaluation argument key "${key}".`,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(arg, key);
    if (!descriptor || !('value' in descriptor)) {
      throw new TypeError(
        `Browser evaluation argument field "${key}" must be a data property.`,
      );
    }
    Object.defineProperty(sanitized, key, {
      value: validateObjectFieldValue(key, descriptor.value),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return JSON.stringify(sanitized);
}

/**
 * Serializes a Playwright browser function and its strictly validated argument
 * into an isolated IIFE with a lexically scoped no-op `__name` helper.
 *
 * Runners such as `tsx` (esbuild `keepNames: true`) inject module-scoped
 * `__name(fn, name)` calls around nested named helpers inside functions passed
 * to Playwright. Because Playwright serializes functions via `fn.toString()`,
 * those `__name` references fail in browser contexts unless `__name` is bound
 * locally inside the evaluated script without mutating `window`/`globalThis`.
 */
export function serializeBrowserCall<Result>(
  fn: () => Result | Promise<Result>,
): string;
export function serializeBrowserCall<Arg extends BrowserEvalArg, Result>(
  fn: (arg: Arg) => Result | Promise<Result>,
  arg: Arg,
): string;
export function serializeBrowserCall(
  fn: ((arg: never) => unknown) | (() => unknown),
  ...args: BrowserEvalArg[]
): string {
  if (typeof fn !== 'function') {
    throw new TypeError('Browser evaluation target must be a function.');
  }
  if (args.length > 1) {
    throw new TypeError(
      'Browser evaluation helper accepts at most one argument.',
    );
  }

  const fnSource = fn.toString();
  if (!fnSource || /\{\s*\[native code\]\s*\}/.test(fnSource)) {
    throw new TypeError(
      'Browser evaluation function must be a serializable JavaScript function.',
    );
  }

  const serializedArg =
    args.length === 1 ? serializeBrowserArg(args[0]!) : '';

  return `(() => { 'use strict'; const __name = (target) => target; return (\n${fnSource}\n)(${serializedArg}); })()`;
}

export function evaluateInPage<Result>(
  page: Page,
  fn: () => Result | Promise<Result>,
): Promise<Result>;
export function evaluateInPage<Arg extends BrowserEvalArg, Result>(
  page: Page,
  fn: (arg: Arg) => Result | Promise<Result>,
  arg: Arg,
): Promise<Result>;
export function evaluateInPage<Arg extends BrowserEvalArg, Result>(
  page: Page,
  fn: ((arg: Arg) => Result | Promise<Result>) | (() => Result | Promise<Result>),
  ...args: [] | [Arg]
): Promise<Result> {
  const script =
    args.length === 1
      ? serializeBrowserCall(
          fn as (arg: Arg) => Result | Promise<Result>,
          args[0],
        )
      : serializeBrowserCall(fn as () => Result | Promise<Result>);
  return page.evaluate<Result>(script);
}

export function evaluateInWorker<Result>(
  worker: Worker,
  fn: () => Result | Promise<Result>,
): Promise<Result> {
  return worker.evaluate<Result>(serializeBrowserCall(fn));
}

export async function addBrowserInitScript(
  context: BrowserContext,
  fn: () => unknown,
): Promise<void>;
export async function addBrowserInitScript<Arg extends BrowserEvalArg>(
  context: BrowserContext,
  fn: (arg: Arg) => unknown,
  arg: Arg,
): Promise<void>;
export async function addBrowserInitScript<Arg extends BrowserEvalArg>(
  context: BrowserContext,
  fn: ((arg: Arg) => unknown) | (() => unknown),
  ...args: [] | [Arg]
): Promise<void> {
  const script =
    args.length === 1
      ? serializeBrowserCall(fn as (arg: Arg) => unknown, args[0])
      : serializeBrowserCall(fn as () => unknown);
  await context.addInitScript({ content: script });
}
