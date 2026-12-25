import { useEffect, useState, type CSSProperties } from 'react';
import { useSkinConfig, statusInfo, type SkinConfig } from '../../lib/skinConfig';
import { useCurrentUser } from '../../lib/useCurrentUser';

export interface VisitRow {
  id?: number; // absent for the "total" view's unbooked-client placeholder rows
  visit_id: string;
  patient_id: number;
  patient_name: string;
  date: string;
  last_activity_at?: string;
  has_newer_activity?: boolean;
  tests: string[];
  completed_tests?: string[];
  status: string;
  phone?: string;
  physician_name?: string;
  offline_queued?: boolean;
}

type TFunc = (path: string, fallback: string, vars?: Record<string, string | number>) => string;

// Mirrors buildAdminTableHTML()'s per-status badge in script_lab.js — a faithful port of the
// actual reachable branches (its status === 'collected' clause appears twice in the vanilla
// if/else-if chain; the second occurrence is unreachable dead code since the first already
// matches, so only the dropdown behavior it actually produces is replicated here).
function statusBadge(row: VisitRow, skin: SkinConfig | null, t: TFunc): { pillClass: string; text: string; countBadge?: string } {
  // partially_delivered's count badge and "{tests} Delivered" suffix are per-visit computed
  // text, not a fixed status label — kept as a local special case rather than folded into
  // skins.json's statuses.visit entry, which only ever supplies one fixed label per value.
  if (row.status === 'partially_delivered') {
    const total = row.tests?.length || 0;
    const done = row.completed_tests?.length || 0;
    const s = statusInfo(skin, 'visit', 'partially_delivered', t, { label: 'Partially Delivered', colorClass: 'info' });
    const text = done ? t('alerts.status_delivered_suffix', '{tests} Delivered', { tests: (row.completed_tests || []).join(', ') }) : s.label;
    return { pillClass: s.colorClass, text, countBadge: `${done}/${total}` };
  }
  const known = ['registered', 'pending', 'collected', 'awaiting_approval', 'suspended_delivery', 'finished_send_failed', 'results_delivered_by_link'];
  const value = known.includes(row.status) ? row.status : 'pending';
  const fallbacks: Record<string, { label: string; colorClass: string }> = {
    registered: { label: 'Registered', colorClass: 'info' },
    pending: { label: 'Pending', colorClass: 'danger' },
    collected: { label: 'Waiting for Results', colorClass: 'ok' },
    awaiting_approval: { label: 'Waiting for Approval', colorClass: 'warn' },
    suspended_delivery: { label: '🚩 Suspended (Waiting for Internet)', colorClass: 'warn' },
    finished_send_failed: { label: 'Finished (Failed to Send)', colorClass: 'danger' },
    results_delivered_by_link: { label: 'Delivered', colorClass: 'info' },
  };
  const s = statusInfo(skin, 'visit', value, t, fallbacks[value]);
  return { pillClass: s.colorClass, text: s.label };
}

