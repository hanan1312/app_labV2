import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';

export interface WarehouseItemRow {
  id: number;
  name: string;
  category: string;
  quantity: number;
  critical_level: number;
  unit: string;
  sub_unit_type?: string;
  sub_units_per_box?: number;
  package_unit?: string;
  sub_unit_total_amount?: number;
  consumption_unit?: string;
  amount_per_scan?: number;
  calculated_scans_per_unit?: number;
  updated_at?: string;
  has_expired_batch: boolean;
}

interface Props {
  editingItem: WarehouseItemRow | null;
  categories: string[];
  isAdmin?: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export default function ItemModal({ editingItem, categories, isAdmin = false, onClose, onSaved }: Props) {
  const { t } = useTranslations();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [quantity, setQuantity] = useState('0');
  const [criticalLevel, setCriticalLevel] = useState('5');
  const [unit, setUnit] = useState('');

  // Box & sub-unit (bottle) barcode consumption metadata
  const [subUnitType, setSubUnitType] = useState('');
  const [subUnitsPerBox, setSubUnitsPerBox] = useState('1');
  const [packageUnit, setPackageUnit] = useState('');
  const [subUnitTotalAmount, setSubUnitTotalAmount] = useState('');
  const [consumptionUnit, setConsumptionUnit] = useState('');
  const [amountPerScan, setAmountPerScan] = useState('');

  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editingItem) {
      setName(editingItem.name);
      setCategory(editingItem.category);
      setQuantity(String(editingItem.quantity));
      setCriticalLevel(String(editingItem.critical_level || 5));
      setUnit(editingItem.unit || '');
      setSubUnitType(editingItem.sub_unit_type || '');
      setSubUnitsPerBox(String(editingItem.sub_units_per_box || 1));
      setPackageUnit(editingItem.package_unit || '');
      setSubUnitTotalAmount(editingItem.sub_unit_total_amount ? String(editingItem.sub_unit_total_amount) : '');
      setConsumptionUnit(editingItem.consumption_unit || '');
      setAmountPerScan(editingItem.amount_per_scan ? String(editingItem.amount_per_scan) : '');
    } else {
      setName('');
      setCategory('');
      setQuantity('0');
      setCriticalLevel('5');
      setUnit('Boxes');
      setSubUnitType('');
      setSubUnitsPerBox('1');
      setPackageUnit('');
      setSubUnitTotalAmount('');
      setConsumptionUnit('');
      setAmountPerScan('');
    }
  }, [editingItem]);

  const parsedTotal = parseFloat(subUnitTotalAmount) || 0;
  const parsedPerScan = parseFloat(amountPerScan) || 0;
  const parsedCount = Math.max(1, parseInt(subUnitsPerBox, 10) || 1);
  const calcScansPerBottle = parsedTotal > 0 && parsedPerScan > 0 ? Math.ceil(parsedTotal / parsedPerScan) : 0;
  const canEditAmountPerScan = !editingItem || isAdmin;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        id: editingItem?.id ?? '',
        name,
        category,
        quantity,
        critical_level: criticalLevel,
        unit,
        sub_unit_type: subUnitType.trim(),
        sub_units_per_box: parsedCount,
        package_unit: packageUnit.trim(),
        sub_unit_total_amount: parsedTotal,
        consumption_unit: consumptionUnit.trim(),
      };
      if (canEditAmountPerScan) {
        payload.amount_per_scan = parsedPerScan;
      }
      const res = await apiFetch('/api/warehouse', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        window.showAlert(t('alerts.warehouse_item_saved', 'Warehouse item saved successfully!'), 'success');
        onSaved();
      } else {
        const body = await res.json().catch(() => ({}));
        window.showAlert(body.error || t('alerts.warehouse_item_save_failed_console', 'Failed to save item. Check console.'), 'error');
      }
    } catch {
      window.showAlert(t('alerts.warehouse_item_save_failed', 'Failed to save item'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal" style={{ display: 'block' }}>
      <div className="modal-content glass-panel" style={{ maxWidth: 640, maxHeight: '90vh', overflowY: 'auto' }}>
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <h2 style={{ marginBottom: 20, color: 'var(--text)' }}>{editingItem ? 'Edit Warehouse Item' : 'Add New Item'}</h2>

        <form onSubmit={handleSubmit}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 15 }}>
            <div>
              <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>Item Name</label>
              <input
                type="text"
                required
                placeholder="e.g. EDTA Chemical"
                style={{ width: '100%', marginTop: 5 }}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div>
              <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>Category</label>
              <input
                type="text"
                list="warehouse-item-modal-category-list"
                required
                placeholder="e.g. Chemicals / Consumables"
                style={{ width: '100%', marginTop: 5 }}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              <datalist id="warehouse-item-modal-category-list">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 18 }}>
            <div>
              <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>Stock Quantity</label>
              <input type="number" required min={0} style={{ width: '100%', marginTop: 5 }} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </div>
            <div>
              <label style={{ color: 'var(--danger)', fontSize: 12, textTransform: 'uppercase' }}>Critical Level</label>
              <input
                type="number"
                required
                min={0}
                style={{ width: '100%', marginTop: 5 }}
                value={criticalLevel}
                onChange={(e) => setCriticalLevel(e.target.value)}
              />
            </div>
            <div>
              <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>Outer Unit</label>
              <input type="text" required placeholder="e.g. Boxes" style={{ width: '100%', marginTop: 5 }} value={unit} onChange={(e) => setUnit(e.target.value)} />
            </div>
          </div>

          {/* Box & Sub-Unit (Bottle) Barcode Packaging Details */}
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.12)',
              background: 'rgba(255,255,255,0.03)',
              marginBottom: 20,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong style={{ fontSize: 13, color: 'var(--teal)' }}>📦 Box Contents &amp; Bottle Barcode Tracking</strong>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>Optional — for boxes with bottles/vials</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Item Type Inside Box</label>
                <input
                  type="text"
                  list="warehouse-subunit-type-list"
                  placeholder="e.g. bottles"
                  style={{ width: '100%', marginTop: 4 }}
                  value={subUnitType}
                  onChange={(e) => setSubUnitType(e.target.value)}
                />
                <datalist id="warehouse-subunit-type-list">
                  <option value="bottles" />
                  <option value="vials" />
                  <option value="tubes" />
                  <option value="strips" />
                  <option value="kits" />
                  <option value="packs" />
                </datalist>
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Count per Box</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  placeholder="e.g. 12"
                  style={{ width: '100%', marginTop: 4 }}
                  value={subUnitsPerBox}
                  onChange={(e) => setSubUnitsPerBox(e.target.value)}
                />
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Bottle Package Unit</label>
                <input
                  type="text"
                  list="warehouse-package-unit-list"
                  placeholder="e.g. Litre"
                  style={{ width: '100%', marginTop: 4 }}
                  value={packageUnit}
                  onChange={(e) => setPackageUnit(e.target.value)}
                />
                <datalist id="warehouse-package-unit-list">
                  <option value="Litre" />
                  <option value="L" />
                  <option value="ml" />
                  <option value="kg" />
                  <option value="g" />
                  <option value="pcs" />
                </datalist>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Total per Bottle</label>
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
                <label style={{ color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>Measure Unit</label>
                <input
                  type="text"
                  list="warehouse-consumption-unit-list"
                  placeholder="e.g. ml"
                  style={{ width: '100%', marginTop: 4 }}
                  value={consumptionUnit}
                  onChange={(e) => setConsumptionUnit(e.target.value)}
                />
                <datalist id="warehouse-consumption-unit-list">
                  <option value="ml" />
                  <option value="µl" />
                  <option value="L" />
                  <option value="g" />
                  <option value="mg" />
                  <option value="tests" />
                  <option value="pcs" />
                </datalist>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ color: 'var(--gold)', fontSize: 11, textTransform: 'uppercase' }}>
                  Each Scan Takes ({consumptionUnit || 'unit'}) {!canEditAmountPerScan && '🔒'}
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  placeholder="e.g. 10"
                  disabled={!canEditAmountPerScan}
                  title={!canEditAmountPerScan ? 'Only Admin/Master can change amount per scan on existing items' : 'Deducted each time a bottle barcode is scanned'}
                  style={{
                    width: '100%',
                    marginTop: 4,
                    opacity: canEditAmountPerScan ? 1 : 0.6,
                  }}
                  value={amountPerScan}
                  onChange={(e) => setAmountPerScan(e.target.value)}
                />
              </div>
              <div>
                <label style={{ color: 'var(--teal)', fontSize: 11, textTransform: 'uppercase' }}>
                  Total Scans per Bottle (Auto-Calculated)
                </label>
                <input
                  type="text"
                  readOnly
                  value={
                    calcScansPerBottle > 0
                      ? `${calcScansPerBottle} scans (${parsedTotal} ÷ ${parsedPerScan})`
                      : '—'
                  }
                  style={{
                    width: '100%',
                    marginTop: 4,
                    background: 'rgba(20, 184, 166, 0.12)',
                    border: '1px solid rgba(20, 184, 166, 0.35)',
                    color: calcScansPerBottle > 0 ? 'var(--teal)' : 'var(--muted)',
                    fontWeight: 'bold',
                    cursor: 'default',
                  }}
                />
              </div>
            </div>

            {(subUnitType || parsedCount > 1 || parsedTotal > 0) && (
              <div
                style={{
                  marginTop: 12,
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'rgba(20, 184, 166, 0.1)',
                  border: '1px solid rgba(20, 184, 166, 0.25)',
                  fontSize: 12,
                  color: 'var(--text)',
                }}
              >
                📊 <strong>Summary:</strong> Each box contains <strong>{parsedCount}</strong> {subUnitType || 'units'}
                {packageUnit ? ` (${packageUnit})` : ''}
                {parsedTotal > 0 ? ` — ${parsedTotal} ${consumptionUnit || ''} each` : ''}.
                {calcScansPerBottle > 0 && (
                  <>
                    {' '}At <strong>{parsedPerScan} {consumptionUnit || ''}/scan</strong>, each{' '}
                    {(subUnitType || 'unit').replace(/s$/i, '')} finishes after{' '}
                    <strong style={{ color: 'var(--teal)' }}>{calcScansPerBottle} scans</strong>.
                  </>
                )}
              </div>
            )}
          </div>

          <div style={{ textAlign: 'right' }}>
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d', marginLeft: 10 }} disabled={saving}>
              Save Item
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
