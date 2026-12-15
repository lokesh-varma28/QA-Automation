import { useState, type FormEvent } from 'react';
import { GOAL_PRESETS } from '../data/goalPresets.ts';
import { ApiRequestError, createTestRun } from '../services/api.ts';
import type { ApiConnectionState, TestRun } from '../types/qa.ts';
import {
  formatTimestamp,
  MAX_TEST_GOAL_LENGTH,
  normalizeAndValidateUrl,
  validateTestGoal,
} from '../utils/format.ts';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CloseIcon,
  GlobeIcon,
  PlusPlayIcon,
  RefreshIcon,
} from './Icons.tsx';
import { DataProvenanceBadge, TestStatusBadge } from './StatusBadge.tsx';

interface TestLaunchFormProps {
  apiConnection: ApiConnectionState;
  onRefreshApiHealth: () => Promise<unknown>;
  onRunCreated?: (run: TestRun) => void;
  isAuditActive: boolean;
  onInspectRun?: (runId: string) => void;
  onNavigateHistory?: () => void;
  onNavigateSettings?: () => void;
}

interface TouchedFields {
  websiteUrl: boolean;
  testGoal: boolean;
}

interface SubmissionErrorState {
  message: string;
  httpStatus: number | null;
  code: string | null;
  details: readonly string[];
  isTimeout: boolean;
  isNetworkError: boolean;
  testRunId: string | null;
}

const INITIAL_TOUCHED: TouchedFields = {
  websiteUrl: false,
  testGoal: false,
};

