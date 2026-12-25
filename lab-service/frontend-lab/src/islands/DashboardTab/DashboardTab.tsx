import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { PaginationControls } from '../../lib/PaginationControls';
import VisitsTable, { type VisitRow } from './VisitsTable';
import { onNavTabClick } from '../../lib/onNavTabClick';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';
import { useCurrentUser, DEFAULT_DASHBOARD_CARDS } from '../../lib/useCurrentUser';
import { useThemeTokens } from '../FinancialOverviewTab/financialCharts';
import {
  BUILTIN_CHART_IDS,
  BUILTIN_CHART_LABELS,
  PinnedFinancialChartBody,
  resolvePinnedChartMeta,
  type AnalyticsResponse,
  type FinancialChartPrefs,
  type RangeKey,
} from '../FinancialOverviewTab/financialChartCatalog';
import { resolveChartTitle } from '../FinancialOverviewTab/CustomGraphBuilder';

interface ClientRow {
  id: number;
  first_name: string;
  last_name: string;
  phone?: string;
  created_at?: string;
  updated_at?: string;
}

interface PagedVisits {
  items: VisitRow[];
  page: number;
  per_page: number;
  total_pages: number;
  total: number;
}

interface TestSummaryRow {
  id: number;
  name: string;
  pending: number;
  collected: number;
  total: number;
  lastActivity: string;
}

interface ManagedStaffUser {
  id: number;
  username: string;
  role: string;
  roles?: string[];
  employee_name?: string | null;
  is_active: boolean;
}

type ViewType = 'default' | 'total' | 'pending' | 'finished' | 'finished_results' | 'delivered_results' | 'tests';

const FINISHED_RESULTS_STATUSES = new Set([
  'partially_delivered',
  'awaiting_approval',
  'finished_send_failed',
  'suspended_delivery',
  'results_delivered_by_link',
]);

function AnimatedFlipCounter({ cardKey, value }: { cardKey: string; value: number }) {
  const storageKey = `helix_kpi_prev_${cardKey}`;
  const prevRef = useRef<number | null>(null);
  const [animDir, setAnimDir] = useState<'inc' | 'dec' | null>(null);
  const [animKey, setAnimKey] = useState(0);

  useEffect(() => {
    let prev = prevRef.current;
    if (prev === null) {
      try {
        const stored = sessionStorage.getItem(storageKey);
        if (stored !== null && stored !== '') {
          const parsed = Number(stored);
          if (Number.isFinite(parsed)) prev = parsed;
        }
      } catch {}
    }
    if (prev !== null && prev !== value) {
      setAnimDir(value > prev ? 'inc' : 'dec');
      setAnimKey((k) => k + 1);
    }
    prevRef.current = value;
    try {
      sessionStorage.setItem(storageKey, String(value));
    } catch {}
  }, [value, storageKey]);

  const cls = animDir === 'inc' ? 'kpi-flip-num kpi-flip-inc' : animDir === 'dec' ? 'kpi-flip-num kpi-flip-dec' : 'kpi-flip-num';
  return (
    <span className="kpi-flip-wrap">
      <span key={animKey} className={cls}>
        {value}
      </span>
    </span>
  );
}

function normalizeTimestampKey(d: string | undefined): string {
  if (!d || d === 'N/A') return '';
  const m = String(d).match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m) return '';
  const timePart = m[2] ? (m[2].length === 5 ? `${m[2]}:00` : m[2]) : '00:00:00';
  return `${m[1]} ${timePart}`;
}

const EMPTY_PAGED: PagedVisits = { items: [], page: 1, per_page: 100, total_pages: 1, total: 0 };
const COLLECTED_LIKE = new Set(['collected', 'partially_delivered', 'awaiting_approval', 'suspended_delivery', 'finished_send_failed', 'results_delivered_by_link']);

// Port of isDateInRange() (script_lab.js:171-186), used by the 'total' drill-down's date
// filter — kept as its own helper (rather than reusing it for 'tests' too) because the
// vanilla 'tests' branch does its own simpler inline date-string comparison instead; see
// testsRows below.
function isDateInRange(targetDateStr: string | undefined, from: string, to: string): boolean {
  if (!targetDateStr) return false;
  const targetDate = targetDateStr.includes('T') ? targetDateStr.split('T')[0] : targetDateStr.split(' ')[0];
  if (from && targetDate < from) return false;
  if (to && targetDate > to) return false;
  return true;
}

// Reads the app's own theme tokens, same as AttendanceDrillDownModal's TrendChart — matches
// the vanilla updateDashboard()'s dashboardTestDemandChart bar chart.
function DemandChart({ data }: { data: [string, number][] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    if (chartRef.current) {
      chartRef.current.destroy();
      chartRef.current = null;
    }
    const style = getComputedStyle(document.documentElement);
    const muted = style.getPropertyValue('--muted').trim() || '#8aa6b8';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map((d) => d[0]),
        datasets: [
          {
            label: 'Times Demanded',
            data: data.map((d) => d[1]),
            backgroundColor: 'rgba(92, 189, 185, 0.8)',
            borderColor: '#5cbdb9',
            borderWidth: 1,
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { precision: 0, color: muted } },
          x: { grid: { display: false }, ticks: { color: muted } },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data]);

  return <canvas ref={canvasRef} />;
}

