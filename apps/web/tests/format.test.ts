import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestRun } from '../src/types/qa.ts';
import {
  computeLiveDashboardSummary,
  normalizeAndValidateUrl,
  validateTestGoal,
} from '../src/utils/format.ts';

function makeRunWithStatus(status: TestRun['status']): TestRun {
  return {
    id: `run-${status}`,
    websiteUrl: 'https://example.com',
    testGoal: 'Verify primary page layout and status',
    status,
    statusHistory: [{ status, timestamp: '2026-11-28T04:00:00.000Z' }],
    plannerOutput: null,
    executionResult: null,
    error: null,
    createdAt: '2026-11-28T04:00:00.000Z',
    updatedAt: '2026-11-28T04:00:00.000Z',
    plannedAt: status === 'planned' ? '2026-11-28T04:00:01.000Z' : null,
    executionStartedAt:
      status === 'running' || status === 'passed'
        ? '2026-11-28T04:00:01.200Z'
        : null,
    completedAt: status === 'passed' ? '2026-11-28T04:00:02.000Z' : null,
    failedAt: status === 'failed' ? '2026-11-28T04:00:01.000Z' : null,
  };
}

describe('Format & validation helpers (apps/web/src/utils/format.ts)', () => {
  it('normalizes bare domains to https and rejects malformed or credentialed URLs', () => {
    assert.deepEqual(normalizeAndValidateUrl('example.com/login'), {
      valid: true,
      normalizedUrl: 'https://example.com/login',
      error: null,
    });

    assert.equal(normalizeAndValidateUrl('ftp://example.com').valid, false);
    assert.equal(normalizeAndValidateUrl('http:example.com').valid, false);
    assert.equal(
      normalizeAndValidateUrl('https://user:pass@example.com').valid,
      false,
    );
    assert.equal(normalizeAndValidateUrl('   ').valid, false);
  });

  it('validates testGoal length boundaries matching backend DTO limits', () => {
    assert.equal(validateTestGoal('short').valid, false);
    assert.equal(validateTestGoal('a'.repeat(501)).valid, false);

    const valid = validateTestGoal('  Verify checkout form errors  ');
    assert.equal(valid.valid, true);
    assert.equal(valid.trimmedGoal, 'Verify checkout form errors');
  });

  it('computes live summary counts from actual execution and planning statuses', () => {
    const summary = computeLiveDashboardSummary([
      makeRunWithStatus('passed'),
      makeRunWithStatus('running'),
      makeRunWithStatus('planned'),
      makeRunWithStatus('planning'),
      makeRunWithStatus('queued'),
      makeRunWithStatus('failed'),
    ]);

    assert.deepEqual(summary, {
      totalRuns: 6,
      plannedRuns: 1,
      passedRuns: 1,
      inProgressRuns: 4,
      failedRuns: 1,
    });
  });
});
