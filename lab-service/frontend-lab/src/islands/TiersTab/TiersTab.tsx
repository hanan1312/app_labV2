import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../lib/apiFetch';
import { useCurrentUser } from '../../lib/useCurrentUser';
import { useTranslations } from '../../lib/i18n';

export interface TierRecord {
  id: number;
  name: string;
  max_total_users: number;
  max_admins: number;
  max_users: number;
  org_count: number;
  created_at: string | null;
}

export default function TiersTab() {
  const { isMaster } = useCurrentUser();
  const { t } = useTranslations();

  const [tiers, setTiers] = useState<TierRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  // Add/Edit modal state (kept as strings so numeric fields can be fully erased & retyped)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTier, setEditingTier] = useState<TierRecord | null>(null);
  const [name, setName] = useState('');
  const [maxTotalStr, setMaxTotalStr] = useState('10');
  const [maxAdminsStr, setMaxAdminsStr] = useState('2');
  const [maxUsersStr, setMaxUsersStr] = useState('8');
  const [usersManuallyEdited, setUsersManuallyEdited] = useState(false);
  const [saving, setSaving] = useState(false);

  const reload = () => {
    setRefreshTick((n) => n + 1);
    window.dispatchEvent(new CustomEvent('lab:tiers-updated'));
  };

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    window.addEventListener('lab:refresh-tiers', onRefresh);
    const onTabChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.tab === 'tiers') setRefreshTick((n) => n + 1);
    };
    window.addEventListener('lab:tab-changed', onTabChanged);
    return () => {
      window.removeEventListener('lab:refresh-tiers', onRefresh);
      window.removeEventListener('lab:tab-changed', onTabChanged);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch('/api/auth/tiers')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setTiers(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const openCreateModal = () => {
    setEditingTier(null);
    setName('');
    setMaxTotalStr('10');
    setMaxAdminsStr('2');
    setMaxUsersStr('8');
    setUsersManuallyEdited(false);
    setModalOpen(true);
  };

  const openEditModal = (tier: TierRecord) => {
    setEditingTier(tier);
    setName(tier.name);
    setMaxTotalStr(String(tier.max_total_users));
    setMaxAdminsStr(String(tier.max_admins));
    setMaxUsersStr(String(tier.max_users));
    setUsersManuallyEdited(false);
    setModalOpen(true);
  };

  const parsedTotal = maxTotalStr === '' ? 0 : parseInt(maxTotalStr, 10) || 0;
  const parsedAdmins = maxAdminsStr === '' ? 0 : parseInt(maxAdminsStr, 10) || 0;
  const parsedUsers = maxUsersStr === '' ? 0 : parseInt(maxUsersStr, 10) || 0;

  const sanitizeDigits = (raw: string) => raw.replace(/\D+/g, '').slice(0, 5);

  const handleTotalChange = (raw: string) => {
    const clean = sanitizeDigits(raw);
    setMaxTotalStr(clean);
    if (!usersManuallyEdited && clean !== '' && maxAdminsStr !== '') {
      const nextTotal = parseInt(clean, 10) || 0;
      const curAdmins = parseInt(maxAdminsStr, 10) || 0;
      setMaxUsersStr(String(Math.max(0, nextTotal - curAdmins)));
    }
  };

  const handleAdminsChange = (raw: string) => {
    const clean = sanitizeDigits(raw);
    setMaxAdminsStr(clean);
    if (!usersManuallyEdited && clean !== '' && maxTotalStr !== '') {
      const curTotal = parseInt(maxTotalStr, 10) || 0;
      const nextAdmins = parseInt(clean, 10) || 0;
      setMaxUsersStr(String(Math.max(0, curTotal - nextAdmins)));
    }
  };

  const handleUsersChange = (raw: string) => {
    const clean = sanitizeDigits(raw);
    setMaxUsersStr(clean);
    setUsersManuallyEdited(clean !== '');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      window.showAlert('Tier name is required.', 'error');
      return;
    }
    if (maxTotalStr === '' || parsedTotal < 1 || parsedTotal > 10000) {
      window.showAlert('Total Number of Authorised Users must be between 1 and 10,000.', 'error');
      return;
    }
    if (maxAdminsStr === '' || maxUsersStr === '') {
      window.showAlert('Please enter the number of Admins and Non-Admin Users (use 0 if none).', 'error');
      return;
    }
    if (parsedAdmins + parsedUsers > parsedTotal) {
      window.showAlert(`Admins (${parsedAdmins}) + Users (${parsedUsers}) cannot exceed Total Authorised Users (${parsedTotal}).`, 'error');
      return;
    }
    setSaving(true);
    try {
      const url = editingTier ? `/api/auth/tiers/${editingTier.id}` : '/api/auth/tiers';
      const method = editingTier ? 'PUT' : 'POST';
      const res = await apiFetch(url, {
        method,
        body: JSON.stringify({
          name: name.trim(),
          max_total_users: parsedTotal,
          max_admins: parsedAdmins,
          max_users: parsedUsers,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        window.showAlert(json.error || 'Failed to save tier.', 'error');
        return;
      }
      window.showAlert(editingTier ? `Tier "${name.trim()}" updated.` : `Tier "${name.trim()}" created.`, 'success');
      setModalOpen(false);
      reload();
    } catch {
      window.showAlert('Network error while saving tier.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tier: TierRecord) => {
    if (!window.confirm(`Delete tier "${tier.name}"?`)) return;
    try {
      const res = await apiFetch(`/api/auth/tiers/${tier.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) {
        window.showAlert(json.error || 'Cannot delete tier.', 'error');
        return;
      }
      window.showAlert(`Tier "${tier.name}" deleted.`, 'success');
      reload();
    } catch {
      window.showAlert('Network error while deleting tier.', 'error');
    }
  };

  if (!isMaster) {
    return (
      <div className="glass-panel" style={{ padding: '40px', textAlign: 'center', borderRadius: '14px' }}>
        <h3 style={{ margin: '0 0 8px', color: 'var(--warn)' }}>🔒 Master Access Only</h3>
        <p style={{ margin: 0, color: 'var(--muted)' }}>
          Only the Lab Master can create and configure subscription Tiers.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Top Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--text)', fontSize: '22px' }}>
            💎 {t('tiers.title', 'Tiers')}
          </h2>
          <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: '13px' }}>
            Define authorised user &amp; admin seat limits applied to organisations in Security &amp; Users.
          </p>
        </div>
        {tiers.length > 0 && (
          <button
            type="button"
            className="btn"
            onClick={openCreateModal}
            style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '10px 18px' }}
          >
            + Add New Tier
          </button>
        )}
      </div>

      {/* Empty dashed staging frame OR Grid of Tier Cards */}
      {loading ? (
        <div className="glass-panel" style={{ padding: '48px', textAlign: 'center', color: 'var(--muted)', borderRadius: '14px' }}>
          Loading tiers…
        </div>
      ) : tiers.length === 0 ? (
        <div
          onClick={openCreateModal}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openCreateModal(); }}
          style={{
            border: '2px dashed var(--teal)',
            borderRadius: '16px',
            minHeight: '260px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            cursor: 'pointer',
            background: 'rgba(92, 189, 185, 0.05)',
            transition: 'all 0.2s ease',
            padding: '32px',
          }}
        >
          <div style={{ fontSize: '36px', lineHeight: 1 }}>💎</div>
          <button
            type="button"
            className="btn"
            style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '11px 22px', fontSize: '14px' }}
          >
            + Add New Tier
          </button>
          <span style={{ color: 'var(--muted)', fontSize: '13px' }}>
            Create your first tier to set authorised user &amp; admin limits for organisations.
          </span>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '16px' }}>
          {tiers.map((tier) => (
            <div
              key={tier.id}
              className="glass-panel"
              style={{
                padding: '20px',
                borderRadius: '14px',
                border: '1px solid var(--border-strong)',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', color: 'var(--text)' }}>💎 {tier.name}</h3>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}>
                    Assigned to {tier.org_count} organisation{tier.org_count === 1 ? '' : 's'}
                  </div>
                </div>
                <span className="pill info" style={{ fontWeight: 700 }}>
                  {tier.max_total_users} Seats
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1fr',
                  gap: '8px',
                  background: 'rgba(0,0,0,0.2)',
                  padding: '12px',
                  borderRadius: '10px',
                  textAlign: 'center',
                }}
              >
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--muted)' }}>Total Max</div>
                  <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--teal)' }}>{tier.max_total_users}</div>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--muted)' }}>Admins</div>
                  <div style={{ fontSize: '18px', fontWeight: 800, color: '#e8c07a' }}>{tier.max_admins}</div>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--muted)' }}>Users</div>
                  <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text)' }}>{tier.max_users}</div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: 'auto' }}>
                <button type="button" className="btn ghost" style={{ padding: '7px 14px', fontSize: '12.5px' }} onClick={() => openEditModal(tier)}>
                  ✏️ Edit
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ padding: '7px 14px', fontSize: '12.5px', color: 'var(--danger)' }}
                  onClick={() => handleDelete(tier)}
                >
                  🗑️ Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Tier Modal */}
      {modalOpen && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setModalOpen(false); }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: '480px', width: '92%', padding: '24px', borderRadius: '16px', position: 'relative' }}>
            <span className="close" onClick={() => setModalOpen(false)}>&times;</span>
            <h3 style={{ margin: '0 0 6px', color: 'var(--text)' }}>
              {editingTier ? `Edit Tier — ${editingTier.name}` : '+ Add New Tier'}
            </h3>
            <p style={{ margin: '0 0 18px', color: 'var(--muted)', fontSize: '12.5px' }}>
              Organisations assigned to this tier cannot exceed the authorised user limits below.
            </p>
            <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: 'var(--muted)', marginBottom: '5px', fontWeight: 600 }}>
                  Tier Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Starter, Pro, Enterprise"
                  style={{ width: '100%' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: 'var(--muted)', marginBottom: '5px', fontWeight: 600 }}>
                  Total Number of Authorised Users
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  required
                  value={maxTotalStr}
                  onChange={(e) => handleTotalChange(e.target.value)}
                  placeholder="e.g. 10"
                  style={{ width: '100%' }}
                />
              </div>

              <div
                style={{
                  background: 'rgba(92, 189, 185, 0.08)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--teal)' }}>
                  How many Admins and Users in this total number?
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>
                      Admins
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      required
                      value={maxAdminsStr}
                      onChange={(e) => handleAdminsChange(e.target.value)}
                      placeholder="e.g. 2"
                      style={{ width: '100%' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>
                      Non-Admin Users
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      required
                      value={maxUsersStr}
                      onChange={(e) => handleUsersChange(e.target.value)}
                      placeholder="e.g. 8"
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>
                <div style={{ fontSize: '11.5px', color: parsedAdmins + parsedUsers > parsedTotal ? 'var(--danger)' : 'var(--muted)' }}>
                  Allocated: <strong>{parsedAdmins + parsedUsers}</strong> / <strong>{parsedTotal}</strong> authorised user(s)
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
                <button type="button" className="btn ghost" onClick={() => setModalOpen(false)}>Cancel</button>
                <button
                  type="submit"
                  className="btn"
                  disabled={saving}
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                >
                  {saving ? 'Saving…' : editingTier ? 'Save Tier' : 'Create Tier'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
