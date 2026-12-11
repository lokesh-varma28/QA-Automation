import type { ApiConnectionState } from '../types/qa.ts';
import { formatTimestamp } from '../utils/format.ts';
import { RefreshIcon, ServerIcon } from './Icons.tsx';
import { StatePanel } from './StatePanel.tsx';
import { DataProvenanceBadge } from './StatusBadge.tsx';

interface ApiHealthPanelProps {
  connection: ApiConnectionState;
  onRefresh: () => void;
  showRawPayload?: boolean;
}

export function ApiHealthPanel({
  connection,
  onRefresh,
  showRawPayload = false,
}: ApiHealthPanelProps) {
  return (
    <section className="panel" aria-labelledby="api-health-heading">
      <div className="panel-header">
        <div className="panel-title-group">
          <div className="panel-title-row">
            <h2 id="api-health-heading" className="panel-title">
              NestJS Backend Health
            </h2>
            <DataProvenanceBadge />
          </div>
          <p className="panel-subtitle mono">{connection.endpointUrl}</p>
        </div>

        <button
          type="button"
          className="btn btn--sm"
          onClick={onRefresh}
          disabled={connection.status === 'loading'}
        >
          <RefreshIcon
            className={connection.status === 'loading' ? 'spinner' : undefined}
          />
          Refresh
        </button>
      </div>

      <div className="panel-body">
        {connection.status === 'loading' ? (
          <StatePanel
            variant="loading"
            title="Contacting NestJS backend..."
            description={`Requesting GET ${connection.endpointUrl}`}
          />
        ) : connection.status === 'error' ? (
          <StatePanel
            variant="error"
            title="Backend health check failed"
            description={
              connection.errorMessage ??
              'Unable to connect to the NestJS API server.'
            }
            actionLabel="Retry Connection"
            onAction={onRefresh}
          />
        ) : connection.data ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Application</span>
                <span className="kv-value mono">
                  {connection.data.application}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Reported Status</span>
                <span className="kv-value">
                  <span className="badge badge--passed">
                    <span className="status-dot" aria-hidden="true" />
                    {connection.data.status}
                  </span>
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">API Version</span>
                <span className="kv-value mono">v{connection.data.version}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Response Latency</span>
                <span className="kv-value mono">
                  {connection.latencyMs !== null
                    ? `${connection.latencyMs}ms (HTTP ${connection.httpStatus})`
                    : '—'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Server Timestamp</span>
                <span className="kv-value mono">
                  {formatTimestamp(connection.data.timestamp)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Last Checked</span>
                <span className="kv-value mono">
                  {formatTimestamp(connection.lastCheckedAt)}
                </span>
              </div>
            </div>

            {showRawPayload ? (
              <div className="field">
                <span className="field-label">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <ServerIcon />
                    Raw JSON Response
                  </span>
                </span>
                <pre className="code-snippet">
                  {JSON.stringify(connection.data, null, 2)}
                </pre>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
