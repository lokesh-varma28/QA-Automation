import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Tests for blocked request categorization logic.
 * These tests verify the categorization function without requiring DOM rendering.
 */

type BlockedRequestCategory = 'security_policy' | 'safety_guard' | 'execution_budget';

interface BlockedRequest {
  url: string;
  resourceType: string;
  reason: string;
  timestamp: string;
  category?: BlockedRequestCategory;
}

interface CategorizedBlockedRequests {
  security_policy: BlockedRequest[];
  safety_guard: BlockedRequest[];
  execution_budget: BlockedRequest[];
  unclassified: BlockedRequest[];
}

function categorizeBlockedRequests(
  blockedRequests: BlockedRequest[]
): CategorizedBlockedRequests {
  const categorized: CategorizedBlockedRequests = {
    security_policy: [],
    safety_guard: [],
    execution_budget: [],
    unclassified: [],
  };

  for (const req of blockedRequests) {
    if (req.category === 'security_policy') {
      categorized.security_policy.push(req);
    } else if (req.category === 'safety_guard') {
      categorized.safety_guard.push(req);
    } else if (req.category === 'execution_budget') {
      categorized.execution_budget.push(req);
    } else {
      categorized.unclassified.push(req);
    }
  }

  return categorized;
}

function sanitizeUrlForDisplay(url: string): string {
  try {
    const parsed = new URL(url);
    const sensitiveParams = ['token', 'key', 'secret', 'password', 'pwd', 'auth', 'api_key', 'apikey', 'access_token'];
    const params = new URLSearchParams(parsed.search);
    let hasSensitive = false;

    // Check all parameter names (case-insensitive)
    const paramNames = Array.from(params.keys());
    for (const paramName of paramNames) {
      const lowerParamName = paramName.toLowerCase();
      if (sensitiveParams.includes(lowerParamName)) {
        params.set(paramName, '[REDACTED]');
        hasSensitive = true;
      }
    }

    if (hasSensitive) {
      parsed.search = params.toString();
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

describe('Blocked Request Categorization', () => {
  it('should categorize security_policy requests correctly', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/admin',
        resourceType: 'xhr',
        reason: 'Blocked by security policy',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'security_policy',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 1);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 0);
    assert.equal(categorized.unclassified.length, 0);
    assert.equal(categorized.security_policy[0].url, 'https://example.com/api/admin');
  });

  it('should categorize safety_guard requests correctly', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/delete',
        resourceType: 'fetch',
        reason: 'Destructive action avoided',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'safety_guard',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.safety_guard.length, 1);
    assert.equal(categorized.execution_budget.length, 0);
    assert.equal(categorized.unclassified.length, 0);
    assert.equal(categorized.safety_guard[0].url, 'https://example.com/api/delete');
  });

  it('should categorize execution_budget requests correctly', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/data',
        resourceType: 'xhr',
        reason: 'Resource limit reached',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'execution_budget',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 1);
    assert.equal(categorized.unclassified.length, 0);
    assert.equal(categorized.execution_budget[0].url, 'https://example.com/api/data');
  });

  it('should categorize legacy requests without category as unclassified', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/old-request',
        resourceType: 'xhr',
        reason: 'Blocked for unknown reason',
        timestamp: '2024-01-01T00:00:00Z',
        // No category field
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 0);
    assert.equal(categorized.unclassified.length, 1);
    assert.equal(categorized.unclassified[0].url, 'https://example.com/old-request');
  });

  it('should handle mixed categories correctly', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/admin',
        resourceType: 'xhr',
        reason: 'Security policy',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'security_policy',
      },
      {
        url: 'https://example.com/api/delete',
        resourceType: 'fetch',
        reason: 'Safety guard',
        timestamp: '2024-01-01T00:00:01Z',
        category: 'safety_guard',
      },
      {
        url: 'https://example.com/api/data',
        resourceType: 'xhr',
        reason: 'Budget limit',
        timestamp: '2024-01-01T00:00:02Z',
        category: 'execution_budget',
      },
      {
        url: 'https://example.com/old',
        resourceType: 'xhr',
        reason: 'Old request',
        timestamp: '2024-01-01T00:00:03Z',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 1);
    assert.equal(categorized.safety_guard.length, 1);
    assert.equal(categorized.execution_budget.length, 1);
    assert.equal(categorized.unclassified.length, 1);
  });

  it('should handle empty blocked requests array', () => {
    const requests: BlockedRequest[] = [];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 0);
    assert.equal(categorized.unclassified.length, 0);
  });

  it('should handle multiple requests in same category', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/admin1',
        resourceType: 'xhr',
        reason: 'Security policy',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'security_policy',
      },
      {
        url: 'https://example.com/api/admin2',
        resourceType: 'xhr',
        reason: 'Security policy',
        timestamp: '2024-01-01T00:00:01Z',
        category: 'security_policy',
      },
      {
        url: 'https://example.com/api/admin3',
        resourceType: 'xhr',
        reason: 'Security policy',
        timestamp: '2024-01-01T00:00:02Z',
        category: 'security_policy',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.security_policy.length, 3);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 0);
    assert.equal(categorized.unclassified.length, 0);
  });
});

