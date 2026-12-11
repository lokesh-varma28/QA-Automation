import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiRequestError,
  fetchTestRunById,
  getTestRunScreenshotUrl,
} from '../services/api.ts';
import type {
  BlockedRequestCategory,
  DiscoveredElementType,
  ExecutedStepStatus,
  FindingCategory,
  FindingClassification,
  FindingSeverity,
  TestRun,
} from '../types/qa.ts';
import { formatDuration, formatTimestamp } from '../utils/format.ts';
import {
  sanitizeReasonText,
  sanitizeUrlForDisplay,
} from '../utils/security-sanitizers.ts';
import { AlertTriangleIcon, CloseIcon, RefreshIcon } from './Icons.tsx';
import { CoverageSummary } from './CoverageSummary.tsx';
import { InteractiveTestingSection } from './InteractiveTestingSection.tsx';
import { StatePanel } from './StatePanel.tsx';
import {
  DataProvenanceBadge,
  FindingClassificationBadge,
  SeverityBadge,
  TestStatusBadge,
} from './StatusBadge.tsx';

const ELEMENT_TYPE_LABELS: ReadonlyArray<{
  key: DiscoveredElementType;
  label: string;
}> = [
  { key: 'button', label: 'Buttons' },
  { key: 'link', label: 'Links' },
  { key: 'text-input', label: 'Text Inputs' },
  { key: 'email-input', label: 'Email Inputs' },
  { key: 'password-input', label: 'Password Inputs' },
  { key: 'textarea', label: 'Textareas' },
  { key: 'select', label: 'Selects' },
  { key: 'form', label: 'Forms' },
  { key: 'image', label: 'Images' },
  { key: 'heading', label: 'Headings' },
  { key: 'nav-landmark', label: 'Nav Landmarks' },
  { key: 'main-landmark', label: 'Main Landmarks' },
];

const SEVERITY_FILTERS: ReadonlyArray<{
  value: 'all' | FindingSeverity;
  label: string;
}> = [
  { value: 'all', label: 'All' },
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'info', label: 'Info' },
];

const CATEGORY_FILTERS: ReadonlyArray<{
  value: 'all' | FindingCategory;
  label: string;
}> = [
  { value: 'all', label: 'All Categories' },
  { value: 'accessibility', label: 'Accessibility' },
  { value: 'broken-resource', label: 'Broken Resource' },
  { value: 'navigation', label: 'Navigation' },
  { value: 'validation', label: 'Validation' },
  { value: 'content', label: 'Content' },
  { value: 'runtime', label: 'Runtime' },
];

const CLASSIFICATION_FILTERS: ReadonlyArray<{
  value: 'all' | FindingClassification;
  label: string;
}> = [
  { value: 'all', label: 'All Types' },
  { value: 'confirmed-defect', label: 'Confirmed Defects' },
  { value: 'accessibility-warning', label: 'Accessibility Warnings' },
  { value: 'navigation-failure', label: 'Navigation Failures' },
  { value: 'validation-failure', label: 'Validation Failures' },
];

interface RunDetailModalProps {
  runId: string | null;
  onClose: () => void;
}

type DetailFetchStatus = 'loading' | 'loaded' | 'not-found' | 'error';