export function TestLaunchForm({
  apiConnection,
  onRefreshApiHealth,
  onRunCreated,
  isAuditActive,
  onInspectRun,
  onNavigateHistory,
  onNavigateSettings,
}: TestLaunchFormProps) {
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [testGoal, setTestGoal] = useState('');
  const [touched, setTouched] = useState<TouchedFields>(INITIAL_TOUCHED);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isFormLocked = isSubmitting || isAuditActive;
  const [createdRun, setCreatedRun] = useState<TestRun | null>(null);
  const [submitError, setSubmitError] = useState<SubmissionErrorState | null>(
    null,
  );
  const [showRawJson, setShowRawJson] = useState(false);

  const urlValidation = normalizeAndValidateUrl(websiteUrl);
  const goalValidation = validateTestGoal(testGoal);

  const urlError =
    (touched.websiteUrl || hasSubmitted) && !urlValidation.valid
      ? urlValidation.error
      : null;
  const goalError =
    (touched.testGoal || hasSubmitted) && !goalValidation.valid
      ? goalValidation.error
      : null;

  function markFieldTouched(field: keyof TouchedFields) {
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isFormLocked) {
      return;
    }

    setHasSubmitted(true);
    setCreatedRun(null);
    setSubmitError(null);
    setShowRawJson(false);

    if (!urlValidation.valid || !goalValidation.valid) {
      return;
    }

    const requestPayload = {
      websiteUrl: urlValidation.normalizedUrl,
      testGoal: goalValidation.trimmedGoal,
    };

    setWebsiteUrl(requestPayload.websiteUrl);
    setIsSubmitting(true);

    try {
      const result = await createTestRun(requestPayload);
      setCreatedRun(result);
      onRunCreated?.(result);
      void onRefreshApiHealth();
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.testRun) {
          onRunCreated?.(error.testRun);
        }
        if (error.isNetworkError || error.isTimeout) {
          void onRefreshApiHealth();
        }
        setSubmitError({
          message: error.message,
          httpStatus: error.httpStatus,
          code: error.code,
          details: error.details,
          isTimeout: error.isTimeout,
          isNetworkError: error.isNetworkError,
          testRunId: error.testRunId,
        });
      } else {
        setSubmitError({
          message:
            error instanceof Error
              ? error.message
              : 'Unexpected error while creating the test run.',
          httpStatus: null,
          code: null,
          details: [],
          isTimeout: false,
          isNetworkError: false,
          testRunId: null,
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  function applyPreset(goal: string) {
    setTestGoal(goal);
    setTouched(INITIAL_TOUCHED);
    setHasSubmitted(false);
    setCreatedRun(null);
    setSubmitError(null);
  }

  function handleReset() {
    setWebsiteUrl('');
    setTestGoal('');
    setTouched(INITIAL_TOUCHED);
    setHasSubmitted(false);
    setCreatedRun(null);
    setSubmitError(null);
    setShowRawJson(false);
  }

  const trimmedGoalLength = testGoal.trim().length;

  return (
    <section className="panel" aria-labelledby="new-test-heading">
      <div className="panel-header">
        <div className="panel-title-group">
          <div className="panel-title-row">
            <h2 id="new-test-heading" className="panel-title">
              Analyze Your Website
            </h2>
            <DataProvenanceBadge />
          </div>
          <p className="panel-subtitle">
            AutoQA checks for accessibility issues, broken links, navigation
            problems, and usability concerns. Enter your website URL to get
            started.
          </p>
        </div>
      </div>

      <div className="panel-body">
        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="website-url" className="field-label">
              <span>Website URL</span>
              <span className="field-hint">Your website address</span>
            </label>
            <div className="input-with-icon">
              <span className="input-leading-icon">
                <GlobeIcon />
              </span>
              <input
                id="website-url"
                name="websiteUrl"
                type="url"
                inputMode="url"
                autoComplete="url"
                placeholder="https://yourwebsite.com"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                onBlur={() => markFieldTouched('websiteUrl')}
                disabled={isFormLocked}
                className={`input-control input-control--with-icon${urlError ? ' input-control--error' : ''}`}
                aria-invalid={Boolean(urlError)}
                aria-describedby={urlError ? 'website-url-error' : undefined}
              />
            </div>
            {urlError ? (
              <span id="website-url-error" className="field-error" role="alert">
                {urlError}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="test-goal" className="field-label">
              <span>What would you like to check?</span>
              <span className="field-hint mono">
                {trimmedGoalLength}/{MAX_TEST_GOAL_LENGTH} chars (min 8)
              </span>
            </label>
            <textarea
              id="test-goal"
              name="testGoal"
              placeholder="Describe what you want to test. For example: Check the login page works correctly, or test the checkout process."
              value={testGoal}
              onChange={(e) => setTestGoal(e.target.value)}
              onBlur={() => markFieldTouched('testGoal')}
              disabled={isFormLocked}
              className={`input-control textarea-control${goalError ? ' input-control--error' : ''}`}
              aria-invalid={Boolean(goalError)}
              aria-describedby={goalError ? 'test-goal-error' : undefined}
            />
            {goalError ? (
              <span id="test-goal-error" className="field-error" role="alert">
                {goalError}
              </span>
            ) : null}
          </div>

          <div className="preset-row" aria-label="Quick test templates">
            <span className="field-hint">Quick templates:</span>
            {GOAL_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="preset-chip"
                disabled={isFormLocked}
                onClick={() => applyPreset(preset.goal)}
                aria-label={`Use ${preset.label} template`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div
            className="notice-box notice-box--info"
            style={{ marginTop: 4 }}
          >
            <p className="notice-detail" style={{ fontSize: '12.5px' }}>
              The analysis may take 15-30 seconds. AutoQA will inspect your
              website and generate a detailed report with findings and
              recommendations.
            </p>
          </div>

          <div className="form-actions">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={isFormLocked}
              >
                {isSubmitting ? (
                  <RefreshIcon className="spinner" />
                ) : (
                  <PlusPlayIcon />
                )}
                {isSubmitting ? 'Analyzing Website...' : 'Analyze Website'}
              </button>

              {(websiteUrl || testGoal || createdRun || submitError) && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={handleReset}
                  disabled={isFormLocked}
                >
                  Clear
                </button>
              )}
            </div>

            {onNavigateSettings ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={onNavigateSettings}
              >
                Advanced settings
              </button>
            ) : null}
          </div>

          {apiConnection.status === 'error' && !submitError ? (
            <p className="field-hint" style={{ color: '#fcd34d' }}>
              Note: Connection check reported an issue, but we'll still attempt
              to analyze your website.
            </p>
          ) : null}
        </form>

        {submitError ? (
          <div
            className="notice-box notice-box--error"
            role="alert"
            style={{ marginTop: 18 }}
          >
            <div className="notice-header">
              <span className="notice-title">
                <AlertTriangleIcon />
                <span>
                  {submitError.isTimeout
                    ? 'Analysis Timed Out'
                    : submitError.isNetworkError
                      ? 'Connection Error'
                      : submitError.httpStatus
                        ? `Analysis Failed (HTTP ${submitError.httpStatus})`
                        : 'Analysis Failed'}
                </span>
                {submitError.code ? (
                  <span className="badge badge--failed mono">
                    {submitError.code}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setSubmitError(null)}
                aria-label="Dismiss error"
              >
                <CloseIcon />
              </button>
            </div>

            <p className="notice-detail">{submitError.message}</p>

            {submitError.details.length > 1 ? (
              <ul
                style={{
                  margin: 0,
                  paddingLeft: 18,
                  color: 'var(--text-secondary)',
                  fontSize: 12.5,
                }}
              >
                {submitError.details.map((detail, idx) => (
                  <li key={`${detail}-${idx}`}>{detail}</li>
                ))}
              </ul>
            ) : null}

            {submitError.testRunId ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  paddingTop: 4,
                }}
              >
                <span className="field-hint mono">
                  Run ID: {submitError.testRunId}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  {onInspectRun ? (
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => onInspectRun(submitError.testRunId!)}
                    >
                      View Details
                    </button>
                  ) : null}
                  {onNavigateHistory ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={onNavigateHistory}
                    >
                      View History
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {createdRun ? (
          <div
            className={`notice-box ${
              createdRun.status === 'failed'
                ? 'notice-box--error'
                : createdRun.status === 'planned'
                  ? 'notice-box--success'
                  : 'notice-box--info'
            }`}
            role="status"
            style={{ marginTop: 18 }}
          >
            <div className="notice-header">
              <div className="panel-title-row">
                <span className="notice-title">
                  <CheckCircleIcon
                    style={{
                      color:
                        createdRun.status === 'planned'
                          ? 'var(--success)'
                          : 'var(--info)',
                    }}
                  />
                  {createdRun.status === 'running'
                    ? 'Website Analysis In Progress'
                    : createdRun.status === 'passed'
                      ? 'Analysis Complete'
                      : createdRun.status === 'planned'
                        ? 'Analysis Started'
                        : 'Analysis Created'}
                </span>
                <TestStatusBadge status={createdRun.status} />
              </div>

              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setCreatedRun(null)}
                aria-label="Dismiss response"
              >
                <CloseIcon />
              </button>
            </div>

            <p className="notice-detail">
              {createdRun.status === 'running'
                ? 'AutoQA is analyzing your website. This typically takes 15-30 seconds. Results will appear automatically below.'
                : createdRun.status === 'planned'
                  ? 'Your website analysis has been created and is being prepared for execution.'
                  : 'Analysis complete. View the full details below.'}
            </p>

            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Website</span>
                <span className="kv-value mono">{createdRun.websiteUrl}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Test Focus</span>
                <span className="kv-value">{createdRun.testGoal}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Started</span>
                <span className="kv-value mono">
                  {formatTimestamp(createdRun.createdAt)}
                </span>
              </div>
              {createdRun.plannerOutput ? (
                <div className="kv-row">
                  <span className="kv-key">Test Plan</span>
                  <span className="kv-value mono">
                    {createdRun.plannerOutput.plan.estimated_steps} steps ·{' '}
                    {createdRun.plannerOutput.plan.assertions.length} checks
                  </span>
                </div>
              ) : null}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                paddingTop: 4,
              }}
            >
              {onInspectRun ? (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => onInspectRun(createdRun.id)}
                >
                  View Full Report
                </button>
              ) : null}
              {onNavigateHistory ? (
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={onNavigateHistory}
                >
                  View All Analyses
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setShowRawJson((prev) => !prev)}
              >
                {showRawJson ? 'Hide Technical Details' : 'Show Technical Details'}
              </button>
            </div>

            {showRawJson ? (
              <pre className="code-snippet">
                {JSON.stringify(createdRun, null, 2)}
              </pre>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
