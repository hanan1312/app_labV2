import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';

interface SummaryAmounts {
  cash: number;
  visa: number;
  wallet: number;
  other?: number;
  unpaid: number;
  shift_payments: number;
  total_billed?: number;
  total_revenue: number;
  total_remaining: number;
}

interface ReferralSnap {
  id: number;
  patient_name: string;
  visit_code: string;
  test_name: string;
  external_lab_name: string;
  sent_date: string;
  received_date: string;
  status: string;
  fee: number | null;
  fee_payment_status: string;
}

interface ShiftSnap {
  id: number;
  shift_number: number;
  shift_date: string;
  username: string;
  closed_at: string;
  handover_to: string;
  user_entered: SummaryAmounts;
  system_summary: SummaryAmounts;
}

export interface DayCloseArchiveRecord {
  id: number;
  close_date: string;
  closed_at: string;
  closed_by: string;
  is_auto: boolean;
  window_start: string;
  window_end: string;
  shifts_count: number;
  shifts_summary: SummaryAmounts;
  system_summary: SummaryAmounts;
  differences: {
    cash: number;
    visa: number;
    wallet: number;
    unpaid: number;
    shift_payments: number;
    total_revenue: number;
    total_remaining: number;
  };
  has_difference: boolean;
  tests_done_count: number;
  visits_count: number;
  referrals_count: number;
  delivered_lab_to_lab_count: number;
  referrals: ReferralSnap[];
  delivered_lab_to_lab: ReferralSnap[];
  shifts: ShiftSnap[];
}

