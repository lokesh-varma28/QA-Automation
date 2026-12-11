import { ApiHealthPanel } from '../components/ApiHealthPanel.tsx';
import { DataProvenanceBadge } from '../components/StatusBadge.tsx';
import {
  BACKEND_ROUTE_CAPABILITIES,
  getApiBaseUrl,
} from '../services/api.ts';
import type { ApiConnectionState } from '../types/qa.ts';

interface SettingsViewProps {
  apiConnection: ApiConnectionState;
  onRefreshHealth: () => Promise<unknown>;
  autoPollHealth: boolean;
  onToggleAutoPoll: (enabled: boolean) => void;
}

export function SettingsView({
  apiConnection,
  onRefreshHealth,
  autoPollHealth,
  onToggleAutoPoll,
}: SettingsViewProps) {
  const currentOrigin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'http://localhost:5173';

  return (
    <>
      <div className="dashboard-grid">
        <ApiHealthPanel
          connection={apiConnection}
          onRefresh={() => void onRefreshHealth()}
          showRawPayload
        />

        <section className="panel" aria-labelledby="workspace-settings-heading">
          <div className="panel-header">
            <div className="panel-title-group">
              <h2 id="workspace-settings-heading" className="panel-title">
                Frontend & Connection Settings
              </h2>
              <p className="panel-subtitle">
                Local dashboard preferences and NestJS API configuration
              </p>
            </div>
          </div>

          <div className="panel-body">
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Resolved API Base URL</span>
                <span className="kv-value mono">{getApiBaseUrl()}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Frontend Origin</span>
                <span className="kv-value mono">{currentOrigin}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">
                  Auto-poll <code className="mono">/health</code> every 30s
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoPollHealth}
                  className={`btn btn--sm${autoPollHealth ? ' btn--primary' : ''}`}
                  onClick={() => onToggleAutoPoll(!autoPollHealth)}
                >
                  {autoPollHealth ? 'Enabled' : 'Paused'}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <section className="panel" aria-labelledby="api-inventory-heading">
        <div className="panel-header">
          <div className="panel-title-group">
            <div className="panel-title-row">
              <h2 id="api-inventory-heading" className="panel-title">
                Verified NestJS API Route Inventory
              </h2>
              <DataProvenanceBadge />
            </div>
            <p className="panel-subtitle">
              Audited directly against{' '}
              <code className="mono">services/api/src</code> — all Milestone 4
              planning, execution, and artifact routes are integrated.
            </p>
          </div>
        </div>

        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Route</th>
                <th>Status</th>
                <th>Purpose</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {BACKEND_ROUTE_CAPABILITIES.map((route) => (
                <tr key={`${route.method}-${route.path}`}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {route.method}
                  </td>
                  <td className="mono">{route.path}</td>
                  <td>
                    {route.status === 'live' ? (
                      <span className="badge badge--passed">Live</span>
                    ) : (
                      <span className="badge badge--queued">Planned</span>
                    )}
                  </td>
                  <td>{route.purpose}</td>
                  <td style={{ color: 'var(--text-secondary)' }}>
                    {route.notes}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
