import { useMemo, useState } from 'react';
import { useTranslations } from '../../lib/i18n';
import { groupStatus, type WarehouseBillRow } from './billTypes';
import BillStatusSelect from './BillStatusSelect';

interface Props {
  bills: WarehouseBillRow[];
  canConfirmBills: boolean;
  onClose: () => void;
  onUpdateBillStatus: (billId: number, newStatus: string) => void;
  onUpdateGroupStatus: (bulkBillId: string, newStatus: string) => void;
  onOpenGroupDetail: (bulkBillId: string) => void;
  onReceive: (billId: number) => void;
}

type HistoryEntry =
  | {
      kind: 'group';
      key: string;
      bulkBillId: string;
      groupBills: WarehouseBillRow[];
      dateStr: string;
      sortTime: number;
      orderId: string;
      itemSummary: string;
      searchableItems: string;
      qtyDisplay: string;
      totalPrice: number;
      user: string;
      status: string;
      warehouseState: 'na' | 'pending' | 'partial' | 'received';
      deliveredCount: number;
      receivedCount: number;
    }
  | {
      kind: 'single';
      key: string;
      bill: WarehouseBillRow;
      dateStr: string;
      sortTime: number;
      orderId: string;
      itemSummary: string;
      searchableItems: string;
      qtyDisplay: string;
      totalPrice: number;
      user: string;
      status: string;
      warehouseState: 'na' | 'pending' | 'partial' | 'received';
    };

function parseDateTimeMs(raw: string | null | undefined, fallbackId: number): number {
  if (!raw) return fallbackId;
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? fallbackId : ms;
}

function ReceiveCell({ bill, onReceive }: { bill: WarehouseBillRow; onReceive: (billId: number) => void }) {
  if (bill.status !== 'delivered') return <span style={{ color: 'var(--muted)' }}>—</span>;
  if (bill.received) return <span style={{ color: 'var(--ok)', fontSize: 12, fontWeight: 600 }}>✅ Received</span>;
  return (
    <button
      type="button"
      className="btn ghost"
      style={{ padding: '4px 10px', fontSize: 11.5, borderColor: 'var(--teal)', color: 'var(--teal)' }}
      onClick={(e) => {
        e.stopPropagation();
        onReceive(bill.id);
      }}
    >
      📥 Receive
    </button>
  );
}

const filterInputStyle = {
  width: '100%',
  padding: '5px 8px',
  borderRadius: 6,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
  fontSize: 11.5,
  fontWeight: 500 as const,
};