function fmtMoney(v: number | undefined | null): string {
  return `${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;
}

function fmtDiff(v: number): { text: string; color: string } {
  const n = Number(v || 0);
  if (Math.abs(n) < 0.01) return { text: '0.00 EGP ✓', color: '#10b981' };
  if (n > 0) return { text: `+${n.toFixed(2)} EGP`, color: '#34d399' };
  return { text: `${n.toFixed(2)} EGP`, color: '#ef4444' };
}

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function printDayCloseRecord(rec: DayCloseArchiveRecord) {
  const rows: Array<[string, number, number, number]> = [
    ['Cash', rec.shifts_summary.cash, rec.system_summary.cash, rec.differences.cash],
    ['Visa / Card', rec.shifts_summary.visa, rec.system_summary.visa, rec.differences.visa],
    ['Wallets', rec.shifts_summary.wallet, rec.system_summary.wallet, rec.differences.wallet],
    ['Total Revenue', rec.shifts_summary.total_revenue, rec.system_summary.total_revenue, rec.differences.total_revenue],
    ['Unpaid Remainings', rec.shifts_summary.unpaid, rec.system_summary.unpaid, rec.differences.unpaid],
    ['Payments During Day', rec.shifts_summary.shift_payments, rec.system_summary.shift_payments, rec.differences.shift_payments],
    ['Net Remaining', rec.shifts_summary.total_remaining, rec.system_summary.total_remaining, rec.differences.total_remaining],
  ];

  const comparisonHtml = rows
    .map(
      ([label, sh, sy, df]) => `
        <tr>
          <td><strong>${escHtml(label)}</strong></td>
          <td style="text-align:right;">${fmtMoney(sh)}</td>
          <td style="text-align:right;">${fmtMoney(sy)}</td>
          <td style="text-align:right;font-weight:700;color:${Math.abs(df) < 0.01 ? '#059669' : df > 0 ? '#059669' : '#dc2626'};">${df > 0 ? '+' : ''}${df.toFixed(2)} EGP</td>
        </tr>`
    )
    .join('');

  const shiftsHtml = rec.shifts.length
    ? `<h3>Included Shifts (${rec.shifts.length})</h3>
       <table><thead><tr><th>Shift</th><th>Closed By</th><th>Closed At</th><th>Entered Revenue</th><th>System Revenue</th></tr></thead>
       <tbody>${rec.shifts
         .map(
           (s) =>
             `<tr><td>Shift #${s.shift_number} (${escHtml(s.shift_date)})</td><td>${escHtml(s.username)}</td><td>${escHtml(s.closed_at)}</td><td>${fmtMoney(s.user_entered.total_revenue)}</td><td>${fmtMoney(s.system_summary.total_revenue)}</td></tr>`
         )
         .join('')}</tbody></table>`
    : '<p style="color:#64748b;">No individual shifts were closed prior to this Day Close.</p>';

  const referralsHtml = rec.referrals.length
    ? `<h3>Lab-to-Lab Referrals Sent (${rec.referrals.length})</h3>
       <table><thead><tr><th>Patient</th><th>Test</th><th>External Lab</th><th>Sent Date</th><th>Fee</th></tr></thead>
       <tbody>${rec.referrals
         .map(
           (r) =>
             `<tr><td>${escHtml(r.patient_name)}</td><td>${escHtml(r.test_name)}</td><td>${escHtml(r.external_lab_name)}</td><td>${escHtml(r.sent_date)}</td><td>${r.fee != null ? fmtMoney(r.fee) : '—'}</td></tr>`
         )
         .join('')}</tbody></table>`
    : '';

  const deliveredHtml = rec.delivered_lab_to_lab.length
    ? `<h3>Delivered Lab-to-Lab (${rec.delivered_lab_to_lab.length})</h3>
       <table><thead><tr><th>Patient</th><th>Test</th><th>External Lab</th><th>Received Date</th><th>Fee Status</th></tr></thead>
       <tbody>${rec.delivered_lab_to_lab
         .map(
           (r) =>
             `<tr><td>${escHtml(r.patient_name)}</td><td>${escHtml(r.test_name)}</td><td>${escHtml(r.external_lab_name)}</td><td>${escHtml(r.received_date || r.sent_date)}</td><td>${escHtml(r.fee_payment_status)}</td></tr>`
         )
         .join('')}</tbody></table>`
    : '';

  const w = window.open('', '_blank', 'width=920,height=780');
  if (!w) {
    window.showAlert('Please allow popups to print the Day Close summary.', 'warn');
    return;
  }
  w.document.open();
  w.document.write(`<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Day Close — ${escHtml(rec.closed_at)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; padding: 28px; margin: 0; }
  h1 { margin: 0 0 4px; font-size: 22px; }
  .meta { color: #475569; font-size: 13px; margin-bottom: 18px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 20px; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; }
  .kpi .lbl { font-size: 11px; color: #64748b; text-transform: uppercase; }
  .kpi .val { font-size: 18px; font-weight: 800; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 13px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
  th { background: #f1f5f9; font-size: 11.5px; text-transform: uppercase; color: #334155; }
  h3 { margin: 16px 0 8px; font-size: 14px; color: #0f172a; }
</style></head><body>
  <h1>Day Close Summary Report</h1>
  <div class="meta">
    <strong>Closed At:</strong> ${escHtml(rec.closed_at)} &nbsp;|&nbsp;
    <strong>Closed By:</strong> ${escHtml(rec.closed_by)} (${rec.is_auto ? 'Automatic' : 'Manual'}) &nbsp;|&nbsp;
    <strong>Window:</strong> ${escHtml(rec.window_start)} → ${escHtml(rec.window_end)}
  </div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Shifts Consolidated</div><div class="val">${rec.shifts_count}</div></div>
    <div class="kpi"><div class="lbl">Tests Done</div><div class="val">${rec.tests_done_count}</div></div>
    <div class="kpi"><div class="lbl">Referrals</div><div class="val">${rec.referrals_count}</div></div>
    <div class="kpi"><div class="lbl">Delivered Lab-to-Lab</div><div class="val">${rec.delivered_lab_to_lab_count}</div></div>
  </div>
  <h3>Shifts Total vs System Total</h3>
  <table>
    <thead><tr><th>Metric</th><th style="text-align:right;">Shifts Total</th><th style="text-align:right;">System Total</th><th style="text-align:right;">Difference</th></tr></thead>
    <tbody>${comparisonHtml}</tbody>
  </table>
  ${shiftsHtml}
  ${referralsHtml}
  ${deliveredHtml}
</body></html>`);
  w.document.close();
  setTimeout(() => {
    try {
      w.focus();
      w.print();
    } catch {}
  }, 150);
}

export default function DayCloseArchiveSection({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const [records, setRecords] = useState<DayCloseArchiveRecord[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const loadRecords = useCallback(async () => {
    try {
      const res = await apiFetch('/api/day-close/shifts/day-records');
      if (res.ok) {
        const json = await res.json();
        setRecords(Array.isArray(json.records) ? json.records : []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRecords();
  }, [loadRecords, refreshSignal]);

  useEffect(() => {
    const onArchived = (e: Event) => {
      const rec = (e as CustomEvent<{ record?: DayCloseArchiveRecord }>).detail?.record;
      loadRecords();
      if (rec?.id) {
        setExpandedIds((prev) => new Set(prev).add(rec.id));
      }
    };
    const onRefresh = () => loadRecords();
    window.addEventListener('lab:day-close-archived', onArchived);
    window.addEventListener('lab:refresh-day-close', onRefresh);
    return () => {
      window.removeEventListener('lab:day-close-archived', onArchived);
      window.removeEventListener('lab:refresh-day-close', onRefresh);
    };
  }, [loadRecords]);

  const toggleCard = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredRecords = records.filter((rec) => {
    const d = (rec.close_date || '').slice(0, 10);
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    return true;
  });

  return (
    <div className="glass-panel" style={{ padding: 20, marginBottom: 24, border: '1px solid var(--border-strong)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 17, color: 'var(--text)' }}>
            🗂️ Closed Days Archive ({filteredRecords.length}{dateFrom || dateTo ? ` / ${records.length}` : ''})
          </h3>
          <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
            Filter closed days by date range below. Expand any card to inspect Shifts vs System totals, tests done, referrals, delivered lab-to-lab, and print export.
          </p>
        </div>

        {/* From / To Date Filter directly above the Archive */}
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 4 }}>
              From Date
            </label>
            <input
              type="date"
              id="day-close-archive-from"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'rgba(0,0,0,0.28)', color: 'var(--text)', fontSize: 12.5 }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 4 }}>
              To Date
            </label>
            <input
              type="date"
              id="day-close-archive-to"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: 'rgba(0,0,0,0.28)', color: 'var(--text)', fontSize: 12.5 }}
            />
          </div>
          {(dateFrom || dateTo) && (
            <button
              type="button"
              className="btn ghost"
              style={{ padding: '7px 12px', fontSize: 12, color: 'var(--warn)', borderColor: 'var(--warn)' }}
              onClick={() => {
                setDateFrom('');
                setDateTo('');
              }}
            >
              ✕ Clear
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div style={{ padding: 18, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Loading closed days…</div>
      ) : filteredRecords.length === 0 ? (
        <div style={{ padding: 20, textAlign: 'center', borderRadius: 12, border: '1px dashed var(--border-strong)', color: 'var(--muted)', fontSize: 13 }}>
          {records.length === 0
            ? <>No days have been closed yet. Click <strong>Close Day</strong> above (or configure an Auto Close Day time) to archive the accumulated shifts here.</>
            : 'No closed day records match the selected From / To date range.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {filteredRecords.map((rec) => {
            const isExpanded = expandedIds.has(rec.id);
            const closeTimePart = rec.closed_at.includes(' ') ? rec.closed_at.split(' ')[1] : rec.closed_at;
            const remDiff = fmtDiff(rec.differences.total_remaining);

            return (
              <div
                key={rec.id}
                style={{
                  borderRadius: 12,
                  background: 'var(--surface)',
                  border: `1px solid ${rec.has_difference ? 'rgba(245, 158, 11, 0.45)' : 'var(--border-strong)'}`,
                  overflow: 'hidden',
                }}
              >
                {/* Expandable Header Row */}
                <div
                  onClick={() => toggleCard(rec.id)}
                  style={{
                    padding: '14px 16px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                    cursor: 'pointer',
                    background: isExpanded ? 'rgba(92, 189, 185, 0.08)' : 'transparent',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, color: 'var(--teal)', fontWeight: 700 }}>{isExpanded ? '▾' : '▸'}</span>
                    <strong style={{ fontSize: 14.5, color: 'var(--text)' }}>
                      📅 {rec.close_date} &nbsp;·&nbsp; 🕒 {closeTimePart}
                    </strong>
                    <span className={`pill ${rec.is_auto ? 'info' : 'ok'}`} style={{ fontSize: 11 }}>
                      {rec.is_auto ? '🤖 Auto Close' : `👤 ${rec.closed_by}`}
                    </span>
                    <span className="pill ghost" style={{ fontSize: 11 }}>
                      {rec.shifts_count} Shift(s)
                    </span>
                    <span className="pill ghost" style={{ fontSize: 11 }}>
                      🧪 {rec.tests_done_count} Test(s) Done
                    </span>
                    {rec.referrals_count > 0 && (
                      <span className="pill warn" style={{ fontSize: 11 }}>
                        🔗 {rec.referrals_count} Referral(s)
                      </span>
                    )}
                    {rec.delivered_lab_to_lab_count > 0 && (
                      <span className="pill ok" style={{ fontSize: 11 }}>
                        📦 {rec.delivered_lab_to_lab_count} Lab-to-Lab Delivered
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }} onClick={(e) => e.stopPropagation()}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: remDiff.color }}>
                      Diff: {remDiff.text}
                    </span>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '5px 12px', fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                      onClick={() => printDayCloseRecord(rec)}
                    >
                      🖨️ Print
                    </button>
                  </div>
                </div>

                {/* Expanded Body */}
                {isExpanded && (
                  <div style={{ padding: '16px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Close Window: <strong>{rec.window_start || '—'}</strong> → <strong>{rec.window_end || rec.closed_at}</strong> · Visits: <strong>{rec.visits_count}</strong> · Tests Done: <strong>{rec.tests_done_count}</strong>
                    </div>

                    {/* Shifts Total vs System Total Comparison Table */}
                    <div className="table-container" style={{ margin: 0 }}>
                      <table style={{ width: '100%', fontSize: 13 }}>
                        <thead>
                          <tr>
                            <th>Metric</th>
                            <th style={{ textAlign: 'right' }}>Total Inside Shifts</th>
                            <th style={{ textAlign: 'right' }}>System Total</th>
                            <th style={{ textAlign: 'right' }}>Variance (Shifts − System)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(
                            [
                              ['Cash', rec.shifts_summary.cash, rec.system_summary.cash, rec.differences.cash],
                              ['Visa / Card', rec.shifts_summary.visa, rec.system_summary.visa, rec.differences.visa],
                              ['Wallets', rec.shifts_summary.wallet, rec.system_summary.wallet, rec.differences.wallet],
                              ['Total Revenue', rec.shifts_summary.total_revenue, rec.system_summary.total_revenue, rec.differences.total_revenue],
                              ['Unpaid Remainings', rec.shifts_summary.unpaid, rec.system_summary.unpaid, rec.differences.unpaid],
                              ['Payments During Day', rec.shifts_summary.shift_payments, rec.system_summary.shift_payments, rec.differences.shift_payments],
                              ['Net Remaining', rec.shifts_summary.total_remaining, rec.system_summary.total_remaining, rec.differences.total_remaining],
                            ] as Array<[string, number, number, number]>
                          ).map(([label, sh, sy, df]) => {
                            const d = fmtDiff(df);
                            return (
                              <tr key={label}>
                                <td><strong>{label}</strong></td>
                                <td style={{ textAlign: 'right' }}>{fmtMoney(sh)}</td>
                                <td style={{ textAlign: 'right' }}>{fmtMoney(sy)}</td>
                                <td style={{ textAlign: 'right', fontWeight: 700, color: d.color }}>{d.text}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Included Shifts */}
                    {rec.shifts.length > 0 && (
                      <div>
                        <h4 style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--teal)' }}>
                          🔐 Shifts Included in This Day Close ({rec.shifts.length})
                        </h4>
                        <div className="table-container" style={{ margin: 0 }}>
                          <table style={{ width: '100%', fontSize: 12.5 }}>
                            <thead>
                              <tr>
                                <th>Shift</th>
                                <th>Closed By</th>
                                <th>Closed At</th>
                                <th>Handover To</th>
                                <th style={{ textAlign: 'right' }}>Entered Revenue</th>
                                <th style={{ textAlign: 'right' }}>System Revenue</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rec.shifts.map((s) => (
                                <tr key={s.id}>
                                  <td><strong>Shift #{s.shift_number}</strong> ({s.shift_date})</td>
                                  <td>{s.username}</td>
                                  <td style={{ color: 'var(--muted)' }}>{s.closed_at}</td>
                                  <td>{s.handover_to || '—'}</td>
                                  <td style={{ textAlign: 'right' }}>{fmtMoney(s.user_entered.total_revenue)}</td>
                                  <td style={{ textAlign: 'right' }}>{fmtMoney(s.system_summary.total_revenue)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Referrals (only shown if exists) */}
                    {rec.referrals.length > 0 && (
                      <div>
                        <h4 style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--warn)' }}>
                          🔗 Referrals Sent ({rec.referrals.length})
                        </h4>
                        <div className="table-container" style={{ margin: 0 }}>
                          <table style={{ width: '100%', fontSize: 12.5 }}>
                            <thead>
                              <tr>
                                <th>Patient</th>
                                <th>Test</th>
                                <th>External Lab</th>
                                <th>Sent Date</th>
                                <th>Fee</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rec.referrals.map((r) => (
                                <tr key={r.id}>
                                  <td>{r.patient_name}</td>
                                  <td>{r.test_name}</td>
                                  <td>{r.external_lab_name}</td>
                                  <td>{r.sent_date}</td>
                                  <td>{r.fee != null ? fmtMoney(r.fee) : '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Delivered Lab-to-Lab (only shown if exists) */}
                    {rec.delivered_lab_to_lab.length > 0 && (
                      <div>
                        <h4 style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--ok)' }}>
                          📦 Delivered Lab-to-Lab ({rec.delivered_lab_to_lab.length})
                        </h4>
                        <div className="table-container" style={{ margin: 0 }}>
                          <table style={{ width: '100%', fontSize: 12.5 }}>
                            <thead>
                              <tr>
                                <th>Patient</th>
                                <th>Test</th>
                                <th>External Lab</th>
                                <th>Received Date</th>
                                <th>Fee Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rec.delivered_lab_to_lab.map((r) => (
                                <tr key={r.id}>
                                  <td>{r.patient_name}</td>
                                  <td>{r.test_name}</td>
                                  <td>{r.external_lab_name}</td>
                                  <td>{r.received_date || r.sent_date}</td>
                                  <td><span className={`pill ${r.fee_payment_status === 'paid' ? 'ok' : 'warn'}`}>{r.fee_payment_status}</span></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
