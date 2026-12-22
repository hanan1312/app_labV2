import { openPrintWindow } from './printWindow';
import type { WarehouseSubUnitRow } from './batchTypes';

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(v: number | undefined): string {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

// TS port of script_lab.js's generateBarcodeImage()/printBatchBarcode() — kept warehouse-batch
// specific rather than added to globals.d.ts as a shared bridge, since the vanilla
// generateBarcodeImage() is also still used by other still-vanilla barcode features (sample
// tube stickers) that have nothing to do with this slice.
export function batchBarcodeImage(barcode: string): string {
  const canvas = document.createElement('canvas');
  window.JsBarcode(canvas, barcode, { width: 1.5, height: 35, displayValue: true, fontSize: 13, margin: 2 });
  return canvas.toDataURL('image/png');
}

export function printBatchLabel(
  barcode: string,
  itemName: string,
  expiryDate: string,
  subtitle?: string
) {
  openPrintWindow(
    `Box Label — ${itemName}`,
    `<div style="text-align:center;border:1px dashed #999;padding:16px;border-radius:8px;max-width:420px;margin:0 auto;">
      <div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#555;margin-bottom:4px;">WAREHOUSE BOX BARCODE</div>
      <h3 style="margin:4px 0;">${escapeHtml(itemName)}</h3>
      ${subtitle ? `<p style="margin:4px 0;font-size:12px;color:#333;">${escapeHtml(subtitle)}</p>` : ''}
      <p style="margin:6px 0;font-size:13px;">Expiry: <strong>${escapeHtml(expiryDate)}</strong></p>
      <img src="${batchBarcodeImage(barcode)}" style="margin-top:10px;max-width:100%;">
    </div>`,
    520,
    420
  );
}

export function printSubUnitLabel(
  sub: WarehouseSubUnitRow,
  itemName: string,
  totalInBox: number
) {
  const typeLabel = sub.sub_unit_type || 'Unit';
  const amountLine =
    sub.total_amount > 0
      ? `${fmtNum(sub.total_amount)} ${sub.consumption_unit || ''}`.trim() +
        (sub.package_unit ? ` (${sub.package_unit})` : '')
      : sub.package_unit || '';
  const scanLine =
    sub.amount_per_scan > 0
      ? `Deducts ${fmtNum(sub.amount_per_scan)} ${sub.consumption_unit || ''} / scan` +
        (sub.total_scans_est > 0 ? ` (${sub.total_scans_est} scans total)` : '')
      : '';
  openPrintWindow(
    `${typeLabel} #${sub.unit_index} — ${itemName}`,
    `<div style="text-align:center;border:1px dashed #999;padding:14px;border-radius:8px;max-width:380px;margin:0 auto;">
      <div style="font-size:11px;letter-spacing:0.8px;text-transform:uppercase;color:#555;">
        ${escapeHtml(typeLabel)} #${sub.unit_index}${totalInBox ? ` / ${totalInBox}` : ''}
      </div>
      <h3 style="margin:4px 0;">${escapeHtml(itemName)}</h3>
      ${amountLine ? `<div style="font-size:12px;color:#222;margin:2px 0;">${escapeHtml(amountLine)}</div>` : ''}
      ${scanLine ? `<div style="font-size:11px;color:#555;margin:2px 0;">${escapeHtml(scanLine)}</div>` : ''}
      <div style="font-size:12px;margin:4px 0;">Expiry: <strong>${escapeHtml(sub.expiry_date)}</strong></div>
      <img src="${batchBarcodeImage(sub.barcode)}" style="margin-top:8px;max-width:100%;">
    </div>`,
    480,
    400
  );
}

export function printAllSubUnitLabels(
  subs: WarehouseSubUnitRow[],
  itemName: string,
  boxBarcode: string,
  expiryDate: string
) {
  const totalInBox = subs.length;
  const cards = subs
    .map((sub) => {
      const typeLabel = sub.sub_unit_type || 'Unit';
      const amountLine =
        sub.total_amount > 0
          ? `${fmtNum(sub.total_amount)} ${sub.consumption_unit || ''}`.trim() +
            (sub.package_unit ? ` (${sub.package_unit})` : '')
          : sub.package_unit || '';
      const scanLine =
        sub.amount_per_scan > 0
          ? `${fmtNum(sub.amount_per_scan)} ${sub.consumption_unit || ''}/scan` +
            (sub.total_scans_est > 0 ? ` (${sub.total_scans_est} scans)` : '')
          : '';
      return `
        <div style="border:1px dashed #888;border-radius:6px;padding:10px;text-align:center;page-break-inside:avoid;">
          <div style="font-size:10px;text-transform:uppercase;color:#555;">
            ${escapeHtml(typeLabel)} #${sub.unit_index} / ${totalInBox}
          </div>
          <div style="font-weight:bold;font-size:13px;margin:2px 0;">${escapeHtml(itemName)}</div>
          <div style="font-size:11px;color:#333;">
            ${escapeHtml(amountLine)}${amountLine && scanLine ? ' · ' : ''}${escapeHtml(scanLine)}
          </div>
          <div style="font-size:11px;margin:2px 0;">Exp: <strong>${escapeHtml(sub.expiry_date || expiryDate)}</strong></div>
          <img src="${batchBarcodeImage(sub.barcode)}" style="margin-top:6px;max-width:100%;height:auto;">
        </div>
      `;
    })
    .join('');

  openPrintWindow(
    `Bottle Barcodes — ${itemName} (${boxBarcode})`,
    `<div style="margin-bottom:12px;border-bottom:1px solid #ccc;padding-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
      <div><strong>${escapeHtml(itemName)}</strong> — ${totalInBox} Barcodes (Box: ${escapeHtml(boxBarcode)})</div>
      <div>Expiry: <strong>${escapeHtml(expiryDate)}</strong></div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(2, 1fr);gap:12px;">
      ${cards}
    </div>`,
    820,
    720
  );
}