function RowActions({
  row,
  t,
  onCollectSample,
  allowNewOrder,
  allowEditPatient,
}: {
  row: VisitRow;
  t: TFunc;
  onCollectSample: (visitId: string) => void;
  allowNewOrder: boolean;
  allowEditPatient: boolean;
}) {
  const dropdownContentStyle: CSSProperties = {
    display: 'none',
    position: 'absolute',
    right: 0,
    background: 'var(--bg-panel)',
    border: '1px solid var(--border)',
    borderRadius: 4,
    zIndex: 100,
    minWidth: 160,
  };

  switch (row.status) {
    case 'registered':
      if (!allowNewOrder) return null;
      return (
        <button className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} onClick={() => window.openBookTestModal(row.patient_id)}>
          {t('alerts.btn_order_now', 'Order Now')}
        </button>
      );
    case 'collected':
      return (
        <div className="action-dropdown" style={{ position: 'relative', display: 'inline-block' }}>
          <button className="btn ghost">{t('alerts.action_menu_label', 'Action ▾')}</button>
          <div className="action-dropdown-content" style={dropdownContentStyle}>
            {allowNewOrder && (
              <button onClick={() => window.openBookTestModal(row.patient_id)}>{t('alerts.btn_new_order', '📋 New Order')}</button>
            )}
            <button
              onClick={() =>
                typeof window.openResultsEntry === 'function'
                  ? window.openResultsEntry(row.id as number, row.visit_id)
                  : window.open(`/results-entry/${row.id}`, 'EnterResults', 'width=1000,height=800,resizable=yes,scrollbars=yes')
              }
            >
              {t('alerts.btn_enter_results', '🧪 Enter Results')}
            </button>
            <button onClick={() => window.openUploadModal(row.visit_id, row.patient_id, row.patient_name)}>
              {t('alerts.btn_upload_pdf_report', '📤 Upload PDF Report')}
            </button>
            {allowEditPatient && (
              <button onClick={() => window.quickEditPatient(row.patient_id)}>{t('alerts.btn_edit_patient', '✏️ Edit Patient')}</button>
            )}
          </div>
        </div>
      );
    case 'suspended_delivery':
    case 'finished_send_failed':
    case 'results_delivered_by_link':
      return (
        <div className="action-dropdown" style={{ position: 'relative', display: 'inline-block' }}>
          <button className="btn ghost">{t('alerts.action_menu_label', 'Action ▾')}</button>
          <div className="action-dropdown-content" style={dropdownContentStyle}>
            {row.id != null && (
              <button
                onClick={() =>
                  window.retryVisitNotification(row.id as number, {
                    patientName: row.patient_name,
                    isDelivered: row.status === 'results_delivered_by_link',
                  })
                }
              >
                {row.status === 'finished_send_failed' || row.status === 'suspended_delivery' ? '🔄 Retry Send' : '📨 Resend Results'}
              </button>
            )}
            <button onClick={() => window.printPDFReport(row.visit_id)}>{t('alerts.btn_print_report', '🖨️ Print Report')}</button>
            <button onClick={() => window.openUploadModal(row.visit_id, row.patient_id, row.patient_name)}>
              {t('alerts.btn_upload_additional_pdf', '📤 Upload Additional PDF')}
            </button>
            {allowNewOrder && (
              <button onClick={() => window.openBookTestModal(row.patient_id)}>{t('alerts.btn_new_order', '📋 New Order')}</button>
            )}
            {allowEditPatient && (
              <button onClick={() => window.quickEditPatient(row.patient_id)}>{t('alerts.btn_edit_patient', '✏️ Edit Patient')}</button>
            )}
          </div>
        </div>
      );
    case 'partially_delivered':
      return (
        <div className="action-dropdown" style={{ position: 'relative', display: 'inline-block' }}>
          <button className="btn ghost">{t('alerts.action_menu_label', 'Action ▾')}</button>
          <div className="action-dropdown-content" style={dropdownContentStyle}>
            <button onClick={() => window.printPDFReport(row.visit_id)}>{t('alerts.btn_print_report', '🖨️ Print Report')}</button>
            <button
              onClick={() =>
                typeof window.openResultsEntry === 'function'
                  ? window.openResultsEntry(row.id as number, row.visit_id)
                  : window.open(`/results-entry/${row.id}`, 'EnterResults', 'width=1000,height=800,resizable=yes,scrollbars=yes')
              }
            >
              {t('alerts.btn_enter_results', '🧪 Enter Results')}
            </button>
            <button onClick={() => window.openUploadModal(row.visit_id, row.patient_id, row.patient_name)}>
              {t('alerts.btn_upload_pdf_report', '📤 Upload PDF Report')}
            </button>
            {allowNewOrder && (
              <button onClick={() => window.openBookTestModal(row.patient_id)}>{t('alerts.btn_new_order', '📋 New Order')}</button>
            )}
            {allowEditPatient && (
              <button onClick={() => window.quickEditPatient(row.patient_id)}>{t('alerts.btn_edit_patient', '✏️ Edit Patient')}</button>
            )}
          </div>
        </div>
      );
    case 'awaiting_approval':
      // Approval itself happens in bulk via Test Results > Check (approve_results
      // permission) — no per-row "approve" action here on purpose, matching buildAdminTableHTML.
      return (
        <div className="action-dropdown" style={{ position: 'relative', display: 'inline-block' }}>
          <button className="btn ghost">{t('alerts.action_menu_label', 'Action ▾')}</button>
          <div className="action-dropdown-content" style={dropdownContentStyle}>
            <button onClick={() => window.printPDFReport(row.visit_id)}>{t('alerts.btn_print_report', '🖨️ Print Report')}</button>
            <button onClick={() => window.openUploadModal(row.visit_id, row.patient_id, row.patient_name)}>
              {t('alerts.btn_upload_additional_pdf', '📤 Upload Additional PDF')}
            </button>
            {allowNewOrder && (
              <button onClick={() => window.openBookTestModal(row.patient_id)}>{t('alerts.btn_new_order', '📋 New Order')}</button>
            )}
            {allowEditPatient && (
              <button onClick={() => window.quickEditPatient(row.patient_id)}>{t('alerts.btn_edit_patient', '✏️ Edit Patient')}</button>
            )}
          </div>
        </div>
      );
    case 'pending':
      return (
        <button
          className="btn ghost"
          style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
          onClick={() => onCollectSample(row.visit_id)}
        >
          {t('alerts.btn_collect_sample', '🧪 Collect Sample')}
        </button>
      );
    default:
      return null;
  }
}

