import { ApiHealthPanel } from '../components/ApiHealthPanel.tsx';
import { TestLaunchForm } from '../components/TestLaunchForm.tsx';
import type { ApiConnectionState, NavRoute, TestRun } from '../types/qa.ts';

interface NewTestViewProps {
  apiConnection: ApiConnectionState;
  onRefreshHealth: () => Promise<unknown>;
  onRunCreated: (run: TestRun) => void;
  isAuditActive: boolean;
  onSelectRun: (runId: string) => void;
  onNavigate: (route: NavRoute) => void;
}

export function NewTestView({
  apiConnection,
  onRefreshHealth,
  onRunCreated,
  isAuditActive,
  onSelectRun,
  onNavigate,
}: NewTestViewProps) {
  return (
    <div className="dashboard-grid">
      <TestLaunchForm
        apiConnection={apiConnection}
        onRefreshApiHealth={onRefreshHealth}
        onRunCreated={onRunCreated}
        isAuditActive={isAuditActive}
        onInspectRun={onSelectRun}
        onNavigateHistory={() => onNavigate('history')}
        onNavigateSettings={() => onNavigate('settings')}
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <ApiHealthPanel
          connection={apiConnection}
          onRefresh={() => void onRefreshHealth()}
        />

        <section className="panel" aria-labelledby="how-it-works-heading">
          <div className="panel-header">
            <div className="panel-title-group">
              <h2 id="how-it-works-heading" className="panel-title">
                How AutoQA Works
              </h2>
              <p className="panel-subtitle">
                Automated website testing in three simple steps
              </p>
            </div>
          </div>

          <div className="panel-body">
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">1. AI Planning</span>
                <span className="kv-value">
                  Creates a test plan based on your goal
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">2. Browser Testing</span>
                <span className="kv-value">
                  Runs automated checks in real browser
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">3. Issue Detection</span>
                <span className="kv-value">
                  Finds accessibility and usability problems
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">4. Detailed Report</span>
                <span className="kv-value">
                  Get clear, actionable recommendations
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
