import type { ReactNode } from 'react';
import {
  AlertTriangleIcon,
  HistoryIcon,
  RefreshIcon,
} from './Icons.tsx';

interface StatePanelProps {
  variant: 'loading' | 'empty' | 'error';
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
}

export function StatePanel({
  variant,
  title,
  description,
  actionLabel,
  onAction,
  icon,
}: StatePanelProps) {
  if (variant === 'loading') {
    return (
      <div className="state-panel" role="status" aria-live="polite">
        <div
          style={{
            width: '100%',
            maxWidth: 520,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <span className="skeleton-line" style={{ height: 14, width: '48%', margin: '0 auto' }} />
          <span className="skeleton-line" style={{ height: 12, width: '78%', margin: '0 auto' }} />
          <span className="skeleton-line" style={{ height: 12, width: '62%', margin: '0 auto' }} />
        </div>
        <p className="state-description">{title}</p>
      </div>
    );
  }

  const defaultIcon =
    variant === 'error' ? (
      <AlertTriangleIcon width={20} height={20} />
    ) : (
      <HistoryIcon width={20} height={20} />
    );

  return (
    <div
      className="state-panel"
      role={variant === 'error' ? 'alert' : 'status'}
    >
      <div
        className={`state-icon${variant === 'error' ? ' state-icon--error' : ''}`}
      >
        {icon ?? defaultIcon}
      </div>
      <h3 className="state-title">{title}</h3>
      <p className="state-description">{description}</p>
      {actionLabel && onAction ? (
        <button
          type="button"
          className="btn btn--sm"
          onClick={onAction}
          style={{ marginTop: 6 }}
        >
          <RefreshIcon />
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
