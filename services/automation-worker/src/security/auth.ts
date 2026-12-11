import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Compares an incoming shared secret header against the configured secret
 * using SHA-256 digests and constant-time equality to avoid length leaks.
 */
export function isValidSharedSecret(
  providedSecret: string | string[] | undefined,
  expectedSecret: string,
): boolean {
  if (typeof providedSecret !== 'string' || providedSecret.length === 0) {
    return false;
  }
  if (!expectedSecret) {
    return false;
  }

  const providedDigest = createHash('sha256').update(providedSecret).digest();
  const expectedDigest = createHash('sha256').update(expectedSecret).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}
