import type { LiveDashboardSummary, TestRun } from '../types/qa.ts';

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) {
    return '—';
  }
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return `${minutes}m ${seconds}s`;
}

export function formatTimestamp(isoString: string | null): string {
  if (!isoString) {
    return 'Never';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function extractHostname(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function computeLiveDashboardSummary(
  runs: readonly TestRun[],
): LiveDashboardSummary {
  let plannedRuns = 0;
  let passedRuns = 0;
  let inProgressRuns = 0;
  let failedRuns = 0;

  for (const run of runs) {
    if (run.status === 'planned') {
      plannedRuns += 1;
      inProgressRuns += 1;
    } else if (
      run.status === 'queued' ||
      run.status === 'planning' ||
      run.status === 'running'
    ) {
      inProgressRuns += 1;
    } else if (run.status === 'passed') {
      passedRuns += 1;
    } else if (run.status === 'failed') {
      failedRuns += 1;
    }
  }

  return {
    totalRuns: runs.length,
    plannedRuns,
    passedRuns,
    inProgressRuns,
    failedRuns,
  };
}

export const MAX_WEBSITE_URL_LENGTH = 2048;
export const MIN_TEST_GOAL_LENGTH = 8;
export const MAX_TEST_GOAL_LENGTH = 500;

function hasDisallowedControlChars(
  value: string,
  allowTabAndNewlines: boolean,
): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowTabAndNewlines && (code === 9 || code === 10 || code === 13)) {
      continue;
    }
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

function isValidWebHostname(hostname: string): boolean {
  if (!hostname) {
    return false;
  }
  if (hostname === 'localhost') {
    return true;
  }
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.length > 2;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    return true;
  }
  if (!hostname.includes('.')) {
    return false;
  }

  const labels = hostname.split('.');
  if (
    labels.some(
      (label) =>
        label.length === 0 ||
        label.startsWith('-') ||
        label.endsWith('-') ||
        !/^[a-zA-Z\d-]+$/.test(label),
    )
  ) {
    return false;
  }

  const tld = labels[labels.length - 1];
  return tld.length >= 2 && !/^\d+$/.test(tld);
}

export function normalizeAndValidateUrl(rawInput: string): {
  valid: boolean;
  normalizedUrl: string;
  error: string | null;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Please enter your website URL (e.g., https://www.yoursite.com)',
    };
  }

  if (trimmed.length > MAX_WEBSITE_URL_LENGTH) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: `Website URL is too long (maximum ${MAX_WEBSITE_URL_LENGTH} characters)`,
    };
  }

  if (hasDisallowedControlChars(trimmed, false) || /[\s\\]/.test(trimmed)) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: 'Website URL cannot contain spaces or special control characters',
    };
  }

  // Reject http:/https: without "//" since WHATWG URL silently normalizes "http:host".
  if (/^https?:(?!\/\/)/i.test(trimmed)) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: 'Invalid URL format. Please use https://www.yoursite.com',
    };
  }

  const hasExplicitSchemeWithSlashes = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(
    trimmed,
  );
  const isHostPort =
    /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-zA-Z\d-]+(?:\.[a-zA-Z\d-]+)+):\d{1,5}(?:[/?#]|$)/i.test(
      trimmed,
    );
  const hasNonHostPortScheme =
    !hasExplicitSchemeWithSlashes &&
    !isHostPort &&
    /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed);

  if (hasNonHostPortScheme) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: 'Only standard web URLs (http:// or https://) are supported',
    };
  }

  if (!hasExplicitSchemeWithSlashes && /^[^/?#]+@[^/?#]+/.test(trimmed)) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: 'Invalid URL format. Please use https://www.yoursite.com',
    };
  }

  const candidate = hasExplicitSchemeWithSlashes
    ? trimmed
    : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        normalizedUrl: trimmed,
        error: 'Only standard web URLs (http:// or https://) are supported',
      };
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return {
        valid: false,
        normalizedUrl: trimmed,
        error: 'Website URL cannot contain username or password',
      };
    }
    if (!isValidWebHostname(parsed.hostname)) {
      return {
        valid: false,
        normalizedUrl: trimmed,
        error: 'Please enter a valid website address',
      };
    }
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      error: null,
    };
  } catch {
    return {
      valid: false,
      normalizedUrl: trimmed,
      error: 'Invalid URL format. Please use https://www.yoursite.com',
    };
  }
}

export function validateTestGoal(rawGoal: string): {
  valid: boolean;
  trimmedGoal: string;
  error: string | null;
} {
  const trimmedGoal = rawGoal.trim();
  if (trimmedGoal.length < MIN_TEST_GOAL_LENGTH) {
    return {
      valid: false,
      trimmedGoal,
      error: `Please describe what you'd like to check (at least ${MIN_TEST_GOAL_LENGTH} characters)`,
    };
  }
  if (trimmedGoal.length > MAX_TEST_GOAL_LENGTH) {
    return {
      valid: false,
      trimmedGoal,
      error: `Description is too long (maximum ${MAX_TEST_GOAL_LENGTH} characters)`,
    };
  }
  if (hasDisallowedControlChars(trimmedGoal, true)) {
    return {
      valid: false,
      trimmedGoal,
      error: 'Description contains invalid characters',
    };
  }
  return {
    valid: true,
    trimmedGoal,
    error: null,
  };
}
