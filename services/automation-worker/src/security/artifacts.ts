import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export const SAFE_TEST_RUN_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
export const SAFE_SCREENSHOT_FILE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,120}\.png$/;

export function assertSafeTestRunId(testRunId: string): string {
  if (typeof testRunId !== 'string' || !SAFE_TEST_RUN_ID_REGEX.test(testRunId)) {
    throw new Error('Invalid testRunId format for artifact resolution.');
  }
  return testRunId;
}

export async function ensureArtifactsDirectories(
  artifactsDir: string,
  screenshotsDir: string,
): Promise<void> {
  await mkdir(artifactsDir, { recursive: true });
  await mkdir(screenshotsDir, { recursive: true });
}

export function resolveSafeScreenshotPath(
  screenshotsDir: string,
  testRunId: string,
): { fileName: string; absolutePath: string } {
  const safeId = assertSafeTestRunId(testRunId);
  const fileName = `${safeId}.png`;
  const resolvedBase = path.resolve(screenshotsDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);

  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Resolved screenshot path escaped artifacts directory.');
  }

  return { fileName, absolutePath: resolvedTarget };
}

export function resolveSafeActionScreenshotPath(
  screenshotsDir: string,
  testRunId: string,
  fileNameOrActionKey: string,
): { fileName: string; absolutePath: string } {
  const safeId = assertSafeTestRunId(testRunId);
  const sanitizedKey = fileNameOrActionKey.endsWith('.png')
    ? fileNameOrActionKey
    : `${safeId}-${fileNameOrActionKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}.png`;

  if (
    !SAFE_SCREENSHOT_FILE_NAME_REGEX.test(sanitizedKey) ||
    !sanitizedKey.startsWith(`${safeId}-`)
  ) {
    throw new Error('Invalid interactive screenshot filename.');
  }

  const resolvedBase = path.resolve(screenshotsDir);
  const resolvedTarget = path.resolve(resolvedBase, sanitizedKey);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Resolved action screenshot path escaped artifacts directory.');
  }

  return { fileName: sanitizedKey, absolutePath: resolvedTarget };
}