export default function DashboardTab() {
  const { t } = useTranslations();
  const { user, loading: userLoading, isAdmin, isMaster } = useCurrentUser();
  const tokens = useThemeTokens();
  const canViewFinancials = isMaster || Boolean(user?.permissions.includes('financial-overview'));
  const visibleDashboardCards = useMemo(
    () => (user ? (user.dashboardCards && user.dashboardCards.length >= 0 ? user.dashboardCards : DEFAULT_DASHBOARD_CARDS) : []),
    [user]
  );
  // Roles that include the "All Patients" card support ordering tests; roles without it
  // should not see graphs or Latest Registered Clients on the Dashboard unless an Admin
  // explicitly grants a specific pinned graph to that user.
  const roleCanOrderTests = !userLoading && Boolean(user) && (isMaster || isAdmin || visibleDashboardCards.includes('all_patients'));
  const canNewOrderAction = isMaster || isAdmin || Boolean(user?.roleFeatures?.canNewOrderAction);
  const canEditPatientAction = isMaster || isAdmin || Boolean(user?.roleFeatures?.canEditPatientAction);
  const canClickPatientRecords = isMaster || isAdmin || Boolean(user?.roleFeatures?.clickablePatientRecords);
  const clickableCardSet = useMemo(
    () => new Set(user?.roleFeatures?.clickableDashboardCards || []),
    [user?.roleFeatures?.clickableDashboardCards]
  );
  const isCardClickable = (cardId: string) => isMaster || isAdmin || clickableCardSet.has(cardId);
  const viewToCardId = (v: ViewType) =>
    v === 'total'
      ? 'all_patients'
      : v === 'pending'
      ? 'samples_waiting'
      : v === 'finished'
      ? 'collected'
      : v === 'finished_results'
      ? 'finished_results'
      : v === 'delivered_results'
      ? 'delivered_results'
      : 'all_patients';

  const [clients, setClients] = useState<ClientRow[]>([]);
  const [allVisits, setAllVisits] = useState<VisitRow[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const [graphPrefs, setGraphPrefs] = useState<FinancialChartPrefs>({
    customCharts: [],
    builtInOverrides: {},
    hiddenBuiltInIds: [],
    dashboardPinnedIds: [],
    dashboardRange: '30d',
    hideDefaultDemandChart: false,
    pinnedGraphUsers: {},
  });
  const [finAnalytics, setFinAnalytics] = useState<AnalyticsResponse | null>(null);
  const [showGraphPicker, setShowGraphPicker] = useState(false);

  // Admin-only 3-dots menu & per-pinned-graph user visibility modal
  const [openGraphMenuId, setOpenGraphMenuId] = useState<string | null>(null);
  const [visibilityModalChart, setVisibilityModalChart] = useState<{ id: string; title: string } | null>(null);
  const [managedUsers, setManagedUsers] = useState<ManagedStaffUser[]>([]);
  const [loadingManagedUsers, setLoadingManagedUsers] = useState(false);
  const [selectedGraphUserIds, setSelectedGraphUserIds] = useState<Set<number>>(new Set());
  const [savingGraphVisibility, setSavingGraphVisibility] = useState(false);

  const [view, setView] = useState<ViewType>('default');
  const [page, setPage] = useState(1);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [clientsSortOrder, setClientsSortOrder] = useState<'desc' | 'asc'>('desc');
  const [filters, setFilters] = useState({ search: '', dateFrom: '', dateTo: '', status: '', physician: '', test: '', unfinishedOnly: false });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [pagedVisits, setPagedVisits] = useState<PagedVisits>(EMPTY_PAGED);
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  // Full clients+visits fetch — needed for the default view's KPI counts/chart/latest-clients
  // list, and the 'total'/'tests' drill-downs (still client-side aggregated, matching
  // script_lab.js's updateDashboard()/renderDashboardTable() exactly). 'pending'/'finished'
  // don't need this — they're server-paginated below, same as the vanilla version already was.
  useEffect(() => {
    let cancelled = false;
    Promise.all([apiFetch('/api/clients'), apiFetch('/api/visits')])
      .then(async ([clientsRes, visitsRes]) => {
        if (cancelled) return;
        if (clientsRes.ok) setClients(await clientsRes.json());
        if (visitsRes.ok) setAllVisits(await visitsRes.json());
      })
      .catch((err) => console.error('Failed to load dashboard data:', err));
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  useEffect(() => {
    if (view !== 'pending' && view !== 'finished' && view !== 'finished_results' && view !== 'delivered_results') return;
    const defaultStatusByView: Record<string, string> = {
      pending: 'pending',
      finished: 'collected',
      finished_results: 'finished_results',
      delivered_results: 'delivered_results',
    };
    const status = filters.unfinishedOnly ? 'partially_delivered' : filters.status || defaultStatusByView[view] || 'collected';
    const params = new URLSearchParams({ page: String(page), per_page: '100', status, sort: sortOrder });
    if (filters.search) params.set('search', filters.search);
    if (filters.dateFrom) params.set('date_from', filters.dateFrom);
    if (filters.dateTo) params.set('date_to', filters.dateTo);
    if (filters.physician) params.set('physician', filters.physician);
    if (filters.test) params.set('test', filters.test);

    let cancelled = false;
    apiFetch(`/api/visits?${params.toString()}`)
      .then((res) => (res.ok ? (res.json() as Promise<PagedVisits>) : null))
      .then((data) => {
        if (!cancelled && data) setPagedVisits(data);
      })
      .catch((err) => console.error('Failed to load dashboard table:', err));
    return () => {
      cancelled = true;
    };
  }, [view, page, filters, sortOrder, refreshTick]);

  // Re-fetch on returning to the tab — replicates showTab()'s now-removed
  // `case 'dashboard': resetDashboardView(); updateDashboard(); break;` (same self-attached
  // nav-tab click listener pattern as StatisticsTab/ActivityLogTab) — and on the
  // 'lab:refresh-dashboard' event dispatched by refreshVisibleTables() whenever something
  // elsewhere in the app (booking, uploads, results entry, bulk actions) could have changed
  // visit/client data, replicating that function's old direct updateDashboard()/
  // renderDashboardTable() calls (same bridge already used for Statistics — see
  // refreshVisibleTables() in script_lab.js).
  useEffect(() => {
    const onTabClick = () => {
      setView('default');
      setPage(1);
      setSelected(new Set());
      setRefreshTick((n) => n + 1);
    };
    const onExternalRefresh = () => setRefreshTick((n) => n + 1);
    const onFilterVisits = (e: Event) => {
      const detail = (e as CustomEvent<{ physician?: string; test?: string }>).detail || {};
      setView('total');
      setPage(1);
      setFilters({
        search: '',
        dateFrom: '',
        dateTo: '',
        status: '',
        physician: detail.physician || '',
        test: detail.test || '',
        unfinishedOnly: false,
      });
      setRefreshTick((n) => n + 1);
    };
    const onOpenDashboardView = (e: Event) => {
      const detail = (e as CustomEvent<{ view?: string }>).detail || {};
      const raw = detail.view || 'default';
      const mapped: ViewType =
        raw === 'collected' ? 'finished' :
        raw === 'total' || raw === 'pending' || raw === 'finished' || raw === 'finished_results' || raw === 'delivered_results' || raw === 'tests'
          ? raw
          : 'default';
      setView(mapped);
      setPage(1);
      setSelected(new Set());
      setFilters({ search: '', dateFrom: '', dateTo: '', status: '', physician: '', test: '', unfinishedOnly: false });
      setRefreshTick((n) => n + 1);
    };
    const offTabClick = onNavTabClick('dashboard', onTabClick);
    window.addEventListener('lab:refresh-dashboard', onExternalRefresh);
    window.addEventListener('lab:financial-charts-updated', onExternalRefresh);
    window.addEventListener('lab:filter-dashboard-visits', onFilterVisits);
    window.addEventListener('lab:open-dashboard-view', onOpenDashboardView);
    return () => {
      offTabClick();
      window.removeEventListener('lab:refresh-dashboard', onExternalRefresh);
      window.removeEventListener('lab:financial-charts-updated', onExternalRefresh);
      window.removeEventListener('lab:filter-dashboard-visits', onFilterVisits);
      window.removeEventListener('lab:open-dashboard-view', onOpenDashboardView);
    };
  }, []);

  // Load customizable dashboard graph preferences
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/dashboard/graph-prefs')
      .then((res) => (res.ok ? res.json() : null))
      .then((saved) => {
        if (!cancelled && saved) {
          setGraphPrefs({
            customCharts: Array.isArray(saved.customCharts) ? saved.customCharts : [],
            builtInOverrides: saved.builtInOverrides || {},
            hiddenBuiltInIds: Array.isArray(saved.hiddenBuiltInIds) ? saved.hiddenBuiltInIds : [],
            dashboardPinnedIds: Array.isArray(saved.dashboardPinnedIds) ? saved.dashboardPinnedIds : [],
            dashboardRange: saved.dashboardRange || '30d',
            hideDefaultDemandChart: Boolean(saved.hideDefaultDemandChart),
            pinnedGraphUsers: saved.pinnedGraphUsers && typeof saved.pinnedGraphUsers === 'object' ? saved.pinnedGraphUsers : {},
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  // Compute which pinned financial graphs are visible to the current user
  const visiblePinnedIds = useMemo(() => {
    const allPinned = graphPrefs.dashboardPinnedIds || [];
    if (isMaster || isAdmin) return allPinned;
    const pgu = graphPrefs.pinnedGraphUsers || {};
    const myIdNum = user?.id != null ? Number(user.id) : NaN;
    return allPinned.filter((chartId) => {
      const configuredList = pgu[chartId];
      if (Array.isArray(configuredList)) {
        return Number.isFinite(myIdNum) && configuredList.includes(myIdNum);
      }
      // If Admin hasn't configured per-user visibility for this pinned graph yet,
      // only roles that support ordering tests AND have financials permission see it.
      return roleCanOrderTests && canViewFinancials;
    });
  }, [graphPrefs.dashboardPinnedIds, graphPrefs.pinnedGraphUsers, isMaster, isAdmin, user?.id, roleCanOrderTests, canViewFinancials]);

  // Fetch financial analytics whenever at least one pinned graph is visible to this user
  useEffect(() => {
    if (visiblePinnedIds.length === 0) return;
    let cancelled = false;
    apiFetch(`/api/financial/overview-analytics?range=${graphPrefs.dashboardRange}`)
      .then((res) => (res.ok ? (res.json() as Promise<AnalyticsResponse>) : null))
      .then((json) => {
        if (!cancelled && json) setFinAnalytics(json);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visiblePinnedIds, graphPrefs.dashboardRange, refreshTick]);

  // Close open 3-dots dropdown on outside click
  useEffect(() => {
    if (!openGraphMenuId) return;
    const close = () => setOpenGraphMenuId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openGraphMenuId]);

  async function openPinnedVisibilityModal(chartId: string, title: string) {
    setOpenGraphMenuId(null);
    setVisibilityModalChart({ id: chartId, title });
    const existing = graphPrefs.pinnedGraphUsers?.[chartId];
    setSelectedGraphUserIds(new Set(Array.isArray(existing) ? existing.map(Number) : []));
    setLoadingManagedUsers(true);
    try {
      const res = await apiFetch('/api/auth/users');
      if (res.ok) {
        const list = (await res.json()) as ManagedStaffUser[];
        const nonAdminStaff = (Array.isArray(list) ? list : []).filter((u) => {
          const rl = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role];
          return !rl.some((r) => r.toLowerCase() === 'admin' || r.toLowerCase().endsWith('_master'));
        });
        setManagedUsers(nonAdminStaff);
      }
    } catch {
      setManagedUsers([]);
    } finally {
      setLoadingManagedUsers(false);
    }
  }

  async function handleSavePinnedVisibility() {
    if (!visibilityModalChart) return;
    setSavingGraphVisibility(true);
    try {
      const res = await apiFetch(
        `/api/dashboard/pinned-graphs/${encodeURIComponent(visibilityModalChart.id)}/visibility`,
        {
          method: 'PUT',
          body: JSON.stringify({ user_ids: [...selectedGraphUserIds] }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(data.error || 'Failed to update graph visibility.', 'error');
        return;
      }
      setGraphPrefs((prev) => ({
        ...prev,
        pinnedGraphUsers: data.pinnedGraphUsers || {
          ...(prev.pinnedGraphUsers || {}),
          [visibilityModalChart.id]: [...selectedGraphUserIds],
        },
      }));
      window.showAlert('Pinned graph visibility updated!', 'success');
      setVisibilityModalChart(null);
    } catch {
      window.showAlert('Error saving graph visibility.', 'error');
    } finally {
      setSavingGraphVisibility(false);
    }
  }

  async function saveDashboardGraphPrefs(
    patch: Partial<Pick<FinancialChartPrefs, 'dashboardPinnedIds' | 'dashboardRange' | 'hideDefaultDemandChart'>>
  ) {
    const next: FinancialChartPrefs = { ...graphPrefs, ...patch };
    setGraphPrefs(next);
    try {
      const res = await apiFetch('/api/dashboard/graph-prefs', {
        method: 'PUT',
        body: JSON.stringify({
          dashboardPinnedIds: next.dashboardPinnedIds,
          dashboardRange: next.dashboardRange,
          hideDefaultDemandChart: next.hideDefaultDemandChart,
        }),
      });
      if (!res.ok) {
        window.showAlert('Failed to save dashboard graph preferences.', 'error');
      } else {
        window.dispatchEvent(new CustomEvent('lab:financial-charts-updated'));
      }
    } catch {
      window.showAlert('Error saving dashboard graph preferences.', 'error');
    }
  }

  function handleTogglePinnedFinancialGraph(chartId: string) {
    const exists = graphPrefs.dashboardPinnedIds.includes(chartId);
    const nextIds = exists
      ? graphPrefs.dashboardPinnedIds.filter((id) => id !== chartId)
      : [...graphPrefs.dashboardPinnedIds, chartId];
    saveDashboardGraphPrefs({ dashboardPinnedIds: nextIds });
  }

  function handleRemovePinnedFromDashboard(chartId: string, title: string) {
    if (!window.confirm(`Remove "${title}" from the Main Dashboard? (It stays available in the Financial tab.)`)) {
      return;
    }
    const nextIds = graphPrefs.dashboardPinnedIds.filter((id) => id !== chartId);
    saveDashboardGraphPrefs({ dashboardPinnedIds: nextIds });
    window.showAlert('Graph removed from Main Dashboard.', 'info');
  }

  function handleDeleteDefaultDemandChart() {
    if (!window.confirm('Remove the "Most Demanded Tests" graph from the Main Dashboard? You can restore it anytime.')) {
      return;
    }
    saveDashboardGraphPrefs({ hideDefaultDemandChart: true });
    window.showAlert('Default graph removed from Main Dashboard.', 'info');
  }

  // A filter/page/view change always invalidates whatever was checked — buildAdminTableHTML
  // rebuilt fresh (always-unchecked) checkboxes on every render too, so nothing carried over.
  useEffect(() => {
    setSelected(new Set());
  }, [view, page, filters]);

  const stats = useMemo(() => {
    const clientsWithVisits = new Set(allVisits.map((v) => v.patient_id));
    const unbookedCount = clients.filter((c) => !clientsWithVisits.has(c.id)).length;
    return {
      total: allVisits.length + unbookedCount,
      pending: allVisits.filter((v) => v.status === 'pending').length,
      finished: allVisits.filter((v) => v.status === 'collected').length,
      finishedResults: allVisits.filter((v) => FINISHED_RESULTS_STATUSES.has(v.status)).length,
      deliveredResults: allVisits.filter((v) => v.status === 'results_delivered_by_link').length,
      uniqueTests: new Set(allVisits.flatMap((v) => v.tests || [])).size,
    };
  }, [clients, allVisits]);

  const latestClients = useMemo(() => {
    // Track each client's most recent activity across profile updates AND any lab visit process
    const latestVisitByClient = new Map<number, string>();
    allVisits.forEach((v) => {
      const ts = v.last_activity_at || v.date || '';
      const key = normalizeTimestampKey(ts);
      const prev = latestVisitByClient.get(v.patient_id);
      if (!prev || key > normalizeTimestampKey(prev)) {
        latestVisitByClient.set(v.patient_id, ts);
      }
    });

    const enriched = clients.map((c) => {
      const candidates = [c.created_at || '', c.updated_at || '', latestVisitByClient.get(c.id) || ''].filter(Boolean);
      let latestTs = c.created_at || '';
      let latestKey = normalizeTimestampKey(latestTs);
      for (const cand of candidates) {
        const k = normalizeTimestampKey(cand);
        if (k > latestKey) {
          latestKey = k;
          latestTs = cand;
        }
      }
      return { ...c, latestActivity: latestTs, latestKey };
    });

    enriched.sort((a, b) => {
      const cmp = a.latestKey.localeCompare(b.latestKey);
      if (cmp !== 0) return clientsSortOrder === 'asc' ? cmp : -cmp;
      return clientsSortOrder === 'asc' ? a.id - b.id : b.id - a.id;
    });
    return enriched.slice(0, 5);
  }, [clients, allVisits, clientsSortOrder]);

  const topTests = useMemo(() => {
    const counts: Record<string, number> = {};
    allVisits.forEach((v) => (v.tests || []).forEach((name) => (counts[name] = (counts[name] || 0) + 1)));
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [allVisits]);

  const totalView = useMemo(() => {
    if (view !== 'total') return { pageItems: [] as VisitRow[], totalCount: 0, totalPages: 1, startIndex: 0 };
    const clientsWithVisits = new Set(allVisits.map((v) => v.patient_id));
    const unbooked: VisitRow[] = clients
      .filter((c) => !clientsWithVisits.has(c.id))
      .map((c) => {
        const created = c.created_at || 'N/A';
        const updated = c.updated_at || created;
        const hasNewer = Boolean(c.updated_at && c.created_at && normalizeTimestampKey(c.updated_at) > normalizeTimestampKey(c.created_at));
        return {
          patient_id: c.id,
          date: created,
          last_activity_at: hasNewer ? updated : created,
          has_newer_activity: hasNewer,
          visit_id: `2024${String(c.id).padStart(4, '0')}`,
          patient_name: `${c.first_name} ${c.last_name}`,
          phone: c.phone || 'N/A',
          physician_name: '',
          tests: ['None'],
          status: 'registered',
        };
      });

    let filtered: VisitRow[] = [...allVisits, ...unbooked];
    if (filters.dateFrom || filters.dateTo) {
      filtered = filtered.filter((v) => isDateInRange(v.last_activity_at || v.date, filters.dateFrom, filters.dateTo));
    }
    if (filters.status) filtered = filtered.filter((v) => v.status === filters.status);
    if (filters.physician) {
      const p = filters.physician.toLowerCase();
      filtered = filtered.filter((v) => (v.physician_name || '').toLowerCase().includes(p));
    }
    if (filters.test) {
      const parts = filters.test
        .split('+')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
      if (parts.length > 0) {
        filtered = filtered.filter((v) => {
          const vTests = (v.tests || []).map((t) => t.toLowerCase());
          return parts.every((part) => vTests.some((vt) => vt.includes(part)));
        });
      }
    }
    if (filters.search) {
      const s = filters.search.toLowerCase();
      filtered = filtered.filter(
        (v) => v.visit_id.toLowerCase().includes(s) || v.patient_name.toLowerCase().includes(s) || (v.phone || '').toLowerCase().includes(s)
      );
    }
    filtered.sort((a, b) => {
      const ka = normalizeTimestampKey(a.last_activity_at || a.date);
      const kb = normalizeTimestampKey(b.last_activity_at || b.date);
      const cmp = ka.localeCompare(kb);
      if (cmp !== 0) return sortOrder === 'asc' ? cmp : -cmp;
      const ida = Number(a.id ?? a.patient_id ?? 0);
      const idb = Number(b.id ?? b.patient_id ?? 0);
      return sortOrder === 'asc' ? ida - idb : idb - ida;
    });

    const perPage = 100;
    const totalCount = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
    const safePage = Math.min(Math.max(1, page), totalPages);
    const startIndex = (safePage - 1) * perPage;
    return { pageItems: filtered.slice(startIndex, startIndex + perPage), totalCount, totalPages, startIndex };
  }, [view, allVisits, clients, filters, page, sortOrder]);

  const allOrderedTestNames = useMemo(() => {
    const names = new Set<string>();
    allVisits.forEach((v) => (v.tests || []).forEach((name) => {
      if (name && name !== 'None') names.add(name);
    }));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [allVisits]);

  // Share live dashboard stats with the global tab-aware Lab Assistant chatbot
  useEffect(() => {
    const w = window as unknown as { __labAssistantContext?: Record<string, unknown> };
    w.__labAssistantContext = {
      ...(w.__labAssistantContext || {}),
      dashboard: {
        total: stats.total,
        pending: stats.pending,
        finished: stats.finished,
        uniqueTests: stats.uniqueTests,
        topTests: topTests.slice(0, 5),
        activeView: view,
      },
    };
  }, [stats, topTests, view]);

  const testsRows = useMemo(() => {
    if (view !== 'tests') return [] as TestSummaryRow[];
    const summary: Record<string, { total: number; pending: number; collected: number; lastActivity: string }> = {};
    const physFilter = filters.physician.trim().toLowerCase();
    const testFilterParts = filters.test
      .split('+')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const searchLower = filters.search.trim().toLowerCase();

    allVisits.forEach((v) => {
      const effectiveTs = v.last_activity_at || v.date || '';
      if (filters.dateFrom || filters.dateTo) {
        if (!effectiveTs) return;
        const rowDate = effectiveTs.includes('T') ? effectiveTs.split('T')[0] : effectiveTs.split(' ')[0];
        if (filters.dateFrom && rowDate < filters.dateFrom) return;
        if (filters.dateTo && rowDate > filters.dateTo) return;
      }
      if (filters.status && v.status !== filters.status) return;
      if (filters.unfinishedOnly && v.status !== 'partially_delivered') return;
      if (physFilter && !(v.physician_name || '').toLowerCase().includes(physFilter)) return;

      (v.tests || []).forEach((name) => {
        if (!name || name === 'None') return;
        if (testFilterParts.length > 0 && !testFilterParts.some((part) => name.toLowerCase().includes(part))) return;
        if (
          searchLower &&
          !name.toLowerCase().includes(searchLower) &&
          !(v.patient_name || '').toLowerCase().includes(searchLower) &&
          !(v.visit_id || '').toLowerCase().includes(searchLower)
        ) {
          return;
        }
        if (!summary[name]) summary[name] = { total: 0, pending: 0, collected: 0, lastActivity: '' };
        summary[name].total++;
        if (v.status === 'pending') summary[name].pending++;
        if (COLLECTED_LIKE.has(v.status)) summary[name].collected++;
        if (normalizeTimestampKey(effectiveTs) > normalizeTimestampKey(summary[name].lastActivity)) {
          summary[name].lastActivity = effectiveTs;
        }
      });
    });
    return Object.entries(summary)
      .sort((a, b) => {
        const ka = normalizeTimestampKey(a[1].lastActivity);
        const kb = normalizeTimestampKey(b[1].lastActivity);
        const cmp = ka.localeCompare(kb);
        if (cmp !== 0) return sortOrder === 'asc' ? cmp : -cmp;
        return b[1].total - a[1].total;
      })
      .map(([name, s], i) => ({ id: i + 1, name, ...s }));
  }, [view, allVisits, filters, sortOrder]);

  const testsTotals = useMemo(
    () =>
      testsRows.reduce(
        (acc, r) => ({
          total: acc.total + r.total,
          pending: acc.pending + r.pending,
          collected: acc.collected + r.collected,
        }),
        { total: 0, pending: 0, collected: 0 }
      ),
    [testsRows]
  );

  const hasActiveFilters = Boolean(
    filters.search || filters.dateFrom || filters.dateTo || filters.status || filters.physician || filters.test || filters.unfinishedOnly
  );

  function clearAllFilters() {
    setFilters({ search: '', dateFrom: '', dateTo: '', status: '', physician: '', test: '', unfinishedOnly: false });
    setPage(1);
  }

  function updateFilter(patch: Partial<typeof filters>) {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  }

  function openDrilldown(type: Exclude<ViewType, 'default'>) {
    setView(type);
    setPage(1);
    setFilters((f) => ({ ...f, search: '' })); // matches showDashboardTable() resetting only #dash-search
  }

  async function handleCollectSample(visitId: string) {
    try {
      const res = await apiFetch(`/api/visits/${encodeURIComponent(visitId)}/collect`, { method: 'PUT' });
      if (!res.ok) throw new Error('Failed to update sample status.');
      window.showAlert(t('alerts.sample_collected', 'Sample marked as collected!'), 'success');
      // Auto-redirect workflow: Collect -> Collected card view
      setFilters((f) => ({ ...f, status: '', unfinishedOnly: false }));
      setView('finished');
      setPage(1);
      setRefreshTick((n) => n + 1);
      window.dispatchEvent(new CustomEvent('lab:refresh-dashboard'));
    } catch {
      window.showAlert(t('alerts.sample_db_error', 'Database error while updating sample.'), 'error');
    }
  }

  async function handleBulkDelete() {
    const ids = [...selected];
    if (ids.length === 0) return;
    if (!window.confirm(t('alerts.confirm_delete_visits', 'Delete {count} order(s)/visit(s)? This cannot be undone. Any payment already recorded for them is not affected.', { count: ids.length }))) {
      return;
    }
    let succeeded = 0;
    const failures: string[] = [];
    for (const id of ids) {
      try {
        const res = await apiFetch(`/api/visits/${id}`, { method: 'DELETE' });
        if (res.ok) {
          succeeded++;
        } else {
          const body = await res.json().catch(() => ({}));
          failures.push(`#${id}: ${body.error || res.status}`);
        }
      } catch (err) {
        failures.push(`#${id}: ${(err as Error).message}`);
      }
    }
    if (failures.length === 0) {
      window.showAlert(t('alerts.visits_deleted', 'Deleted {count} order(s)/visit(s).', { count: succeeded }), 'success');
    } else if (succeeded === 0) {
      window.showAlert(t('alerts.visits_delete_error', 'Error deleting orders/visits: {msg}', { msg: failures.join('; ') }), 'error');
    } else {
      window.showAlert(
        t('alerts.visits_delete_partial', 'Deleted {ok}; {failed} failed: {msg}', { ok: succeeded, failed: failures.length, msg: failures.join('; ') }),
        'warn'
      );
    }
    setSelected(new Set());
    setRefreshTick((n) => n + 1);
  }

  function toggleRow(id: number, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAll(ids: number[], checked: boolean) {
    setSelected(checked ? new Set(ids) : new Set());
  }

  const filterInputStyle = {
    width: '100%',
    padding: 8,
    borderRadius: 4,
    border: '1px solid rgba(255,255,255,0.1)',
    background: 'rgba(0,0,0,0.3)',
    color: 'white',
  } as const;

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ color: 'var(--text)', margin: 0 }}>{t('dashboard.title', 'Laboratory Dashboard')}</h2>
        {view === 'default' && (isAdmin || (roleCanOrderTests && canViewFinancials)) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {graphPrefs.hideDefaultDemandChart && !canViewFinancials && isAdmin && (
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '7px 12px', fontSize: 12 }}
                onClick={() => saveDashboardGraphPrefs({ hideDefaultDemandChart: false })}
              >
                ↺ {t('dashboard.restore_default_graph', 'Restore Default Graph')}
              </button>
            )}
            {canViewFinancials && (
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '7px 14px', fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                onClick={() => setShowGraphPicker(true)}
              >
                📊 {t('dashboard.customize_graphs', 'Customize Graphs')}
                {graphPrefs.dashboardPinnedIds.length > 0 && (
                  <span className="pill info" style={{ marginLeft: 6, padding: '1px 7px', fontSize: 11 }}>
                    {graphPrefs.dashboardPinnedIds.length}
                  </span>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="dashboard-top-cards">
        {visibleDashboardCards.map((cardId) => {
          if (cardId === 'all_patients') {
            return (
              <button key={cardId} className={`stat-card-btn bg-blue ${view === 'total' ? 'active-card' : ''}`} onClick={() => openDrilldown('total')}>
                <div className="details">
                  <h3>{t('dashboard.all_patients', 'All Patients')}</h3>
                  <div className="val"><AnimatedFlipCounter cardKey="all_patients" value={stats.total} /></div>
                </div>
                <div className="icon">👥</div>
              </button>
            );
          }
          if (cardId === 'samples_waiting') {
            return (
              <button key={cardId} className={`stat-card-btn bg-cyan ${view === 'pending' ? 'active-card' : ''}`} onClick={() => openDrilldown('pending')}>
                <div className="details">
                  <h3>{t('dashboard.samples_waiting', 'Samples Waiting For Collection')}</h3>
                  <div className="val"><AnimatedFlipCounter cardKey="samples_waiting" value={stats.pending} /></div>
                </div>
                <div className="icon">🧪</div>
              </button>
            );
          }
          if (cardId === 'collected') {
            return (
              <button key={cardId} className={`stat-card-btn bg-orange ${view === 'finished' ? 'active-card' : ''}`} onClick={() => openDrilldown('finished')}>
                <div className="details">
                  <h3>{t('dashboard.collected_stat', 'Collected')}</h3>
                  <div className="val"><AnimatedFlipCounter cardKey="collected" value={stats.finished} /></div>
                </div>
                <div className="icon">🧫</div>
              </button>
            );
          }
          if (cardId === 'finished_results') {
            return (
              <button key={cardId} className={`stat-card-btn bg-teal ${view === 'finished_results' ? 'active-card' : ''}`} onClick={() => openDrilldown('finished_results')}>
                <div className="details">
                  <h3>{t('dashboard.finished_results', 'Finished Results')}</h3>
                  <div className="val"><AnimatedFlipCounter cardKey="finished_results" value={stats.finishedResults} /></div>
                </div>
                <div className="icon">📋</div>
              </button>
            );
          }
          if (cardId === 'delivered_results') {
            return (
              <button key={cardId} className={`stat-card-btn bg-green ${view === 'delivered_results' ? 'active-card' : ''}`} onClick={() => openDrilldown('delivered_results')}>
                <div className="details">
                  <h3>{t('dashboard.delivered_results', 'Delivered Results')}</h3>
                  <div className="val"><AnimatedFlipCounter cardKey="delivered_results" value={stats.deliveredResults} /></div>
                </div>
                <div className="icon">✅</div>
              </button>
            );
          }
          return null;
        })}
      </div>

      {view === 'default' ? (
        (roleCanOrderTests || visiblePinnedIds.length > 0) && (
        <div className="bento" style={{ marginTop: 24 }}>
          {roleCanOrderTests && (
          <div className={`card ${graphPrefs.hideDefaultDemandChart && visiblePinnedIds.length === 0 ? 'col-12' : 'col-6'}`}>
            <div className="card-h" style={{ gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ color: 'var(--text)', margin: 0 }}>{t('dashboard.latest_clients', 'Latest Registered Clients')}</h3>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '4px 10px', fontSize: 11, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                onClick={() => setClientsSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
                title="Toggle sorting between Newest → Oldest and Oldest → Newest"
              >
                {clientsSortOrder === 'asc' ? '⬆️ Oldest → Newest' : '⬇️ Newest → Oldest'}
              </button>
            </div>
            <div className="table-container" style={{ background: 'transparent', border: 'none', boxShadow: 'none' }}>
              <table style={{ width: '100%', fontSize: 13 }}>
                <thead>
                  <tr>
                    <th>{t('table_headers.id', 'ID')}</th>
                    <th>{t('table_headers.name', 'Name')}</th>
                    <th
                      style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
                      onClick={() => setClientsSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
                      title="Click to toggle sort order"
                    >
                      {t('table_headers.latest_activity', 'Latest Activity')}{' '}
                      <span style={{ color: 'var(--teal)', fontSize: 10 }}>{clientsSortOrder === 'asc' ? '▲' : '▼'}</span>
                    </th>
                    <th style={{ textAlign: 'right' }}>{t('table_headers.action', 'Action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {latestClients.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: 'var(--muted)', padding: 20 }}>
                        {t('alerts.empty_no_clients_registered', 'No clients registered yet.')}
                      </td>
                    </tr>
                  ) : (
                    latestClients.map((c) => (
                      <tr
                        key={c.id}
                        className={canClickPatientRecords ? 'clickable-row' : undefined}
                        title={canClickPatientRecords ? 'Click to view patient details' : undefined}
                        onClick={
                          canClickPatientRecords
                            ? (e) => {
                                if (isInteractiveTarget(e)) return;
                                setDetail({
                                  title: `${c.first_name} ${c.last_name}`,
                                  subtitle: `Patient ID: 2024${String(c.id).padStart(4, '0')}`,
                                  description: 'Recently registered patient. Use the actions below to book lab tests, open visit history, or edit their profile.',
                                  fields: [
                                    { label: 'Patient Code', value: `2024${String(c.id).padStart(4, '0')}` },
                                    { label: 'Phone', value: c.phone || 'N/A' },
                                    { label: 'Registered On', value: c.created_at ? window.formatCairoDateTime(c.created_at, false) : 'N/A' },
                                    { label: 'Latest Activity', value: c.latestActivity ? window.formatCairoDateTime(c.latestActivity, false) : 'N/A' },
                                  ],
                                  actions: [
                                    ...(canNewOrderAction ? [{ label: '📋 Book Test', primary: true, onClick: () => window.openBookTestModal(c.id) }] : []),
                                    { label: '📑 Visit History', onClick: () => window.openPatientHistoryModal(c.id) },
                                    ...(canEditPatientAction ? [{ label: '✏️ Edit Patient', onClick: () => window.quickEditPatient(c.id) }] : []),
                                  ],
                                });
                              }
                            : undefined
                        }
                      >
                        <td>
                          <strong>2024{String(c.id).padStart(4, '0')}</strong>
                        </td>
                        <td>
                          {c.first_name} {c.last_name}
                        </td>
                        <td style={{ color: 'var(--muted)', fontSize: 11.5, whiteSpace: 'nowrap' }}>
                          {c.latestActivity ? window.formatCairoDateTime(c.latestActivity, false) : 'N/A'}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {canNewOrderAction && (
                            <button
                              className="btn"
                              style={{ background: 'var(--teal)', color: '#04121d', padding: '6px 12px', fontSize: 11 }}
                              onClick={() => window.openBookTestModal(c.id)}
                            >
                              {t('alerts.btn_book_test_short', '📋 Book Test')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}

          {roleCanOrderTests && !graphPrefs.hideDefaultDemandChart && (
            <div
              className="card col-6"
              style={{ cursor: canViewFinancials ? 'pointer' : 'default', transition: 'transform 0.2s' }}
              onClick={() => {
                if (canViewFinancials) window.showTab('financial-overview');
              }}
            >
              <div className="card-h" style={{ gap: 8 }}>
                <h3 style={{ color: 'var(--text)', margin: 0 }}>{t('dashboard.most_demanded_tests', 'Most Demanded Tests')}</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {canViewFinancials && (
                    <span style={{ fontSize: 11, color: 'var(--teal)' }}>{t('dashboard.click_for_financials', 'Click for Financials ➔')}</span>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      className="fin-icon-action danger"
                      title="Delete this graph from Main Dashboard"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteDefaultDemandChart();
                      }}
                    >
                      🗑️
                    </button>
                  )}
                </div>
              </div>
              <div style={{ position: 'relative', height: 220, width: '100%' }}>
                <DemandChart data={topTests} />
              </div>
            </div>
          )}

          {visiblePinnedIds.map((chartId) => {
              const meta = resolvePinnedChartMeta(chartId, graphPrefs);
              if (!meta) return null;
              const colClass = meta.span === 'full' ? 'col-12' : 'col-6';
              const rangeLabels: Record<RangeKey, string> = {
                '7d': '7 Days',
                '30d': '30 Days',
                '90d': '90 Days',
                ytd: 'This Year',
                all: 'All Time',
              };
              const assignedIds = graphPrefs.pinnedGraphUsers?.[chartId];
              const isMenuOpen = openGraphMenuId === chartId;
              return (
                <div key={chartId} className={`card ${colClass} dash-pinned-card`}>
                  <div className="card-h" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3 style={{ color: 'var(--text)', margin: 0, fontSize: 15 }}>
                        {meta.icon} {meta.title}
                      </h3>
                      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>{meta.subtitle} · {rangeLabels[graphPrefs.dashboardRange]}</span>
                        {isAdmin && Array.isArray(assignedIds) && (
                          <span className="pill info" style={{ fontSize: 10, padding: '1px 7px' }}>
                            {assignedIds.length === 0 ? '🔒 Admins only' : `👥 ${assignedIds.length} user(s)`}
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
                      {canViewFinancials && (
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '4px 10px', fontSize: 11 }}
                          onClick={() => window.showTab('financial-overview')}
                        >
                          {t('dashboard.open_financials', 'Financials ➔')}
                        </button>
                      )}
                      {isAdmin && (
                        <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="btn ghost dash-pinned-dots-btn"
                            aria-label="Configure pinned graph visibility"
                            title="Manage who can see this pinned graph"
                            onClick={() => setOpenGraphMenuId(isMenuOpen ? null : chartId)}
                          >
                            ⋮
                          </button>
                          {isMenuOpen && (
                            <div className="dash-pinned-dots-menu">
                              <button
                                type="button"
                                className="dash-pinned-dots-item"
                                onClick={() => openPinnedVisibilityModal(chartId, meta.title)}
                              >
                                <span>👥</span>
                                <span>Manage Who Can See</span>
                              </button>
                              <button
                                type="button"
                                className="dash-pinned-dots-item danger"
                                onClick={() => {
                                  setOpenGraphMenuId(null);
                                  handleRemovePinnedFromDashboard(chartId, meta.title);
                                }}
                              >
                                <span>🗑️</span>
                                <span>Remove from Dashboard</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {finAnalytics ? (
                    <PinnedFinancialChartBody
                      chartId={chartId}
                      prefs={graphPrefs}
                      data={finAnalytics}
                      tokens={tokens}
                      height={250}
                    />
                  ) : (
                    <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
                      Loading financial chart...
                    </div>
                  )}
                </div>
              );
            })}
        </div>
        )
      ) : (
        <>
          <div style={{ display: 'flex', gap: 15, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 20, marginTop: 24 }}>
            <button
              className="btn ghost"
              style={{ height: 38, borderColor: 'var(--teal)', color: 'var(--teal)' }}
              onClick={() => setView('default')}
            >
              ⬅ {t('actions.back', 'Back')}
            </button>

            <div className="search-box" style={{ margin: 0, flex: 1, minWidth: 200 }}>
              <span className="search-icon">⌕</span>
              <input
                type="text"
                placeholder={view === 'tests' ? 'Search test or patient name...' : 'Search Code, Name, Phone...'}
                value={filters.search}
                onChange={(e) => updateFilter({ search: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <div style={{ width: 130 }}>
                <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
                  {t('filters.from_date', 'From Date')}
                </label>
                <input type="date" style={filterInputStyle} value={filters.dateFrom} onChange={(e) => updateFilter({ dateFrom: e.target.value })} />
              </div>
              <div style={{ width: 130 }}>
                <label style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
                  {t('filters.to_date', 'To Date')}
                </label>
                <input type="date" style={filterInputStyle} value={filters.dateTo} onChange={(e) => updateFilter({ dateTo: e.target.value })} />
              </div>
            </div>

            <div style={{ width: 155 }}>
              <label style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
                {t('table_headers.test', 'Test')}
              </label>
              <input
                type="text"
                list="dashboard-ordered-tests-datalist"
                placeholder="e.g. CBC"
                style={filterInputStyle}
                value={filters.test}
                onChange={(e) => updateFilter({ test: e.target.value })}
              />
              <datalist id="dashboard-ordered-tests-datalist">
                {allOrderedTestNames.map((tn) => (
                  <option key={tn} value={tn} />
                ))}
              </datalist>
            </div>

            {view === 'total' && (
              <>
                <div style={{ width: 150 }}>
                  <label style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
                    {t('filters.status', 'Status')}
                  </label>
                  <select style={filterInputStyle} value={filters.status} onChange={(e) => updateFilter({ status: e.target.value })}>
                    <option value="">{t('filters.all_statuses', 'All Statuses')}</option>
                    <option value="registered">{t('alerts.status_registered', 'Registered')}</option>
                    <option value="pending">{t('alerts.status_pending_badge', 'Pending')}</option>
                    <option value="collected">{t('status.collected_short', 'Collected')}</option>
                    <option value="partially_delivered">{t('status.partially_delivered', 'Partially Delivered')}</option>
                    <option value="awaiting_approval">{t('status.awaiting_approval', 'Waiting for Approval')}</option>
                    <option value="suspended_delivery">🚩 Suspended (Waiting for Internet)</option>
                    <option value="results_delivered_by_link">{t('status.delivered_link', 'Delivered (Link)')}</option>
                    <option value="finished_send_failed">{t('status.finished_send_failed', 'Finished (Failed to Send)')}</option>
                  </select>
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    height: 38,
                    padding: '0 12px',
                    borderRadius: 4,
                    border: '1px solid rgba(255,255,255,0.1)',
                    background: 'rgba(0,0,0,0.2)',
                    color: 'var(--text)',
                    fontSize: 13,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <input type="checkbox" checked={filters.unfinishedOnly} onChange={(e) => updateFilter({ unfinishedOnly: e.target.checked })} />
                  🔴 {t('dashboard.unfinished_reports_only', 'Unfinished Reports Only')}
                </label>
              </>
            )}

            <div style={{ width: 155 }}>
              <label style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: 6, display: 'block' }}>
                {t('table_headers.physician', 'Physician')}
              </label>
              <input
                type="text"
                list="physician-datalist"
                placeholder="Any"
                style={filterInputStyle}
                value={filters.physician}
                onChange={(e) => updateFilter({ physician: e.target.value })}
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                className="btn ghost"
                style={{ height: 38, borderColor: 'var(--warn)', color: 'var(--warn)' }}
                onClick={clearAllFilters}
              >
                ✕ Clear Filters
              </button>
            )}
          </div>

          {view === 'tests' ? (
            <>
              <div
                className="glass-panel"
                style={{
                  padding: '12px 16px',
                  marginBottom: 15,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  border: '1px solid rgba(45, 212, 191, 0.25)',
                }}
              >
                <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                  <div>
                    <span style={{ color: 'var(--muted)' }}>Matching Orders: </span>
                    <strong style={{ color: 'var(--teal)', fontSize: 17 }}>{testsTotals.total}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--muted)' }}>Pending: </span>
                    <strong style={{ color: 'var(--warn)', fontSize: 15 }}>{testsTotals.pending}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--muted)' }}>Collected / Finished: </span>
                    <strong style={{ color: 'var(--ok)', fontSize: 15 }}>{testsTotals.collected}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--muted)' }}>Distinct Tests: </span>
                    <strong>{testsRows.length}</strong>
                  </div>
                </div>
                {hasActiveFilters && (
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ padding: '5px 10px', fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                    onClick={() => setView('total')}
                  >
                    👁️ View Matching Visits ({testsTotals.total})
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15, gap: 8, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, color: 'var(--text)' }}>{t('alerts.title_ordered_tests', 'List of Ordered Tests')}</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ borderColor: 'var(--teal)', color: 'var(--teal)', padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}
                    onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
                    title="Toggle sorting between Newest → Oldest and Oldest → Newest"
                  >
                    {sortOrder === 'asc' ? '⬆️ Oldest → Newest' : '⬇️ Newest → Oldest'}
                  </button>
                  <button
                    className="btn ghost"
                    style={{ borderColor: 'var(--ok)', color: 'var(--ok)', padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}
                    onClick={(e) => window.exportTableToExcel(e.currentTarget, 'list_of_ordered_tests_report', '#dashboard-tests-table .table-container')}
                  >
                    📥 <span>{t('actions.export_excel', 'Export to Excel')}</span>
                  </button>
                </div>
              </div>
              <div id="dashboard-tests-table" className="table-container">
                <table>
                  <thead>
                    <tr>
                      <th>{t('alerts.th_hash', '#')}</th>
                      <th>{t('alerts.th_test_name', 'Test Name')}</th>
                      <th
                        onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
                        style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
                        title="Click to switch between Newest → Oldest and Oldest → Newest"
                      >
                        {t('table_headers.latest_activity', 'Latest Activity')}{' '}
                        <span style={{ color: 'var(--teal)', fontSize: 11 }}>{sortOrder === 'asc' ? '▲' : '▼'}</span>
                      </th>
                      <th>{t('alerts.th_pending_samples', 'Pending Samples')}</th>
                      <th>{t('alerts.th_collected_samples', 'Collected Samples')}</th>
                      <th>{t('alerts.th_total_demanded', 'Total Demanded')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {testsRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ textAlign: 'center', padding: 20, color: 'var(--muted)' }}>
                          {t('alerts.no_entries_match_filters', 'No entries match your filters.')}
                        </td>
                      </tr>
                    ) : (
                      testsRows.map((row) => (
                        <tr
                          key={row.name}
                          className="clickable-row"
                          title="Click to view ordered test breakdown"
                          onClick={() =>
                            setDetail({
                              title: row.name,
                              subtitle: 'Ordered Test Volume Breakdown',
                              description: 'Shows how many times this test was booked across visits, split between samples still awaiting collection and samples already collected or delivered.',
                              fields: [
                                { label: 'Total Demanded', value: `${row.total} order(s)` },
                                { label: 'Pending Collection', value: `${row.pending} sample(s)` },
                                { label: 'Collected / In Lab / Delivered', value: `${row.collected} sample(s)` },
                                { label: 'Latest Activity', value: row.lastActivity ? window.formatCairoDateTime(row.lastActivity, false) : 'N/A' },
                              ],
                              actions: [
                                {
                                  label: `👁️ View All ${row.name} Visits`,
                                  primary: true,
                                  onClick: () => {
                                    setDetail(null);
                                    setFilters((f) => ({ ...f, test: row.name }));
                                    setView('total');
                                    setPage(1);
                                  },
                                },
                                {
                                  label: `⏳ View Pending ${row.name}`,
                                  onClick: () => {
                                    setDetail(null);
                                    setFilters((f) => ({ ...f, test: row.name, status: 'pending' }));
                                    setView('total');
                                    setPage(1);
                                  },
                                },
                                {
                                  label: `🧾 Transactions (${row.name})`,
                                  onClick: () => {
                                    setDetail(null);
                                    window.showTab('transaction-history');
                                    setTimeout(() => {
                                      window.dispatchEvent(new CustomEvent('lab:filter-transactions', { detail: { test: row.name } }));
                                    }, 40);
                                  },
                                },
                              ],
                            })
                          }
                        >
                          <td>{row.id}</td>
                          <td>
                            <strong>{row.name}</strong>
                          </td>
                          <td style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                            {row.lastActivity ? window.formatCairoDateTime(row.lastActivity, false) : 'N/A'}
                          </td>
                          <td>
                            <span className="pill ghost">{t('alerts.pill_pending_count', '{count} Pending', { count: row.pending })}</span>
                          </td>
                          <td>
                            <span className="pill ok">{t('alerts.pill_collected_count', '{count} Collected', { count: row.collected })}</span>
                          </td>
                          <td>
                            <strong>{row.total}</strong>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : view === 'total' ? (
            <>
              <VisitsTable
                title={t('alerts.title_all_appointments', 'List of All Appointments')}
                rows={totalView.pageItems}
                startIndex={totalView.startIndex}
                clickable={isCardClickable('all_patients')}
                selected={selected}
                onToggleRow={toggleRow}
                onToggleAll={(checked) => toggleAll(totalView.pageItems.filter((r) => r.id != null).map((r) => r.id as number), checked)}
                onCollectSample={handleCollectSample}
                onRowClick={(id) => window.openVisitResultsModal(id)}
                onBulkDelete={handleBulkDelete}
                sortOrder={sortOrder}
                onToggleSortOrder={() => {
                  setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
                  setPage(1);
                }}
                exportFilename="list_of_all_appointments_report"
                containerId="dashboard-total-table"
                t={t}
              />
              <PaginationControls state={{ page, total_pages: totalView.totalPages, total: totalView.totalCount }} onPageChange={setPage} />
            </>
          ) : (
            <>
              <VisitsTable
                title={
                  view === 'pending'
                    ? t('alerts.title_pending_appointments', 'Samples Waiting For Collection')
                    : view === 'finished_results'
                    ? t('dashboard.finished_results_title', 'Finished Results (Entered)')
                    : view === 'delivered_results'
                    ? t('dashboard.delivered_results_title', 'Delivered Results (Sent to Patients)')
                    : t('alerts.title_finished_appointments_collected', 'Collected Samples')
                }
                rows={pagedVisits.items}
                startIndex={(pagedVisits.page - 1) * (pagedVisits.per_page || 100)}
                clickable={isCardClickable(viewToCardId(view))}
                selected={selected}
                onToggleRow={toggleRow}
                onToggleAll={(checked) => toggleAll(pagedVisits.items.filter((r) => r.id != null).map((r) => r.id as number), checked)}
                onCollectSample={handleCollectSample}
                onRowClick={(id) => window.openVisitResultsModal(id)}
                onBulkDelete={handleBulkDelete}
                sortOrder={sortOrder}
                onToggleSortOrder={() => {
                  setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
                  setPage(1);
                }}
                exportFilename={`${view}_appointments_report`}
                containerId="dashboard-visits-table"
                t={t}
              />
              <PaginationControls state={pagedVisits} onPageChange={setPage} />
            </>
          )}
        </>
      )}
      {showGraphPicker && canViewFinancials && (
        <div
          className="modal"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowGraphPicker(false);
          }}
        >
          <div className="modal-content dash-graph-picker-modal">
            <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--text)' }}>📊 {t('dashboard.customize_graphs_title', 'Customize Main Dashboard Graphs')}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--muted)' }}>
                  {t('dashboard.customize_graphs_sub', 'Choose which Financial graphs (built-in or custom) appear on the Main Dashboard, or hide/restore the default chart.')}
                </p>
              </div>
              <span className="close" onClick={() => setShowGraphPicker(false)} style={{ cursor: 'pointer', fontSize: 22 }}>
                &times;
              </span>
            </div>

            <div className="dash-picker-section">
              <div className="dash-picker-section-head">
                <span>⏱️ {t('dashboard.pinned_range', 'Time Range for Pinned Financial Graphs')}</span>
              </div>
              <div className="fin-range-bar" style={{ marginTop: 6 }}>
                {(
                  [
                    ['7d', '7 Days'],
                    ['30d', '30 Days'],
                    ['90d', '90 Days'],
                    ['ytd', 'This Year'],
                    ['all', 'All Time'],
                  ] as Array<[RangeKey, string]>
                ).map(([rk, label]) => (
                  <button
                    key={rk}
                    type="button"
                    className={`fin-range-btn${graphPrefs.dashboardRange === rk ? ' active' : ''}`}
                    onClick={() => saveDashboardGraphPrefs({ dashboardRange: rk })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="dash-picker-section">
              <div className="dash-picker-section-head">
                <span>📈 {t('dashboard.default_chart_section', 'Default Dashboard Chart')}</span>
              </div>
              <label className="dash-picker-item">
                <input
                  type="checkbox"
                  checked={!graphPrefs.hideDefaultDemandChart}
                  onChange={(e) => saveDashboardGraphPrefs({ hideDefaultDemandChart: !e.target.checked })}
                />
                <div>
                  <div style={{ fontWeight: 600, color: 'var(--text)' }}>🧪 {t('dashboard.most_demanded_tests', 'Most Demanded Tests')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>Top 5 ordered tests across all visits</div>
                </div>
              </label>
            </div>

            {graphPrefs.customCharts.length > 0 && (
              <div className="dash-picker-section">
                <div className="dash-picker-section-head">
                  <span>✨ {t('dashboard.custom_fin_graphs', 'Your Custom Financial Graphs')}</span>
                </div>
                <div className="dash-picker-list">
                  {graphPrefs.customCharts.map((cfg) => {
                    const checked = graphPrefs.dashboardPinnedIds.includes(cfg.id);
                    return (
                      <label key={cfg.id} className={`dash-picker-item${checked ? ' active' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleTogglePinnedFinancialGraph(cfg.id)}
                        />
                        <div>
                          <div style={{ fontWeight: 600, color: 'var(--text)' }}>✨ {resolveChartTitle(cfg)}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                            Custom {cfg.chartType} graph · {cfg.span === 'full' ? 'Full Width' : 'Half Width'}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="dash-picker-section">
              <div className="dash-picker-section-head">
                <span>💹 {t('dashboard.builtin_fin_graphs', 'Financial Intelligence Graphs')}</span>
              </div>
              <div className="dash-picker-list">
                {BUILTIN_CHART_IDS.map((bid) => {
                  const meta = BUILTIN_CHART_LABELS[bid];
                  const override = graphPrefs.builtInOverrides[bid];
                  const checked = graphPrefs.dashboardPinnedIds.includes(bid);
                  return (
                    <label key={bid} className={`dash-picker-item${checked ? ' active' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleTogglePinnedFinancialGraph(bid)}
                      />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--text)' }}>
                          {override ? '✨' : meta.icon} {override ? resolveChartTitle(override) : meta.title}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{meta.subtitle}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <button
                type="button"
                className="btn ghost"
                style={{ fontSize: 12 }}
                onClick={() => {
                  setShowGraphPicker(false);
                  window.showTab('financial-overview');
                }}
              >
                ✨ {t('dashboard.create_new_in_fin', 'Create Custom Graph in Financials ➔')}
              </button>
              <button type="button" className="btn" onClick={() => setShowGraphPicker(false)}>
                {t('actions.done', 'Done')}
              </button>
            </div>
          </div>
        </div>
      )}

      {visibilityModalChart && isAdmin && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setVisibilityModalChart(null);
          }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 460, width: '92%', maxHeight: '85vh', overflowY: 'auto', position: 'relative' }}>
            <span className="close" onClick={() => setVisibilityModalChart(null)}>&times;</span>
            <h3 style={{ margin: '0 0 6px', color: 'var(--text)' }}>👥 Who Can See This Pinned Graph</h3>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: 'var(--muted)' }}>
              <strong>{visibilityModalChart.title}</strong> — Admins always see pinned graphs. Select which of your users can see this graph on their Dashboard:
            </p>

            {loadingManagedUsers ? (
              <p style={{ color: 'var(--muted)', padding: '16px 0', textAlign: 'center' }}>Loading users...</p>
            ) : managedUsers.length === 0 ? (
              <p style={{ color: 'var(--muted)', padding: '16px 0', textAlign: 'center' }}>
                No non-admin users found in your organisation yet.
              </p>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {selectedGraphUserIds.size} of {managedUsers.length} user(s) selected
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => setSelectedGraphUserIds(new Set(managedUsers.map((u) => u.id)))}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => setSelectedGraphUserIds(new Set())}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 300, overflowY: 'auto', padding: 10, borderRadius: 8, background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', marginBottom: 14 }}>
                  {managedUsers.map((u) => {
                    const checked = selectedGraphUserIds.has(u.id);
                    const rolesText = (Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role]).join(', ');
                    return (
                      <label
                        key={u.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 10px',
                          borderRadius: 8,
                          cursor: 'pointer',
                          background: checked ? 'rgba(92,189,185,0.16)' : 'rgba(255,255,255,0.03)',
                          border: `1px solid ${checked ? 'var(--teal)' : 'var(--border)'}`,
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <input
                            type="checkbox"
                            style={{ width: 15, height: 15, margin: 0, accentColor: 'var(--teal)' }}
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(selectedGraphUserIds);
                              if (e.target.checked) next.add(u.id);
                              else next.delete(u.id);
                              setSelectedGraphUserIds(next);
                            }}
                          />
                          <span>
                            <strong style={{ fontSize: 13 }}>{u.username}</strong>
                            {u.employee_name && <span style={{ fontSize: 11.5, color: 'var(--muted)', marginLeft: 6 }}>({u.employee_name})</span>}
                          </span>
                        </span>
                        <span className="pill ghost" style={{ fontSize: 10.5 }}>{rolesText}</span>
                      </label>
                    );
                  })}
                </div>
              </>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn ghost" onClick={() => setVisibilityModalChart(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                disabled={savingGraphVisibility}
                onClick={handleSavePinnedVisibility}
              >
                {savingGraphVisibility ? 'Saving...' : 'Save Visibility'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}
