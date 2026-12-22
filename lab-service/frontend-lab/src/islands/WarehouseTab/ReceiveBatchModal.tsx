import { useMemo, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import type { WarehouseBillRow } from './billTypes';
import type { WarehouseSubUnitRow } from './batchTypes';
import { batchBarcodeImage, printAllSubUnitLabels, printBatchLabel, printSubUnitLabel } from './batchLabel';

interface Props {
  bill: WarehouseBillRow;
  onClose: () => void;
  onReceived: () => void;
}

interface ReceivedBoxSummary {
  batch_id: number;
  barcode: string;
  box_label: string;
  item_name: string;
  expiry_date: string;
  sub_unit_type: string;
  package_unit: string;
  sub_unit_total_amount: number;
  consumption_unit: string;
  sub_units_total: number;
  amount_per_scan: number;
  sub_units: WarehouseSubUnitRow[];
}

interface ReceivedBatch {
  barcode: string;
  item_name: string;
  expiry_date: string;
  has_sub_units?: boolean;
  sub_unit_type?: string;
  package_unit?: string;
  sub_unit_total_amount?: number;
  consumption_unit?: string;
  sub_units_total?: number;
  amount_per_scan?: number;
  sub_units?: WarehouseSubUnitRow[];
  batches?: ReceivedBoxSummary[];
}

export default function ReceiveBatchModal({ bill, onClose, onReceived }: Props) {
  const { t } = useTranslations();
  const [quantity, setQuantity] = useState(String(bill.ordered_stock));
  const [expiryDate, setExpiryDate] = useState('');

  // Pre-fill box & bottle/sub-unit metadata from the item's definition (editable on receipt)
  const [subUnitType, setSubUnitType] = useState(bill.item_sub_unit_type || '');
  const [subUnitsPerBox, setSubUnitsPerBox] = useState(
    bill.item_sub_units_per_box && bill.item_sub_units_per_box > 1 ? String(bill.item_sub_units_per_box) : ''
  );
  const [packageUnit, setPackageUnit] = useState(bill.item_package_unit || '');
  const [subUnitTotalAmount, setSubUnitTotalAmount] = useState(
    bill.item_sub_unit_total_amount ? String(bill.item_sub_unit_total_amount) : ''
  );
  const [consumptionUnit, setConsumptionUnit] = useState(bill.item_consumption_unit || '');

  const [submitting, setSubmitting] = useState(false);
  const [received, setReceived] = useState<ReceivedBatch | null>(null);
  const [selectedBoxIdx, setSelectedBoxIdx] = useState(0);

  const activeBox = useMemo<ReceivedBoxSummary | null>(() => {
    if (!received) return null;
    if (received.batches && received.batches.length > 0) {
      return received.batches[selectedBoxIdx] || received.batches[0];
    }
    return null;
  }, [received, selectedBoxIdx]);

  const barcodeImgSrc = useMemo(() => {
    if (!received) return null;
    const code = activeBox ? activeBox.barcode : received.barcode;
    return batchBarcodeImage(code);
  }, [received, activeBox]);

  const parsedQty = parseInt(quantity, 10) || 0;
  const parsedCountPerBox = parseInt(subUnitsPerBox, 10) || 0;
  const parsedAmt = parseFloat(subUnitTotalAmount) || 0;
  const itemStep = Number(bill.item_amount_per_scan || 0);
  const autoScansPerBottle = parsedAmt > 0 && itemStep > 0 ? Math.ceil(parsedAmt / itemStep) : 0;
  const willTrackBottles = Boolean(
    parsedCountPerBox > 0 && (subUnitType.trim() || parsedCountPerBox > 1 || parsedAmt > 0)
  );

  async function handleSubmit() {
    if (!expiryDate) {
      window.showAlert(t('alerts.expiry_date_required', 'Expiry date is required.'), 'error');
      return;
    }
    const qty = parseInt(quantity, 10) || 0;
    if (qty <= 0) {
      window.showAlert(t('alerts.quantity_must_be_positive', 'Quantity received must be greater than zero.'), 'error');
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        expiry_date: expiryDate,
        quantity_received: qty,
        sub_unit_type: subUnitType.trim(),
        package_unit: packageUnit.trim(),
        sub_unit_total_amount: parsedAmt,
        consumption_unit: consumptionUnit.trim(),
        sub_units_per_box: parsedCountPerBox,
      };
      const res = await apiFetch(`/api/warehouse/bills/${bill.id}/receive`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      if (res.ok && body.success) {
        setReceived({
          barcode: body.barcode,
          item_name: body.item_name,
          expiry_date: body.expiry_date,
          has_sub_units: body.has_sub_units,
          sub_unit_type: body.sub_unit_type,
          package_unit: body.package_unit,
          sub_unit_total_amount: body.sub_unit_total_amount,
          consumption_unit: body.consumption_unit,
          sub_units_total: body.sub_units_total,
          amount_per_scan: body.amount_per_scan,
          sub_units: body.sub_units || [],
          batches: body.batches || [],
        });
        setSelectedBoxIdx(0);
        onReceived();
      } else {
        window.showAlert(body.error || t('alerts.batch_receive_failed', 'Failed to receive batch'), 'error');
      }
    } catch {
      window.showAlert(t('alerts.batch_receive_error', 'Error receiving batch'), 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal" style={{ display: 'block' }}>
      <div className="modal-content glass-panel" style={{ maxWidth: received?.has_sub_units ? 760 : 580, maxHeight: '90vh', overflowY: 'auto' }}>
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <h2 style={{ marginBottom: 5, color: 'var(--text)' }}>📥 Receive into Warehouse</h2>
        <p style={{ color: 'var(--muted)', marginBottom: 18, fontSize: 13 }}>
          {bill.item_name} — {bill.ordered_stock} {bill.unit || ''} ordered
        </p>

        {!received ? (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 15 }}>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>
                  Quantity Received ({bill.unit || 'Boxes'})
                </label>
                <input type="number" min={1} style={{ width: '100%', marginTop: 5 }} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>Box Expiry Date</label>
                <input type="date" required style={{ width: '100%', marginTop: 5 }} value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
              </div>
            </div>

            {/* Box contents / sub-unit (bottles) details */}
            <div
              style={{
                padding: 14,
                borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.12)',
                background: 'rgba(255,255,255,0.03)',
                marginBottom: 16,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <strong style={{ fontSize: 13, color: 'var(--teal)' }}>📦 Box Contents &amp; Individual Barcodes</strong>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>Leave blank for simple single-barcode batch</span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Type of Items Inside Box</label>
                  <input
                    type="text"
                    placeholder="e.g. bottles"
                    style={{ width: '100%', marginTop: 4 }}
                    value={subUnitType}
                    onChange={(e) => setSubUnitType(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Count of Bottles / Units per Box</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    placeholder="e.g. 12"
                    style={{ width: '100%', marginTop: 4 }}
                    value={subUnitsPerBox}
                    onChange={(e) => setSubUnitsPerBox(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Each Bottle Unit</label>
                  <input
                    type="text"
                    placeholder="e.g. Litre"
                    style={{ width: '100%', marginTop: 4 }}
                    value={packageUnit}
                    onChange={(e) => setPackageUnit(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Amount Inside Each Bottle</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="e.g. 1000"
                    style={{ width: '100%', marginTop: 4 }}
                    value={subUnitTotalAmount}
                    onChange={(e) => setSubUnitTotalAmount(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Consumption Unit</label>
                  <input
                    type="text"
                    placeholder="e.g. ml"
                    style={{ width: '100%', marginTop: 4 }}
                    value={consumptionUnit}
                    onChange={(e) => setConsumptionUnit(e.target.value)}
                  />
                </div>
              </div>

              {itemStep > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
                  <div>
                    <label style={{ color: 'var(--gold)', fontSize: 11, textTransform: 'uppercase' }}>
                      Each Scan Takes (From Item)
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={`${itemStep} ${consumptionUnit || ''}`.trim()}
                      style={{ width: '100%', marginTop: 4, opacity: 0.85, cursor: 'default' }}
                    />
                  </div>
                  <div>
                    <label style={{ color: 'var(--teal)', fontSize: 11, textTransform: 'uppercase' }}>
                      Total Scans per Bottle (Auto-Calculated)
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={autoScansPerBottle > 0 ? `${autoScansPerBottle} scans (${parsedAmt} ÷ ${itemStep})` : '—'}
                      style={{
                        width: '100%',
                        marginTop: 4,
                        background: 'rgba(20,184,166,0.12)',
                        border: '1px solid rgba(20,184,166,0.35)',
                        color: 'var(--teal)',
                        fontWeight: 'bold',
                        cursor: 'default',
                      }}
                    />
                  </div>
                </div>
              )}

              {willTrackBottles && (
                <div
                  style={{
                    marginTop: 12,
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: 'rgba(20,184,166,0.1)',
                    border: '1px solid rgba(20,184,166,0.28)',
                    fontSize: 12,
                  }}
                >
                  🏷️ Will generate <strong>{parsedQty} Box Barcode{parsedQty > 1 ? 's' : ''}</strong> ({parsedCountPerBox}{' '}
                  {subUnitType || 'units'} per box — each scan takes 1) +{' '}
                  <strong>{parsedQty * parsedCountPerBox} Individual {subUnitType || 'Unit'} Barcodes</strong>
                  {parsedAmt > 0 ? ` (${parsedAmt} ${consumptionUnit || ''} each)` : ''}.
                  {itemStep > 0 && autoScansPerBottle > 0 ? (
                    <>
                      {' '}Each bottle barcode deducts <strong>{itemStep} {consumptionUnit || ''}</strong>/scan →{' '}
                      <strong style={{ color: 'var(--teal)' }}>{autoScansPerBottle} scans per bottle</strong> (auto-calculated).
                    </>
                  ) : itemStep > 0 ? (
                    <>
                      {' '}Bottle scan deducts <strong>{itemStep} {consumptionUnit || ''}</strong>/scan.
                    </>
                  ) : null}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
              <button
                type="button"
                className="btn"
                style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' }}
                onClick={handleSubmit}
                disabled={submitting}
              >
                ✅ Receive &amp; Generate Barcodes
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p style={{ color: 'var(--ok)', fontWeight: 'bold', textAlign: 'center', marginBottom: 12 }}>
              ✅ {received.batches && received.batches.length > 1 ? `${received.batches.length} boxes` : 'Batch'} received into warehouse!
            </p>

            {/* Box tabs if multiple boxes were received */}
            {received.batches && received.batches.length > 1 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center', marginBottom: 12 }}>
                {received.batches.map((bx, idx) => (
                  <button
                    key={bx.batch_id}
                    type="button"
                    className="btn ghost"
                    style={{
                      padding: '4px 10px',
                      fontSize: 12,
                      borderColor: idx === selectedBoxIdx ? 'var(--teal)' : 'rgba(255,255,255,0.15)',
                      color: idx === selectedBoxIdx ? 'var(--teal)' : 'var(--muted)',
                    }}
                    onClick={() => setSelectedBoxIdx(idx)}
                  >
                    📦 {bx.box_label}
                  </button>
                ))}
              </div>
            )}

            {/* Box Barcode Display */}
            <div style={{ textAlign: 'center', padding: 14, borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)' }}>
              <div style={{ fontSize: 12, color: 'var(--teal)', fontWeight: 'bold', marginBottom: 6 }}>
                📦 BOX BARCODE {activeBox?.box_label ? `— ${activeBox.box_label}` : ''}
                {activeBox?.sub_units_total
                  ? ` (${activeBox.sub_units_total} ${activeBox.sub_unit_type || 'units'} · 1 scan = 1 taken)`
                  : ''}
              </div>
              <div style={{ background: 'white', padding: 12, borderRadius: 6, margin: '8px 0 12px', display: 'inline-block' }}>
                <img src={barcodeImgSrc ?? undefined} style={{ display: 'block' }} alt={activeBox?.barcode || received.barcode} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    const bx = activeBox;
                    const sub = bx
                      ? `${bx.box_label} · ${bx.sub_units_total} ${bx.sub_unit_type} (${bx.sub_unit_total_amount} ${bx.consumption_unit} each)`
                      : undefined;
                    printBatchLabel(bx?.barcode || received.barcode, received.item_name, received.expiry_date, sub);
                  }}
                >
                  🖨️ Print Box Label
                </button>
                {activeBox && activeBox.sub_units.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    style={{ background: 'var(--gold)', color: '#04121d', fontWeight: 'bold' }}
                    onClick={() => printAllSubUnitLabels(activeBox.sub_units, received.item_name, activeBox.barcode, received.expiry_date)}
                  >
                    🖨️ Print All {activeBox.sub_units.length} {activeBox.sub_unit_type || 'Unit'} Labels
                  </button>
                )}
              </div>
            </div>

            {/* Individual Bottle / Sub-unit Barcodes List */}
            {activeBox && activeBox.sub_units.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <div style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                  🧪 Individual {activeBox.sub_unit_type || 'Sub-Unit'} Barcodes ({activeBox.sub_units.length})
                </div>
                <div className="table-container" style={{ maxHeight: 240, overflowY: 'auto' }}>
                  <table style={{ width: '100%', fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Barcode</th>
                        <th>Volume / Amount</th>
                        <th>Est. Scans</th>
                        <th style={{ textAlign: 'right' }}>Label</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeBox.sub_units.map((su) => (
                        <tr key={su.id}>
                          <td>#{su.unit_index}</td>
                          <td style={{ fontFamily: 'monospace', color: 'var(--teal)' }}>{su.barcode}</td>
                          <td>
                            {su.total_amount > 0 ? `${su.total_amount} ${su.consumption_unit}` : '—'}
                            {su.package_unit ? ` (${su.package_unit})` : ''}
                          </td>
                          <td>
                            {su.total_scans_est > 0 ? (
                              <span>
                                <strong style={{ color: 'var(--teal)' }}>{su.total_scans_est} scans</strong>{' '}
                                <span style={{ color: 'var(--muted)' }}>({su.amount_per_scan} {su.consumption_unit}/scan)</span>
                              </span>
                            ) : (
                              'Set amt/scan'
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              onClick={() => printSubUnitLabel(su, received.item_name, activeBox.sub_units.length)}
                            >
                              🖨️ Print
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
