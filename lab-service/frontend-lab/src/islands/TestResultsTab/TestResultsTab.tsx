import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import { PaginationControls } from '../../lib/PaginationControls';
import { onNavTabClick } from '../../lib/onNavTabClick';

interface VisitRow {
  id: number;
  visit_id: string;
  patient_id: number;
  patient_name: string;
  date: string;
  tests: string[];
  phone?: string;
  status: string;
}

interface PagedVisits {
  items: VisitRow[];
  page: number;
  per_page: number;
  total_pages: number;
  total: number;
}

interface ApprovalRow {
  id: number;
  patient_name: string;
  phone?: string;
  date: string;
  tests?: string[];
}

const EMPTY: PagedVisits = { items: [], page: 1, per_page: 100, total_pages: 1, total: 0 };

const filterInputStyle = {
  width: '100%',
  padding: 8,
  borderRadius: 4,
  border: '1px solid rgba(255,255,255,0.1)',
  background: 'rgba(0,0,0,0.3)',
  color: 'white',
} as const;

export default function TestResultsTab() {
  const { t } = useTranslations();
  const { user, isAdmin, isMaster } = useCurrentUser();
  const canApprove = isAdmin || (user?.permissions.includes('approve_results') ?? false);
  const canClickRecords = isMaster || isAdmin || Boolean(user?.roleFeatures?.clickablePatientRecords);

  const [data, setData] = useState<PagedVisits>(EMPTY);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState({ search: '', dateFrom: '', dateTo: '', gender: '', status: 'results_delivered_by_link' });
  const [refreshTick, setRefreshTick] = useState(0);
  const [suspendedCount, setSuspendedCount] = useState(0);
  const [flushingSuspended, setFlushingSuspended] = useState(false);
  const [retryingAllSuspended, setRetryingAllSuspended] = useState(false);
  const [retryingVisitIds, setRetryingVisitIds] = useState<Set<number>>(new Set());
  const [highlightedVisitIds, setHighlightedVisitIds] = useState<Set<number>>(new Set());
  const [highlightedFailedIds, setHighlightedFailedIds] = useState<Set<number>>(new Set());
  const [selectedFailedIds, setSelectedFailedIds] = useState<Set<number>>(new Set());
  const [resendingBatch, setResendingBatch] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);
  const [approvalItems, setApprovalItems] = useState<ApprovalRow[]>([]);
  const [selectAll, setSelectAll] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams({ page: String(page), per_page: '100', status: filters.status || 'results_delivered_by_link' });
    if (filters.search) params.set('search', filters.search);
    if (filters.dateFrom) params.set('date_from', filters.dateFrom);
    if (filters.dateTo) params.set('date_to', filters.dateTo);
    if (filters.gender) params.set('gender', filters.gender);

    let cancelled = false;
    apiFetch(`/api/visits?${params.toString()}`)
      .then((res) => (res.ok ? (res.json() as Promise<PagedVisits>) : null))
      .then((json) => {
        if (!cancelled && json) setData(json);
      })
      .catch((err) => console.error('Failed to load test results:', err));
    return () => {
      cancelled = true;
    };
  }, [page, filters, refreshTick]);

  // Fetch currently suspended report deliveries count + live retrying visit IDs, polling
  // quickly while retrying so the moving three dots switch immediately to final status!
  useEffect(() => {
    let cancelled = false;
    function fetchSuspendedCount() {
      const isLan = typeof window.isLocalHostOrLan === 'function' ? window.isLocalHostOrLan() : false;
      if (typeof navigator !== 'undefined' && navigator.onLine === false && !isLan) {
        try {
          const localQueued = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
          if (!cancelled && Array.isArray(localQueued)) {
            setSuspendedCount((prev) => Math.max(prev, localQueued.length));
          }
        } catch {}
        return;
      }
      apiFetch('/api/whatsapp/suspended')
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (!cancelled && json) {
            const nextCount = Number(json.count || 0);
            const serverRetrying: number[] = Array.isArray(json.retrying_visit_ids) ? json.retrying_visit_ids : [];
            setRetryingVisitIds((prev) => {
              const next = new Set(serverRetrying);
              // Keep client-side batch retrying IDs while a manual batch is in flight
              if (resendingBatch) prev.forEach((id) => next.add(id));
              return next;
            });
            setSuspendedCount((prev) => {
              if (prev > 0 && nextCount !== prev) {
                setRefreshTick((n) => n + 1);
              }
              return nextCount;
            });
          }
        })
        .catch(() => {});
    }
    fetchSuspendedCount();
    const intervalMs = retryingAllSuspended || flushingSuspended || resendingBatch ? 2500 : 8000;
    const timer = window.setInterval(fetchSuspendedCount, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshTick, filters.status, retryingAllSuspended, flushingSuspended, resendingBatch]);

  useEffect(() => {
    setSelectedFailedIds(new Set());
  }, [filters.status, page]);

  async function handleFlushSuspendedNow() {
    setFlushingSuspended(true);
    setRetryingAllSuspended(true);
    try {
      const res = await apiFetch('/api/whatsapp/suspended/flush', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        if ((body.sent || 0) > 0) {
          const ids = Array.isArray(body.sent_visit_ids) ? (body.sent_visit_ids as number[]) : [];
          setHighlightedVisitIds(new Set(ids));
          setHighlightedFailedIds(new Set());
          setFilters((f) => ({ ...f, status: 'results_delivered_by_link' }));
          window.showAlert(`✅ ${body.sent} suspended report(s) sent via WhatsApp! Highlighted below.`, 'success');
        } else if ((body.failed || 0) > 0) {
          const fIds = Array.isArray(body.failed_visit_ids) ? (body.failed_visit_ids as number[]) : [];
          setHighlightedFailedIds(new Set(fIds));
          setFilters((f) => ({ ...f, status: 'finished_send_failed' }));
          window.showAlert(`🚨 ${body.failed} report(s) failed due to WhatsApp service error — highlighted below for manual resend.`, 'error');
        } else if ((body.remaining || 0) > 0) {
          window.showAlert('Connection still unstable — reports stay suspended and will automatically retry on next restore.', 'warn');
        } else {
          window.showAlert('No suspended reports pending.', 'info');
        }
        setRefreshTick((n) => n + 1);
        const w = window as unknown as { pollUserNotifications?: () => void };
        if (typeof w.pollUserNotifications === 'function') w.pollUserNotifications();
      }
    } finally {
      setFlushingSuspended(false);
      setRetryingAllSuspended(false);
    }
  }

  function toggleSelectFailedRow(visitId: number, checked: boolean) {
    setSelectedFailedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(visitId);
      else next.delete(visitId);
      return next;
    });
  }

  function toggleSelectAllVisible(checked: boolean) {
    if (!checked) {
      setSelectedFailedIds(new Set());
      return;
    }
    const eligible = data.items
      .filter((v) => v.status === 'finished_send_failed' || v.status === 'suspended_delivery')
      .map((v) => v.id);
    setSelectedFailedIds(new Set(eligible));
  }

  async function handleBatchResend(resendAllFailed: boolean) {
    const ids = [...selectedFailedIds];
    if (!resendAllFailed && ids.length === 0) {
      window.showAlert('Select at least one failed/suspended record to resend.', 'warn');
      return;
    }
    const targetIds = resendAllFailed
      ? data.items.filter((v) => v.status === 'finished_send_failed').map((v) => v.id)
      : ids;
    setResendingBatch(true);
    setRetryingVisitIds(new Set(targetIds));
    try {
      const res = await apiFetch('/api/whatsapp/retry-batch', {
        method: 'POST',
        body: JSON.stringify(
          resendAllFailed
            ? { resend_all_failed: true, client_offline: typeof navigator !== 'undefined' && navigator.onLine === false }
            : { visit_ids: ids, client_offline: typeof navigator !== 'undefined' && navigator.onLine === false }
        ),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        const parts: string[] = [];
        if (body.sent) parts.push(`${body.sent} delivered`);
        if (body.suspended) parts.push(`${body.suspended} suspended (unstable internet)`);
        if (body.failed) parts.push(`${body.failed} failed (WhatsApp error)`);
        window.showAlert(
          `Resend complete: ${parts.join(', ') || 'no records processed'}.`,
          body.failed > 0 ? 'error' : body.suspended > 0 ? 'warn' : 'success'
        );
        setSelectedFailedIds(new Set());
        setRefreshTick((n) => n + 1);
        const w = window as unknown as { pollUserNotifications?: () => void };
        if (typeof w.pollUserNotifications === 'function') w.pollUserNotifications();
      } else {
        window.showAlert(body.error || 'Batch resend failed.', 'error');
      }
    } catch {
      window.showAlert('Network error during resend — reports will retry automatically when online.', 'warn');
    } finally {
      setResendingBatch(false);
      setRetryingVisitIds(new Set());
    }
  }

  // Same self-attached nav-tab click / lab:refresh-test-results CustomEvent bridge as
  // Dashboard/Clients/Pending Samples/Tech Screen — the latter fires from
  // refreshVisibleTables() (script_lab.js), including after approveVisitsAndNotify()'s own
  // loadInitialData() call, so an already-open list picks up a just-approved visit's new status.
  useEffect(() => {
    const onTabClick = () => {
      setFilters({ search: '', dateFrom: '', dateTo: '', gender: '', status: 'results_delivered_by_link' }); // matches loadTestResults() clearing filters on entry
      setPage(1);
      setRefreshTick((n) => n + 1);
    };
    const onExternalRefresh = () => setRefreshTick((n) => n + 1);
    const onOpenApprovals = () => {
      setFilters((f) => ({ ...f, status: 'awaiting_approval' }));
      setPage(1);
      if (canApprove) openApprovalModal();
    };
    const onOpenFailedSends = () => {
      setHighlightedVisitIds(new Set());
      setHighlightedFailedIds(new Set());
      setFilters((f) => ({ ...f, status: 'finished_send_failed' }));
      setPage(1);
      setRefreshTick((n) => n + 1);
    };
    const onHighlightFailed = (e: Event) => {
      const ids = (e as CustomEvent<{ visitIds?: number[] }>).detail?.visitIds || [];
      setHighlightedVisitIds(new Set());
      setHighlightedFailedIds(new Set(ids));
      setSelectedFailedIds(new Set(ids));
      setFilters({ search: '', dateFrom: '', dateTo: '', gender: '', status: 'finished_send_failed' });
      setPage(1);
      setRefreshTick((n) => n + 1);
    };
    const onOpenSuspendedSends = () => {
      setHighlightedVisitIds(new Set());
      setHighlightedFailedIds(new Set());
      setFilters((f) => ({ ...f, status: 'suspended_delivery' }));
      setPage(1);
      setRefreshTick((n) => n + 1);
    };
    const onHighlightRecovered = (e: Event) => {
      const ids = (e as CustomEvent<{ visitIds?: number[] }>).detail?.visitIds || [];
      setHighlightedFailedIds(new Set());
      setHighlightedVisitIds(new Set(ids));
      setFilters({ search: '', dateFrom: '', dateTo: '', gender: '', status: 'results_delivered_by_link' });
      setPage(1);
      setRefreshTick((n) => n + 1);
    };
    const onRetryingStart = () => setRetryingAllSuspended(true);
    const onRetryingDone = () => {
      setRetryingAllSuspended(false);
      setRefreshTick((n) => n + 1);
    };
    const onVisitRetryingStart = (e: Event) => {
      const vid = Number((e as CustomEvent<{ visitId?: number }>).detail?.visitId || 0);
      if (!vid) return;
      setRetryingVisitIds((prev) => new Set([...prev, vid]));
    };
    const onVisitRetryingDone = (e: Event) => {
      const vid = Number((e as CustomEvent<{ visitId?: number }>).detail?.visitId || 0);
      if (vid) {
        setRetryingVisitIds((prev) => {
          const next = new Set(prev);
          next.delete(vid);
          return next;
        });
      }
      setRefreshTick((n) => n + 1);
    };
    const offTabClick = onNavTabClick('test-results', onTabClick);
    window.addEventListener('lab:refresh-test-results', onExternalRefresh);
    window.addEventListener('lab:open-pending-approvals', onOpenApprovals);
    window.addEventListener('lab:open-failed-sends', onOpenFailedSends);
    window.addEventListener('lab:highlight-failed-visits', onHighlightFailed);
    window.addEventListener('lab:open-suspended-sends', onOpenSuspendedSends);
    window.addEventListener('lab:highlight-recovered-visits', onHighlightRecovered);
    window.addEventListener('lab:suspended-retrying-start', onRetryingStart);
    window.addEventListener('lab:suspended-retrying-done', onRetryingDone);
    window.addEventListener('lab:visit-retrying-start', onVisitRetryingStart);
    window.addEventListener('lab:visit-retrying-done', onVisitRetryingDone);
    return () => {
      offTabClick();
      window.removeEventListener('lab:refresh-test-results', onExternalRefresh);
      window.removeEventListener('lab:open-pending-approvals', onOpenApprovals);
      window.removeEventListener('lab:open-failed-sends', onOpenFailedSends);
      window.removeEventListener('lab:highlight-failed-visits', onHighlightFailed);
      window.removeEventListener('lab:open-suspended-sends', onOpenSuspendedSends);
      window.removeEventListener('lab:highlight-recovered-visits', onHighlightRecovered);
      window.removeEventListener('lab:suspended-retrying-start', onRetryingStart);
      window.removeEventListener('lab:suspended-retrying-done', onRetryingDone);
      window.removeEventListener('lab:visit-retrying-start', onVisitRetryingStart);
      window.removeEventListener('lab:visit-retrying-done', onVisitRetryingDone);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canApprove]);

  function updateFilter(patch: Partial<typeof filters>) {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  }

  async function openApprovalModal() {
    setModalOpen(true);
    setModalLoading(true);
    setSelectAll(false);
    setChecked(new Set());
    try {
      const res = await apiFetch('/api/visits/pending-approval');
      const items = res.ok ? ((await res.json()) as ApprovalRow[]) : [];
      setApprovalItems(items);
    } catch (err) {
      console.error('Failed to load pending approvals:', err);
      setApprovalItems([]);
    } finally {
      setModalLoading(false);
    }
  }

  function toggleRow(id: number, isChecked: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (isChecked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function handleApproveSelected() {
    if (!selectAll && checked.size === 0) {
      window.showAlert(t('alerts.select_at_least_one_test', 'Please select at least one test.'), 'warn');
      return;
    }
    setApproving(true);
    try {
      // "Select all" is sent as an explicit server-side flag, not the checked-id list, so it
      // always means "every visit pending right now" — never limited to what happened to be
      // fetched into this modal (matches the vanilla approveSelectedResults()).
      const body = selectAll ? { approve_all: true } : { visit_ids: [...checked] };
      const ok = await window.approveVisitsAndNotify(body);
      if (ok) setModalOpen(false);
    } finally {
      setApproving(false);
    }
  }

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 24 }}>
        <div>
          <h1>{t('results.title', 'Delivered Results History')}</h1>
          <p style={{ color: 'var(--muted)' }}>{t('results.subtitle', 'Archive of all patients with finished and uploaded PDF reports')}</p>
        </div>
        {canApprove && (
          <button type="button" className="btn" onClick={openApprovalModal}>
            ✅ <span>{t('results.check_approvals', 'Check Pending Approvals')}</span>
          </button>
        )}
      </div>

      {suspendedCount > 0 && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            marginBottom: 16,
            border: '1px solid var(--warn)',
            background: 'rgba(245, 158, 11, 0.14)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ color: 'var(--warn)', fontWeight: 600, fontSize: 13 }}>
            🚩 {suspendedCount} report(s) suspended for delivery (internet interrupted) — retrying automatically every few seconds once connection returns.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--warn)', color: 'var(--warn)', padding: '5px 10px', fontSize: 12 }}
              onClick={() => updateFilter({ status: 'suspended_delivery' })}
            >
              🚩 View Suspended ({suspendedCount})
            </button>
            <button
              type="button"
              className="btn"
              style={{ background: 'var(--warn)', color: '#04121d', fontWeight: 'bold', padding: '5px 12px', fontSize: 12 }}
              disabled={flushingSuspended}
              onClick={handleFlushSuspendedNow}
              title="Optional manual trigger to send immediately without waiting for the automatic retry cycle"
            >
              {flushingSuspended ? 'Sending…' : '⚡ Send Now (Speed Up)'}
            </button>
          </div>
        </div>
      )}

      {highlightedVisitIds.size > 0 && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            marginBottom: 16,
            border: '1px solid var(--ok)',
            background: 'rgba(16, 185, 129, 0.14)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ color: 'var(--ok)', fontWeight: 600, fontSize: 13 }}>
            ✨ Showing {highlightedVisitIds.size} report(s) automatically sent via WhatsApp after internet restoration (highlighted in green below).
          </div>
          <button
            type="button"
            className="btn ghost"
            style={{ borderColor: 'var(--ok)', color: 'var(--ok)', padding: '4px 10px', fontSize: 12 }}
            onClick={() => setHighlightedVisitIds(new Set())}
          >
            ✕ Clear Highlight
          </button>
        </div>
      )}

      {highlightedFailedIds.size > 0 && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            marginBottom: 16,
            border: '1px solid var(--danger)',
            background: 'rgba(239, 68, 68, 0.14)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ color: 'var(--danger)', fontWeight: 600, fontSize: 13 }}>
            🚨 Highlighting {highlightedFailedIds.size} WhatsApp failed report(s) below — select specific records or resend all manually.
          </div>
          <button
            type="button"
            className="btn ghost"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)', padding: '4px 10px', fontSize: 12 }}
            onClick={() => setHighlightedFailedIds(new Set())}
          >
            ✕ Clear Highlight
          </button>
        </div>
      )}

      {(filters.status === 'finished_send_failed' || filters.status === 'suspended_delivery') && data.items.length > 0 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 12,
            padding: '8px 14px',
            borderRadius: 8,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.1)',
          }}
        >
          <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            {selectedFailedIds.size > 0
              ? `${selectedFailedIds.size} record(s) selected for manual resend`
              : 'Select specific records using the checkboxes or resend all failed reports at once.'}
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--teal)', color: 'var(--teal)', padding: '5px 12px', fontSize: 12 }}
              disabled={resendingBatch || selectedFailedIds.size === 0}
              onClick={() => handleBatchResend(false)}
            >
              {resendingBatch ? 'Sending…' : `📨 Resend Selected (${selectedFailedIds.size})`}
            </button>
            {filters.status === 'finished_send_failed' && (
              <button
                type="button"
                className="btn"
                style={{ background: 'var(--warn)', color: '#04121d', fontWeight: 'bold', padding: '5px 12px', fontSize: 12 }}
                disabled={resendingBatch}
                onClick={() => handleBatchResend(true)}
              >
                {resendingBatch ? 'Sending…' : `🔄 Resend All Failed (${data.total})`}
              </button>
            )}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 15, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 20 }}>
        <div className="search-box" style={{ margin: 0, flex: 1, minWidth: 250 }}>
          <span className="search-icon">⌕</span>
          <input
            type="text"
            placeholder={t('dashboard.search_placeholder', 'Search Patient ID, Name, Phone...')}
            value={filters.search}
            onChange={(e) => updateFilter({ search: e.target.value })}
          />
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <div style={{ width: 140 }}>
            <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
              {t('filters.from_date', 'From Date')}
            </label>
            <input type="date" style={filterInputStyle} value={filters.dateFrom} onChange={(e) => updateFilter({ dateFrom: e.target.value })} />
          </div>
          <div style={{ width: 140 }}>
            <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
              {t('filters.to_date', 'To Date')}
            </label>
            <input type="date" style={filterInputStyle} value={filters.dateTo} onChange={(e) => updateFilter({ dateTo: e.target.value })} />
          </div>
        </div>
        <div style={{ width: 150 }}>
          <label style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
            {t('filters.gender', 'Gender')}
          </label>
          <select style={filterInputStyle} value={filters.gender} onChange={(e) => updateFilter({ gender: e.target.value })}>
            <option value="">{t('filters.all_genders', 'All Genders')}</option>
            <option value="Male">{t('filters.male', 'Male')}</option>
            <option value="Female">{t('filters.female', 'Female')}</option>
          </select>
        </div>
        <div style={{ width: 170 }}>
          <label style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
            {t('filters.status', 'Status')}
          </label>
          <select style={filterInputStyle} value={filters.status} onChange={(e) => updateFilter({ status: e.target.value })}>
            <option value="results_delivered_by_link">{t('status.delivered', 'Delivered')}</option>
            <option value="suspended_delivery">🚩 Suspended (Waiting for Internet)</option>
            <option value="finished_send_failed">{t('status.finished_send_failed', 'Finished (Failed to Send)')}</option>
            <option value="awaiting_approval">{t('status.awaiting_approval', 'Waiting for Approval')}</option>
          </select>
        </div>
      </div>

      {data.items.length === 0 ? (
        <div className="table-container">
          <table style={{ width: '100%' }}>
            <tbody>
              <tr>
                <td style={{ textAlign: 'center', padding: 30, color: 'var(--muted)' }}>No results match your filters.</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  {(filters.status === 'finished_send_failed' || filters.status === 'suspended_delivery') && (
                    <th style={{ width: 38 }}>
                      <input
                        type="checkbox"
                        title="Select all visible records"
                        checked={
                          data.items.length > 0 &&
                          data.items.every((v) => selectedFailedIds.has(v.id))
                        }
                        onChange={(e) => toggleSelectAllVisible(e.target.checked)}
                      />
                    </th>
                  )}
                  <th>#</th>
                  <th>Patient ID</th>
                  <th>Date &amp; Time</th>
                  <th>Patient Name</th>
                  <th>Phone Number</th>
                  <th>Tests Included</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((v, index) => {
                  const isHighlighted = highlightedVisitIds.has(v.id);
                  const isFailedHighlighted = highlightedFailedIds.has(v.id);
                  const isSuspended = v.status === 'suspended_delivery';
                  const isFailed = v.status === 'finished_send_failed';
                  const isActivelyRetrying =
                    retryingVisitIds.has(v.id) || (retryingAllSuspended && isSuspended);
                  const showCheckbox = filters.status === 'finished_send_failed' || filters.status === 'suspended_delivery';
                  return (
                  <tr
                    key={v.id}
                    className={isActivelyRetrying ? 'suspended-resending-row' : undefined}
                    onClick={
                      canClickRecords
                        ? (e) => {
                            if (!(e.target as HTMLElement).closest('.no-row-click')) window.openVisitResultsModal(v.id);
                          }
                        : undefined
                    }
                    style={{
                      cursor: canClickRecords ? 'pointer' : undefined,
                      background: isHighlighted
                        ? 'rgba(16, 185, 129, 0.16)'
                        : isFailedHighlighted
                          ? 'rgba(239, 68, 68, 0.16)'
                          : isSuspended
                            ? 'rgba(245, 158, 11, 0.08)'
                            : undefined,
                      boxShadow: isHighlighted
                        ? 'inset 4px 0 0 #10b981'
                        : isFailedHighlighted
                          ? 'inset 4px 0 0 #ef4444'
                          : isSuspended
                            ? 'inset 4px 0 0 #f59e0b'
                            : undefined,
                    }}
                    title={canClickRecords ? t('alerts.view_results_title', 'View results') : undefined}
                  >
                    {showCheckbox && (
                      <td className="no-row-click">
                        <input
                          type="checkbox"
                          checked={selectedFailedIds.has(v.id)}
                          onChange={(e) => toggleSelectFailedRow(v.id, e.target.checked)}
                        />
                      </td>
                    )}
                    <td>{(data.page - 1) * (data.per_page || 100) + index + 1}</td>
                    <td>
                      <strong>2024{String(v.patient_id).padStart(4, '0')}</strong>
                    </td>
                    <td style={{ color: 'var(--muted)' }}>{window.formatCairoDateTime(v.date, false)}</td>
                    <td>
                      {v.patient_name}
                      {isHighlighted && (
                        <span
                          className="pill ok"
                          style={{ marginLeft: 8, fontSize: 10, padding: '2px 7px' }}
                          title="Delivered automatically after internet restoration"
                        >
                          ✨ Sent After Suspension
                        </span>
                      )}
                      {isFailedHighlighted && (
                        <span
                          className="pill danger"
                          style={{ marginLeft: 8, fontSize: 10, padding: '2px 7px' }}
                          title="Failed due to WhatsApp service error — select to resend manually"
                        >
                          🚨 WhatsApp Error
                        </span>
                      )}
                    </td>
                    <td style={{ color: 'var(--muted)' }}>{v.phone || 'N/A'}</td>
                    <td>{v.tests.join(', ')}</td>
                    <td>
                      {isActivelyRetrying ? (
                        <span className="sending-dots" title="Internet restored — resending report via WhatsApp...">
                          <span className="dot" />
                          <span className="dot" />
                          <span className="dot" />
                          <span style={{ marginLeft: 4 }}>Resending...</span>
                        </span>
                      ) : v.status === 'awaiting_approval' ? (
                        <span className="pill warn">{t('alerts.status_awaiting_approval', 'Waiting for Approval')}</span>
                      ) : isSuspended ? (
                        <span className="pill warn" title="Internet interrupted — will auto-send once connection is restored">
                          🚩 Suspended (Waiting for Internet)
                        </span>
                      ) : isFailed ? (
                        <span className="pill danger">{t('alerts.status_finished_send_failed', 'Finished (Failed to Send)')}</span>
                      ) : (
                        <span className="pill ok">{t('alerts.status_delivered', 'Delivered')}</span>
                      )}
                    </td>
                    <td className="no-row-click" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {(isSuspended || isFailed || v.status === 'results_delivered_by_link') && (
                        <button
                          className="btn ghost"
                          style={{
                            borderColor: isSuspended || isFailed ? 'var(--warn)' : 'var(--teal)',
                            color: isSuspended || isFailed ? 'var(--warn)' : 'var(--teal)',
                            marginRight: 6,
                          }}
                          onClick={() =>
                            window.retryVisitNotification(v.id, {
                              patientName: v.patient_name,
                              isDelivered: v.status === 'results_delivered_by_link',
                            })
                          }
                          title={
                            isSuspended || isFailed
                              ? t('actions.retry_send_hint', 'Retry sending WhatsApp/SMS notification')
                              : t('actions.resend_results_hint', 'Resend results notification to patient via WhatsApp/SMS')
                          }
                        >
                          {isSuspended || isFailed
                            ? `🔄 ${t('actions.retry_send', 'Retry Send')}`
                            : `📨 ${t('actions.resend', 'Resend')}`}
                        </button>
                      )}
                      <button className="btn ghost" style={{ borderColor: 'var(--ok)', color: 'var(--ok)' }} onClick={() => window.printPDFReport(v.visit_id)}>
                        🖨️ Print PDF
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationControls state={data} onPageChange={setPage} />
        </>
      )}

      {modalOpen && (
        <div id="test-results-approval-modal" className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 700 }}>
            <span className="close" onClick={() => setModalOpen(false)}>
              &times;
            </span>
            <h2 style={{ marginBottom: 10, color: 'var(--text)' }}>{t('results.pending_approval_title', 'Results Pending Approval')}</h2>
            <p style={{ marginBottom: 15, color: 'var(--muted)' }}>
              {t('results.pending_approval_subtitle', 'Select the results to approve — approving sends the results-ready message to the patient.')}
            </p>

            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={selectAll}
                  onChange={(e) => setSelectAll(e.target.checked)}
                  style={{ marginRight: 10, width: 'auto' }}
                />
                <span>{t('actions.select_all', 'Select All')}</span>
              </label>
            </div>

            <div style={{ maxHeight: 400, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 20 }}>
              {modalLoading ? (
                <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 20 }}>{t('alerts.loading', 'Loading...')}</p>
              ) : approvalItems.length === 0 ? (
                <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 20 }}>{t('alerts.no_pending_approval', 'No results are waiting for approval.')}</p>
              ) : (
                approvalItems.map((v) => (
                  <label
                    key={v.id}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', color: 'var(--text)', padding: 10, borderBottom: '1px solid var(--border)' }}
                  >
                    <input
                      type="checkbox"
                      checked={selectAll || checked.has(v.id)}
                      onChange={(e) => toggleRow(v.id, e.target.checked)}
                      style={{ marginTop: 3, width: 'auto' }}
                    />
                    <span style={{ flex: 1 }}>
                      <strong>{v.patient_name}</strong> <span style={{ color: 'var(--muted)', fontSize: 12 }}>({v.phone || 'No phone'})</span>
                      <br />
                      <small style={{ color: 'var(--muted)' }}>
                        {window.formatCairoDateTime(v.date, false)} — {(v.tests || []).join(', ')}
                      </small>
                    </span>
                  </label>
                ))
              )}
            </div>

            <div style={{ textAlign: 'right' }}>
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)}>
                {t('actions.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className="btn"
                style={{ background: 'var(--teal)', color: '#04121d', marginLeft: 10 }}
                onClick={handleApproveSelected}
                disabled={approving}
              >
                {t('results.approve_selected', 'Approve & Send Selected')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
