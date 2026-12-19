import { useEffect, type MouseEvent, type ReactNode } from 'react';

export interface DetailField {
  label: string;
  value: ReactNode;
  fullWidth?: boolean;
}

export interface DetailAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

export interface DetailTableSection {
  heading: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string>[];
  emptyText?: string;
}

export interface RecordDetailData {
  title: string;
  subtitle?: string;
  badge?: { label: string; tone?: 'ok' | 'warn' | 'danger' | 'info' };
  description?: string;
  fields: DetailField[];
  table?: DetailTableSection;
  actions?: DetailAction[];
}

export function isInteractiveTarget(e: MouseEvent): boolean {
  return Boolean((e.target as HTMLElement).closest('button, a, input, select, textarea, label, .no-row-click, .action-dropdown'));
}

export function RecordDetailModal({
  detail,
  onClose,
}: {
  detail: RecordDetailData | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail, onClose]);

  if (!detail) return null;

  const toneColor: Record<string, string> = {
    ok: 'var(--ok)',
    warn: 'var(--warn)',
    danger: 'var(--danger)',
    info: 'var(--teal)',
  };

  return (
    <div
      className="modal"
      style={{ display: 'block', zIndex: 1200 }}
      onClick={onClose}
    >
      <div
        className="modal-content glass-panel record-detail-modal"
        style={{ maxWidth: 680, maxHeight: '85vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="close" onClick={onClose} title="Close">
          &times;
        </span>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingRight: 28, marginBottom: 6 }}>
          <h2 style={{ margin: 0, color: 'var(--text)', fontSize: 20 }}>{detail.title}</h2>
          {detail.badge && (
            <span
              className="pill"
              style={{
                background: 'var(--accent-soft)',
                color: toneColor[detail.badge.tone || 'info'] || 'var(--teal)',
                border: `1px solid ${toneColor[detail.badge.tone || 'info'] || 'var(--teal)'}`,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              {detail.badge.label}
            </span>
          )}
        </div>

        {detail.subtitle && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 14px' }}>{detail.subtitle}</p>
        )}

        {detail.description && (
          <div
            style={{
              padding: '11px 14px',
              borderRadius: 8,
              background: 'var(--accent-soft)',
              borderLeft: '3px solid var(--teal)',
              color: 'var(--text)',
              fontSize: 13,
              lineHeight: 1.5,
              marginBottom: 16,
            }}
          >
            {detail.description}
          </div>
        )}

        {detail.fields.length > 0 && (
          <div className="record-detail-grid">
            {detail.fields.map((f, idx) => (
              <div
                key={idx}
                className="record-detail-field"
                style={f.fullWidth ? { gridColumn: '1 / -1' } : undefined}
              >
                <div className="record-detail-label">{f.label}</div>
                <div className="record-detail-value">
                  {f.value !== null && f.value !== undefined && f.value !== '' ? f.value : '—'}
                </div>
              </div>
            ))}
          </div>
        )}

        {detail.table && (
          <div style={{ marginTop: 18 }}>
            <h4 style={{ margin: '0 0 8px', color: 'var(--text)', fontSize: 13.5 }}>{detail.table.heading}</h4>
            {detail.table.rows.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13, padding: '10px 0' }}>
                {detail.table.emptyText || 'No related items.'}
              </div>
            ) : (
              <div className="table-container" style={{ maxHeight: 240, overflowY: 'auto' }}>
                <table className="admin-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      {detail.table.columns.map((c) => (
                        <th key={c.key}>{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.table.rows.map((r, i) => (
                      <tr key={i}>
                        {detail.table!.columns.map((c) => (
                          <td key={c.key}>{r[c.key] || '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: 10,
            marginTop: 22,
            paddingTop: 14,
            borderTop: '1px solid var(--border)',
          }}
        >
          {(detail.actions || []).map((a, idx) => (
            <button
              key={idx}
              type="button"
              className={a.primary ? 'btn' : 'btn ghost'}
              onClick={() => {
                onClose();
                a.onClick();
              }}
            >
              {a.label}
            </button>
          ))}
          <button type="button" className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
