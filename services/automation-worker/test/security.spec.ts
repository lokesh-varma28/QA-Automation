import { describe, expect, it, vi } from 'vitest';
import { parseWorkerConfig } from '../src/config/env.js';
import {
  assertSafeTestRunId,
  resolveSafeScreenshotPath,
} from '../src/security/artifacts.js';
import { isValidSharedSecret } from '../src/security/auth.js';
import {
  UrlSecurityError,
  WorkerUrlSecurityService,
  type DnsResolver,
} from '../src/security/url-security.js';
import {
  sanitizeSensitiveTextForLog,
  sanitizeUrlForLog,
} from '../src/security/url-security.utils.js';

function createSecurityService(
  ips: string[] = ['93.184.216.34'],
  options: { shouldThrow?: boolean; localTestFixtureOrigin?: string } = {},
) {
  const dnsResolver: DnsResolver = vi.fn(async () => {
    if (options.shouldThrow) {
      throw new Error('ENOTFOUND');
    }
    return ips.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
  });

  return {
    service: new WorkerUrlSecurityService(dnsResolver, {
      localTestFixtureOrigin: options.localTestFixtureOrigin,
    }),
    dnsResolver,
  };
}

describe('Worker security & config controls', () => {
  it('validates public URLs and resolves DNS before navigation', async () => {
    const { service, dnsResolver } = createSecurityService(['93.184.216.34']);
    const result = await service.validatePublicTargetUrl(
      'https://Example.COM/app',
    );
    expect(result).toEqual({
      normalizedUrl: 'https://example.com/app',
      hostname: 'example.com',
      protocol: 'https:',
      resolvedAddresses: ['93.184.216.34'],
    });
    expect(dnsResolver).toHaveBeenCalledWith('example.com');
  });

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com/archive.zip',
    'blob:https://example.com/123',
    'http://localhost:3000/',
    'http://127.0.0.1:4000/',
    'http://10.0.0.1/admin',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fe80::1]/',
    'https://user:secret@example.com/',
    'http://redis:6379/',
  ])('blocks unsafe destination %s by default', async (url) => {
    const { service } = createSecurityService();
    await expect(service.validatePublicTargetUrl(url)).rejects.toThrow(
      UrlSecurityError,
    );
  });

  it('rejects hostnames that resolve to private or loopback IPs via DNS', async () => {
    const { service } = createSecurityService(['127.0.0.1']);
    await expect(
      service.validatePublicTargetUrl('https://rebind.example.com/'),
    ).rejects.toThrow(UrlSecurityError);

    const { service: mixedService } = createSecurityService([
      '93.184.216.34',
      '10.0.0.9',
    ]);
    await expect(
      mixedService.validatePublicTargetUrl('https://mixed.example.com/'),
    ).rejects.toThrow(UrlSecurityError);
  });

  it('allows only the exact configured localTestFixtureOrigin and still blocks other local ports/IPs', async () => {
    const { service } = createSecurityService(['93.184.216.34'], {
      localTestFixtureOrigin: 'http://127.0.0.1:4567',
    });

    const allowed = await service.validatePublicTargetUrl(
      'http://127.0.0.1:4567/page',
    );
    expect(allowed.normalizedUrl).toBe('http://127.0.0.1:4567/page');

    await expect(
      service.validatePublicTargetUrl('http://127.0.0.1:4000/api/v1/health'),
    ).rejects.toThrow(UrlSecurityError);
    await expect(
      service.validatePublicTargetUrl('http://localhost:4567/page'),
    ).rejects.toThrow(UrlSecurityError);
    await expect(
      service.validatePublicTargetUrl('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toThrow(UrlSecurityError);
  });

  it('sanitizes credentials and sensitive query parameters for logging', () => {
    expect(
      sanitizeUrlForLog(
        'https://alice:topsecret@example.com/callback?token=abc123&page=2&api_key=xyz',
      ),
    ).toBe(
      'https://example.com/callback?token=REDACTED&page=2&api_key=REDACTED',
    );
    expect(sanitizeUrlForLog('javascript:alert(document.cookie)')).toBe(
      'javascript:[REDACTED]',
    );
    expect(
      sanitizeUrlForLog(
        'wss://alice:secret@example.com/socket?token=tok999&sessionId=sess42&auth_key=ak77&accessKey=ack88&private_key=pk99&bearer=br11&credentials=cr22&room=qa#access_token=fragSecret',
      ),
    ).toBe(
      'wss://example.com/socket?token=REDACTED&sessionId=REDACTED&auth_key=REDACTED&accessKey=REDACTED&private_key=REDACTED&bearer=REDACTED&credentials=REDACTED&room=qa#access_token=REDACTED',
    );
    expect(
      sanitizeSensitiveTextForLog(
        "WebSocket connection to 'wss://user:pass@example.com/ws?sessionId=S999&auth_key=AK11&bearer=BR22' failed: Bearer TOP_SECRET_JWT",
      ),
    ).toBe(
      "WebSocket connection to 'wss://example.com/ws?sessionId=REDACTED&auth_key=REDACTED&bearer=REDACTED' failed: Bearer [REDACTED]",
    );
  });

  it('rejects https:// to http:// redirect downgrades in revalidateRedirectDestination', async () => {
    const { service } = createSecurityService(['93.184.216.34']);
    await expect(
      service.revalidateRedirectDestination(
        'https://example.com/start',
        'http://example.com/downgrade',
      ),
    ).rejects.toThrow(/downgrade/i);
  });

  it('validates ws:// and wss:// URLs with the same SSRF and local fixture rules', async () => {
    const { service } = createSecurityService(['93.184.216.34'], {
      localTestFixtureOrigin: 'http://127.0.0.1:4567',
    });

    const publicWs = await service.validatePublicWebSocketUrl(
      'wss://Example.COM/ws',
    );
    expect(publicWs.normalizedUrl).toBe('wss://example.com/ws');

    const localWs = await service.validatePublicWebSocketUrl(
      'ws://127.0.0.1:4567/ws',
    );
    expect(localWs.normalizedUrl).toBe('ws://127.0.0.1:4567/ws');

    for (const unsafeWs of [
      'ws://127.0.0.1:4000/ws',
      'ws://localhost:4567/ws',
      'ws://169.254.169.254/latest/meta-data/',
      'ws://10.0.0.5/internal',
      'wss://user:pass@example.com/ws',
      'https://example.com/not-ws',
    ]) {
      await expect(
        service.validatePublicWebSocketUrl(unsafeWs),
      ).rejects.toThrow(UrlSecurityError);
    }

    const { service: rebindService } = createSecurityService(['127.0.0.1']);
    await expect(
      rebindService.validatePublicWebSocketUrl('wss://rebind.example.com/ws'),
    ).rejects.toThrow(UrlSecurityError);
  });

  it('enforces safe testRunId and screenshot path containment', () => {
    expect(assertSafeTestRunId('run-123_abc')).toBe('run-123_abc');
    expect(() => assertSafeTestRunId('../etc/passwd')).toThrow();
    expect(() => assertSafeTestRunId('run/123')).toThrow();

    const resolved = resolveSafeScreenshotPath('/tmp/artifacts/screenshots', 'run-123');
    expect(resolved.fileName).toBe('run-123.png');
    expect(resolved.absolutePath.endsWith('run-123.png')).toBe(true);
  });

  it('validates shared secret in constant time and enforces production secret policy', () => {
    expect(isValidSharedSecret('secret-1234567890', 'secret-1234567890')).toBe(
      true,
    );
    expect(isValidSharedSecret('wrong-secret', 'secret-1234567890')).toBe(
      false,
    );
    expect(isValidSharedSecret(undefined, 'secret-1234567890')).toBe(false);

    expect(() =>
      parseWorkerConfig({ NODE_ENV: 'production' }),
    ).toThrow(/WORKER_SHARED_SECRET/);
  });
});
