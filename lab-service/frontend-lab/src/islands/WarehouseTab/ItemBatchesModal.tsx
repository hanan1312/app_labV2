import { Fragment, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useSkinConfig } from '../../lib/skinConfig';
import {
  batchStatusPillClass,
  batchStatusLabel,
  type BatchSubUnitsResponse,
  type WarehouseBatchRow,
} from './batchTypes';
import { printAllSubUnitLabels, printBatchLabel, printSubUnitLabel } from './batchLabel';

interface Props {
  itemId: number;
  itemName: string;
  isAdmin?: boolean;
  initialOpenBatchId?: number | null;
  onClose: () => void;
  onUpdated?: () => void;
}

export default function ItemBatchesModal({ itemId, itemName, isAdmin = false, initialOpenBatchId = null, onClose, onUpdated }: Props) {
  const { t } = useTranslations();
  const { skin } = useSkinConfig();
  const [batches, setBatches] = useState<WarehouseBatchRow[] | null>(null);
  const [error, setError] = useState(false);
  const [expandedBatchId, setExpandedBatchId] = useState<number | null>(initialOpenBatchId);
  const [subUnitsByBatch, setSubUnitsByBatch] = useState<Record<number, BatchSubUnitsResponse>>({});
  const [loadingSubsFor, setLoadingSubsFor] = useState<number | null>(null);

  // Admin inline edit of amount_per_scan
  const [editingStep, setEditingStep] = useState(false);
  const [stepDraft, setStepDraft] = useState('');
  const [savingStep, setSavingStep] = useState(false);

  async function fetchBatches() {
    try {
      const res = await apiFetch(`/api/warehouse/batches?item_id=${itemId}`);
      if (!res.ok) throw new Error('failed');
      const json: WarehouseBatchRow[] = await res.json();
      setBatches(json);
    } catch {
      setError(true);
    }
  }

  async function loadSubUnits(batchId: number) {
    setLoadingSubsFor(batchId);
    try {
      const res = await apiFetch(`/api/warehouse/batches/${batchId}/sub-units`);
      if (res.ok) {
        const data: BatchSubUnitsResponse = await res.json();
        setSubUnitsByBatch((prev) => ({ ...prev, [batchId]: data }));
      }
    } finally {
      setLoadingSubsFor(null);
    }
  }

  useEffect(() => {
    fetchBatches();
  }, [itemId]);

  useEffect(() => {
    if (initialOpenBatchId) {
      setExpandedBatchId(initialOpenBatchId);
      loadSubUnits(initialOpenBatchId);
    }
  }, [initialOpenBatchId]);

  function toggleSubUnits(batchId: number) {
    if (expandedBatchId === batchId) {
      setExpandedBatchId(null);
      return;
    }
    setExpandedBatchId(batchId);
    loadSubUnits(batchId);
  }

  async function saveAmountPerScan() {
    const val = parseFloat(stepDraft);
    if (!Number.isFinite(val) || val <= 0) {
      window.showAlert('Amount per scan must be greater than zero.', 'error');
      return;
    }
    setSavingStep(true);
    try {
      const res = await apiFetch(`/api/warehouse/${itemId}/amount-per-scan`, {
        method: 'PUT',
        body: JSON.stringify({ amount_per_scan: val }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        window.showAlert(`Amount per scan updated to ${val}!`, 'success');
        setEditingStep(false);
        await fetchBatches();
        if (expandedBatchId) await loadSubUnits(expandedBatchId);
        onUpdated?.();
      } else {
        window.showAlert(body.error || 'Failed to update amount per scan', 'error');
      }
    } finally {
      setSavingStep(false);
    }
  }

  function statusLabel(batch: WarehouseBatchRow): string {
    if (batch.status === 'exhausted' && (batch.sub_units_total || 0) > 0) {
      return 'Finished (Expired)';
    }
    return batchStatusLabel(batch, t, skin);
  }

  const firstTrackedBatch = batches?.find((b) => (b.sub_units_total || 0) > 0);
  const currentStep = firstTrackedBatch?.item_amount_per_scan ?? 0;
  const currentBottleTotal = firstTrackedBatch?.sub_unit_total_amount ?? 0;
  const consUnit = firstTrackedBatch?.consumption_unit || '';
  const currentAutoScans = currentBottleTotal > 0 && currentStep > 0 ? Math.ceil(currentBottleTotal / currentStep) : 0;
  const draftStepNum = parseFloat(stepDraft) || 0;
  const draftAutoScans = currentBottleTotal > 0 && draftStepNum > 0 ? Math.ceil(currentBottleTotal / draftStepNum) : 0;

  return (
    <div className="modal" style={{ display: 'block' }}>
      <div className="modal-content glass-panel" style={{ maxWidth: 960, maxHeight: '90vh', overflowY: 'auto' }}>
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
          <div>
            <h2 style={{ marginBottom: 5, color: 'var(--text)' }}>🏷 Boxes &amp; Batches — {itemName}</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>Sorted oldest expiry first — withdraw from the top (FEFO).</p>
          </div>

          {firstTrackedBatch && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.12)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
              }}
            >
              <span style={{ color: 'var(--muted)' }}>Bottle Scan Deduction:</span>
              {!editingStep ? (
                <>
                  <strong style={{ color: 'var(--gold)' }}>
                    {currentStep > 0 ? `${currentStep} ${consUnit}/scan` : 'Not set'}
                  </strong>
                  {currentAutoScans > 0 && (
                    <span style={{ color: 'var(--teal)', fontWeight: 'bold' }}>
                      ({currentAutoScans} scans/bottle)
                    </span>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '2px 8px', fontSize: 11, borderColor: 'var(--gold)', color: 'var(--gold)' }}
                      onClick={() => {
                        setStepDraft(currentStep > 0 ? String(currentStep) : '');
                        setEditingStep(true);
                      }}
                    >
                      ✏️ Edit
                    </button>
                  )}
                </>
              ) : (
                <>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    style={{ width: 80, padding: '3px 6px', fontSize: 12 }}
                    value={stepDraft}
                    onChange={(e) => setStepDraft(e.target.value)}
                  />
                  <span>{consUnit}</span>
                  {draftAutoScans > 0 && (
                    <span style={{ color: 'var(--teal)', fontWeight: 'bold' }}>
                      → {draftAutoScans} scans/bottle
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '3px 8px', fontSize: 11, background: 'var(--teal)', color: '#04121d' }}
                    disabled={savingStep}
                    onClick={saveAmountPerScan}
                  >
                    Save
                  </button>
                  <button type="button" className="btn ghost" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => setEditingStep(false)}>
                    Cancel
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div style={{ maxHeight: 540, overflowY: 'auto' }}>
          {batches === null ? (
            <p style={{ textAlign: 'center', padding: 20, color: 'var(--muted)' }}>Loading…</p>
          ) : error ? (
            <p style={{ textAlign: 'center', padding: 20, color: 'var(--danger)' }}>Failed to load batches.</p>
          ) : batches.length === 0 ? (
            <p style={{ textAlign: 'center', padding: 20, color: 'var(--muted)' }}>
              {t('alerts.empty_no_batches', 'No batches received yet — receive a delivered bill to create one.')}
            </p>
          ) : (
            <div className="table-container">
              <table style={{ width: '100%', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Box Barcode</th>
                    <th>Expiry</th>
                    <th>Contents / Remaining</th>
                    <th>Status</th>
                    <th>Received At</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => {
                    const color = `var(--${batchStatusPillClass(b, skin)})`;
                    const hasSubs = (b.sub_units_total || 0) > 0;
                    const isExpanded = expandedBatchId === b.id;
                    const subData = subUnitsByBatch[b.id];
                    return (
                      <Fragment key={b.id}>
                        <tr>
                          <td>
                            <div style={{ fontFamily: 'monospace', color: b.status === 'exhausted' ? 'var(--muted)' : 'var(--teal)', textDecoration: b.status === 'exhausted' ? 'line-through' : 'none' }}>
                              {b.barcode}
                            </div>
                            {b.box_label && <div style={{ fontSize: 11, color: 'var(--muted)' }}>{b.box_label}</div>}
                          </td>
                          <td style={{ color: b.is_expired ? 'var(--danger)' : 'var(--text)', fontWeight: b.is_expired ? 'bold' : 'normal' }}>
                            {b.expiry_date}
                          </td>
                          <td>
                            {hasSubs ? (
                              <div>
                                <strong>
                                  {b.sub_units_remaining} / {b.sub_units_total}
                                </strong>{' '}
                                <span style={{ color: 'var(--muted)' }}>{b.sub_unit_type || 'units'} left</span>
                                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                  {b.sub_unit_total_amount ? `${b.sub_unit_total_amount} ${b.consumption_unit || ''}` : ''}
                                  {b.package_unit ? ` (${b.package_unit})` : ''}
                                  {b.scans_count ? ` · ${b.scans_count} box scan(s)` : ''}
                                </div>
                              </div>
                            ) : (
                              <div>
                                <strong>
                                  {b.quantity_remaining} / {b.quantity_received}
                                </strong>{' '}
                                <span style={{ fontSize: 11, color: 'var(--muted)' }}>{b.unit || ''}</span>
                              </div>
                            )}
                            {b.finished_memo && (
                              <div style={{ marginTop: 4, fontSize: 11, color: 'var(--warn)' }}>{b.finished_memo}</div>
                            )}
                          </td>
                          <td>
                            <span className="pill" style={{ color, border: `1px solid ${color}`, background: 'transparent' }}>
                              {statusLabel(b)}
                            </span>
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: 11 }}>{window.formatCairoDateTime(b.received_at, false)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {(b.sub_units_generated || 0) > 0 && (
                              <button
                                type="button"
                                className="btn ghost"
                                style={{ padding: '4px 8px', fontSize: 11, marginRight: 5, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                                onClick={() => toggleSubUnits(b.id)}
                              >
                                🧪 {isExpanded ? 'Hide' : 'Show'} {b.sub_unit_type || 'Units'} ({b.sub_units_generated})
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ padding: '4px 8px', fontSize: 11 }}
                              onClick={() => {
                                const sub = hasSubs
                                  ? `${b.box_label || 'Box'} · ${b.sub_units_total} ${b.sub_unit_type || 'units'} (${b.sub_unit_total_amount || ''} ${b.consumption_unit || ''})`
                                  : undefined;
                                printBatchLabel(b.barcode, b.item_name, b.expiry_date, sub);
                              }}
                            >
                              🖨️ Box Label
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr>
                            <td colSpan={6} style={{ background: 'rgba(0,0,0,0.22)', padding: 12 }}>
                              {loadingSubsFor === b.id && !subData ? (
                                <div style={{ color: 'var(--muted)', textAlign: 'center', padding: 10 }}>Loading bottle barcodes…</div>
                              ) : subData && subData.sub_units.length > 0 ? (
                                <div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                                    <div style={{ fontSize: 12 }}>
                                      <strong>🧪 Individual {subData.sub_unit_type || 'Sub-Unit'} Barcodes</strong>{' '}
                                      <span style={{ color: 'var(--muted)' }}>
                                        — {subData.sub_units.filter((s) => s.status === 'active').length} active,{' '}
                                        {subData.sub_units.filter((s) => s.status === 'exhausted').length} finished
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="btn ghost"
                                      style={{ padding: '4px 10px', fontSize: 11, borderColor: 'var(--gold)', color: 'var(--gold)' }}
                                      onClick={() => printAllSubUnitLabels(subData.sub_units, b.item_name, b.barcode, b.expiry_date)}
                                    >
                                      🖨️ Print All {subData.sub_units.length} Labels
                                    </button>
                                  </div>
                                  <table style={{ width: '100%', fontSize: 11 }}>
                                    <thead>
                                      <tr>
                                        <th>#</th>
                                        <th>Bottle Barcode</th>
                                        <th>Remaining Amount</th>
                                        <th>Scans</th>
                                        <th>Status</th>
                                        <th style={{ textAlign: 'right' }}>Label</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {subData.sub_units.map((su) => {
                                        const pct = su.total_amount > 0 ? Math.max(0, Math.min(100, (su.remaining_amount / su.total_amount) * 100)) : 0;
                                        const suColor =
                                          su.status === 'exhausted' || su.status === 'disposed'
                                            ? 'var(--muted)'
                                            : su.is_expired
                                              ? 'var(--danger)'
                                              : 'var(--ok)';
                                        return (
                                          <tr key={su.id}>
                                            <td>#{su.unit_index}</td>
                                            <td
                                              style={{
                                                fontFamily: 'monospace',
                                                color: su.status === 'exhausted' ? 'var(--muted)' : 'var(--teal)',
                                                textDecoration: su.status === 'exhausted' ? 'line-through' : 'none',
                                              }}
                                            >
                                              {su.barcode}
                                            </td>
                                            <td>
                                              <div>
                                                <strong>
                                                  {su.remaining_amount} / {su.total_amount}
                                                </strong>{' '}
                                                {su.consumption_unit}
                                              </div>
                                              {su.total_amount > 0 && (
                                                <div style={{ width: 120, height: 5, background: 'rgba(255,255,255,0.1)', borderRadius: 3, marginTop: 3 }}>
                                                  <div
                                                    style={{
                                                      width: `${pct}%`,
                                                      height: '100%',
                                                      borderRadius: 3,
                                                      background: pct <= 15 ? 'var(--danger)' : pct <= 40 ? 'var(--warn)' : 'var(--teal)',
                                                    }}
                                                  />
                                                </div>
                                              )}
                                              {su.finished_memo && (
                                                <div style={{ color: 'var(--warn)', marginTop: 3 }}>{su.finished_memo}</div>
                                              )}
                                            </td>
                                            <td>
                                              <strong>{su.scans_count}</strong>
                                              {su.total_scans_est > 0 ? ` / ${su.total_scans_est} scans` : ' scans'}
                                              {su.status === 'active' && su.scans_remaining_est > 0 && (
                                                <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                                                  {su.scans_remaining_est} left
                                                </div>
                                              )}
                                            </td>
                                            <td>
                                              <span className="pill" style={{ color: suColor, border: `1px solid ${suColor}`, background: 'transparent' }}>
                                                {su.status === 'exhausted'
                                                  ? 'Finished (Expired)'
                                                  : su.is_expired
                                                    ? '🚩 Expired'
                                                    : su.status === 'disposed'
                                                      ? 'Disposed'
                                                      : 'Active'}
                                              </span>
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                              <button
                                                type="button"
                                                className="btn ghost"
                                                style={{ padding: '2px 7px', fontSize: 11 }}
                                                onClick={() => printSubUnitLabel(su, b.item_name, subData.sub_units.length)}
                                              >
                                                🖨️ Print
                                              </button>
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              ) : (
                                <div style={{ color: 'var(--muted)', textAlign: 'center', padding: 8 }}>No individual sub-units generated for this batch.</div>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