describe('URL Sanitization', () => {
  it('should redact sensitive token parameter', () => {
    const url = 'https://example.com/api?token=secret123&data=value';
    const sanitized = sanitizeUrlForDisplay(url);
    
    // URLSearchParams encodes brackets, so check for encoded version
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
    assert.ok(!sanitized.includes('secret123'));
    assert.ok(sanitized.includes('data=value'));
  });

  it('should redact sensitive key parameter', () => {
    const url = 'https://example.com/api?key=abc123&other=test';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
    assert.ok(!sanitized.includes('abc123'));
  });

  it('should redact sensitive password parameter', () => {
    const url = 'https://example.com/login?password=mypass&username=user';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
    assert.ok(!sanitized.includes('mypass'));
    assert.ok(sanitized.includes('username=user'));
  });

  it('should redact api_key parameter', () => {
    const url = 'https://example.com/api?api_key=12345';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
    assert.ok(!sanitized.includes('12345'));
  });

  it('should redact access_token parameter', () => {
    const url = 'https://example.com/api?access_token=bearer123';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
    assert.ok(!sanitized.includes('bearer123'));
  });

  it('should leave URL unchanged if no sensitive parameters', () => {
    const url = 'https://example.com/api?page=1&limit=10';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.equal(sanitized, url);
  });

  it('should handle URLs without query parameters', () => {
    const url = 'https://example.com/api/endpoint';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.equal(sanitized, url);
  });

  it('should handle multiple sensitive parameters', () => {
    const url = 'https://example.com/api?token=abc&password=def&key=ghi&normal=xyz';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('abc'));
    assert.ok(!sanitized.includes('def'));
    assert.ok(!sanitized.includes('ghi'));
    assert.ok(sanitized.includes('normal=xyz'));
    // Check that REDACTED appears at least 3 times (URL encoded or not)
    const redactedCount = (sanitized.match(/%5BREDACTED%5D/g) || []).length + 
                          (sanitized.match(/\[REDACTED\]/g) || []).length;
    assert.ok(redactedCount >= 3);
  });

  it('should handle invalid URLs gracefully', () => {
    const invalidUrl = 'not-a-valid-url';
    const sanitized = sanitizeUrlForDisplay(invalidUrl);
    
    assert.equal(sanitized, invalidUrl);
  });

  it('should handle relative URLs gracefully', () => {
    const relativeUrl = '/api/endpoint?token=secret';
    const sanitized = sanitizeUrlForDisplay(relativeUrl);
    
    // Should return as-is since URL parsing fails
    assert.equal(sanitized, relativeUrl);
  });
});

describe('Category Integration', () => {
  it('should not classify execution_budget as security issue', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/api/data',
        resourceType: 'xhr',
        reason: 'Resource limit reached',
        timestamp: '2024-01-01T00:00:00Z',
        category: 'execution_budget',
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    // execution_budget should NOT be in security_policy
    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.execution_budget.length, 1);
  });

  it('should preserve request details in categorization', () => {
    const originalRequest: BlockedRequest = {
      url: 'https://example.com/api/test',
      resourceType: 'fetch',
      reason: 'Test reason',
      timestamp: '2024-01-01T12:00:00Z',
      category: 'security_policy',
    };

    const categorized = categorizeBlockedRequests([originalRequest]);
    const categorizedRequest = categorized.security_policy[0];

    assert.equal(categorizedRequest.url, originalRequest.url);
    assert.equal(categorizedRequest.resourceType, originalRequest.resourceType);
    assert.equal(categorizedRequest.reason, originalRequest.reason);
    assert.equal(categorizedRequest.timestamp, originalRequest.timestamp);
  });

  it('should handle requests with undefined category explicitly', () => {
    const requests: BlockedRequest[] = [
      {
        url: 'https://example.com/test',
        resourceType: 'xhr',
        reason: 'Test',
        timestamp: '2024-01-01T00:00:00Z',
        category: undefined,
      },
    ];

    const categorized = categorizeBlockedRequests(requests);

    assert.equal(categorized.unclassified.length, 1);
    assert.equal(categorized.security_policy.length, 0);
    assert.equal(categorized.safety_guard.length, 0);
    assert.equal(categorized.execution_budget.length, 0);
  });
});
