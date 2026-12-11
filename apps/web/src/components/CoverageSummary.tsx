import type {
  CoverageCheckCategory,
  CoverageReport,
  CoverageStatus,
} from '../types/qa.ts';

interface CoverageSummaryProps {
  coverage: CoverageReport;
}

const CATEGORY_LABELS: Record<CoverageCheckCategory, string> = {
  page_loading: 'Page loading',
  runtime: 'Runtime errors',
  accessibility: 'Accessibility',
  broken_links: 'Broken links',
  performance: 'Performance',
  responsiveness: 'Responsiveness',
  interactive_testing: 'Interactive testing',
  checkout_flow: 'Checkout flow',
};

const STATUS_LABELS: Record<CoverageStatus, string> = {
  complete: 'Complete',
  partial: 'Partially checked',
  not_measured: 'Not measured',
  skipped: 'Skipped',
  not_applicable: 'Not applicable',
};

const STATUS_BADGE_CLASSES: Record<CoverageStatus, string> = {
  complete: 'badge--passed',
  partial: 'badge--queued',
  not_measured: 'badge--neutral',
  skipped: 'badge--neutral',
  not_applicable: 'badge--neutral',
};

const REASON_MESSAGES: Record<string, string> = {
  NO_RELEVANT_STEPS: 'No matching execution steps were available.',
  SOME_STEPS_SKIPPED: 'Some planned execution steps were skipped.',
  DOM_DISCOVERY_UNAVAILABLE: 'Page elements could not be inspected.',
  DOM_DISCOVERY_SKIPPED: 'Page inspection was skipped.',
  DOM_DISCOVERY_PARTIAL: 'Only part of the page could be inspected.',
  LINK_CHECK_UNAVAILABLE: 'Link checking was unavailable.',
  SOME_LINKS_SKIPPED: 'Some links could not be checked.',
  PERFORMANCE_NOT_IMPLEMENTED: 'Performance measurements are not available yet.',
  RESPONSIVENESS_NOT_IMPLEMENTED: 'Responsive viewport checks are not available yet.',
  INTERACTIVE_TESTING_UNAVAILABLE: 'Interactive testing data is unavailable.',
  INTERACTIVE_TESTING_SKIPPED: 'Interactive testing was skipped.',
  SOME_ACTIONS_SKIPPED: 'Some interactive actions were skipped.',
  INTERACTIVE_TESTING_PARTIAL: 'Only part of the interactive checks completed.',
  CHECKOUT_FLOW_NOT_IMPLEMENTED: 'Checkout flow checks are not available yet.',
  UNKNOWN_COVERAGE_REASON: 'Some checks could not be completed.',
};

function getOverallDescription(status: CoverageStatus): string {
  switch (status) {
    case 'complete':
      return 'All applicable checks in this report completed.';
    case 'partial':
      return 'Some checks completed, but other checks were skipped or not measured.';
    case 'skipped':
      return 'The applicable checks were skipped.';
    case 'not_applicable':
      return 'The available checks do not apply to this page.';
    case 'not_measured':
    default:
      return 'There is not enough measurement data to report coverage.';
  }
}

export function CoverageSummary({ coverage }: CoverageSummaryProps) {
  const categories = Object.keys(CATEGORY_LABELS) as CoverageCheckCategory[];

  return (
    <section className="field coverage-panel" aria-labelledby="coverage-heading">
      <div className="notice-header">
        <div>
          <span className="field-label" id="coverage-heading">
            Check Coverage
          </span>
          <p className="field-hint">
            Shows what AutoQA actually checked during this audit.
          </p>
        </div>
        <span
          className={`badge ${STATUS_BADGE_CLASSES[coverage.overallStatus]}`}
        >
          {STATUS_LABELS[coverage.overallStatus]}
        </span>
      </div>

      <p className="field-hint coverage-description">
        {getOverallDescription(coverage.overallStatus)}
      </p>

      <div className="coverage-list">
        {categories.map((category) => {
          const check = coverage.checks[category];

          if (!check) {
            return null;
          }

          return (
            <article className="coverage-row" key={category}>
              <div className="coverage-row-main">
                <strong>{CATEGORY_LABELS[category]}</strong>
                <span
                  className={`badge ${STATUS_BADGE_CLASSES[check.status]}`}
                >
                  {STATUS_LABELS[check.status]}
                </span>
              </div>

              <div className="coverage-counts">
                {check.executed > 0
                  ? `${check.executed} executed`
                  : '0 executed'}
                {' · '}
                {check.passed} passed
                {' · '}
                {check.failed} failed
                {' · '}
                {check.skipped} skipped
                {check.planned > 0 ? ` · ${check.planned} planned` : ''}
              </div>

              {check.reasonCodes.length > 0 ? (
                <ul className="coverage-reasons">
                  {Array.from(new Set(check.reasonCodes)).map((code) => (
                    <li key={code}>
                      {REASON_MESSAGES[code] ??
                        'Some checks could not be completed.'}
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
