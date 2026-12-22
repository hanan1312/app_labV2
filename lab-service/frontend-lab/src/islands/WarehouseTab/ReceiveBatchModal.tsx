import { useMemo, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import type { WarehouseBillRow } from './billTypes';
import type { WarehouseSubUnitRow } from './batchTypes';
import { batchBarcodeImage, printAllSubUnitLabels, printBatchLabel, printSubUnitLabel } from './batchLabel';
import CustomSelectWithAdd from './CustomSelectWithAdd';

const SUB_UNIT_TYPE_OPTIONS = ['bottles', 'vials', 'tubes', 'strips', 'kits', 'packs', 'ampoules', 'cartridges'];
const COUNT_PER_BOX_OPTIONS = ['2', '4', '6', '10', '12', '20', '24', '50', '100'];
const PACKAGE_UNIT_OPTIONS = ['Litre', 'L', 'ml', 'kg', 'g', 'pcs', 'tests'];
const CONSUMPTION_UNIT_OPTIONS = ['ml', 'µl', 'L', 'g', 'mg', 'tests', 'pcs'];
const SCAN_AMOUNT_OPTIONS = ['1', '2', '5', '10', '20', '25', '50', '100'];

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
  const { isAdmin } = useCurrentUser();
  const existingItemStep = Number(bill.item_amount_per_scan || 0);
  const canEditScanStep = isAdmin || existingItemStep <= 0;

  const [quantity, setQuantity] = useState(String(bill.ordered_stock));
  const [expiryDate, setExpiryDate] = useState('');

  // Pre-fill box & bottle/sub-unit metadata from the item's definition (editable on receipt)
  const initialHasSubUnits = Boolean(
    (bill.item_sub_units_per_box && bill.item_sub_units_per_box > 1) ||
      (bill.item_sub_unit_type || '').trim() ||
      (bill.item_sub_unit_total_amount || 0) > 0
  );
  const [trackSubUnits, setTrackSubUnits] = useState(initialHasSubUnits);
  const [subUnitType, setSubUnitType] = useState(bill.item_sub_unit_type || 'bottles');
  const [subUnitsPerBox, setSubUnitsPerBox] = useState(
    bill.item_sub_units_per_box && bill.item_sub_units_per_box > 1 ? String(bill.item_sub_units_per_box) : '12'
  );
  const [packageUnit, setPackageUnit] = useState(bill.item_package_unit || 'Litre');
  const [subUnitTotalAmount, setSubUnitTotalAmount] = useState(
    bill.item_sub_unit_total_amount ? String(bill.item_sub_unit_total_amount) : ''
  );
  const [consumptionUnit, setConsumptionUnit] = useState(bill.item_consumption_unit || 'ml');
  const [amountPerScan, setAmountPerScan] = useState(
    existingItemStep > 0 ? String(existingItemStep) : ''
  );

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
  const parsedCountPerBox = trackSubUnits ? (parseInt(subUnitsPerBox, 10) || 0) : 0;
  const parsedAmt = trackSubUnits ? (parseFloat(subUnitTotalAmount) || 0) : 0;
  const parsedStep = trackSubUnits ? (parseFloat(amountPerScan) || 0) : 0;
  const effectiveStep = parsedStep > 0 ? parsedStep : existingItemStep;
  const autoScansPerBottle = parsedAmt > 0 && effectiveStep > 0 ? Math.ceil(parsedAmt / effectiveStep) : 0;
  const willTrackBottles = Boolean(trackSubUnits && parsedCountPerBox > 0);
  const cleanUnitType = (subUnitType || 'bottles').trim();
  const singularUnitType = cleanUnitType.replace(/s$/i, '') || 'unit';
  // Clean up any accidentally pasted leading numbers in consumptionUnit (e.g. "10 ml" -> "ml")
  const cleanMeasureUnit = (consumptionUnit || '').replace(/^\d+(?:\.\d+)?\s*/, '').trim();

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
        sub_unit_type: trackSubUnits ? cleanUnitType : '',
        package_unit: trackSubUnits ? packageUnit.trim() : '',
        sub_unit_total_amount: trackSubUnits ? parsedAmt : 0,
        consumption_unit: trackSubUnits ? cleanMeasureUnit : '',
        sub_units_per_box: trackSubUnits ? parsedCountPerBox : 0,
        amount_per_scan: trackSubUnits ? effectiveStep : 0,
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
      <div className="modal-content glass-panel" style={{ width: '94vw', maxWidth: received?.has_sub_units ? 820 : 720, maxHeight: '90vh', overflowY: 'auto' }}>
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <h2 style={{ marginBottom: 5, color: 'var(--text)' }}>📥 Receive into Warehouse</h2>
        <p style={{ color: 'var(--muted)', marginBottom: 16, fontSize: 13 }}>
          <strong>{bill.item_name}</strong> — {bill.ordered_stock} {bill.unit || 'units'} ordered
        </p>

        {!received ? (
          <div>
            {/* STEP 1: Basic Delivery Details */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>
                  1. Quantity Received ({bill.unit || 'Boxes'})
                </label>
                <input
                  type="number"
                  min={1}
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 7, background: 'var(--bg-2)', color: 'var(--text)', border: '1px solid var(--border-strong)' }}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>
                  2. Expiry Date *
                </label>
                <input
                  type="date"
                  required
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 7, background: 'var(--bg-2)', color: 'var(--text)', border: '1px solid var(--border-strong)' }}
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                />
              </div>
            </div>

            {/* STEP 2: Simple vs Individual Bottles Mode Toggle */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 8 }}>
                3. How should barcodes be tracked for this delivery?
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setTrackSubUnits(false)}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    textAlign: 'left',
                    cursor: 'pointer',
                    background: !trackSubUnits ? 'rgba(45, 212, 191, 0.14)' : 'var(--bg-2)',
                    border: !trackSubUnits ? '1.5px solid var(--teal)' : '1px solid var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>📦 Simple Batch (Box Only)</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                    Creates 1 barcode for the received stock — best for gloves, syringes, or simple items.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setTrackSubUnits(true)}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    textAlign: 'left',
                    cursor: 'pointer',
                    background: trackSubUnits ? 'rgba(45, 212, 191, 0.14)' : 'var(--bg-2)',
                    border: trackSubUnits ? '1.5px solid var(--teal)' : '1px solid var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>🧪 Boxes + Individual Bottles / Units</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                    Tracks each box AND each bottle/vial inside it with separate scan barcodes.
                  </div>
                </button>
              </div>
            </div>

            {/* STEP 3: Simplified Dropdown Fields (only shown when tracking individual bottles/units) */}
            {trackSubUnits && (
              <div
                style={{
                  padding: 16,
                  borderRadius: 10,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--subpanel-bg)',
                  marginBottom: 16,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, marginBottom: 12 }}>
                  <div>
                    <label style={{ color: 'var(--muted)', fontSize: 11.5, fontWeight: 600 }}>
                      What is inside each box?
                    </label>
                    <CustomSelectWithAdd
                      storageKey="wh_custom_subunit_types"
                      defaultOptions={SUB_UNIT_TYPE_OPTIONS}
                      value={subUnitType}
                      onChange={setSubUnitType}
                      placeholder="Select item type..."
                      addPlaceholder="e.g. canisters, pouches..."
                    />
                  </div>
                  <div>
                    <label style={{ color: 'var(--muted)', fontSize: 11.5, fontWeight: 600 }}>
                      How many {cleanUnitType} per box?
                    </label>
                    <CustomSelectWithAdd
                      storageKey="wh_custom_counts_per_box"
                      defaultOptions={COUNT_PER_BOX_OPTIONS}
                      value={subUnitsPerBox}
                      onChange={setSubUnitsPerBox}
                      placeholder="Select count..."
                      addPlaceholder="e.g. 16"
                      inputType="number"
                    />
                  </div>
                  <div>
                    <label style={{ color: 'var(--muted)', fontSize: 11.5, fontWeight: 600 }}>
                      Package Label of each {singularUnitType}
                    </label>
                    <CustomSelectWithAdd
                      storageKey="wh_custom_package_units"
                      defaultOptions={PACKAGE_UNIT_OPTIONS}
                      value={packageUnit}
                      onChange={setPackageUnit}
                      placeholder="Select size unit..."
                      addPlaceholder="e.g. Gallon, Box..."
                    />
                  </div>
                </div>

                {/* MATERIAL INSIDE EACH BOTTLE + PER-SCAN DEDUCTION */}
                <div
                  style={{
                    padding: 12,
                    borderRadius: 9,
                    background: 'var(--bg-2)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--gold)', marginBottom: 4 }}>
                    🧪 Material Inside Each {singularUnitType} &amp; Per-Scan Usage
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 10, lineHeight: 1.45 }}>
                    Choose the <strong>Measure Unit</strong> of the material inside each {singularUnitType} (e.g. <code>ml</code>) and how much{' '}
                    <strong>each scan of the {singularUnitType}&apos;s barcode deducts</strong> (e.g. <code>10 ml</code>). When all scans are used up, the{' '}
                    {singularUnitType} finishes, its barcode expires, and a notification is sent to the user &amp; Admin.
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                    <div>
                      <label style={{ color: 'var(--muted)', fontSize: 11.5, fontWeight: 600 }}>
                        Total Quantity per {singularUnitType}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        placeholder="e.g. 1000"
                        style={{
                          width: '100%',
                          marginTop: 4,
                          padding: '8px 10px',
                          borderRadius: 6,
                          border: '1px solid var(--border-strong)',
                          background: 'var(--bg)',
                          color: 'var(--text)',
                          fontSize: 13,
                        }}
                        value={subUnitTotalAmount}
                        onChange={(e) => setSubUnitTotalAmount(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ color: 'var(--muted)', fontSize: 11.5, fontWeight: 600 }}>
                        Measure Unit (material inside)
                      </label>
                      <CustomSelectWithAdd
                        storageKey="wh_custom_consumption_units"
                        defaultOptions={CONSUMPTION_UNIT_OPTIONS}
                        value={cleanMeasureUnit}
                        onChange={setConsumptionUnit}
                        placeholder="Select unit..."
                        addPlaceholder="e.g. drops, doses..."
                      />
                    </div>
                    <div>
                      <label style={{ color: 'var(--gold)', fontSize: 11.5, fontWeight: 700 }}>
                        Quantity per {singularUnitType} Scan ({cleanMeasureUnit || 'unit'}) {!canEditScanStep && '🔒'}
                      </label>
                      {canEditScanStep ? (
                        <CustomSelectWithAdd
                          storageKey="wh_custom_scan_amounts"
                          defaultOptions={SCAN_AMOUNT_OPTIONS}
                          value={amountPerScan}
                          onChange={setAmountPerScan}
                          placeholder="e.g. 10"
                          addPlaceholder={`Custom amount in ${cleanMeasureUnit || 'units'}...`}
                          inputType="number"
                        />
                      ) : (
                        <input
                          type="text"
                          readOnly
                          title="Already configured by Admin — Admin can edit this anytime"
                          value={`${effectiveStep} ${cleanMeasureUnit}`.trim()}
                          style={{
                            width: '100%',
                            marginTop: 4,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--border)',
                            background: 'var(--bg)',
                            color: 'var(--text)',
                            opacity: 0.78,
                            cursor: 'not-allowed',
                            fontSize: 13,
                          }}
                        />
                      )}
                    </div>
                  </div>

                  {/* AUTO-CALCULATED SCANS TO FINISH & EXPIRE BARCODE */}
                  <div
                    style={{
                      marginTop: 12,
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: autoScansPerBottle > 0 ? 'rgba(20,184,166,0.12)' : 'rgba(245,158,11,0.1)',
                      border: `1px solid ${autoScansPerBottle > 0 ? 'rgba(20,184,166,0.4)' : 'rgba(245,158,11,0.35)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    {autoScansPerBottle > 0 ? (
                      <>
                        <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.5 }}>
                          <div style={{ fontWeight: 700, color: 'var(--teal)' }}>
                            🔢 Auto-Calculated: {autoScansPerBottle.toLocaleString()} scans finish each {singularUnitType} ({parsedAmt.toLocaleString()} {cleanMeasureUnit} ÷ {effectiveStep} {cleanMeasureUnit}/scan)
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                            Each barcode scan takes <strong>{effectiveStep} {cleanMeasureUnit}</strong>. After{' '}
                            <strong style={{ color: 'var(--text)' }}>{autoScansPerBottle.toLocaleString()} scans</strong> (total{' '}
                            <strong>{parsedAmt.toLocaleString()} {cleanMeasureUnit}</strong>), the {singularUnitType} finishes, its barcode{' '}
                            <strong>expires</strong>, and a notification is sent to the <strong>User &amp; Admin</strong>.
                          </div>
                        </div>
                        <div
                          style={{
                            padding: '6px 12px',
                            borderRadius: 999,
                            background: 'var(--teal)',
                            color: '#04121d',
                            fontWeight: 800,
                            fontSize: 13,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {autoScansPerBottle.toLocaleString()} scans / {singularUnitType}
                        </div>
                      </>
                    ) : (
                      <div style={{ fontSize: 12, color: 'var(--warn)' }}>
                        💡 Enter <strong>Total Quantity per {singularUnitType}</strong> (e.g. <code>1000</code>) and{' '}
                        <strong>Quantity per {singularUnitType} Scan</strong> (e.g. <code>10 {cleanMeasureUnit || 'ml'}</code>) to auto-calculate how many scans finish each {singularUnitType} and expire its barcode.
                      </div>
                    )}
                  </div>
                </div>

                {/* CRYSTAL-CLEAR BARCODE GENERATION SUMMARY */}
                {willTrackBottles && parsedQty > 0 && (
                  <div
                    style={{
                      marginTop: 14,
                      padding: 12,
                      borderRadius: 10,
                      background: 'rgba(20, 184, 166, 0.1)',
                      border: '1px solid rgba(20, 184, 166, 0.35)',
                      fontSize: 12.5,
                      lineHeight: 1.55,
                    }}
                  >
                    <div style={{ fontWeight: 700, color: 'var(--teal)', marginBottom: 6 }}>
                      🏷️ Barcodes That Will Be Generated:
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, color: 'var(--text)' }}>
                      <div>
                        • <strong>Box Barcodes:</strong>{' '}
                        <strong style={{ color: 'var(--teal)' }}>{parsedQty}</strong> barcode{parsedQty > 1 ? 's' : ''} —{' '}
                        1 per box (each box holds <strong>{parsedCountPerBox} {cleanUnitType}</strong>; each box scan takes <strong>1 {singularUnitType}</strong> and expires after <strong>{parsedCountPerBox} scans</strong>).
                      </div>
                      <div>
                        • <strong>Individual {cleanUnitType} Barcodes:</strong>{' '}
                        <strong style={{ color: 'var(--teal)' }}>{parsedQty * parsedCountPerBox}</strong> barcodes{' '}
                        ({parsedQty} box{parsedQty > 1 ? 'es' : ''} × {parsedCountPerBox} {cleanUnitType})
                        {parsedAmt > 0 && (
                          <>
                            {' '}— each {singularUnitType} holds <strong>{parsedAmt.toLocaleString()} {cleanMeasureUnit}</strong>
                          </>
                        )}
                        {effectiveStep > 0 && autoScansPerBottle > 0 ? (
                          <>
                            {' '}· each scan deducts <strong>{effectiveStep} {cleanMeasureUnit}</strong> → finishes &amp; barcode expires after{' '}
                            <strong style={{ color: 'var(--teal)' }}>{autoScansPerBottle.toLocaleString()} scans</strong> (total{' '}
                            <strong>{parsedAmt.toLocaleString()} {cleanMeasureUnit}</strong>) with notification to User &amp; Admin.
                          </>
                        ) : effectiveStep > 0 ? (
                          <>
                            {' '}· each scan deducts <strong>{effectiveStep} {cleanMeasureUnit}</strong>.
                          </>
                        ) : (
                          '.'
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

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
