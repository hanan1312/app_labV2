import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';

interface ShiftAmounts {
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

interface ShiftComment {
  author: string;
  role: string;
  text: string;
  created_at: string;
}

interface ShiftCloseRecord {
  id: number;
  shift_date: string;
  shift_number: number;
  shift_started_at: string;
  closed_at: string;
  username: string;
  user_role: string;
  handover_to: string;
  user_entered: ShiftAmounts;
  system_summary: ShiftAmounts;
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
  is_locked: boolean;
  edit_requested: boolean;
  edit_request_reason: string;
  edit_approved: boolean;
  edit_approved_by: string;
  edit_approved_at: string;
  revision_count: number;
  comments: ShiftComment[];
}

interface LivePreview {
  cash: number;
  visa: number;
  wallet: number;
  other: number;
  unpaid: number;
  total_billed: number;
  total_revenue: number;
  shift_payments: number;
  user_shift_payments: number;
  total_remaining: number;
  transactions_count: number;
  unpaid_count: number;
  payments_count: number;
}

interface ShiftsResponse {
  date: string;
  today: string;
  is_admin: boolean;
  is_master: boolean;
  current_username: string;
  next_shift_number: number;
  next_shift_started_at: string;
  auto_day_close_time?: string;
  live_preview: LivePreview;
  shifts: ShiftCloseRecord[];
}

interface ShiftDraft {
  date: string;
  editingShiftId: number | null;
  entered_cash: string;
  entered_visa: string;
  entered_wallet: string;
  entered_unpaid: string;
  entered_shift_payments: string;
  handover_to: string;
  comment: string;
}

const DRAFT_STORAGE_KEY = 'lab_shift_close_draft';

function fmtMoney(val: number | undefined | null): string {
  return `${Number(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;
}

function fmtSignedDiff(val: number): { text: string; color: string; bg: string; border: string; label: string } {
  const n = Number(val || 0);
  if (Math.abs(n) < 0.01) {
    return {
      text: '0.00 EGP',
      color: 'var(--ok)',
      bg: 'rgba(16, 185, 129, 0.14)',
      border: 'rgba(16, 185, 129, 0.35)',
      label: '✓ Exact Match',
    };
  }
  if (n > 0) {
    return {
      text: `+${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`,
      color: '#34d399',
      bg: 'rgba(16, 185, 129, 0.16)',
      border: 'rgba(16, 185, 129, 0.45)',
      label: '+ve Surplus',
    };
  }
  return {
    text: `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`,
    color: '#f87171',
    bg: 'rgba(239, 68, 68, 0.16)',
    border: 'rgba(239, 68, 68, 0.48)',
    label: '-ve Shortage',
  };
}

const inputStyle = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
  fontSize: 14,
  fontWeight: 600 as const,
};

export default function ShiftCloseSection({
  date,
  onDateChange,
  onRefreshDayClose,
}: {
  date: string;
  onDateChange?: (nextDate: string) => void;
  onRefreshDayClose?: () => void;
}) {
  const { t } = useTranslations();
  const { user, isAdmin } = useCurrentUser();

  const [data, setData] = useState<ShiftsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const [enteredCash, setEnteredCash] = useState('');
  const [enteredVisa, setEnteredVisa] = useState('');
  const [enteredWallet, setEnteredWallet] = useState('');
  const [enteredUnpaid, setEnteredUnpaid] = useState('');
  const [enteredShiftPayments, setEnteredShiftPayments] = useState('');
  const [handoverTo, setHandoverTo] = useState('');
  const [initialComment, setInitialComment] = useState('');

  // Per-shift inline comment box
  const [openCommentShiftId, setOpenCommentShiftId] = useState<number | null>(null);
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [busyShiftId, setBusyShiftId] = useState<number | null>(null);

  const loadShifts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/day-close/shifts?date=${encodeURIComponent(date)}`);
      if (res.ok) {
        const json: ShiftsResponse = await res.json();
        setData(json);
      }
    } catch {
      // handled gracefully
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    loadShifts();
  }, [loadShifts]);

  // Listen for "Back to Close Shift Window" click from another tab
  useEffect(() => {
    const onResume = () => {
      try {
        const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
        if (!raw) return;
        const draft: ShiftDraft = JSON.parse(raw);
        if (draft.date && draft.date !== date && onDateChange) {
          onDateChange(draft.date);
        }
        setEditingShiftId(draft.editingShiftId ?? null);
        setEnteredCash(draft.entered_cash ?? '');
        setEnteredVisa(draft.entered_visa ?? '');
        setEnteredWallet(draft.entered_wallet ?? '');
        setEnteredUnpaid(draft.entered_unpaid ?? '');
        setEnteredShiftPayments(draft.entered_shift_payments ?? '');
        setHandoverTo(draft.handover_to ?? '');
        setInitialComment(draft.comment ?? '');
        setModalOpen(true);
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        const w = window as unknown as { hideShiftCloseReturnBanner?: () => void };
        w.hideShiftCloseReturnBanner?.();
      } catch {
        setModalOpen(true);
      }
    };
    window.addEventListener('lab:resume-shift-close', onResume);
    return () => window.removeEventListener('lab:resume-shift-close', onResume);
  }, [date, onDateChange]);

  function openNewShiftModal() {
    const lp = data?.live_preview;
    setEditingShiftId(null);
    setEnteredCash('');
    setEnteredVisa('');
    setEnteredWallet('');
    setEnteredUnpaid(lp ? String(lp.unpaid.toFixed(2)) : '0');
    setEnteredShiftPayments(lp ? String(lp.shift_payments.toFixed(2)) : '0');
    setHandoverTo('');
    setInitialComment('');
    setModalOpen(true);
  }

  function openEditShiftModal(shift: ShiftCloseRecord) {
    setEditingShiftId(shift.id);
    setEnteredCash(String(shift.user_entered.cash));
    setEnteredVisa(String(shift.user_entered.visa));
    setEnteredWallet(String(shift.user_entered.wallet));
    setEnteredUnpaid(String(shift.user_entered.unpaid));
    setEnteredShiftPayments(String(shift.user_entered.shift_payments));
    setHandoverTo(shift.handover_to || '');
    setInitialComment('');
    setModalOpen(true);
  }

  function inspectRelatedTab(target: 'cash' | 'visa' | 'wallet' | 'unpaid' | 'payments') {
    const draft: ShiftDraft = {
      date,
      editingShiftId,
      entered_cash: enteredCash,
      entered_visa: enteredVisa,
      entered_wallet: enteredWallet,
      entered_unpaid: enteredUnpaid,
      entered_shift_payments: enteredShiftPayments,
      handover_to: handoverTo,
      comment: initialComment,
    };
    try {
      sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {}
    setModalOpen(false);

    const labels: Record<typeof target, string> = {
      cash: 'Cash Transactions',
      visa: 'Visa Transactions',
      wallet: 'Wallet Transactions',
      unpaid: 'Unfinished Patient Payments',
      payments: 'Shift Outgoing Payments',
    };
    const w = window as unknown as { showShiftCloseReturnBanner?: (ctx: string) => void };
    w.showShiftCloseReturnBanner?.(labels[target]);

    if (target === 'payments') {
      window.showTab?.('payments');
      setTimeout(() => window.dispatchEvent(new CustomEvent('lab:refresh-payments')), 60);
      return;
    }

    window.showTab?.('transaction-history');
    setTimeout(() => {
      if (target === 'unpaid') {
        window.dispatchEvent(
          new CustomEvent('lab:filter-transactions', {
            detail: { dateFrom: date, dateTo: date, unpaidOnly: true, paymentMethod: '' },
          })
        );
      } else {
        window.dispatchEvent(
          new CustomEvent('lab:filter-transactions', {
            detail: { dateFrom: date, dateTo: date, unpaidOnly: false, paymentMethod: target },
          })
        );
      }
    }, 60);
  }

  const numCash = parseFloat(enteredCash) || 0;
  const numVisa = parseFloat(enteredVisa) || 0;
  const numWallet = parseFloat(enteredWallet) || 0;
  const numUnpaid = parseFloat(enteredUnpaid) || 0;
  const numShiftPayments = parseFloat(enteredShiftPayments) || 0;
  const enteredTotalRev = numCash + numVisa + numWallet;
  const totalRemainingsNow = enteredTotalRev - numShiftPayments;

  async function handleSubmitShift(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        shift_date: date,
        entered_cash: numCash,
        entered_visa: numVisa,
        entered_wallet: numWallet,
        entered_unpaid: numUnpaid,
        entered_shift_payments: numShiftPayments,
        handover_to: handoverTo.trim(),
        comment: initialComment.trim(),
      };
      const url = editingShiftId ? `/api/day-close/shifts/${editingShiftId}` : '/api/day-close/shifts';
      const method = editingShiftId ? 'PUT' : 'POST';
      const res = await apiFetch(url, { method, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(body.error || 'Failed to submit shift close.', 'error');
        return;
      }
      setModalOpen(false);
      setEditingShiftId(null);
      try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {}
      const w = window as unknown as { hideShiftCloseReturnBanner?: () => void };
      w.hideShiftCloseReturnBanner?.();
      window.showAlert?.(
        editingShiftId
          ? t('shift_close.updated_ok', 'Shift close updated and re-locked!')
          : t('shift_close.submitted_ok', 'Shift closed & locked! Summary and variance comparison are now visible below.'),
        'success'
      );
      await loadShifts();
      onRefreshDayClose?.();
    } catch {
      window.showAlert?.('Error connecting to server.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleRequestEdit(shift: ShiftCloseRecord) {
    const reason = window.prompt(
      t('shift_close.request_edit_prompt', `Why do you need to edit Shift #${shift.shift_number}? (Sent to Admin for approval)`),
      ''
    );
    if (reason === null) return;
    setBusyShiftId(shift.id);
    try {
      const res = await apiFetch(`/api/day-close/shifts/${shift.id}/request-edit`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(body.error || 'Failed to request edit approval.', 'error');
        return;
      }
      window.showAlert?.(
        t('shift_close.edit_requested_ok', 'Edit request sent to Admin. Once approved, the Edit button will unlock.'),
        'info'
      );
      await loadShifts();
    } finally {
      setBusyShiftId(null);
    }
  }

  async function handleApproveEdit(shift: ShiftCloseRecord, approve: boolean) {
    setBusyShiftId(shift.id);
    try {
      const res = await apiFetch(`/api/day-close/shifts/${shift.id}/approve-edit`, {
        method: 'POST',
        body: JSON.stringify({ approve }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(body.error || 'Failed to update edit approval.', 'error');
        return;
      }
      window.showAlert?.(
        approve
          ? t('shift_close.edit_approved_ok', `Approved edit for Shift #${shift.shift_number}. User can now revise and re-submit.`)
          : t('shift_close.relocked_ok', `Shift #${shift.shift_number} locked again.`),
        'success'
      );
      await loadShifts();
    } finally {
      setBusyShiftId(null);
    }
  }

  async function handleAddComment(shiftId: number) {
    if (!commentText.trim()) return;
    setSubmittingComment(true);
    try {
      const res = await apiFetch(`/api/day-close/shifts/${shiftId}/comment`, {
        method: 'POST',
        body: JSON.stringify({ text: commentText.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(body.error || 'Failed to add comment.', 'error');
        return;
      }
      setCommentText('');
      setOpenCommentShiftId(null);
      window.showAlert?.(t('shift_close.comment_added', 'Feedback comment saved!'), 'success');
      await loadShifts();
    } finally {
      setSubmittingComment(false);
    }
  }

  const shifts = data?.shifts || [];
  const currentUsername = (user?.username || data?.current_username || '').toLowerCase();

  const [autoCloseTime, setAutoCloseTime] = useState('');
  const [savingAutoClose, setSavingAutoClose] = useState(false);
  const [closingDay, setClosingDay] = useState(false);

  useEffect(() => {
    if (data && typeof data.auto_day_close_time === 'string') {
      setAutoCloseTime(data.auto_day_close_time);
    }
  }, [data?.auto_day_close_time]);

  async function handleSaveAutoCloseTime() {
    setSavingAutoClose(true);
    try {
      const res = await apiFetch('/api/day-close/shifts/auto-close-time', {
        method: 'PUT',
        body: JSON.stringify({ auto_day_close_time: autoCloseTime.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        window.showAlert(json.error || 'Failed to save auto close time.', 'error');
        return;
      }
      window.showAlert(
        json.auto_day_close_time
          ? `Automatic Day Close scheduled daily at ${json.auto_day_close_time} (Cairo time).`
          : 'Automatic Day Close disabled (manual only).',
        'success'
      );
    } catch {
      window.showAlert('Network error saving auto close time.', 'error');
    } finally {
      setSavingAutoClose(false);
    }
  }

  async function handleManualCloseDay() {
    const confirmMsg =
      shifts.length > 0
        ? `Close the day now? This will consolidate ${shifts.length} shift(s), compare total shifts vs system figures, archive them into an expandable Day Close card, and reset the active shifts section.`
        : 'Close the day now with 0 shifts submitted? System totals, tests done, and referrals will be archived into a new Day Close card.';
    if (!window.confirm(confirmMsg)) return;
    setClosingDay(true);
    try {
      const res = await apiFetch('/api/day-close/shifts/close-day', {
        method: 'POST',
        body: JSON.stringify({ date }),
      });
      const json = await res.json();
      if (!res.ok) {
        window.showAlert(json.error || 'Failed to close day.', 'error');
        return;
      }
      window.showAlert(
        `Day closed (${json.record?.closed_at || ''}) — active shifts reset and stored in Closed Days Archive!`,
        'success'
      );
      await loadShifts();
      window.dispatchEvent(new CustomEvent('lab:day-close-archived', { detail: { record: json.record } }));
      window.dispatchEvent(new CustomEvent('lab:refresh-day-close'));
    } catch {
      window.showAlert('Network error while closing day.', 'error');
    } finally {
      setClosingDay(false);
    }
  }

  return (
    <div
      className="glass-panel"
      style={{
        padding: 20,
        marginBottom: 24,
        border: '1px solid var(--border-strong)',
        background:
          'linear-gradient(135deg, rgba(45, 212, 191, 0.08) 0%, rgba(14, 165, 233, 0.05) 50%, var(--subpanel-bg) 100%)',
      }}
    >
      {/* HEADER WITH PROMINENT "CLOSE SHIFT" + ADMIN "CLOSE DAY" & AUTO-CLOSE TIME */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 17, color: 'var(--text)' }}>
              🔐 {t('shift_close.section_title', 'Shift Close & Handover')}
            </h3>
            <span className="pill info" style={{ fontSize: 11 }}>
              {shifts.length} Active Shift(s) · {date}
            </span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
            {t(
              'shift_close.section_desc',
              'Each closed shift accumulates here until Admin clicks "Close Day" (or the automatic end-of-day close runs), which summarizes all shifts vs system totals into an expandable archived card and resets this section.'
            )}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {isAdmin && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 10,
                background: 'rgba(0,0,0,0.22)',
                border: '1px solid var(--border)',
              }}
              title="Set daily Cairo time for automatic system Day Close (leave empty for manual only)"
            >
              <span style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>⏰ Auto Close Day:</span>
              <input
                type="time"
                value={autoCloseTime}
                onChange={(e) => setAutoCloseTime(e.target.value)}
                style={{ width: 110, padding: '4px 6px', fontSize: 12, height: 30 }}
              />
              <button
                type="button"
                className="btn ghost"
                disabled={savingAutoClose}
                onClick={handleSaveAutoCloseTime}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
              >
                {savingAutoClose ? '…' : 'Save'}
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn"
            onClick={openNewShiftModal}
            style={{
              background: 'linear-gradient(135deg, var(--teal), #0284c7)',
              color: '#04121d',
              fontWeight: 800,
              padding: '10px 18px',
              fontSize: 13.5,
              boxShadow: '0 8px 22px -10px var(--accent-glow)',
            }}
          >
            🔒 {t('shift_close.close_shift_btn', 'Close Shift')}
          </button>

          {isAdmin && (
            <button
              type="button"
              className="btn"
              disabled={closingDay}
              onClick={handleManualCloseDay}
              style={{
                background: 'linear-gradient(135deg, #f59e0b, #ea580c)',
                color: '#04121d',
                fontWeight: 800,
                padding: '10px 18px',
                fontSize: 13.5,
              }}
            >
              {closingDay ? 'Closing Day…' : `📋 Close Day${shifts.length > 0 ? ` (${shifts.length})` : ''}`}
            </button>
          )}
        </div>
      </div>

      {/* SUBMITTED SHIFT SUMMARIES */}
      {loading ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
          {t('generic.loading', 'Loading...')}
        </div>
      ) : shifts.length === 0 ? (
        <div
          style={{
            padding: '22px 16px',
            textAlign: 'center',
            borderRadius: 12,
            border: '1px dashed var(--border-strong)',
            color: 'var(--muted)',
            fontSize: 13,
          }}
        >
          {t(
            'shift_close.no_shifts_today',
            'No shifts have been closed yet for this date. Click "🔒 Close Shift" above when ending your shift to hand over.'
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {shifts.map((shift) => {
            const isOwner = shift.username.toLowerCase() === currentUsername;
            const canEditNow = isAdmin || (isOwner && shift.edit_approved);
            const totalDiff = fmtSignedDiff(shift.differences.total_remaining);
            const cashDiff = fmtSignedDiff(shift.differences.cash);
            const visaDiff = fmtSignedDiff(shift.differences.visa);
            const walletDiff = fmtSignedDiff(shift.differences.wallet);
            const revDiff = fmtSignedDiff(shift.differences.total_revenue);

            return (
              <div
                key={shift.id}
                style={{
                  borderRadius: 14,
                  background: 'var(--surface)',
                  border: `1px solid ${shift.has_difference ? 'rgba(245, 158, 11, 0.45)' : 'var(--border-strong)'}`,
                  padding: 16,
                }}
              >
                {/* Shift Card Top Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15, color: 'var(--text)' }}>
                      Shift #{shift.shift_number} — {shift.username}
                    </strong>
                    {shift.handover_to && (
                      <span className="pill info" style={{ fontSize: 11 }}>
                        🤝 Handover → {shift.handover_to}
                      </span>
                    )}
                    <span style={{ fontSize: 11.5, color: 'var(--muted)', fontFamily: 'monospace' }}>
                      {shift.shift_started_at.slice(11, 16) || '00:00'} → {shift.closed_at.slice(11, 16)}
                    </span>
                    {shift.revision_count > 0 && (
                      <span className="pill" style={{ fontSize: 10.5, background: 'var(--bg-2)', color: 'var(--muted)' }}>
                        Rev #{shift.revision_count}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {shift.edit_approved ? (
                      <span className="pill ok" style={{ fontSize: 11, fontWeight: 700 }}>
                        🔓 Edit Approved {shift.edit_approved_by ? `by ${shift.edit_approved_by}` : ''}
                      </span>
                    ) : shift.edit_requested ? (
                      <span className="pill warn" style={{ fontSize: 11, fontWeight: 700 }}>
                        📩 Edit Requested (Awaiting Admin)
                      </span>
                    ) : (
                      <span className="pill" style={{ fontSize: 11, background: 'var(--bg-2)', color: 'var(--muted)', border: '1px solid var(--border)' }}>
                        🔒 Locked
                      </span>
                    )}
                    <span
                      className="pill"
                      style={{
                        background: totalDiff.bg,
                        color: totalDiff.color,
                        border: `1px solid ${totalDiff.border}`,
                        fontWeight: 700,
                        fontSize: 11.5,
                      }}
                    >
                      {totalDiff.label}: {totalDiff.text}
                    </span>
                  </div>
                </div>

                {/* TWO SIDE-BY-SIDE SUMMARIES: SYSTEM vs USER ENTERED */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14, marginBottom: 14 }}>
                  {/* 1. System Summary */}
                  <div style={{ padding: 14, borderRadius: 12, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--teal)' }}>
                        🖥️ {t('shift_close.system_summary_title', 'Total Revenues by System')}
                      </span>
                      <strong style={{ fontSize: 15, color: 'var(--text)' }}>{fmtMoney(shift.system_summary.total_revenue)}</strong>
                    </div>
                    <div style={{ display: 'grid', gap: 6, fontSize: 12.5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>💵 Cash:</span>
                        <strong>{fmtMoney(shift.system_summary.cash)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>💳 Visa:</span>
                        <strong>{fmtMoney(shift.system_summary.visa)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>📱 Wallet:</span>
                        <strong>{fmtMoney(shift.system_summary.wallet)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--warn)' }}>⏳ Unpaid (Patients Remaining):</span>
                        <strong style={{ color: 'var(--warn)' }}>{fmtMoney(shift.system_summary.unpaid)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--danger)' }}>💸 Payments Done in Shift:</span>
                        <strong style={{ color: 'var(--danger)' }}>− {fmtMoney(shift.system_summary.shift_payments)}</strong>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          marginTop: 6,
                          paddingTop: 8,
                          borderTop: '1px solid var(--border-strong)',
                          fontSize: 13.5,
                        }}
                      >
                        <strong style={{ color: 'var(--teal)' }}>🧮 Total Remainings Now (System):</strong>
                        <strong style={{ color: 'var(--teal)' }}>{fmtMoney(shift.system_summary.total_remaining)}</strong>
                      </div>
                    </div>
                  </div>

                  {/* 2. User Entered Summary */}
                  <div style={{ padding: 14, borderRadius: 12, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: '#38bdf8' }}>
                        👤 {t('shift_close.user_summary_title', 'Total Entered by User')}
                      </span>
                      <strong style={{ fontSize: 15, color: 'var(--text)' }}>{fmtMoney(shift.user_entered.total_revenue)}</strong>
                    </div>
                    <div style={{ display: 'grid', gap: 6, fontSize: 12.5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>💵 Cash in Drawer:</span>
                        <strong>{fmtMoney(shift.user_entered.cash)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>💳 Visa:</span>
                        <strong>{fmtMoney(shift.user_entered.visa)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--muted)' }}>📱 Wallet:</span>
                        <strong>{fmtMoney(shift.user_entered.wallet)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--warn)' }}>⏳ Unpaid (Patients Remaining):</span>
                        <strong style={{ color: 'var(--warn)' }}>{fmtMoney(shift.user_entered.unpaid)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--danger)' }}>💸 Payments Done in Shift:</span>
                        <strong style={{ color: 'var(--danger)' }}>− {fmtMoney(shift.user_entered.shift_payments)}</strong>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          marginTop: 6,
                          paddingTop: 8,
                          borderTop: '1px solid var(--border-strong)',
                          fontSize: 13.5,
                        }}
                      >
                        <strong style={{ color: '#38bdf8' }}>🧮 Total Remainings Now (User):</strong>
                        <strong style={{ color: '#38bdf8' }}>{fmtMoney(shift.user_entered.total_remaining)}</strong>
                      </div>
                    </div>
                  </div>
                </div>

                {/* VARIANCE (+ve / -ve) BREAKDOWN CHIPS */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--bg-2)',
                    border: '1px solid var(--border)',
                    marginBottom: 12,
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginRight: 4 }}>
                    ⚖️ {t('shift_close.differences_label', 'Differences (User − System):')}
                  </span>
                  {[
                    { name: 'Cash', d: cashDiff },
                    { name: 'Visa', d: visaDiff },
                    { name: 'Wallet', d: walletDiff },
                    { name: 'Total Rev', d: revDiff },
                    { name: 'Remainings', d: totalDiff },
                  ].map((item) => (
                    <span
                      key={item.name}
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        padding: '3px 9px',
                        borderRadius: 999,
                        background: item.d.bg,
                        color: item.d.color,
                        border: `1px solid ${item.d.border}`,
                      }}
                    >
                      {item.name}: {item.d.text}
                    </span>
                  ))}
                </div>

                {/* COMMENTS / FEEDBACK THREAD */}
                {shift.comments.length > 0 && (
                  <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {shift.comments.map((c, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: '8px 11px',
                          borderRadius: 8,
                          background: 'var(--bg-2)',
                          borderLeft: '3px solid var(--teal)',
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                          <strong style={{ color: 'var(--teal)' }}>
                            💬 {c.author} <span style={{ fontWeight: 500, color: 'var(--muted)' }}>({c.role})</span>
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--muted)', fontFamily: 'monospace' }}>{c.created_at}</span>
                        </div>
                        <div style={{ color: 'var(--text)' }}>{c.text}</div>
                      </div>
                    ))}
                  </div>
                )}

                {shift.edit_requested && shift.edit_request_reason && (
                  <div
                    style={{
                      marginBottom: 12,
                      padding: '7px 11px',
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      fontSize: 12,
                      color: 'var(--warn)',
                    }}
                  >
                    📩 <strong>Edit Request Reason:</strong> {shift.edit_request_reason}
                  </div>
                )}

                {/* INLINE COMMENT COMPOSER */}
                {openCommentShiftId === shift.id && (
                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <input
                      type="text"
                      style={{ ...inputStyle, fontWeight: 400, fontSize: 13 }}
                      placeholder={t('shift_close.comment_placeholder', 'Explain any +ve / -ve difference or handover note...')}
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddComment(shift.id);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={submittingComment || !commentText.trim()}
                      onClick={() => handleAddComment(shift.id)}
                    >
                      {submittingComment ? '...' : 'Send'}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => {
                        setOpenCommentShiftId(null);
                        setCommentText('');
                      }}
                    >
                      ✕
                    </button>
                  </div>
                )}

                {/* CARD ACTIONS FOOTER */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: '6px 12px', fontSize: 12 }}
                    onClick={() => setOpenCommentShiftId(openCommentShiftId === shift.id ? null : shift.id)}
                  >
                    💬 {t('shift_close.comment_btn', 'Comment / Explain Feedback')}
                  </button>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {canEditNow && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '6px 13px', fontSize: 12, background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                        onClick={() => openEditShiftModal(shift)}
                      >
                        ✏️ {t('shift_close.edit_shift_btn', 'Edit Shift Close')}
                      </button>
                    )}

                    {!isAdmin && isOwner && !shift.edit_approved && (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '6px 12px', fontSize: 12, borderColor: 'var(--warn)', color: 'var(--warn)' }}
                        disabled={busyShiftId === shift.id || shift.edit_requested}
                        onClick={() => handleRequestEdit(shift)}
                      >
                        {shift.edit_requested
                          ? `⏳ ${t('shift_close.edit_requested_waiting', 'Waiting for Admin Approval')}`
                          : `📩 ${t('shift_close.request_edit_btn', 'Request Admin Edit Approval')}`}
                      </button>
                    )}

                    {isAdmin && (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{
                          padding: '6px 12px',
                          fontSize: 12,
                          borderColor: shift.edit_approved ? 'var(--muted)' : 'var(--ok)',
                          color: shift.edit_approved ? 'var(--muted)' : 'var(--ok)',
                        }}
                        disabled={busyShiftId === shift.id}
                        onClick={() => handleApproveEdit(shift, !shift.edit_approved)}
                      >
                        {shift.edit_approved
                          ? `🔒 ${t('shift_close.relock_btn', 'Lock Shift')}`
                          : `🔓 ${t('shift_close.approve_edit_btn', 'Approve Edit for User')}`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== CLOSE SHIFT / EDIT SHIFT POPUP MODAL ==================== */}
      {modalOpen &&
        createPortal(
          <div
            className="modal"
            style={{ display: 'block', zIndex: 9999 }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setModalOpen(false);
            }}
          >
            <div className="modal-content glass-panel" style={{ maxWidth: 660, maxHeight: '90vh', overflowY: 'auto' }}>
            <span className="close" onClick={() => setModalOpen(false)}>
              &times;
            </span>

            <h2 style={{ margin: '0 0 4px', color: 'var(--text)', fontSize: 19 }}>
              {editingShiftId
                ? `✏️ ${t('shift_close.edit_modal_title', 'Edit Shift Close')}`
                : `🔒 ${t('shift_close.modal_title', 'Close Shift & Handover')}`}
            </h2>
            <p style={{ margin: '0 0 16px', color: 'var(--muted)', fontSize: 12.5 }}>
              {t(
                'shift_close.modal_desc',
                'Click any "🔍 Check Tab" link to verify records in Transactions or Payments — you can return right back here without losing your numbers.'
              )}
            </p>

            <form onSubmit={handleSubmitShift}>
              {/* Handover to colleague */}
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', display: 'block', marginBottom: 5 }}>
                  🤝 {t('shift_close.handover_to_label', 'Handover To Colleague (Optional)')}
                </label>
                <input
                  type="text"
                  style={{ ...inputStyle, fontWeight: 500 }}
                  placeholder="e.g. Sara / Night Shift Colleague"
                  value={handoverTo}
                  onChange={(e) => setHandoverTo(e.target.value)}
                />
              </div>

              {/* 1. Cash in Drawer */}
              <div style={{ marginBottom: 12, padding: 12, borderRadius: 10, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                  <label
                    style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)', cursor: 'pointer' }}
                    onClick={() => inspectRelatedTab('cash')}
                    title="Click to check Cash transactions"
                  >
                    💵 {t('shift_close.enter_cash', 'Enter Cash in Drawer (EGP)')}
                  </label>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    onClick={() => inspectRelatedTab('cash')}
                  >
                    🔍 Check Cash Tab ↗
                  </button>
                </div>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  style={inputStyle}
                  placeholder="0.00"
                  value={enteredCash}
                  onChange={(e) => setEnteredCash(e.target.value)}
                />
              </div>

              {/* 2. Visa Transactions */}
              <div style={{ marginBottom: 12, padding: 12, borderRadius: 10, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                  <label
                    style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)', cursor: 'pointer' }}
                    onClick={() => inspectRelatedTab('visa')}
                    title="Click to check Visa transactions"
                  >
                    💳 {t('shift_close.enter_visa', 'Enter Amount of Transactions with Visa (EGP)')}
                  </label>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    onClick={() => inspectRelatedTab('visa')}
                  >
                    🔍 Check Visa Tab ↗
                  </button>
                </div>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  style={inputStyle}
                  placeholder="0.00"
                  value={enteredVisa}
                  onChange={(e) => setEnteredVisa(e.target.value)}
                />
              </div>

              {/* 3. Wallet Transactions */}
              <div style={{ marginBottom: 12, padding: 12, borderRadius: 10, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                  <label
                    style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)', cursor: 'pointer' }}
                    onClick={() => inspectRelatedTab('wallet')}
                    title="Click to check Wallet / InstaPay / Vodafone Cash transactions"
                  >
                    📱 {t('shift_close.enter_wallet', 'Enter Amount of Transactions with Wallets (EGP)')}
                  </label>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    onClick={() => inspectRelatedTab('wallet')}
                  >
                    🔍 Check Wallets Tab ↗
                  </button>
                </div>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  style={inputStyle}
                  placeholder="0.00"
                  value={enteredWallet}
                  onChange={(e) => setEnteredWallet(e.target.value)}
                />
              </div>

              {/* 4. Unfinished Payments by Patients (Unpaid) + 5. Payments Paid by User in Shift */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, marginBottom: 14 }}>
                <div style={{ padding: 12, borderRadius: 10, background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 6 }}>
                    <label
                      style={{ fontSize: 12, fontWeight: 700, color: 'var(--warn)', cursor: 'pointer' }}
                      onClick={() => inspectRelatedTab('unpaid')}
                    >
                      ⏳ {t('shift_close.unpaid_patients', 'Unfinished Patient Payments')}
                    </label>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '2px 7px', fontSize: 10.5 }}
                      onClick={() => inspectRelatedTab('unpaid')}
                    >
                      🔍 Check ↗
                    </button>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    style={inputStyle}
                    value={enteredUnpaid}
                    onChange={(e) => setEnteredUnpaid(e.target.value)}
                  />
                  {data?.live_preview && (
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
                      {data.live_preview.unpaid_count} unpaid order(s) in shift
                    </div>
                  )}
                </div>

                <div style={{ padding: 12, borderRadius: 10, background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.35)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 6 }}>
                    <label
                      style={{ fontSize: 12, fontWeight: 700, color: '#f87171', cursor: 'pointer' }}
                      onClick={() => inspectRelatedTab('payments')}
                    >
                      💸 {t('shift_close.payments_in_shift', 'Payments Paid in Shift')}
                    </label>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '2px 7px', fontSize: 10.5 }}
                      onClick={() => inspectRelatedTab('payments')}
                    >
                      🔍 Check ↗
                    </button>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    style={inputStyle}
                    value={enteredShiftPayments}
                    onChange={(e) => setEnteredShiftPayments(e.target.value)}
                  />
                  {data?.live_preview && (
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
                      {data.live_preview.payments_count} payment entry(s) in shift
                    </div>
                  )}
                </div>
              </div>

              {/* AUTO-CALCULATED TOTAL REMAININGS NOW */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  background: 'linear-gradient(135deg, rgba(45, 212, 191, 0.16), rgba(14, 165, 233, 0.12))',
                  border: '1px solid var(--teal)',
                  marginBottom: 14,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--teal)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    🧮 {t('shift_close.total_remainings_now', 'Total Remainings Now')}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                    (Cash {numCash.toFixed(2)} + Visa {numVisa.toFixed(2)} + Wallet {numWallet.toFixed(2)}) − Shift Payments {numShiftPayments.toFixed(2)}
                  </div>
                </div>
                <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--text)' }}>{fmtMoney(totalRemainingsNow)}</div>
              </div>

              {/* Optional Feedback / Handover Comment */}
              <div style={{ marginBottom: 16 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', display: 'block', marginBottom: 5 }}>
                  💬 {t('shift_close.feedback_optional', 'Handover Note / Feedback (Optional)')}
                </label>
                <textarea
                  rows={2}
                  style={{ ...inputStyle, fontWeight: 400, resize: 'vertical' }}
                  placeholder="Optional note for your colleague or Admin..."
                  value={initialComment}
                  onChange={(e) => setInitialComment(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, color: 'var(--warn)' }}>
                  🔒 {t('shift_close.lock_warning', 'Once submitted, values are locked until an Admin approves an edit.')}
                </span>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button type="button" className="btn ghost" onClick={() => setModalOpen(false)}>
                    {t('actions.cancel', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    className="btn"
                    disabled={saving}
                    style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 800, padding: '10px 22px' }}
                  >
                    {saving
                      ? '...'
                      : editingShiftId
                        ? `💾 ${t('shift_close.resubmit_btn', 'Save Revised Shift')}`
                        : `✅ ${t('shift_close.submit_btn', 'Submit Shift Close')}`}
                  </button>
                </div>
              </div>
            </form>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
