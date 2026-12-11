import { useMemo, useState } from 'react';
import { getTestRunActionScreenshotUrl } from '../services/api.ts';
import type { InteractiveTestingSummary } from '../types/qa.ts';
import { formatDuration } from '../utils/format.ts';
import {
  sanitizeReasonText,
  sanitizeUrlForDisplay,
} from '../utils/security-sanitizers.ts';
import { RiskLevelBadge } from './StatusBadge.tsx';

type ActionFilter =
  | 'all'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'form'
  | 'navigation'
  | 'control';

interface InteractiveTestingSectionProps {
  runId: string;
  interactiveTesting: InteractiveTestingSummary;
}

export function InteractiveTestingSection({
  runId,
  interactiveTesting,
}: InteractiveTestingSectionProps) {
  const [actionFilter, setActionFilter] = useState<ActionFilter>('all');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const { summary, actions } = interactiveTesting;

  const filteredActions = useMemo(() => {
    return actions.filter((action) => {
      if (actionFilter === 'all') {
        return true;
      }
      if (
        actionFilter === 'passed' ||
        actionFilter === 'failed' ||
        actionFilter === 'skipped'
      ) {
        return action.status === actionFilter;
      }
      return action.category === actionFilter;
    });
  }, [actions, actionFilter]);

  const filterButtons: ReadonlyArray<{
    value: ActionFilter;
    label: string;
    count: number;
  }> = [
    { value: 'all', label: 'All Actions', count: actions.length },
    { value: 'passed', label: 'Passed', count: summary.passedActions },
    { value: 'failed', label: 'Failed', count: summary.failedActions },
    { value: 'skipped', label: 'Skipped', count: summary.skippedActions },
    {
      value: 'form',
      label: 'Forms',
      count: actions.filter((a) => a.category === 'form').length,
    },
    {
      value: 'navigation',
      label: 'Navigation',
      count: actions.filter((a) => a.category === 'navigation').length,
    },
    {
      value: 'control',
      label: 'Controls',
      count: actions.filter((a) => a.category === 'control').length,
    },
  ];

  return (
    <div className="field" data-testid="interactive-testing-section">
      <div className="notice-header">
        <span className="field-label">
          Interactive Testing Summary ({summary.totalPlannedActions} planned)
        </span>
        <span
          className={`badge ${
            interactiveTesting.status === 'completed'
              ? 'badge--passed'
              : interactiveTesting.status === 'partial'
                ? 'badge--queued'
                : 'badge--neutral'
          }`}
        >
          {interactiveTesting.status === 'completed'
            ? 'Completed'
            : interactiveTesting.status === 'partial'
              ? 'Partial'
              : 'Skipped'}
        </span>
      </div>

      {interactiveTesting.status === 'skipped' ? (
        <p className="field-hint">
          {sanitizeReasonText(interactiveTesting.skipReason ?? 'Interactive testing was skipped for this run.')}
        </p>
      ) : (
        <>
          <div className="discovery-grid">
            <div className="discovery-stat">
              <span className="discovery-stat-label">Form Tests Executed</span>
              <span className="discovery-stat-value">
                {summary.formTestsExecuted}
              </span>
            </div>
            <div className="discovery-stat">
              <span className="discovery-stat-label">Nav Tests Executed</span>
              <span className="discovery-stat-value">
                {summary.navigationTestsExecuted}
              </span>
            </div>
            <div className="discovery-stat">
              <span className="discovery-stat-label">Actions Passed</span>
              <span
                className="discovery-stat-value"
                style={{ color: 'var(--success)' }}
              >
                {summary.passedActions}
              </span>
            </div>
            <div className="discovery-stat">
              <span className="discovery-stat-label">Actions Failed</span>
              <span
                className="discovery-stat-value"
                style={{ color: '#fda4af' }}
              >
                {summary.failedActions}
              </span>
            </div>
            <div className="discovery-stat">
              <span className="discovery-stat-label">Actions Skipped</span>
              <span
                className="discovery-stat-value"
                style={{ color: '#fcd34d' }}
              >
                {summary.skippedActions}
              </span>
            </div>
            <div className="discovery-stat">
              <span className="discovery-stat-label">Interactive Time</span>
              <span className="discovery-stat-value">
                {formatDuration(interactiveTesting.durationMs)}
              </span>
            </div>
          </div>

          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">Form Validation Breakdown</span>
              <span className="kv-value mono">
                {summary.formsDiscovered} form(s) · {summary.formTestsPassed}{' '}
                passed · {summary.formTestsFailed} failed ·{' '}
                {summary.formTestsSkipped} skipped
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Safe Navigation Breakdown</span>
              <span className="kv-value mono">
                {summary.navigationCandidates} link(s) ·{' '}
                {summary.navigationTestsPassed} passed ·{' '}
                {summary.navigationTestsFailed} failed ·{' '}
                {summary.navigationTestsSkipped} skipped
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Unknown Controls Skipped</span>
              <span className="kv-value mono">
                {summary.unknownControlsSkipped}
              </span>
            </div>
          </div>

          {actions.length > 0 ? (
            <>
              <div
                className="filter-pills"
                role="group"
                aria-label="Filter interactive actions"
              >
                {filterButtons.map((btn) => (
                  <button
                    key={btn.value}
                    type="button"
                    className={`filter-pill${
                      actionFilter === btn.value ? ' filter-pill--active' : ''
                    }`}
                    onClick={() => setActionFilter(btn.value)}
                  >
                    {btn.label} ({btn.count})
                  </button>
                ))}
              </div>

              {filteredActions.length === 0 ? (
                <p className="field-hint">
                  No interactive actions match the selected filter.
                </p>
              ) : (
                <div className="bug-list">
                  {filteredActions.map((action) => {
                    const evidenceEntries = Object.entries(
                      action.evidence ?? {},
                    );
                    const statusBadgeClass =
                      action.status === 'passed'
                        ? 'badge--passed'
                        : action.status === 'failed'
                          ? 'badge--failed'
                          : 'badge--neutral';
                    const statusLabel =
                      action.status === 'passed'
                        ? 'Passed'
                        : action.status === 'failed'
                          ? 'Failed'
                          : 'Skipped';
                    const shotName = action.screenshotFileName ?? null;
                    const shotFailed = shotName
                      ? Boolean(failedImages[shotName])
                      : false;

                    return (
                      <article key={action.actionId} className="bug-card">
                        <div className="bug-card-top">
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              flexWrap: 'wrap',
                            }}
                          >
                            <span className="mono field-hint">
                              {action.actionId}
                            </span>
                            <span
                              className="mono"
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                              }}
                            >
                              {action.actionType}
                            </span>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              flexWrap: 'wrap',
                            }}
                          >
                            <RiskLevelBadge riskLevel={action.riskLevel} />
                            <span className={`badge ${statusBadgeClass}`}>
                              {statusLabel}
                            </span>
                          </div>
                        </div>

                        <div
                          className="field-hint mono"
                          style={{ wordBreak: 'break-all' }}
                        >
                          Target: {sanitizeUrlForDisplay(action.target)}
                          {action.targetDescription
                            ? ` (${action.targetDescription})`
                            : ''}
                        </div>

                        <p
                          style={{
                            fontSize: 12.5,
                            color: 'var(--text-primary)',
                            lineHeight: 1.45,
                          }}
                        >
                          {sanitizeReasonText(action.message)}
                        </p>

                        {action.failureReason ? (
                          <div className="notice-box notice-box--error">
                            <span
                              className="field-hint"
                              style={{ color: '#fda4af', fontWeight: 600 }}
                            >
                              Failure Explanation: {sanitizeReasonText(action.failureReason)}
                            </span>
                          </div>
                        ) : null}

                        <div
                          className="field-hint"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <strong>Plan Reason:</strong> {sanitizeReasonText(action.reason)}
                        </div>

                        <div
                          className="field-hint"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <strong>Expected Outcome:</strong>{' '}
                          {sanitizeReasonText(action.expectedOutcome)}
                        </div>

                        {evidenceEntries.length > 0 ? (
                          <div className="evidence-row">
                            {evidenceEntries.map(([key, value]) => (
                              <span key={key} className="evidence-chip">
                                {key}:{' '}
                                {value === null ? 'null' : String(value)}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {shotName ? (
                          shotFailed ? (
                            <span className="field-hint mono">
                              Action screenshot ({shotName}) unavailable from
                              worker.
                            </span>
                          ) : (
                            <img
                              src={getTestRunActionScreenshotUrl(
                                runId,
                                shotName,
                              )}
                              alt={`Interactive action screenshot for ${action.actionId}`}
                              onError={() =>
                                setFailedImages((prev) => ({
                                  ...prev,
                                  [shotName]: true,
                                }))
                              }
                              style={{
                                width: '100%',
                                maxHeight: 220,
                                objectFit: 'cover',
                                borderRadius: 6,
                                border: '1px solid var(--border-subtle)',
                                background: '#05080f',
                              }}
                            />
                          )
                        ) : null}

                        <div className="bug-card-meta mono">
                          <span>Category: {action.category}</span>
                          <span>Timeout: {action.timeoutMs}ms</span>
                          <span>
                            Duration: {formatDuration(action.durationMs)}
                          </span>
                          {action.skipReasonCode ? (
                            <span>Skip Code: {action.skipReasonCode}</span>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <p className="field-hint">
              No eligible interactive forms, navigation links, or controls were
              discovered on this page.
            </p>
          )}
        </>
      )}
    </div>
  );
}