interface DetailState {
  fetchStatus: DetailFetchStatus;
  run: TestRun | null;
  errorMessage: string | null;
  httpStatus: number | null;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function StepStatusBadge({ status }: { status: ExecutedStepStatus }) {
  const variant =
    status === 'passed'
      ? 'passed'
      : status === 'failed'
        ? 'failed'
        : 'neutral';
  const label =
    status === 'passed'
      ? 'Passed'
      : status === 'failed'
        ? 'Failed'
        : 'Skipped';
  return <span className={`badge badge--${variant}`}>{label}</span>;
}

interface CategorizedBlockedRequests {
  security_policy: Array<{ url: string; resourceType: string; reason: string; timestamp: string }>;
  safety_guard: Array<{ url: string; resourceType: string; reason: string; timestamp: string }>;
  execution_budget: Array<{ url: string; resourceType: string; reason: string; timestamp: string }>;
  unclassified: Array<{ url: string; resourceType: string; reason: string; timestamp: string }>;
}

function categorizeBlockedRequests(
  blockedRequests: Array<{ url: string; resourceType: string; reason: string; timestamp: string; category?: BlockedRequestCategory }>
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

export function RunDetailModal({ runId, onClose }: RunDetailModalProps) {
  useEffect(() => {
    if (!runId) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [runId, onClose]);

  if (!runId) {
    return null;
  }

  return <RunDetailDrawer key={runId} runId={runId} onClose={onClose} />;
}

function RunDetailDrawer({
  runId,
  onClose,
}: {
  runId: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<DetailState>({
    fetchStatus: 'loading',
    run: null,
    errorMessage: null,
    httpStatus: null,
  });
  const [showRawJson, setShowRawJson] = useState(false);
  const [showDiscoveredElements, setShowDiscoveredElements] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<'all' | FindingSeverity>(
    'all',
  );
  const [categoryFilter, setCategoryFilter] = useState<'all' | FindingCategory>(
    'all',
  );
  const [classificationFilter, setClassificationFilter] = useState<
    'all' | FindingClassification
  >('all');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [screenshotLoadFailed, setScreenshotLoadFailed] = useState(false);

  const handleRefresh = useCallback(() => {
    setState({
      fetchStatus: 'loading',
      run: null,
      errorMessage: null,
      httpStatus: null,
    });
    setShowRawJson(false);
    setShowDiscoveredElements(false);
    setSeverityFilter('all');
    setCategoryFilter('all');
    setClassificationFilter('all');
    setScreenshotLoadFailed(false);
    setRefreshNonce((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    fetchTestRunById(runId, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          fetchStatus: 'loaded',
          run: data,
          errorMessage: null,
          httpStatus: 200,
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        if (error instanceof ApiRequestError) {
          setState({
            fetchStatus: error.httpStatus === 404 ? 'not-found' : 'error',
            run: null,
            errorMessage: error.message,
            httpStatus: error.httpStatus,
          });
        } else {
          setState({
            fetchStatus: 'error',
            run: null,
            errorMessage:
              error instanceof Error
                ? error.message
                : 'Failed to load test run details.',
            httpStatus: null,
          });
        }
      });

    return () => {
      controller.abort();
    };
  }, [runId, refreshNonce]);

  const currentStatus = state.run?.status;
  useEffect(() => {
    if (
      currentStatus !== 'queued' &&
      currentStatus !== 'planning' &&
      currentStatus !== 'planned' &&
      currentStatus !== 'running'
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      setRefreshNonce((prev) => prev + 1);
    }, 1500);

    return () => window.clearInterval(timer);
  }, [currentStatus]);

  const { fetchStatus, run, errorMessage, httpStatus } = state;
  const execution = run?.executionResult ?? null;
  const findings = execution?.findings;
  const findingSummary = execution?.findingSummary;
  const domInventory = execution?.domInventory ?? null;
  const interactiveTesting = execution?.interactiveTesting ?? null;
  const skippedChecks = execution?.skippedChecks;

  const filteredFindings = useMemo(() => {
    if (!findings) {
      return [];
    }
    return findings.filter((item) => {
      if (severityFilter !== 'all' && item.severity !== severityFilter) {
        return false;
      }
      if (categoryFilter !== 'all' && item.category !== categoryFilter) {
        return false;
      }
      if (
        classificationFilter !== 'all' &&
        item.classification !== classificationFilter
      ) {
        return false;
      }
      return true;
    });
  }, [findings, severityFilter, categoryFilter, classificationFilter]);

  return (
    <div
      className="drawer-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="run-drawer-title"
      onClick={onClose}
    >
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              minWidth: 0,
            }}
          >
            <div className="panel-title-row">
              <h2
                id="run-drawer-title"
                className="panel-title mono"
                style={{ wordBreak: 'break-all' }}
              >
                {run?.id ?? runId}
              </h2>
              {run ? <TestStatusBadge status={run.status} /> : null}
              <DataProvenanceBadge />
            </div>
            <p className="panel-subtitle mono" style={{ wordBreak: 'break-all' }}>
              {run?.websiteUrl ?? `GET /api/v1/test-runs/${runId}`}
            </p>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={handleRefresh}
              disabled={fetchStatus === 'loading'}
              aria-label="Refresh test run details"
              title="Re-fetch GET /api/v1/test-runs/:id"
            >
              <RefreshIcon
                className={fetchStatus === 'loading' ? 'spinner' : undefined}
              />
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onClose}
              aria-label="Close run details"
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {fetchStatus === 'loading' && !run ? (
            <StatePanel
              variant="loading"
              title="Loading test run details..."
              description={`Requesting GET /api/v1/test-runs/${runId}`}
            />
          ) : fetchStatus === 'not-found' ? (
            <StatePanel
              variant="error"
              title="Test run not found (HTTP 404)"
              description={`${
                errorMessage ?? `Test run "${runId}" was not found.`
              } NestJS stores runs in process memory, so runs are cleared whenever the API restarts.`}
              actionLabel="Retry Lookup"
              onAction={handleRefresh}
            />
          ) : fetchStatus === 'error' ? (
            <StatePanel
              variant="error"
              title={
                httpStatus
                  ? `Failed to load test run (HTTP ${httpStatus})`
                  : 'Failed to load test run'
              }
              description={
                errorMessage ?? 'Unable to retrieve test run from NestJS API.'
              }
              actionLabel="Retry"
              onAction={handleRefresh}
            />
          ) : run ? (
            <>
              {run.error ? (
                <div className="notice-box notice-box--error" role="alert">
                  <div className="notice-header">
                    <span className="notice-title">
                      <AlertTriangleIcon />
                      {run.error.code.startsWith('PLANNER_')
                        ? 'Planning Error'
                        : 'Execution Error'}
                    </span>
                    <span className="badge badge--failed mono">
                      {run.error.code}
                    </span>
                  </div>
                  <p className="notice-detail">{run.error.message}</p>
                </div>
              ) : run.status === 'running' ? (
                <div className="notice-box notice-box--info">
                  <p className="notice-detail">
                    <strong>Playwright Execution Running:</strong> The Chromium
                    automation worker accepted this test run and is executing
                    baseline browser checks asynchronously. Status updates
                    automatically when worker results arrive.
                  </p>
                </div>
              ) : run.status === 'passed' && execution ? (
                <div
                  className={`notice-box ${
                    (findingSummary?.total ?? 0) > 0
                      ? 'notice-box--warning'
                      : 'notice-box--success'
                  }`}
                >
                  <p className="notice-detail">
                    {(findingSummary?.total ?? 0) > 0 ? (
                      <>
                        <strong>
                          Execution Passed with {findingSummary?.total}{' '}
                          Finding(s):
                        </strong>{' '}
                        Completed in {formatDuration(execution.durationMs)} with{' '}
                        {execution.summary.passedSteps} passed step(s).
                        Execution status and deterministic quality findings are
                        reported separately below.
                      </>
                    ) : (
                      <>
                        <strong>Execution Passed:</strong> Completed in{' '}
                        {formatDuration(execution.durationMs)} with{' '}
                        {execution.summary.passedSteps} passed,{' '}
                        {execution.summary.failedSteps} failed, and{' '}
                        {execution.summary.skippedSteps} skipped step(s).
                      </>
                    )}
                  </p>
                </div>
              ) : null}

              <div className="field">
                <span className="field-label">Website URL</span>
                {isSafeHttpUrl(run.websiteUrl) ? (
                  <a
                    href={run.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono"
                    style={{ fontSize: 13, wordBreak: 'break-all' }}
                  >
                    {run.websiteUrl}
                  </a>
                ) : (
                  <span
                    className="mono"
                    style={{ fontSize: 13, wordBreak: 'break-all' }}
                  >
                    {run.websiteUrl}
                  </span>
                )}
              </div>

              <div className="field">
                <span className="field-label">Test Goal</span>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
                  {run.testGoal}
                </p>
              </div>

              <div className="kv-list">
                <div className="kv-row">
                  <span className="kv-key">Current Status</span>
                  <span className="kv-value">
                    <TestStatusBadge status={run.status} />
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Created At</span>
                  <span className="kv-value mono">
                    {formatTimestamp(run.createdAt)}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Planned At</span>
                  <span className="kv-value mono">
                    {run.plannedAt ? formatTimestamp(run.plannedAt) : '—'}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Execution Started</span>
                  <span className="kv-value mono">
                    {run.executionStartedAt
                      ? formatTimestamp(run.executionStartedAt)
                      : '—'}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Completed At</span>
                  <span className="kv-value mono">
                    {run.completedAt ? formatTimestamp(run.completedAt) : '—'}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Failed At</span>
                  <span className="kv-value mono">
                    {run.failedAt ? formatTimestamp(run.failedAt) : '—'}
                  </span>
                </div>
              </div>

              {execution ? (
                <div className="field">
                  <span className="field-label">
                    Playwright Execution Result
                  </span>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                    }}
                  >
                    <div className="kv-list">
                      <div className="kv-row">
                        <span className="kv-key">Worker Outcome</span>
                        <span className="kv-value">
                          <StepStatusBadge status={execution.status} />
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Duration</span>
                        <span className="kv-value mono">
                          {formatDuration(execution.durationMs)}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Entry HTTP Status</span>
                        <span className="kv-value mono">
                          {execution.httpStatus ?? '—'}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Observed Page Title</span>
                        <span className="kv-value">
                          {execution.pageTitle ?? '—'}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Final URL</span>
                        <span
                          className="kv-value mono"
                          style={{ wordBreak: 'break-all' }}
                        >
                          {execution.finalUrl ?? '—'}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Step Summary</span>
                        <span className="kv-value mono">
                          {execution.summary.passedSteps} passed ·{' '}
                          {execution.summary.failedSteps} failed ·{' '}
                          {execution.summary.skippedSteps} skipped
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Runtime Diagnostics</span>
                        <span className="kv-value mono">
                          {execution.summary.pageErrorCount} JS errors ·{' '}
                          {execution.summary.http5xxCount} HTTP 5xx ·{' '}
                          {execution.summary.blockedRequestCount} blocked
                        </span>
                      </div>
                      {execution.discoveryDurationMs !== undefined ? (
                        <div className="kv-row">
                          <span className="kv-key">Discovery Duration</span>
                          <span className="kv-value mono">
                            {formatDuration(execution.discoveryDurationMs)}
                          </span>
                        </div>
                      ) : null}
                      {domInventory ? (
                        <div className="kv-row">
                          <span className="kv-key">Elements Discovered</span>
                          <span className="kv-value mono">
                            {domInventory.status === 'skipped'
                              ? 'Skipped'
                              : `${domInventory.totalElementsDiscovered}${domInventory.truncated ? ' (bounded)' : ''}`}
                          </span>
                        </div>
                      ) : null}
                    {execution?.coverage ? (
                      <CoverageSummary coverage={execution.coverage} />
                    ) : null}

                      {interactiveTesting ? (
                        <div className="kv-row">
                          <span className="kv-key">Interactive Testing</span>
                          <span className="kv-value mono">
                            {interactiveTesting.status === 'skipped'
                              ? 'Skipped'
                              : `${interactiveTesting.summary.formTestsExecuted} form · ${interactiveTesting.summary.navigationTestsExecuted} nav · ${interactiveTesting.summary.passedActions} passed · ${interactiveTesting.summary.failedActions} failed · ${interactiveTesting.summary.skippedActions} skipped`}
                          </span>
                        </div>
                      ) : null}
                      {findingSummary ? (
                        <div className="kv-row">
                          <span className="kv-key">Findings Detected</span>
                          <span className="kv-value mono">
                            {findingSummary.total} total (
                            {findingSummary.bySeverity.critical} critical ·{' '}
                            {findingSummary.bySeverity.high} high ·{' '}
                            {findingSummary.bySeverity.medium} medium ·{' '}
                            {findingSummary.bySeverity.low} low ·{' '}
                            {findingSummary.bySeverity.info} info)
                          </span>
                        </div>
                      ) : null}
                    </div>

                    {domInventory ? (
                      <div className="field">
                        <div className="notice-header">
                          <span className="field-label">
                            DOM Element Discovery (
                            {domInventory.totalElementsDiscovered})
                          </span>
                          <span
                            className={`badge ${
                              domInventory.status === 'completed'
                                ? 'badge--passed'
                                : domInventory.status === 'partial'
                                  ? 'badge--queued'
                                  : 'badge--neutral'
                            }`}
                          >
                            {domInventory.status === 'completed'
                              ? 'Completed'
                              : domInventory.status === 'partial'
                                ? 'Bounded'
                                : 'Skipped'}
                          </span>
                        </div>

                        {domInventory.status === 'skipped' ? (
                          <p className="field-hint">
                            {sanitizeReasonText(domInventory.skipReason ??
                              'DOM discovery was skipped for this run.')}
                          </p>
                        ) : (
                          <>
                            <div className="discovery-grid">
                              {ELEMENT_TYPE_LABELS.map((item) => (
                                <div
                                  key={item.key}
                                  className="discovery-stat"
                                >
                                  <span className="discovery-stat-label">
                                    {item.label}
                                  </span>
                                  <span className="discovery-stat-value">
                                    {domInventory.countsByType[item.key] ?? 0}
                                  </span>
                                </div>
                              ))}
                            </div>

                            <div className="kv-list">
                              <div className="kv-row">
                                <span className="kv-key">
                                  Internal Link Verification
                                </span>
                                <span className="kv-value mono">
                                  {domInventory.linkCheckSummary.checkedCount}{' '}
                                  checked ·{' '}
                                  {domInventory.linkCheckSummary.workingCount}{' '}
                                  working ·{' '}
                                  {domInventory.linkCheckSummary.brokenCount}{' '}
                                  broken ·{' '}
                                  {domInventory.linkCheckSummary.skippedCount}{' '}
                                  skipped
                                </span>
                              </div>
                            </div>

                            {domInventory.elements.length > 0 ? (
                              <div>
                                <button
                                  type="button"
                                  className="btn btn--ghost btn--sm"
                                  onClick={() =>
                                    setShowDiscoveredElements((prev) => !prev)
                                  }
                                >
                                  {showDiscoveredElements
                                    ? 'Hide Discovered Elements'
                                    : `Inspect Discovered Elements (${domInventory.elements.length}${domInventory.truncated ? '+' : ''})`}
                                </button>
                                {showDiscoveredElements ? (
                                  <div
                                    className="step-list"
                                    style={{
                                      marginTop: 8,
                                      maxHeight: 260,
                                      overflowY: 'auto',
                                    }}
                                  >
                                    {domInventory.elements.map((el, idx) => (
                                      <div
                                        key={`${el.elementType}-${idx}`}
                                        className="step-row"
                                        style={{
                                          flexDirection: 'column',
                                          alignItems: 'stretch',
                                          gap: 4,
                                        }}
                                      >
                                        <div
                                          style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 8,
                                            flexWrap: 'wrap',
                                          }}
                                        >
                                          <span
                                            className="mono"
                                            style={{
                                              fontSize: 12,
                                              fontWeight: 600,
                                            }}
                                          >
                                            {el.elementType} (&lt;{el.tagName}
                                            &gt;)
                                          </span>
                                          <span className="field-hint mono">
                                            {el.visible ? 'visible' : 'hidden'}{' '}
                                            ·{' '}
                                            {el.enabled
                                              ? 'enabled'
                                              : 'disabled'}
                                          </span>
                                        </div>
                                        {el.accessibleName ? (
                                          <span
                                            className="field-hint"
                                            style={{
                                              color: 'var(--text-primary)',
                                            }}
                                          >
                                            Name: {el.accessibleName}
                                          </span>
                                        ) : null}
                                        {el.selector ? (
                                          <span
                                            className="field-hint mono"
                                            style={{ wordBreak: 'break-all' }}
                                          >
                                            Selector: {el.selector}
                                          </span>
                                        ) : null}
                                        {el.href ? (
                                          <span
                                            className="field-hint mono"
                                            style={{ wordBreak: 'break-all' }}
                                          >
                                            href: {el.href}
                                          </span>
                                        ) : null}
                                        {el.src ? (
                                          <span
                                            className="field-hint mono"
                                            style={{ wordBreak: 'break-all' }}
                                          >
                                            src: {el.src}
                                            {el.alt !== null
                                              ? ` · alt="${el.alt}"`
                                              : ' · alt missing'}
                                          </span>
                                        ) : null}
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}

                    {interactiveTesting ? (
                      <InteractiveTestingSection
                        runId={run.id}
                        interactiveTesting={interactiveTesting}
                      />
                    ) : null}

                    {findings !== undefined && findingSummary ? (
                      <div className="field">
                        <div className="notice-header">
                          <span className="field-label">
                            Detected Findings ({findingSummary.total})
                          </span>
                        </div>

                        <div
                          className="filter-pills"
                          role="group"
                          aria-label="Filter findings by severity"
                        >
                          {SEVERITY_FILTERS.map((filter) => {
                            const count =
                              filter.value === 'all'
                                ? findingSummary.total
                                : findingSummary.bySeverity[filter.value];
                            return (
                              <button
                                key={filter.value}
                                type="button"
                                className={`filter-pill${
                                  severityFilter === filter.value
                                    ? ' filter-pill--active'
                                    : ''
                                }`}
                                onClick={() => setSeverityFilter(filter.value)}
                              >
                                {filter.label} ({count})
                              </button>
                            );
                          })}
                        </div>

                        <div
                          className="filter-pills"
                          role="group"
                          aria-label="Filter findings by category"
                        >
                          {CATEGORY_FILTERS.map((filter) => {
                            const count =
                              filter.value === 'all'
                                ? findingSummary.total
                                : (findingSummary.byCategory[filter.value] ??
                                  0);
                            return (
                              <button
                                key={filter.value}
                                type="button"
                                className={`filter-pill${
                                  categoryFilter === filter.value
                                    ? ' filter-pill--active'
                                    : ''
                                }`}
                                onClick={() => setCategoryFilter(filter.value)}
                              >
                                {filter.label} ({count})
                              </button>
                            );
                          })}
                        </div>

                        <div
                          className="filter-pills"
                          role="group"
                          aria-label="Filter findings by classification"
                        >
                          {CLASSIFICATION_FILTERS.map((filter) => {
                            const count =
                              filter.value === 'all'
                                ? findingSummary.total
                                : (findingSummary.byClassification?.[
                                    filter.value
                                  ] ??
                                  findings.filter(
                                    (f) => f.classification === filter.value,
                                  ).length);
                            return (
                              <button
                                key={filter.value}
                                type="button"
                                className={`filter-pill${
                                  classificationFilter === filter.value
                                    ? ' filter-pill--active'
                                    : ''
                                }`}
                                onClick={() =>
                                  setClassificationFilter(filter.value)
                                }
                              >
                                {filter.label} ({count})
                              </button>
                            );
                          })}
                        </div>

                        {findings.length === 0 ? (
                          <p className="field-hint">
                            No defects or accessibility warnings detected during
                            deterministic inspection.
                          </p>
                        ) : filteredFindings.length === 0 ? (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <p className="field-hint">
                              No findings match the active severity, category,
                              or classification filter.
                            </p>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              onClick={() => {
                                setSeverityFilter('all');
                                setCategoryFilter('all');
                                setClassificationFilter('all');
                              }}
                            >
                              Reset Filters
                            </button>
                          </div>
                        ) : (
                          <div className="bug-list">
                            {filteredFindings.map((finding) => {
                              const evidenceEntries = Object.entries(
                                finding.evidence ?? {},
                              );
                              return (
                                <article key={finding.id} className="bug-card">
                                  <div className="bug-card-top">
                                    <span className="mono field-hint">
                                      {finding.ruleId}
                                    </span>
                                    <div
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        flexWrap: 'wrap',
                                      }}
                                    >
                                      <FindingClassificationBadge
                                        classification={finding.classification}
                                      />
                                      <SeverityBadge
                                        severity={finding.severity}
                                      />
                                      <span className="badge badge--neutral">
                                        {finding.category}
                                      </span>
                                    </div>
                                  </div>

                                  <h4 className="bug-card-title">
                                    {finding.title}
                                  </h4>

                                  <p
                                    style={{
                                      fontSize: 12.5,
                                      color: 'var(--text-secondary)',
                                      lineHeight: 1.5,
                                    }}
                                  >
                                    {finding.description}
                                  </p>

                                  <div
                                    className="field-hint mono"
                                    style={{ wordBreak: 'break-all' }}
                                  >
                                    URL: {finding.affectedUrl}
                                  </div>

                                  {finding.selector ||
                                  finding.elementDescription ? (
                                    <div
                                      className="field-hint mono"
                                      style={{ wordBreak: 'break-all' }}
                                    >
                                      Element:{' '}
                                      {finding.selector ??
                                        finding.elementDescription}
                                      {finding.selector &&
                                      finding.elementDescription
                                        ? ` (${finding.elementDescription})`
                                        : ''}
                                    </div>
                                  ) : null}

                                  {finding.remediationSuggestion ? (
                                    <div
                                      className="field-hint"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      <strong>Remediation:</strong>{' '}
                                      {finding.remediationSuggestion}
                                    </div>
                                  ) : null}

                                  {evidenceEntries.length > 0 ? (
                                    <div className="evidence-row">
                                      {evidenceEntries.map(([key, value]) => (
                                        <span
                                          key={key}
                                          className="evidence-chip"
                                        >
                                          {key}:{' '}
                                          {value === null
                                            ? 'null'
                                            : String(value)}
                                        </span>
                                      ))}
                                    </div>
                                  ) : null}

                                  <div className="bug-card-meta mono">
                                    <span>ID: {finding.id}</span>
                                    <span>
                                      Detected:{' '}
                                      {formatTimestamp(finding.detectedAt)}
                                    </span>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : null}

                    {skippedChecks !== undefined ? (
                      <div className="field">
                        <span className="field-label">
                          Skipped Discovery &amp; Link Checks (
                          {skippedChecks.length})
                        </span>
                        {skippedChecks.length === 0 ? (
                          <p className="field-hint">
                            No discovery or internal link checks were skipped.
                          </p>
                        ) : (
                          <div className="step-list">
                            {skippedChecks.map((item, idx) => (
                              <div
                                key={`${item.reasonCode}-${idx}`}
                                className="step-row"
                                style={{
                                  flexDirection: 'column',
                                  alignItems: 'stretch',
                                  gap: 4,
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span
                                    className="mono"
                                    style={{
                                      fontSize: 12,
                                      fontWeight: 600,
                                      color: '#fcd34d',
                                    }}
                                  >
                                    [{item.reasonCode}] ({item.checkType})
                                  </span>
                                  {item.target ? (
                                    <span
                                      className="field-hint mono"
                                      style={{ wordBreak: 'break-all' }}
                                    >
                                      {item.target}
                                    </span>
                                  ) : null}
                                </div>
                                <span
                                  style={{
                                    fontSize: 12.5,
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  {sanitizeReasonText(item.reason)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}

                    <div className="field">
                      <span className="field-label">
                        Executed Steps ({execution.steps.length})
                      </span>
                      <div className="step-list">
                        {execution.steps.map((step) => (
                          <div
                            key={`${step.stepNumber}-${step.action}`}
                            className="step-row"
                            style={{
                              flexDirection: 'column',
                              alignItems: 'stretch',
                              gap: 6,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                              }}
                            >
                              <div className="step-main">
                                <span className="step-index">
                                  {step.stepNumber}
                                </span>
                                <span
                                  className="mono"
                                  style={{ fontSize: 12.5, fontWeight: 600 }}
                                >
                                  {step.action}
                                </span>
                              </div>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                }}
                              >
                                <span className="field-hint mono">
                                  {formatDuration(step.durationMs)}
                                </span>
                                <StepStatusBadge status={step.status} />
                              </div>
                            </div>

                            <div
                              style={{
                                fontSize: 13,
                                color: 'var(--text-primary)',
                              }}
                            >
                              {step.message}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {execution.pageErrors.length > 0 ? (
                      <div className="field">
                        <span className="field-label">
                          Uncaught JavaScript Page Errors (
                          {execution.pageErrors.length})
                        </span>
                        <div className="step-list">
                          {execution.pageErrors.map((err, idx) => (
                            <div
                              key={`${err.timestamp}-${idx}`}
                              className="step-row"
                            >
                              <span
                                className="mono"
                                style={{
                                  color: '#fda4af',
                                  fontSize: 12,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {err.name ? `${err.name}: ` : ''}
                                {err.message}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {execution.http5xxResponses.length > 0 ? (
                      <div className="field">
                        <span className="field-label">
                          HTTP 5xx Responses (
                          {execution.http5xxResponses.length})
                        </span>
                        <div className="step-list">
                          {execution.http5xxResponses.map((item, idx) => (
                            <div
                              key={`${item.timestamp}-${idx}`}
                              className="step-row"
                            >
                              <span
                                className="mono"
                                style={{
                                  color: '#fda4af',
                                  fontSize: 12,
                                  wordBreak: 'break-all',
                                }}
                              >
                                HTTP {item.status} ({item.resourceType}) —{' '}
                                {item.url}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {execution.blockedRequests.length > 0 ? (
                      <>
                        {(() => {
                          const categorized = categorizeBlockedRequests(execution.blockedRequests);
                          const hasAnyBlocked = 
                            categorized.security_policy.length > 0 ||
                            categorized.safety_guard.length > 0 ||
                            categorized.execution_budget.length > 0 ||
                            categorized.unclassified.length > 0;

                          if (!hasAnyBlocked) {
                            return null;
                          }

                          return (
                            <div className="field">
                              <span className="field-label">
                                Blocked Requests ({execution.blockedRequests.length})
                              </span>

                              {categorized.security_policy.length > 0 ? (
                                <div style={{ marginBottom: 16 }}>
                                  <div className="notice-header" style={{ marginBottom: 8 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                                      Security Policy Blocks ({categorized.security_policy.length})
                                    </span>
                                  </div>
                                  <p className="field-hint" style={{ marginBottom: 8 }}>
                                    Requests stopped by website testing security protections.
                                  </p>
                                  <div className="step-list">
                                    {categorized.security_policy.map((item, idx) => (
                                      <div
                                        key={`security-${item.timestamp}-${idx}`}
                                        className="step-row"
                                        style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                          <span className="badge badge--neutral mono" style={{ fontSize: 11 }}>
                                            {item.resourceType}
                                          </span>
                                          <span className="field-hint mono" style={{ fontSize: 11, color: '#a0a0a0' }}>
                                            {formatTimestamp(item.timestamp)}
                                          </span>
                                        </div>
                                        <span
                                          className="mono"
                                          style={{
                                            color: '#fcd34d',
                                            fontSize: 12,
                                            wordBreak: 'break-all',
                                          }}
                                        >
                                          {sanitizeUrlForDisplay(item.url)}
                                        </span>
                                        <span className="field-hint" style={{ fontSize: 12 }}>
                                          {sanitizeReasonText(item.reason)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {categorized.safety_guard.length > 0 ? (
                                <div style={{ marginBottom: 16 }}>
                                  <div className="notice-header" style={{ marginBottom: 8 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                                      Safety Restrictions ({categorized.safety_guard.length})
                                    </span>
                                  </div>
                                  <p className="field-hint" style={{ marginBottom: 8 }}>
                                    Actions AutoQA avoided because they could change data or perform sensitive operations.
                                  </p>
                                  <div className="step-list">
                                    {categorized.safety_guard.map((item, idx) => (
                                      <div
                                        key={`safety-${item.timestamp}-${idx}`}
                                        className="step-row"
                                        style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                          <span className="badge badge--neutral mono" style={{ fontSize: 11 }}>
                                            {item.resourceType}
                                          </span>
                                          <span className="field-hint mono" style={{ fontSize: 11, color: '#a0a0a0' }}>
                                            {formatTimestamp(item.timestamp)}
                                          </span>
                                        </div>
                                        <span
                                          className="mono"
                                          style={{
                                            color: '#93c5fd',
                                            fontSize: 12,
                                            wordBreak: 'break-all',
                                          }}
                                        >
                                          {sanitizeUrlForDisplay(item.url)}
                                        </span>
                                        <span className="field-hint" style={{ fontSize: 12 }}>
                                          {sanitizeReasonText(item.reason)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {categorized.execution_budget.length > 0 ? (
                                <div style={{ marginBottom: 16 }}>
                                  <div className="notice-header" style={{ marginBottom: 8 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                                      Execution Budget Limits ({categorized.execution_budget.length})
                                    </span>
                                  </div>
                                  <p className="field-hint" style={{ marginBottom: 8 }}>
                                    Requests skipped because the audit reached its resource limit.
                                  </p>
                                  <div className="step-list">
                                    {categorized.execution_budget.map((item, idx) => (
                                      <div
                                        key={`budget-${item.timestamp}-${idx}`}
                                        className="step-row"
                                        style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                          <span className="badge badge--neutral mono" style={{ fontSize: 11 }}>
                                            {item.resourceType}
                                          </span>
                                          <span className="field-hint mono" style={{ fontSize: 11, color: '#a0a0a0' }}>
                                            {formatTimestamp(item.timestamp)}
                                          </span>
                                        </div>
                                        <span
                                          className="mono"
                                          style={{
                                            color: '#d4d4d8',
                                            fontSize: 12,
                                            wordBreak: 'break-all',
                                          }}
                                        >
                                          {sanitizeUrlForDisplay(item.url)}
                                        </span>
                                        <span className="field-hint" style={{ fontSize: 12 }}>
                                          {sanitizeReasonText(item.reason)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {categorized.unclassified.length > 0 ? (
                                <div style={{ marginBottom: 16 }}>
                                  <div className="notice-header" style={{ marginBottom: 8 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                                      Unclassified Blocked Requests ({categorized.unclassified.length})
                                    </span>
                                  </div>
                                  <p className="field-hint" style={{ marginBottom: 8 }}>
                                    Blocked requests from older audit records without category information.
                                  </p>
                                  <div className="step-list">
                                    {categorized.unclassified.map((item, idx) => (
                                      <div
                                        key={`unclassified-${item.timestamp}-${idx}`}
                                        className="step-row"
                                        style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                          <span className="badge badge--neutral mono" style={{ fontSize: 11 }}>
                                            {item.resourceType}
                                          </span>
                                          <span className="field-hint mono" style={{ fontSize: 11, color: '#a0a0a0' }}>
                                            {formatTimestamp(item.timestamp)}
                                          </span>
                                        </div>
                                        <span
                                          className="mono"
                                          style={{
                                            color: '#a1a1aa',
                                            fontSize: 12,
                                            wordBreak: 'break-all',
                                          }}
                                        >
                                          {sanitizeUrlForDisplay(item.url)}
                                        </span>
                                        <span className="field-hint" style={{ fontSize: 12 }}>
                                          {sanitizeReasonText(item.reason)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          );
                        })()}
                      </>
                    ) : null}

                    {execution.screenshot ? (
                      <div className="field">
                        <span className="field-label">
                          Captured Screenshot ({execution.screenshot.width}×
                          {execution.screenshot.height} ·{' '}
                          {Math.round(execution.screenshot.sizeBytes / 1024)} KB)
                        </span>
                        {screenshotLoadFailed ? (
                          <p className="field-hint">
                            Screenshot metadata recorded (
                            {execution.screenshot.fileName}), but image preview
                            could not be loaded from worker.
                          </p>
                        ) : (
                          <img
                            src={getTestRunScreenshotUrl(run.id)}
                            alt={`Playwright screenshot for ${run.websiteUrl}`}
                            onError={() => setScreenshotLoadFailed(true)}
                            style={{
                              width: '100%',
                              borderRadius: 8,
                              border: '1px solid var(--border-default)',
                              background: '#05080f',
                            }}
                          />
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="field">
                <span className="field-label">
                  Status History ({run.statusHistory.length})
                </span>
                <div className="step-list">
                  {run.statusHistory.map((entry, index) => (
                    <div
                      key={`${entry.status}-${entry.timestamp}-${index}`}
                      className="step-row"
                      style={{ alignItems: 'flex-start' }}
                    >
                      <div
                        className="step-main"
                        style={{ alignItems: 'flex-start' }}
                      >
                        <span className="step-index">{index + 1}</span>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              flexWrap: 'wrap',
                            }}
                          >
                            <TestStatusBadge status={entry.status} />
                          </div>
                          {entry.note ? (
                            <span
                              className="field-hint"
                              style={{ wordBreak: 'break-word' }}
                            >
                              {entry.note}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <span
                        className="field-hint mono"
                        style={{ flexShrink: 0 }}
                      >
                        {formatTimestamp(entry.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="field">
                <span className="field-label">Planner Output</span>
                {!run.plannerOutput ? (
                  <p className="field-hint">
                    No test plan was generated for this run.
                  </p>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                    }}
                  >
                    <div className="kv-list">
                      <div className="kv-row">
                        <span className="kv-key">Planner Mode</span>
                        <span className="kv-value mono">
                          {run.plannerOutput.plannerMode}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Plan ID</span>
                        <span className="kv-value mono">
                          {run.plannerOutput.plan.plan_id}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Strategy</span>
                        <span className="kv-value mono">
                          {run.plannerOutput.plan.strategy}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key">Estimated Steps</span>
                        <span className="kv-value mono">
                          {run.plannerOutput.plan.estimated_steps}
                        </span>
                      </div>
                    </div>

                    <div className="field">
                      <span className="field-label">
                        Planned Steps ({run.plannerOutput.plan.steps.length})
                      </span>
                      <div className="step-list">
                        {run.plannerOutput.plan.steps.map((step) => (
                          <div
                            key={step.step_number}
                            className="step-row"
                            style={{
                              flexDirection: 'column',
                              alignItems: 'stretch',
                              gap: 6,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                              }}
                            >
                              <div className="step-main">
                                <span className="step-index">
                                  {step.step_number}
                                </span>
                                <span
                                  className="mono"
                                  style={{ fontSize: 12.5, fontWeight: 600 }}
                                >
                                  {step.action}
                                </span>
                              </div>
                              <span className="badge badge--planned">
                                Planned
                              </span>
                            </div>

                            <div
                              style={{
                                fontSize: 13,
                                color: 'var(--text-primary)',
                              }}
                            >
                              {step.description}
                            </div>

                            <div
                              className="field-hint mono"
                              style={{ wordBreak: 'break-all' }}
                            >
                              Target: {step.target}
                            </div>
                            <div
                              className="field-hint"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              Expected: {step.expected_result}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="field">
                      <span className="field-label">
                        Planned Assertions (
                        {run.plannerOutput.plan.assertions.length})
                      </span>
                      {run.plannerOutput.plan.assertions.length === 0 ? (
                        <p className="field-hint">No assertions listed.</p>
                      ) : (
                        <ul
                          style={{
                            margin: 0,
                            paddingLeft: 18,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            color: 'var(--text-secondary)',
                            fontSize: 13,
                          }}
                        >
                          {run.plannerOutput.plan.assertions.map(
                            (assertion, idx) => (
                              <li key={`${assertion}-${idx}`}>{assertion}</li>
                            ),
                          )}
                        </ul>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="field">
                <div className="notice-header">
                  <span className="field-label">Raw API Response</span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setShowRawJson((prev) => !prev)}
                  >
                    {showRawJson ? 'Hide JSON' : 'Show JSON'}
                  </button>
                </div>
                {showRawJson ? (
                  <pre className="code-snippet">
                    {JSON.stringify(run, null, 2)}
                  </pre>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

