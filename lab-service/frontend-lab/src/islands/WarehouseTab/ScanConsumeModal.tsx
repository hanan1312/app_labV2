import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';

interface Props {
  onClose: () => void;
  onStockChanged: () => void;
}

interface ScanResultSuccess {
  kind: 'success';
  scan_type: 'box' | 'sub_unit';
  item_name: string;
  barcode: string;
  message: string;
  finished: boolean;
  memo: string;
  progressPct: number;
  progressLabel: string;
  scansSummary: string;
  expiry_date?: string;
}

type Feedback =
  | ScanResultSuccess
  | { kind: 'fefo'; message: string; barcode: string; older_expiry?: string }
  | { kind: 'error'; text: string; expiredBarcode?: boolean; finishedMemo?: string };

interface SessionLogEntry {
  id: number;
  time: string;
  barcode: string;
  scanType: 'box' | 'sub_unit';
  itemName: string;
  summary: string;
  finished: boolean;
}

export default function ScanConsumeModal({ onClose, onStockChanged }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [history, setHistory] = useState<SessionLogEntry[]>([]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function refocus() {
    setTimeout(() => inputRef.current?.focus(), 60);
  }

  async function submitScan(overrideBarcode?: string, confirmFefo?: boolean) {
    const input = inputRef.current;
    const barcode = (overrideBarcode ?? (input ? input.value : '')).trim();
    if (input && !overrideBarcode) input.value = '';
    if (!barcode) return;

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/warehouse/scan-consume', {
        method: 'POST',
        body: JSON.stringify({ barcode, confirm_fefo_override: !!confirmFefo }),
      });
      const body = await res.json().catch(() => ({}));

      if (res.ok && body.success) {
        let progressPct = 0;
        let progressLabel = '';
        let scansSummary = '';

        if (body.scan_type === 'box') {
          const total = Number(body.sub_units_total || 1);
          const rem = Number(body.sub_units_remaining || 0);
          progressPct = total > 0 ? Math.max(0, Math.min(100, (rem / total) * 100)) : 0;
          progressLabel = `${rem} / ${total} ${body.unit_label || 'units'} left in box`;
          scansSummary = `Scan ${body.scans_count} of ${total}`;
        } else {
          const total = Number(body.total_amount || 0);
          const rem = Number(body.remaining_amount || 0);
          progressPct = total > 0 ? Math.max(0, Math.min(100, (rem / total) * 100)) : 0;
          progressLabel = `${rem} / ${total} ${body.consumption_unit || ''} left (-${body.deducted_amount} ${body.consumption_unit || ''})`;
          scansSummary = body.finished
            ? `Finished in ${body.scans_count} scans`
            : `Scan ${body.scans_count} of ${body.total_scans_est || body.scans_count + body.scans_remaining_est} · ${body.scans_remaining_est} scans left (${body.amount_per_scan} ${body.consumption_unit || ''}/scan)`;
        }

        const result: ScanResultSuccess = {
          kind: 'success',
          scan_type: body.scan_type,
          item_name: body.item_name,
          barcode: body.barcode,
          message: body.message,
          finished: Boolean(body.finished),
          memo: body.memo || '',
          progressPct,
          progressLabel,
          scansSummary,
          expiry_date: body.expiry_date,
        };
        setFeedback(result);

        setHistory((prev) => [
          {
            id: Date.now(),
            time: new Date().toLocaleTimeString(),
            barcode: body.barcode,
            scanType: body.scan_type,
            itemName: body.item_name,
            summary: body.finished ? body.memo || 'Finished (Barcode Expired)' : progressLabel,
            finished: Boolean(body.finished),
          },
          ...prev.slice(0, 14),
        ]);

        if (body.finished && body.memo) {
          window.showAlert(body.memo, 'warn');
        }
        onStockChanged();
      } else if (res.status === 409 && body.fefo_warning) {
        setFeedback({
          kind: 'fefo',
          message: body.message || 'Check shelf for older item of the same name please!',
          barcode,
          older_expiry: body.older_batch_expiry,
        });
      } else {
        setFeedback({
          kind: 'error',
          text: body.error || 'Scan failed',
          expiredBarcode: Boolean(body.expired_barcode),
          finishedMemo: body.finished_memo || '',
        });
      }
    } catch {
      setFeedback({ kind: 'error', text: 'Network error submitting barcode scan.' });
    } finally {
      setSubmitting(false);
      refocus();
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitScan();
    }
  }

  return (
    <div className="modal" style={{ display: 'block' }}>
      <div className="modal-content glass-panel" style={{ maxWidth: 680, maxHeight: '90vh', overflowY: 'auto' }}>
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <h2 style={{ marginBottom: 4, color: 'var(--text)' }}>🔫 Scan Box or Bottle Barcode</h2>
        <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 16 }}>
          Scan a <strong>Box Barcode</strong> (<code>WB-...</code>) to take 1 bottle from the box, or scan an individual{' '}
          <strong>Bottle Barcode</strong> (<code>WBU-...</code>) to deduct the configured per-scan amount (e.g. 10 ml).
        </p>

        <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            placeholder="Scan or type barcode (WB-... or WBU-...) and press Enter"
            style={{
              flex: 1,
              padding: 12,
              fontSize: 15,
              borderRadius: 6,
              border: '1px solid rgba(255,255,255,0.2)',
              background: 'rgba(0,0,0,0.35)',
              color: 'white',
              fontFamily: 'monospace',
            }}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            className="btn"
            style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold', padding: '0 18px' }}
            disabled={submitting}
            onClick={() => submitScan()}
          >
            Scan
          </button>
        </div>

        {/* Live Scan Feedback */}
        {feedback && feedback.kind === 'success' && (
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              marginBottom: 16,
              background: feedback.finished ? 'rgba(245, 158, 11, 0.16)' : 'rgba(16, 185, 129, 0.14)',
              border: `1px solid ${feedback.finished ? 'var(--warn)' : 'var(--ok)'}`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <strong style={{ color: feedback.finished ? 'var(--warn)' : 'var(--ok)', fontSize: 14 }}>
                {feedback.finished
                  ? `🔔 ${feedback.scan_type === 'box' ? 'BOX FINISHED — BARCODE EXPIRED' : 'BOTTLE FINISHED — BARCODE EXPIRED'}`
                  : feedback.scan_type === 'box'
                    ? `📦 Box Scan Recorded — ${feedback.item_name}`
                    : `🧪 Bottle Scan Recorded — ${feedback.item_name}`}
              </strong>
              <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--muted)' }}>{feedback.barcode}</span>
            </div>

            <div style={{ fontSize: 13, color: 'var(--text)', marginBottom: 10 }}>
              {feedback.finished ? feedback.memo : feedback.message}
            </div>

            <div style={{ width: '100%', height: 8, background: 'rgba(255,255,255,0.12)', borderRadius: 4, overflow: 'hidden', marginBottom: 6 }}>
              <div
                style={{
                  width: `${feedback.progressPct}%`,
                  height: '100%',
                  background: feedback.finished ? 'var(--danger)' : feedback.progressPct <= 20 ? 'var(--warn)' : 'var(--teal)',
                  transition: 'width 0.25s ease',
                }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--muted)' }}>
              <span>{feedback.progressLabel}</span>
              <span>{feedback.scansSummary}</span>
            </div>

            {feedback.finished && (
              <div
                style={{
                  marginTop: 10,
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'rgba(0,0,0,0.28)',
                  fontSize: 12,
                  color: 'var(--gold)',
                }}
              >
                📣 Memo saved &amp; notification sent to Admins and authorized Warehouse users. Future scans of this barcode are now blocked.
              </div>
            )}
          </div>
        )}

        {feedback && feedback.kind === 'fefo' && (
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              marginBottom: 16,
              background: 'rgba(245, 158, 11, 0.16)',
              border: '1px solid var(--warn)',
              color: 'var(--warn)',
            }}
          >
            <div>
              ⚠️ <strong>FEFO Warning:</strong> {feedback.message}
              {feedback.older_expiry ? ` (Older box expires ${feedback.older_expiry})` : ''}
            </div>
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn ghost"
                style={{ borderColor: 'var(--warn)', color: 'var(--warn)', padding: '5px 12px', fontSize: 12 }}
                onClick={() => submitScan(feedback.barcode, true)}
              >
                Scan Anyway (Override FEFO)
              </button>
            </div>
          </div>
        )}

        {feedback && feedback.kind === 'error' && (
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              marginBottom: 16,
              background: 'rgba(239, 68, 68, 0.16)',
              border: '1px solid var(--danger)',
              color: 'var(--danger)',
            }}
          >
            <strong>{feedback.expiredBarcode ? '⛔ Barcode Expired / Finished' : '❌ Scan Rejected'}</strong>
            <div style={{ marginTop: 4, color: 'var(--text)', fontSize: 13 }}>{feedback.text}</div>
          </div>
        )}

        {/* Session Scan Log */}
        {history.length > 0 && (
          <div>
            <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6 }}>
              Recent Scans This Session ({history.length})
            </div>
            <div className="table-container" style={{ maxHeight: 200, overflowY: 'auto' }}>
              <table style={{ width: '100%', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type</th>
                    <th>Item</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id}>
                      <td style={{ color: 'var(--muted)' }}>{h.time}</td>
                      <td>{h.scanType === 'box' ? '📦 Box' : '🧪 Bottle'}</td>
                      <td>{h.itemName}</td>
                      <td style={{ color: h.finished ? 'var(--warn)' : 'var(--text)' }}>{h.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
