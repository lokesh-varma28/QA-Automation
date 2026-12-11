import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  UrlSecurityService,
  type DnsResolver,
} from './url-security.service.js';
import { isPublicRoutableIp } from './url-security.utils.js';

function createServiceWithDns(
  ips: string[] = ['93.184.216.34'],
  shouldThrow = false,
) {
  const dnsResolver: DnsResolver = vi.fn(async () => {
    if (shouldThrow) {
      throw new Error('ENOTFOUND');
    }
    return ips.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
  });
  return {
    service: new UrlSecurityService(dnsResolver),
    dnsResolver,
  };
}

describe('UrlSecurityService', () => {
  describe('valid public URLs', () => {
    it('accepts a public HTTPS URL and resolves DNS before returning normalized URL', async () => {
      const { service, dnsResolver } = createServiceWithDns(['93.184.216.34']);

      const result = await service.validatePublicTargetUrl(
        '  HTTPS://Example.COM/login?next=/app  ',
      );

      expect(result).toEqual({
        normalizedUrl: 'https://example.com/login?next=/app',
        hostname: 'example.com',
        protocol: 'https:',
        resolvedAddresses: ['93.184.216.34'],
      });
      expect(dnsResolver).toHaveBeenCalledWith('example.com');
    });

    it('accepts a public IPv4 literal without calling DNS', async () => {
      const { service, dnsResolver } = createServiceWithDns();

      const result = await service.validatePublicTargetUrl(
        'http://93.184.216.34:8080/health',
      );

      expect(result.normalizedUrl).toBe('http://93.184.216.34:8080/health');
      expect(result.resolvedAddresses).toEqual(['93.184.216.34']);
      expect(dnsResolver).not.toHaveBeenCalled();
    });
  });

  describe('invalid syntax and unsupported schemes', () => {
    it.each([
      '',
      '   ',
      'not-a-url',
      'example.com/login',
      'http:example.com',
      'https:/example.com',
      '//example.com/path',
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'gopher://127.0.0.1:6379/',
      'ws://example.com/socket',
      'https://user:secret@example.com/',
      'https://token@example.com/',
      'https://example.com\\@127.0.0.1/',
      'https://example.com/path with spaces',
      'http://redis:6379/',
      'http://ai-service:8000/api/v1/planner/plan/',
    ])('rejects invalid or disallowed URL %s', async (url) => {
      const { service, dnsResolver } = createServiceWithDns();

      await expect(service.validatePublicTargetUrl(url)).rejects.toThrow(
        BadRequestException,
      );
      expect(dnsResolver).not.toHaveBeenCalled();
    });

    it('rejects URLs exceeding the maximum length', async () => {
      const { service } = createServiceWithDns();
      const oversized = `https://example.com/${'a'.repeat(2050)}`;

      await expect(service.validatePublicTargetUrl(oversized)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('localhost, loopback, private IP, and cloud metadata rejection', () => {
    it.each([
      'http://localhost:3000',
      'http://LOCALHOST./admin',
      'https://app.localhost/login',
      'http://localhost.localdomain/',
      'http://printer.local/',
      'http://api.internal/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata/latest/meta-data/',
      'http://127.0.0.1/',
      'http://127.0.1.1:8080/',
      'http://0.0.0.0/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://0177.0.0.1/',
      'http://127.1/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://172.31.255.254/',
      'http://192.168.1.10/',
      'http://100.64.0.1/',
      'http://100.100.100.200/latest/meta-data/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[2002:7f00:0001::]/',
    ])('blocks internal or metadata destination %s', async (url) => {
      const { service, dnsResolver } = createServiceWithDns();

      await expect(service.validatePublicTargetUrl(url)).rejects.toThrow(
        BadRequestException,
      );
      expect(dnsResolver).not.toHaveBeenCalled();
    });

    it('rejects hostnames that resolve to private, loopback, or metadata IPs', async () => {
      for (const badIp of [
        '127.0.0.1',
        '10.20.30.40',
        '172.16.5.4',
        '192.168.0.1',
        '169.254.169.254',
        '::1',
        'fc00::1',
        '::ffff:127.0.0.1',
      ]) {
        const { service } = createServiceWithDns([badIp]);
        await expect(
          service.validatePublicTargetUrl('https://rebind.example.com'),
        ).rejects.toThrow(BadRequestException);
      }
    });

    it('rejects hostnames if any resolved IP in a multi-record response is non-public', async () => {
      const { service } = createServiceWithDns(['93.184.216.34', '10.0.0.5']);

      await expect(
        service.validatePublicTargetUrl('https://dual.example.com'),
      ).rejects.toThrow(BadRequestException);
    });

    it('fails closed when DNS resolution fails or returns empty records', async () => {
      const { service: failedDnsService } = createServiceWithDns([], true);
      await expect(
        failedDnsService.validatePublicTargetUrl('https://missing.example.com'),
      ).rejects.toThrow(BadRequestException);

      const { service: emptyDnsService } = createServiceWithDns([]);
      await expect(
        emptyDnsService.validatePublicTargetUrl('https://empty.example.com'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('redirect destination revalidation', () => {
    it('accepts safe relative and public HTTPS redirect targets', async () => {
      const { service } = createServiceWithDns(['93.184.216.34']);

      const relative = await service.revalidateRedirectDestination(
        'https://example.com/start',
        '/dashboard',
      );
      expect(relative.normalizedUrl).toBe('https://example.com/dashboard');

      const absolute = await service.revalidateRedirectDestination(
        'https://example.com/start',
        'https://app.example.com/next',
      );
      expect(absolute.normalizedUrl).toBe('https://app.example.com/next');
    });

    it.each([
      'http://127.0.0.1/admin',
      '//127.0.0.1/admin',
      'http://localhost:8000/internal',
      'http://169.254.169.254/latest/meta-data/',
      'https://[::ffff:127.0.0.1]/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://example.com/downgrade',
    ])('rejects unsafe redirect destination %s', async (location) => {
      const { service } = createServiceWithDns(['93.184.216.34']);

      await expect(
        service.revalidateRedirectDestination(
          'https://example.com/start',
          location,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects redirects to a domain resolving to a private IP', async () => {
      const dnsResolver: DnsResolver = vi.fn(async (hostname: string) => {
        if (hostname === 'internal-hop.example.com') {
          return [{ address: '10.0.0.8', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      });
      const service = new UrlSecurityService(dnsResolver);

      await expect(
        service.revalidateRedirectDestination(
          'https://example.com/start',
          'https://internal-hop.example.com/callback',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('isPublicRoutableIp', () => {
    it('distinguishes public and non-public IPv4/IPv6 addresses', () => {
      expect(isPublicRoutableIp('93.184.216.34')).toBe(true);
      expect(isPublicRoutableIp('8.8.8.8')).toBe(true);
      expect(isPublicRoutableIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(
        true,
      );

      expect(isPublicRoutableIp('127.0.0.1')).toBe(false);
      expect(isPublicRoutableIp('172.15.255.255')).toBe(true);
      expect(isPublicRoutableIp('172.16.0.0')).toBe(false);
      expect(isPublicRoutableIp('172.31.255.255')).toBe(false);
      expect(isPublicRoutableIp('172.32.0.1')).toBe(true);
      expect(isPublicRoutableIp('::1')).toBe(false);
      expect(isPublicRoutableIp('::ffff:127.0.0.1')).toBe(false);
      expect(isPublicRoutableIp('fe80::1%eth0')).toBe(false);
    });
  });
});