export default function BillsHistoryModal({
  bills,
  canConfirmBills,
  onClose,
  onUpdateBillStatus,
  onUpdateGroupStatus,
  onOpenGroupDetail,
  onReceive,
}: Props) {
  const { t } = useTranslations();

  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [dateFilter, setDateFilter] = useState('');
  const [orderIdFilter, setOrderIdFilter] = useState('');
  const [itemFilter, setItemFilter] = useState('');
  const [userFilter, setUserFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [warehouseFilter, setWarehouseFilter] = useState('all');

  const allEntries = useMemo<HistoryEntry[]>(() => {
    const bulkGroups = new Map<string, WarehouseBillRow[]>();
    const standalone: WarehouseBillRow[] = [];
    bills.forEach((b) => {
      if (b.work_order_id) {
        const list = bulkGroups.get(b.work_order_id) || [];
        list.push(b);
        bulkGroups.set(b.work_order_id, list);
      } else {
        standalone.push(b);
      }
    });

    const rows: HistoryEntry[] = [];
    for (const [bulkBillId, groupBills] of bulkGroups.entries()) {
      const status = groupStatus(groupBills);
      const totalPrice = groupBills.reduce((sum, b) => sum + (b.total_price || 0), 0);
      const deliveredCount = groupBills.filter((b) => b.status === 'delivered').length;
      const receivedCount = groupBills.filter((b) => b.received).length;
      const warehouseState: 'na' | 'pending' | 'partial' | 'received' =
        deliveredCount === 0
          ? 'na'
          : receivedCount === 0
            ? 'pending'
            : receivedCount < deliveredCount
              ? 'partial'
              : 'received';

      const namesPreview = groupBills
        .slice(0, 2)
        .map((b) => b.item_name)
        .join(', ');
      const extra = groupBills.length > 2 ? ` +${groupBills.length - 2} more` : '';

      rows.push({
        kind: 'group',
        key: `group-${bulkBillId}`,
        bulkBillId,
        groupBills,
        dateStr: groupBills[0].date_time || '',
        sortTime: parseDateTimeMs(groupBills[0].date_time, groupBills[0].id),
        orderId: bulkBillId,
        itemSummary: `🧾 Bulk Bill (${groupBills.length} item${groupBills.length > 1 ? 's' : ''}): ${namesPreview}${extra}`,
        searchableItems: groupBills.map((b) => `${b.item_name} ${b.order_id} ${b.category || ''}`).join(' ').toLowerCase(),
        qtyDisplay: `${groupBills.reduce((s, b) => s + (b.ordered_stock || 0), 0)} total`,
        totalPrice,
        user: groupBills[0].user || '',
        status,
        warehouseState,
        deliveredCount,
        receivedCount,
      });
    }

    for (const b of standalone) {
      const warehouseState: 'na' | 'pending' | 'partial' | 'received' =
        b.status !== 'delivered' ? 'na' : b.received ? 'received' : 'pending';
      rows.push({
        kind: 'single',
        key: `single-${b.id}`,
        bill: b,
        dateStr: b.date_time || '',
        sortTime: parseDateTimeMs(b.date_time, b.id),
        orderId: b.order_id || '',
        itemSummary: b.item_name || '',
        searchableItems: `${b.item_name || ''} ${b.category || ''} ${b.unit || ''}`.toLowerCase(),
        qtyDisplay: `${b.ordered_stock} ${b.unit || ''}`.trim(),
        totalPrice: Number(b.total_price || 0),
        user: b.user || '',
        status: b.status || 'demanded',
        warehouseState,
      });
    }

    return rows;
  }, [bills]);

  const uniqueUsers = useMemo(() => {
    const set = new Set<string>();
    allEntries.forEach((e) => {
      if (e.user.trim()) set.add(e.user.trim());
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allEntries]);

  const filteredEntries = useMemo(() => {
    const oq = orderIdFilter.trim().toLowerCase();
    const iq = itemFilter.trim().toLowerCase();
    const dq = dateFilter.trim();

    const matched = allEntries.filter((entry) => {
      if (dq && !entry.dateStr.startsWith(dq)) return false;
      if (oq && !entry.orderId.toLowerCase().includes(oq)) return false;
      if (iq && !entry.searchableItems.includes(iq) && !entry.itemSummary.toLowerCase().includes(iq)) return false;
      if (userFilter !== 'all' && entry.user !== userFilter) return false;
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (warehouseFilter !== 'all') {
        if (warehouseFilter === 'pending' && entry.warehouseState !== 'pending' && entry.warehouseState !== 'partial') {
          return false;
        }
        if (warehouseFilter === 'received' && entry.warehouseState !== 'received') return false;
        if (warehouseFilter === 'na' && entry.warehouseState !== 'na') return false;
      }
      return true;
    });

    matched.sort((a, b) => (sortOrder === 'newest' ? b.sortTime - a.sortTime : a.sortTime - b.sortTime));
    return matched;
  }, [allEntries, dateFilter, orderIdFilter, itemFilter, userFilter, statusFilter, warehouseFilter, sortOrder]);

  const hasFilters = Boolean(
    dateFilter || orderIdFilter || itemFilter || userFilter !== 'all' || statusFilter !== 'all' || warehouseFilter !== 'all'
  );

  function resetFilters() {
    setDateFilter('');
    setOrderIdFilter('');
    setItemFilter('');
    setUserFilter('all');
    setStatusFilter('all');
    setWarehouseFilter('all');
  }

  return (
    <div className="modal" style={{ display: 'block' }}>
      <div
        className="modal-content glass-panel"
        style={{
          width: '96vw',
          maxWidth: 1320,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 24,
        }}
      >
        <span className="close" onClick={onClose}>
          &times;
        </span>

        {/* HEADER BAR */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 14, paddingRight: 28 }}>
          <div>
            <h2 style={{ color: 'var(--text)', margin: 0 }}>🧾 Warehouse Bills History</h2>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
              Showing <strong style={{ color: 'var(--teal)' }}>{filteredEntries.length}</strong> of {allEntries.length} bill record(s) · Filter directly inside any column below.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn ghost"
              style={{ fontSize: 12, padding: '6px 12px', borderColor: 'var(--teal)', color: 'var(--teal)' }}
              onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
              title="Toggle chronological sort order"
            >
              {sortOrder === 'newest' ? '⬇️ Sort: Newest → Oldest' : '⬆️ Sort: Oldest → Newest'}
            </button>
            {hasFilters && (
              <button type="button" className="btn ghost" style={{ fontSize: 12, padding: '6px 11px', color: 'var(--warn)' }} onClick={resetFilters}>
                ✕ Clear Filters
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--ok)', color: 'var(--ok)', fontSize: 12, padding: '6px 12px' }}
              onClick={(e) => window.exportTableToExcel(e.currentTarget, 'warehouse_bills_history', '#bills-history-container .table-container')}
            >
              📥 Export Excel
            </button>
          </div>
        </div>

        {/* WIDE SCROLLABLE TABLE WITH IN-TABLE COLUMN FILTERS */}
        <div id="bills-history-container" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto' }}>
          {bills.length === 0 ? (
            <p style={{ textAlign: 'center', padding: 30, color: 'var(--muted)' }}>
              {t('alerts.empty_no_bills_history', 'No bills history available.')}
            </p>
          ) : (
            <div className="table-container" style={{ margin: 0 }}>
              <table className="admin-table" style={{ width: '100%', minWidth: 980, fontSize: 13 }}>
                <thead>
                  <tr>
                    <th
                      style={{ width: 155, cursor: 'pointer', userSelect: 'none' }}
                      onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
                      title="Click to toggle Newest / Oldest"
                    >
                      Date {sortOrder === 'newest' ? '↓' : '↑'}
                    </th>
                    <th style={{ width: 160 }}>Order ID</th>
                    <th style={{ minWidth: 240 }}>Item / Bill Summary</th>
                    <th style={{ width: 100 }}>Qty</th>
                    <th style={{ width: 120, textAlign: 'right' }}>Total</th>
                    <th style={{ width: 130 }}>User</th>
                    <th style={{ width: 165 }}>Status</th>
                    <th style={{ width: 150 }}>Warehouse</th>
                  </tr>
                  {/* INLINE COLUMN FILTER ROW */}
                  <tr style={{ background: 'rgba(255,255,255,0.025)' }}>
                    <th style={{ padding: '6px 8px' }}>
                      <input
                        type="date"
                        style={filterInputStyle}
                        value={dateFilter}
                        onChange={(e) => setDateFilter(e.target.value)}
                        title="Filter by bill date"
                      />
                    </th>
                    <th style={{ padding: '6px 8px' }}>
                      <input
                        type="text"
                        placeholder="Filter ID..."
                        style={filterInputStyle}
                        value={orderIdFilter}
                        onChange={(e) => setOrderIdFilter(e.target.value)}
                      />
                    </th>
                    <th style={{ padding: '6px 8px' }}>
                      <input
                        type="text"
                        placeholder="Search item name..."
                        style={filterInputStyle}
                        value={itemFilter}
                        onChange={(e) => setItemFilter(e.target.value)}
                      />
                    </th>
                    <th style={{ padding: '6px 8px', color: 'var(--muted)', fontSize: 11, fontWeight: 500 }}>—</th>
                    <th style={{ padding: '6px 8px', color: 'var(--muted)', fontSize: 11, fontWeight: 500, textAlign: 'right' }}>EGP</th>
                    <th style={{ padding: '6px 8px' }}>
                      <select style={filterInputStyle} value={userFilter} onChange={(e) => setUserFilter(e.target.value)}>
                        <option value="all">All Users</option>
                        {uniqueUsers.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </th>
                    <th style={{ padding: '6px 8px' }}>
                      <select style={filterInputStyle} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                        <option value="all">All Statuses</option>
                        <option value="demanded">🔴 Requested</option>
                        <option value="ordered">🟡 Confirmed</option>
                        <option value="delivered">🟢 Delivered</option>
                        <option value="mixed">⚪ Mixed</option>
                      </select>
                    </th>
                    <th style={{ padding: '6px 8px' }}>
                      <select style={filterInputStyle} value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}>
                        <option value="all">All</option>
                        <option value="pending">📥 Pending Receive</option>
                        <option value="received">✅ Received</option>
                        <option value="na">— Not Delivered Yet</option>
                      </select>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEntries.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                        No bills match the active column filters.
                      </td>
                    </tr>
                  ) : (
                    filteredEntries.map((entry) => {
                      if (entry.kind === 'group') {
                        return (
                          <tr
                            key={entry.key}
                            style={{ cursor: 'pointer' }}
                            onClick={() => onOpenGroupDetail(entry.bulkBillId)}
                            title="Click to inspect all items in this bulk bill"
                          >
                            <td style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
                              {window.formatCairoDateTime(entry.dateStr, false)}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <strong>{entry.bulkBillId}</strong>
                            </td>
                            <td style={{ fontWeight: 600, color: 'var(--text)' }}>{entry.itemSummary}</td>
                            <td style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>{entry.qtyDisplay}</td>
                            <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{entry.totalPrice.toFixed(2)} EGP</td>
                            <td style={{ color: 'var(--muted)' }}>{entry.user}</td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <BillStatusSelect
                                status={entry.status}
                                canConfirm={canConfirmBills}
                                hasUnconfirmedItems={entry.groupBills.some((gb) => gb.status === 'demanded')}
                                onChange={(s) => onUpdateGroupStatus(entry.bulkBillId, s)}
                              />
                            </td>
                            <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                              {entry.deliveredCount === 0 ? (
                                <span style={{ color: 'var(--muted)' }}>—</span>
                              ) : entry.receivedCount === entry.deliveredCount ? (
                                <span style={{ color: 'var(--ok)', fontWeight: 600 }}>
                                  ✅ {entry.receivedCount}/{entry.deliveredCount} received
                                </span>
                              ) : (
                                <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
                                  📥 {entry.receivedCount}/{entry.deliveredCount} received
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      }

                      const b = entry.bill;
                      return (
                        <tr key={entry.key}>
                          <td style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
                            {window.formatCairoDateTime(entry.dateStr, false)}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{b.order_id}</strong>
                          </td>
                          <td style={{ fontWeight: 600, color: 'var(--text)' }}>{b.item_name}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {b.ordered_stock} <span style={{ fontSize: 11, color: 'var(--muted)' }}>{b.unit}</span>
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                            {Number(b.total_price || 0).toFixed(2)} EGP
                          </td>
                          <td style={{ color: 'var(--muted)' }}>{b.user}</td>
                          <td>
                            <BillStatusSelect
                              status={b.status}
                              canConfirm={canConfirmBills}
                              onChange={(s) => onUpdateBillStatus(b.id, s)}
                            />
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <ReceiveCell bill={b} onReceive={onReceive} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
