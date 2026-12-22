import { useTranslations } from '../../lib/i18n';
import { useSkinConfig } from '../../lib/skinConfig';
import { billStatusPillClass, billStatusLabel } from './billTypes';

// Users authorized to confirm bills (Admin, Master, or users with `confirm_warehouse_bills`
// permission) can move bills across Requested / Confirmed / Delivered.
// Users without confirmation authority CANNOT mark a Requested (demanded) bill as Delivered
// until an Admin or authorized user confirms it first (`ordered`).
export default function BillStatusSelect({
  status,
  canConfirm,
  hasUnconfirmedItems = false,
  onChange,
}: {
  status: string;
  canConfirm: boolean;
  hasUnconfirmedItems?: boolean;
  onChange: (newStatus: string) => void;
}) {
  const { t } = useTranslations();
  const { skin } = useSkinConfig();
  const color = `var(--${billStatusPillClass(status, skin)})`;

  const awaitingConfirmation = !canConfirm && (status === 'demanded' || hasUnconfirmedItems);
  const canSelectDelivered = canConfirm || (!awaitingConfirmation && (status === 'ordered' || status === 'delivered'));
  const canSelectDemanded = canConfirm || status === 'demanded';

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
      <select
        value={status}
        disabled={awaitingConfirmation}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        title={
          awaitingConfirmation
            ? t(
                'alerts.awaiting_bill_confirmation_title',
                'Waiting for Admin or an authorized user to confirm this bill before it can be marked Delivered.'
              )
            : undefined
        }
        style={{
          padding: 4,
          fontSize: 11,
          background: 'transparent',
          border: `1px solid ${color}`,
          color,
          borderRadius: 4,
          opacity: awaitingConfirmation ? 0.72 : 1,
          cursor: awaitingConfirmation ? 'not-allowed' : 'pointer',
        }}
      >
        {status === 'mixed' && <option value="mixed">⚪ Mixed</option>}
        <option value="demanded" disabled={!canSelectDemanded}>
          {billStatusLabel('demanded', t, skin)}
        </option>
        <option value="ordered" disabled={!canConfirm}>
          {billStatusLabel('ordered', t, skin)}
          {canConfirm ? '' : t('alerts.confirm_auth_only_suffix', ' (authorized only)')}
        </option>
        <option value="delivered" disabled={!canSelectDelivered}>
          {billStatusLabel('delivered', t, skin)}
          {!canSelectDelivered ? t('alerts.awaiting_confirm_suffix', ' (confirm first)') : ''}
        </option>
      </select>
      {awaitingConfirmation && (
        <span style={{ fontSize: 10, color: 'var(--warn)', whiteSpace: 'nowrap' }}>
          🔒 {t('alerts.awaiting_admin_confirm_short', 'Needs confirmation first')}
        </span>
      )}
    </div>
  );
}
