import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { onNavTabClick } from '../../lib/onNavTabClick';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';

interface FrequentTestStat {
  name: string;
  count: number;
  share_pct: number;
}

interface PhysicianRow {
  id: number | null;
  name: string;
  specialty: string;
  phone: string;
  email: string;
  clinic_hospital: string;
  discount_rate: number;
  potential_tests: string[];
  frequent_tests: FrequentTestStat[];
  suggested_potential_tests: string[];
  effective_potential_tests: string[];
  potential_tests_source: 'prescriptions' | 'custom' | 'none';
  notes: string;
  is_active: boolean;
  in_directory: boolean;
  total_visits: number;
  unique_patients: number;
  total_revenue: number;
  total_paid: number;
  last_visit_date: string;
  top_tests: string[];
}

interface DirectorySummary {
  total_physicians: number;
  active_physicians: number;
  directory_count: number;
  unsaved_from_visits: number;
  total_referred_visits: number;
  total_referred_revenue: number;
  specialties: string[];
}

interface PhysicianFormState {
  id: number | null;
  name: string;
  specialty: string;
  phone: string;
  email: string;
  clinic_hospital: string;
  discount_rate: string;
  potential_tests: string[];
  notes: string;
  is_active: boolean;
}

const EMPTY_SUMMARY: DirectorySummary = {
  total_physicians: 0,
  active_physicians: 0,
  directory_count: 0,
  unsaved_from_visits: 0,
  total_referred_visits: 0,
  total_referred_revenue: 0,
  specialties: [],
};

const EMPTY_FORM: PhysicianFormState = {
  id: null,
  name: '',
  specialty: '',
  phone: '',
  email: '',
  clinic_hospital: '',
  discount_rate: '0',
  potential_tests: [],
  notes: '',
  is_active: true,
};

const COMMON_SPECIALTIES = [
  'Internal Medicine',
  'Cardiology',
  'Pediatrics',
  'OB/GYN',
  'Endocrinology',
  'Hematology',
  'General Practice',
  'Family Medicine',
  'Gastroenterology',
  'Nephrology',
  'Orthopedics',
  'Dermatology',
  'Neurology',
  'Oncology',
  'Urology',
  'General Surgery',
  'Rheumatology',
  'Pulmonology',
];

const inputStyle = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 6,
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(0,0,0,0.3)',
  color: 'var(--text)',
} as const;

function broadcastPhysiciansSynced() {
  const w = window as unknown as { fetchPhysicians?: () => Promise<void> };
  if (typeof w.fetchPhysicians === 'function') w.fetchPhysicians();
  window.dispatchEvent(new CustomEvent('lab:physicians-updated'));
  window.dispatchEvent(new CustomEvent('lab:refresh-dashboard'));
  window.dispatchEvent(new CustomEvent('lab:refresh-transaction-history'));
  window.dispatchEvent(new CustomEvent('lab:refresh-financial-overview'));
  window.dispatchEvent(new CustomEvent('lab:refresh-day-close'));
  window.dispatchEvent(new CustomEvent('lab:refresh-statistics'));
}