export default function VisitsTable({
  title,
  rows,
  startIndex,
  clickable,
  selected,
  onToggleRow,
  onToggleAll,
  onCollectSample,
  onRowClick,
  onBulkDelete,
  extraBulkAction,
  sortOrder,
  onToggleSortOrder,
  exportFilename,
  containerId,
  t,
}: {
  title: string;
  rows: VisitRow[];
  startIndex: number;
  clickable: boolean;
  selected: Set<number>;
  onToggleRow: (id: number, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onCollectSample: (visitId: string) => void;
  onRowClick: (id: number) => void;
  onBulkDelete: () => void;
  // Optional second bulk action next to "Delete Selected" — e.g. Pending Samples' "Finish
  // Selected" (mark all checked visits collected). Vanilla's equivalent
  // (updateBulkFinishButton()/handleBulkFinish()) never actually worked — its checkbox
  // selector (.pending-checkbox) didn't match what buildAdminTableHTML renders
  // (.visit-checkbox) — so this is a from-scratch (but intent-faithful) implementation, not a
  // port of working code.
  extraBulkAction?: { label: string; onClick: (selectedIds: number[]) => void };
  sortOrder?: 'desc' | 'asc';
  onToggleSortOrder?: () => void;
  exportFilename: string;
  containerId: string;
  t: TFunc;
}) {
  const { skin } = useSkinConfig();
  const { user, isMaster, isAdmin } = useCurrentUser();
  const allowNewOrder = isMaster || isAdmin || Boolean(user?.roleFeatures?.canNewOrderAction);
  const allowEditPatient = isMaster || isAdmin || Boolean(user?.roleFeatures?.canEditPatientAction);
  const [retryingAllSuspended, setRetryingAllSuspended] = useState(
    () => Boolean((window as unknown as { _suspendedResendingActive?: boolean })._suspendedResendingActive)
  );
  const [retryingIds, setRetryingIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    const onAllStart = () => setRetryingAllSuspended(true);
    const onAllDone = () => setRetryingAllSuspended(false);
    const onOneStart = (e: Event) => {
      const vid = (e as CustomEvent<{ visitId?: number }>).detail?.visitId;
      if (vid != null) setRetryingIds((prev) => new Set(prev).add(vid));
    };
    const onOneDone = (e: Event) => {
      const vid = (e as CustomEvent<{ visitId?: number }>).detail?.visitId;
      if (vid != null) {
        setRetryingIds((prev) => {
          const next = new Set(prev);
          next.delete(vid);
          return next;
        });
      }
    };
    window.addEventListener('lab:suspended-retrying-start', onAllStart);
    window.addEventListener('lab:suspended-retrying-done', onAllDone);
    window.addEventListener('lab:visit-retrying-start', onOneStart);
    window.addEventListener('lab:visit-retrying-done', onOneDone);
    return () => {
      window.removeEventListener('lab:suspended-retrying-start', onAllStart);
      window.removeEventListener('lab:suspended-retrying-done', onAllDone);
      window.removeEventListener('lab:visit-retrying-start', onOneStart);
      window.removeEventListener('lab:visit-retrying-done', onOneDone);
    };
  }, []);

  const selectableIds = rows.filter((r) => r.id != null).map((r) => r.id as number);
  const allChecked = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15, gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, color: 'var(--text)' }}>{title}</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' }}>
          {selected.size > 0 && extraBulkAction && (
            <button
              className="btn"
              style={{ background: 'var(--ok)', color: 'white', padding: '6px 12px', fontSize: 12 }}
              onClick={() => extraBulkAction.onClick([...selected])}
            >
              {extraBulkAction.label}
            </button>
          )}
          {selected.size > 0 && (
            <button
              className="btn btn-danger"
              style={{ padding: '6px 12px', fontSize: 12 }}
              onClick={onBulkDelete}
            >
              🗑️ <span>{t('actions.delete_selected', 'Delete Selected')}</span>
            </button>
          )}
          {onToggleSortOrder && (
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--teal)', color: 'var(--teal)', padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}
              onClick={onToggleSortOrder}
              title="Toggle sorting between Newest → Oldest and Oldest → Newest"
            >
              {sortOrder === 'asc' ? '⬆️ Oldest → Newest' : '⬇️ Newest → Oldest'}
            </button>
          )}
          <button
            className="btn ghost"
            style={{ borderColor: 'var(--ok)', color: 'var(--ok)', padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}
            onClick={(e) => window.exportTableToExcel(e.currentTarget, exportFilename, `#${containerId} .table-container`)}
          >
            📥 <span>{t('actions.export_excel', 'Export to Excel')}</span>
          </button>
        </div>
      </div>
      <div id={containerId} className="table-container">
        <table>
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" checked={allChecked} onChange={(e) => onToggleAll(e.target.checked)} />
              </th>
              <th>{t('alerts.th_hash', '#')}</th>
              <th
                onClick={onToggleSortOrder}
                style={onToggleSortOrder ? { cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' } : undefined}
                title={onToggleSortOrder ? 'Click to switch between Newest → Oldest and Oldest → Newest' : undefined}
              >
                {t('alerts.th_date_created', 'Date & Time')}
                {onToggleSortOrder && (
                  <span style={{ marginLeft: 5, color: 'var(--teal)', fontSize: 11 }}>
                    {sortOrder === 'asc' ? '▲' : '▼'}
                  </span>
                )}
              </th>
              <th>{t('alerts.th_trans_id', 'Trans ID')}</th>
              <th>{t('alerts.th_patient', 'Patient')}</th>
              <th>{t('alerts.th_phone', 'Phone')}</th>
              <th>{t('alerts.th_physician', 'Physician')}</th>
              <th>{t('alerts.th_tests', 'Tests')}</th>
              <th>{t('alerts.th_status', 'Status')}</th>
              <th style={{ textAlign: 'right' }}>{t('alerts.th_action', 'Action')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: 20, color: 'var(--muted)' }}>
                  {t('alerts.no_entries_match_filters', 'No entries match your filters.')}
                </td>
              </tr>
            ) : (
              rows.map((row, index) => {
                const badge = statusBadge(row, skin, t);
                const isClickable = clickable && row.id != null && row.status !== 'registered';
                const isSuspended = row.status === 'suspended_delivery';
                const isActivelyRetrying =
                  (row.id != null && retryingIds.has(row.id)) || (retryingAllSuspended && isSuspended);
                return (
                  <tr
                    key={row.id ?? `unbooked-${row.patient_id}`}
                    className={isActivelyRetrying ? 'suspended-resending-row' : undefined}
                    onClick={
                      isClickable
                        ? (e) => {
                            // Ignores clicks inside the checkbox/action cells rather than
                            // stopping propagation there — the Action ▾ dropdown is opened by
                            // a document-level click listener (script_lab.js) that needs the
                            // click to keep bubbling all the way up to `document`.
                            if (!(e.target as HTMLElement).closest('.no-row-click')) onRowClick(row.id as number);
                          }
                        : undefined
                    }
                    style={{
                      ...(isClickable ? { cursor: 'pointer' } : {}),
                      ...(isSuspended && !isActivelyRetrying
                        ? { background: 'rgba(245, 158, 11, 0.08)', boxShadow: 'inset 4px 0 0 #f59e0b' }
                        : {}),
                    }}
                    title={isClickable ? t('alerts.title_view_results', 'View results') : undefined}
                  >
                    <td className="no-row-click">
                      {row.id != null && (
                        <input type="checkbox" checked={selected.has(row.id)} onChange={(e) => onToggleRow(row.id as number, e.target.checked)} />
                      )}
                    </td>
                    <td>{startIndex + index + 1}</td>
                    <td
                      style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}
                      title={
                        row.has_newer_activity && row.date
                          ? `Latest process: ${window.formatCairoDateTime(row.last_activity_at || row.date, false)} · Originally created: ${window.formatCairoDateTime(row.date, false)}`
                          : undefined
                      }
                    >
                      <div style={{ color: row.has_newer_activity ? 'var(--text)' : 'var(--muted)', fontWeight: row.has_newer_activity ? 600 : 400 }}>
                        {window.formatCairoDateTime(row.last_activity_at || row.date, false)}
                      </div>
                      {row.has_newer_activity && (
                        <div style={{ fontSize: 10, color: 'var(--teal)', marginTop: 1 }}>
                          ⚡ Updated
                        </div>
                      )}
                    </td>
                    <td>
                      <strong>{row.visit_id}</strong>
                      {row.offline_queued && (
                        <span
                          className="pill warn"
                          style={{ marginLeft: 6, fontSize: 10, padding: '1px 6px' }}
                          title="Saved locally offline — will sync automatically when internet returns"
                        >
                          ⏳ Pending Sync
                        </span>
                      )}
                    </td>
                    <td>{row.patient_name}</td>
                    <td style={{ color: 'var(--muted)' }}>{row.phone || 'N/A'}</td>
                    <td style={{ color: 'var(--muted)' }}>{row.physician_name && row.physician_name !== 'Self' ? row.physician_name : '-'}</td>
                    <td>{row.tests.join(', ')}</td>
                    <td style={{ textAlign: 'center' }}>
                      {isActivelyRetrying ? (
                        <span className="sending-dots" title="Internet restored — resending suspended report via WhatsApp...">
                          <span className="dot" />
                          <span className="dot" />
                          <span className="dot" />
                          <span style={{ marginLeft: 4 }}>Resending...</span>
                        </span>
                      ) : (
                        <span style={{ position: 'relative', display: 'inline-block' }}>
                          <span className={`pill ${badge.pillClass}`}>{badge.text}</span>
                          {badge.countBadge && (
                            <span
                              style={{
                                position: 'absolute',
                                top: -8,
                                right: -10,
                                background: 'var(--danger)',
                                color: 'white',
                                borderRadius: '50%',
                                padding: '1px 5px',
                                fontSize: 9,
                                fontWeight: 'bold',
                                minWidth: 14,
                                textAlign: 'center',
                                lineHeight: 1.4,
                                boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
                              }}
                            >
                              {badge.countBadge}
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="no-row-click" style={{ textAlign: 'right' }}>
                      <RowActions
                        row={row}
                        t={t}
                        onCollectSample={onCollectSample}
                        allowNewOrder={allowNewOrder}
                        allowEditPatient={allowEditPatient}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