export default function PhysiciansTab() {
  const { t } = useTranslations();

  const [items, setItems] = useState<PhysicianRow[]>([]);
  const [summary, setSummary] = useState<DirectorySummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [search, setSearch] = useState('');
  const [specialtyFilter, setSpecialtyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'unsaved'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [returnToBooking, setReturnToBooking] = useState(false);
  const [form, setForm] = useState<PhysicianFormState>(EMPTY_FORM);
  const [catalogTests, setCatalogTests] = useState<string[]>([]);
  const [ptSearch, setPtSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/tests')
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) {
          const names = rows
            .map((r: { name?: string }) => String(r?.name || '').trim())
            .filter(Boolean);
          setCatalogTests(names);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (specialtyFilter) params.set('specialty', specialtyFilter);
    if (statusFilter !== 'all') params.set('status', statusFilter);

    apiFetch(`/api/physicians/directory?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json) {
          setItems(Array.isArray(json.items) ? json.items : []);
          setSummary(json.summary || EMPTY_SUMMARY);
        }
      })
      .catch((err) => console.error('Failed to load physicians directory:', err))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [search, specialtyFilter, statusFilter, refreshTick]);

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    const onOpenAddFromBooking = (e: Event) => {
      const detail = (e as CustomEvent<{ name?: string; returnToBooking?: boolean }>).detail || {};
      setForm({ ...EMPTY_FORM, name: (detail.name || '').trim() });
      setPtSearch('');
      setReturnToBooking(Boolean(detail.returnToBooking));
      setModalOpen(true);
      if (typeof window.setSubTabUrl === 'function') window.setSubTabUrl('physicians', 'add-new');
    };
    const offTabClick = onNavTabClick('physicians', onRefresh);
    window.addEventListener('lab:refresh-physicians', onRefresh);
    window.addEventListener('lab:physicians-updated', onRefresh);
    window.addEventListener('lab:open-add-physician', onOpenAddFromBooking);

    // Support direct URL /<role>/physicians/add-new
    const initialSub = typeof window.getInitialSubTab === 'function' ? window.getInitialSubTab('physicians') : null;
    if (initialSub === 'add-new') {
      setForm(EMPTY_FORM);
      setPtSearch('');
      setModalOpen(true);
    }

    return () => {
      offTabClick();
      window.removeEventListener('lab:refresh-physicians', onRefresh);
      window.removeEventListener('lab:physicians-updated', onRefresh);
      window.removeEventListener('lab:open-add-physician', onOpenAddFromBooking);
    };
  }, []);

  const allSpecialtyOptions = useMemo(() => {
    const set = new Set<string>([...COMMON_SPECIALTIES, ...(summary.specialties || [])]);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [summary.specialties]);

  function openAddModal() {
    setForm(EMPTY_FORM);
    setPtSearch('');
    setReturnToBooking(false);
    setModalOpen(true);
    if (typeof window.setSubTabUrl === 'function') window.setSubTabUrl('physicians', 'add-new');
  }

  function closeFormModal(cancelReturnToOrder = false) {
    const shouldReturn = returnToBooking;
    setModalOpen(false);
    setReturnToBooking(false);
    if (typeof window.setSubTabUrl === 'function') window.setSubTabUrl('physicians', '');
    if (cancelReturnToOrder && shouldReturn) {
      const w = window as unknown as { resumeBookingAfterPhysicianSaved?: (name?: string) => void };
      if (typeof w.resumeBookingAfterPhysicianSaved === 'function') {
        w.resumeBookingAfterPhysicianSaved();
      }
    }
  }

  function openEditModal(row: PhysicianRow) {
    setForm({
      id: row.id,
      name: row.name || '',
      specialty: row.specialty || '',
      phone: row.phone || '',
      email: row.email || '',
      clinic_hospital: row.clinic_hospital || '',
      discount_rate: String(row.discount_rate ?? 0),
      potential_tests: Array.isArray(row.potential_tests) ? [...row.potential_tests] : [],
      notes: row.notes || '',
      is_active: row.is_active !== false,
    });
    setPtSearch('');
    setReturnToBooking(false);
    setModalOpen(true);
  }

  function togglePotentialTest(testName: string) {
    const clean = testName.trim();
    if (!clean) return;
    setForm((f) => {
      const exists = f.potential_tests.some((x) => x.toLowerCase() === clean.toLowerCase());
      return {
        ...f,
        potential_tests: exists
          ? f.potential_tests.filter((x) => x.toLowerCase() !== clean.toLowerCase())
          : [...f.potential_tests, clean],
      };
    });
  }

  function jumpToPotentialTestsInCatalog(row: PhysicianRow) {
    const names = row.effective_potential_tests || [];
    if (names.length === 0) {
      window.showAlert(`No prescription history yet for ${row.name} to estimate potential tests.`, 'info');
      return;
    }
    setDetail(null);
    window.showTab('test-list');
    setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('lab:highlight-physician-tests', {
          detail: {
            physician: row.name,
            frequentTests: row.frequent_tests || [],
            testNames: names,
          },
        })
      );
    }, 80);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    const cleanName = form.name.trim();
    if (!cleanName) {
      window.showAlert(t('physicians.name_required', 'Physician name is required.'), 'warn');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        specialty: form.specialty.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        clinic_hospital: form.clinic_hospital.trim(),
        discount_rate: Number(form.discount_rate) || 0,
        potential_tests: form.potential_tests,
        notes: form.notes.trim(),
        is_active: form.is_active,
      };
      const isEdit = form.id != null;
      const res = await apiFetch(isEdit ? `/api/physicians/${form.id}` : '/api/physicians', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || 'Failed to save physician.', 'error');
        return;
      }
      const syncedMsg = body.synced_visits ? ` (synced ${body.synced_visits} existing visit(s))` : '';
      window.showAlert(
        isEdit
          ? `${t('physicians.updated', 'Physician updated and synced across all tabs!')}${syncedMsg}`
          : t('physicians.added', 'Physician added and synced across all tabs!'),
        'success'
      );
      const shouldReturn = returnToBooking;
      const savedName = body?.physician?.name || cleanName;
      setModalOpen(false);
      setReturnToBooking(false);
      if (typeof window.setSubTabUrl === 'function') window.setSubTabUrl('physicians', '');
      setRefreshTick((n) => n + 1);
      broadcastPhysiciansSynced();
      if (shouldReturn) {
        const w = window as unknown as { resumeBookingAfterPhysicianSaved?: (name?: string) => void };
        if (typeof w.resumeBookingAfterPhysicianSaved === 'function') {
          w.resumeBookingAfterPhysicianSaved(savedName);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(row: PhysicianRow) {
    if (row.id == null) return;
    const msg =
      row.total_visits > 0
        ? `Remove "${row.name}" from the directory? Their ${row.total_visits} historical visit(s) will remain preserved.`
        : `Delete physician "${row.name}" from the directory?`;
    if (!window.confirm(msg)) return;
    const res = await apiFetch(`/api/physicians/${row.id}`, { method: 'DELETE' });
    if (res.ok) {
      window.showAlert(t('physicians.deleted', 'Physician removed from directory.'), 'success');
      setRefreshTick((n) => n + 1);
      broadcastPhysiciansSynced();
    } else {
      const body = await res.json().catch(() => ({}));
      window.showAlert(body.error || 'Failed to delete physician.', 'error');
    }
  }

  async function handleImportFromVisits() {
    setImporting(true);
    try {
      const res = await apiFetch('/api/physicians/import-from-visits', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        window.showAlert(
          body.imported > 0
            ? `Imported ${body.imported} physician(s) from existing visits into the directory!`
            : 'All physicians from existing visits are already in the directory.',
          'success'
        );
        setRefreshTick((n) => n + 1);
        broadcastPhysiciansSynced();
      }
    } finally {
      setImporting(false);
    }
  }

  function jumpToDashboardVisits(physicianName: string) {
    setDetail(null);
    window.showTab('dashboard');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-dashboard-visits', { detail: { physician: physicianName } }));
    }, 80);
  }

  function jumpToTransactions(physicianName: string) {
    setDetail(null);
    window.showTab('transaction-history');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-transactions', { detail: { physician: physicianName } }));
    }, 80);
  }

  function jumpToStatistics(physicianName: string) {
    setDetail(null);
    window.showTab('statistics');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-statistics', { detail: { physician: physicianName } }));
    }, 80);
  }

  function openDetail(row: PhysicianRow) {
    setDetail({
      title: `🩺 ${row.name}`,
      subtitle: [row.specialty, row.clinic_hospital].filter(Boolean).join(' • ') || 'Referring Physician',
      badge: row.in_directory
        ? { label: row.is_active ? 'Active' : 'Inactive', tone: row.is_active ? 'ok' : 'info' }
        : { label: 'From Visits (Unsaved)', tone: 'warn' },
      fields: [
        { label: 'Specialty', value: row.specialty || '—' },
        { label: 'Phone', value: row.phone || '—' },
        { label: 'Email', value: row.email || '—' },
        { label: 'Clinic / Hospital', value: row.clinic_hospital || '—' },
        { label: 'Referral Discount %', value: row.discount_rate ? `${row.discount_rate}%` : '0%' },
        { label: 'Total Visits Referred', value: String(row.total_visits) },
        { label: 'Unique Patients', value: String(row.unique_patients) },
        { label: 'Total Revenue', value: `${row.total_revenue.toFixed(2)} EGP` },
        { label: 'Total Paid', value: `${row.total_paid.toFixed(2)} EGP` },
        { label: 'Last Referral Date', value: row.last_visit_date || '—' },
        {
          label: 'Frequent Demanded / Potential Tests',
          value: row.frequent_tests?.length
            ? row.frequent_tests.map((ft) => `${ft.name} (${ft.count}×)`).join(', ')
            : row.effective_potential_tests?.length
              ? row.effective_potential_tests.join(', ')
              : '—',
          fullWidth: true,
        },
        { label: 'Notes', value: row.notes || '—', fullWidth: true },
      ],
      actions: [
        { label: '📊 View Visits', primary: true, onClick: () => jumpToDashboardVisits(row.name) },
        { label: '🧾 View Transactions', onClick: () => jumpToTransactions(row.name) },
        { label: `🧪 Potential Tests (${row.effective_potential_tests?.length || 0})`, onClick: () => jumpToPotentialTestsInCatalog(row) },
        { label: '📈 Statistics', onClick: () => jumpToStatistics(row.name) },
        {
          label: row.in_directory ? '✏️ Edit Physician' : '💾 Save to Directory',
          onClick: () => {
            setDetail(null);
            openEditModal(row);
          },
        },
      ],
    });
  }

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginBottom: 24 }}>
        <div>
          <h1>🩺 {t('physicians.title', 'Referring Physicians')}</h1>
          <p style={{ color: 'var(--muted)' }}>
            {t(
              'physicians.subtitle',
              'Manage physicians that your patients visit — synced automatically with Test Booking, Dashboard, Transactions, Statistics, Reports, and Financial Analytics.'
            )}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {summary.unsaved_from_visits > 0 && (
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
              disabled={importing}
              onClick={handleImportFromVisits}
            >
              {importing ? 'Importing…' : `📥 Import ${summary.unsaved_from_visits} from Visits`}
            </button>
          )}
          <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' }} onClick={openAddModal}>
            ➕ {t('physicians.add_btn', 'Add Physician')}
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, marginBottom: 22 }}>
        <div className="glass-panel" style={{ padding: '14px 16px', borderLeft: '3px solid var(--teal)' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)' }}>{t('physicians.kpi_total', 'Total Physicians')}</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text)', marginTop: 4 }}>{summary.total_physicians}</div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{summary.directory_count} saved in directory</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px 16px', borderLeft: '3px solid var(--ok)' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)' }}>{t('physicians.kpi_active', 'Active in Dropdowns')}</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--ok)', marginTop: 4 }}>{summary.active_physicians}</div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Synced across booking &amp; filters</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px 16px', borderLeft: '3px solid #60a5fa' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)' }}>{t('physicians.kpi_visits', 'Referred Visits')}</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#60a5fa', marginTop: 4 }}>{summary.total_referred_visits}</div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Click any row to view visits</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px 16px', borderLeft: '3px solid var(--gold)' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)' }}>{t('physicians.kpi_revenue', 'Referred Revenue')}</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--gold)', marginTop: 4 }}>{summary.total_referred_revenue.toFixed(2)} EGP</div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Synced with Transaction History</div>
        </div>
      </div>

      {/* Filters */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 18 }}>
        <div className="search-box" style={{ margin: 0, flex: 1, minWidth: 240 }}>
          <span className="search-icon">⌕</span>
          <input
            type="text"
            placeholder={t('physicians.search_placeholder', 'Search by physician name, specialty, phone, or clinic...')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div style={{ width: 190 }}>
          <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 5 }}>
            {t('physicians.specialty', 'Specialty')}
          </label>
          <select style={inputStyle} value={specialtyFilter} onChange={(e) => setSpecialtyFilter(e.target.value)}>
            <option value="">All Specialties</option>
            {summary.specialties.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div style={{ width: 180 }}>
          <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 5 }}>
            {t('filters.status', 'Status')}
          </label>
          <select
            style={inputStyle}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive' | 'unsaved')}
          >
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="unsaved">From Visits (Unsaved)</option>
          </select>
        </div>
        {(search || specialtyFilter || statusFilter !== 'all') && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setSearch('');
              setSpecialtyFilter('');
              setStatusFilter('all');
            }}
          >
            ✕ Clear
          </button>
        )}
      </div>

      {/* Directory Table */}
      <div className="table-container">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>{t('physicians.col_name', 'Physician Name')}</th>
              <th>{t('physicians.specialty', 'Specialty')}</th>
              <th>{t('physicians.clinic', 'Clinic / Hospital')}</th>
              <th>{t('physicians.phone', 'Phone')}</th>
              <th>{t('physicians.visits', 'Visits / Patients')}</th>
              <th>{t('physicians.revenue', 'Revenue')}</th>
              <th>{t('physicians.top_tests', 'Top Tests')}</th>
              <th style={{ textAlign: 'right' }}>{t('table_headers.action', 'Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                  Loading physicians...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: 30, color: 'var(--muted)' }}>
                  {t('physicians.empty', 'No physicians found. Click "+ Add Physician" to add doctors your patients visit.')}
                </td>
              </tr>
            ) : (
              items.map((row, idx) => (
                <tr
                  key={row.id ?? `visit-${row.name}`}
                  style={{ cursor: 'pointer', opacity: row.is_active ? 1 : 0.6 }}
                  onClick={(e) => {
                    if (!isInteractiveTarget(e)) openDetail(row);
                  }}
                >
                  <td>{idx + 1}</td>
                  <td>
                    <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.name}</div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                      {!row.in_directory ? (
                        <span className="pill warn" style={{ fontSize: 10, padding: '1px 7px' }}>
                          From Visits
                        </span>
                      ) : row.is_active ? (
                        <span className="pill ok" style={{ fontSize: 10, padding: '1px 7px' }}>
                          Active
                        </span>
                      ) : (
                        <span className="pill ghost" style={{ fontSize: 10, padding: '1px 7px' }}>
                          Inactive
                        </span>
                      )}
                      {row.discount_rate > 0 && (
                        <span className="pill info" style={{ fontSize: 10, padding: '1px 7px' }}>
                          {row.discount_rate}% ref. discount
                        </span>
                      )}
                    </div>
                  </td>
                  <td style={{ color: 'var(--muted)' }}>{row.specialty || '—'}</td>
                  <td style={{ color: 'var(--muted)' }}>{row.clinic_hospital || '—'}</td>
                  <td style={{ color: 'var(--muted)' }}>{row.phone || '—'}</td>
                  <td>
                    <strong>{row.total_visits}</strong>{' '}
                    <span style={{ color: 'var(--muted)', fontSize: 12 }}>({row.unique_patients} pts)</span>
                  </td>
                  <td style={{ fontWeight: 600, color: 'var(--gold)' }}>{row.total_revenue.toFixed(2)} EGP</td>
                  <td style={{ color: 'var(--muted)', fontSize: 12, maxWidth: 200 }}>
                    {row.frequent_tests?.length
                      ? row.frequent_tests.slice(0, 3).map((ft) => `${ft.name} (${ft.count}×)`).join(', ')
                      : row.top_tests.length
                        ? row.top_tests.join(', ')
                        : '—'}
                  </td>
                  <td className="no-row-click" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '4px 8px', fontSize: 12, marginRight: 5 }}
                      title="View this physician's visits in Dashboard"
                      onClick={() => jumpToDashboardVisits(row.name)}
                    >
                      📊 Visits
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '4px 8px', fontSize: 12, marginRight: 5 }}
                      title="View this physician's transactions"
                      onClick={() => jumpToTransactions(row.name)}
                    >
                      🧾 Txns
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{
                        padding: '4px 8px',
                        fontSize: 12,
                        marginRight: 5,
                        borderColor: row.effective_potential_tests?.length ? 'var(--gold)' : undefined,
                        color: row.effective_potential_tests?.length ? 'var(--gold)' : 'var(--muted)',
                        opacity: row.effective_potential_tests?.length ? 1 : 0.55,
                      }}
                      title={
                        row.effective_potential_tests?.length
                          ? `Highlight ${row.name}'s frequent prescription tests in Tests List: ${row.effective_potential_tests.join(', ')}`
                          : 'No patient prescriptions recorded yet for this physician'
                      }
                      onClick={() => jumpToPotentialTestsInCatalog(row)}
                    >
                      🧪 Potential Tests{row.effective_potential_tests?.length ? ` (${row.effective_potential_tests.length})` : ''}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '4px 8px', fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)', marginRight: 5 }}
                      onClick={() => openEditModal(row)}
                    >
                      {row.in_directory ? '✏️ Edit' : '💾 Save'}
                    </button>
                    {row.in_directory && row.id != null && (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '4px 8px', fontSize: 12, borderColor: 'var(--danger)', color: 'var(--danger)' }}
                        onClick={() => handleDelete(row)}
                      >
                        🗑️
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Physician Modal */}
      {modalOpen && (
        <div className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 580 }}>
            <span className="close" onClick={() => closeFormModal(true)}>
              &times;
            </span>
            <h2 style={{ marginBottom: 6, color: 'var(--text)' }}>
              {form.id != null ? '✏️ Edit Physician' : '🩺 Add Referring Physician'}
            </h2>
            {returnToBooking && (
              <div
                style={{
                  marginBottom: 14,
                  padding: '9px 12px',
                  borderRadius: 8,
                  background: 'rgba(92, 189, 185, 0.14)',
                  border: '1px solid rgba(92, 189, 185, 0.4)',
                  color: 'var(--teal)',
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                📋 Adding physician for an active patient order — clicking Save will return you right back to complete the order.
              </div>
            )}
            <p style={{ marginBottom: 18, fontSize: 13, color: 'var(--muted)' }}>
              {form.id != null
                ? 'Renaming a physician automatically updates all linked visits and financial records across the app.'
                : 'Added physicians immediately appear in Test Booking, Dashboard, Transaction History, Statistics, and Reports.'}
            </p>
            <form onSubmit={handleSave}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Physician Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Dr. Ahmed Hassan"
                    style={inputStyle}
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Specialty
                  </label>
                  <input
                    type="text"
                    list="physician-specialty-options"
                    placeholder="e.g. Internal Medicine"
                    style={inputStyle}
                    value={form.specialty}
                    onChange={(e) => setForm((f) => ({ ...f, specialty: e.target.value }))}
                  />
                  <datalist id="physician-specialty-options">
                    {allSpecialtyOptions.map((sp) => (
                      <option key={sp} value={sp} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Phone Number
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 01012345678"
                    style={inputStyle}
                    value={form.phone}
                    onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Email
                  </label>
                  <input
                    type="email"
                    placeholder="doctor@clinic.com"
                    style={inputStyle}
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Clinic / Hospital
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Al-Salam Hospital / Downtown Clinic"
                    style={inputStyle}
                    value={form.clinic_hospital}
                    onChange={(e) => setForm((f) => ({ ...f, clinic_hospital: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                    Referral Discount (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    style={inputStyle}
                    value={form.discount_rate}
                    onChange={(e) => setForm((f) => ({ ...f, discount_rate: e.target.value }))}
                  />
                </div>
              </div>

              <div
                style={{
                  marginBottom: 12,
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: 'rgba(232, 192, 122, 0.08)',
                  border: '1px solid rgba(232, 192, 122, 0.25)',
                  fontSize: 12,
                  color: 'var(--muted)',
                }}
              >
                🧪 <strong style={{ color: 'var(--gold)' }}>Potential Tests</strong> are automatically estimated from the most frequently demanded tests in this physician&apos;s patient prescriptions.
              </div>

              <details style={{ marginBottom: 12 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                  Optional: Add extra custom potential tests manually ({form.potential_tests.length})
                </summary>
                <div style={{ marginTop: 8 }}>
                {form.potential_tests.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {form.potential_tests.map((pt) => (
                      <span
                        key={pt}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: 'rgba(92, 189, 185, 0.18)',
                          border: '1px solid rgba(92, 189, 185, 0.45)',
                          color: 'var(--teal)',
                        }}
                      >
                        {pt}
                        <button
                          type="button"
                          onClick={() => togglePotentialTest(pt)}
                          style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, fontWeight: 'bold' }}
                          title="Remove"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <input
                    type="text"
                    placeholder="Search lab tests or type a custom test name & press Add..."
                    style={inputStyle}
                    value={ptSearch}
                    onChange={(e) => setPtSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && ptSearch.trim()) {
                        e.preventDefault();
                        togglePotentialTest(ptSearch);
                        setPtSearch('');
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ whiteSpace: 'nowrap', borderColor: 'var(--teal)', color: 'var(--teal)' }}
                    onClick={() => {
                      if (ptSearch.trim()) {
                        togglePotentialTest(ptSearch);
                        setPtSearch('');
                      }
                    }}
                  >
                    + Add
                  </button>
                </div>
                {catalogTests.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 5,
                      maxHeight: 95,
                      overflowY: 'auto',
                      padding: 8,
                      borderRadius: 6,
                      background: 'rgba(0,0,0,0.2)',
                      border: '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    {catalogTests
                      .filter((name) => !ptSearch.trim() || name.toLowerCase().includes(ptSearch.trim().toLowerCase()))
                      .slice(0, 30)
                      .map((name) => {
                        const selected = form.potential_tests.some((x) => x.toLowerCase() === name.toLowerCase());
                        return (
                          <button
                            key={name}
                            type="button"
                            onClick={() => togglePotentialTest(name)}
                            style={{
                              fontSize: 11,
                              padding: '3px 8px',
                              borderRadius: 999,
                              cursor: 'pointer',
                              border: selected ? '1px solid var(--teal)' : '1px solid rgba(255,255,255,0.14)',
                              background: selected ? 'rgba(92, 189, 185, 0.22)' : 'rgba(255,255,255,0.04)',
                              color: selected ? 'var(--teal)' : 'var(--muted)',
                            }}
                          >
                            {selected ? `✓ ${name}` : `+ ${name}`}
                          </button>
                        );
                      })}
                  </div>
                )}
                </div>
              </details>

              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', display: 'block', marginBottom: 4 }}>
                  Notes
                </label>
                <textarea
                  rows={2}
                  placeholder="Clinic hours, preferred report format, partnership notes..."
                  style={inputStyle}
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                />
              </div>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 18, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
                />
                <span>Active (show in Test Booking &amp; filter autocomplete dropdowns across the app)</span>
              </label>

              <div style={{ textAlign: 'right' }}>
                <button type="button" className="btn ghost" onClick={() => closeFormModal(true)}>
                  {returnToBooking ? '← Back to Order' : t('actions.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold', marginLeft: 10 }}
                  disabled={saving}
                >
                  {saving
                    ? 'Saving…'
                    : returnToBooking
                      ? '💾 Save & Return to Order'
                      : form.id != null
                        ? 'Save Changes'
                        : 'Add Physician'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}
