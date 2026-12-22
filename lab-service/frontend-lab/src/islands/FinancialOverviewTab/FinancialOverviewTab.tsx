import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { onNavTabClick } from '../../lib/onNavTabClick';
import { RecordDetailModal, type RecordDetailData } from '../../lib/RecordDetailModal';
import {
  CashFlowComboChart,
  FinancialFlowBarChart,
  MonthlyPerformanceComboChart,
  PALETTE,
  SimpleDoughnutChart,
  TestRevenueVsDemandChart,
  WeekdayPerformanceChart,
  formatMoney,
  useThemeTokens,
  type MonthlyPoint,
  type TestMetricRow,
  type TimelinePoint,
  type WeekdayRow,
} from './financialCharts';
import {
  CustomGraphModal,
  DynamicCustomChart,
  resolveChartTitle,
  type CustomChartConfig,
} from './CustomGraphBuilder';
import FinancialRecommendationsTab from './FinancialRecommendationsTab';

type RangeKey = '7d' | '30d' | '90d' | 'ytd' | 'all';

interface AnalyticsResponse {
  range: RangeKey;
  today: string;
  headlines: {
    daily_rev: number;
    yesterday_rev: number;
    monthly_rev: number;
    yearly_rev: number;
    total_patients: number;
    total_transactions: number;
  };
  kpis: {
    gross_billed: number;
    net_billed: number;
    discounts: number;
    collected: number;
    outstanding: number;
    expenses: number;
    net_profit: number;
    orders: number;
    unpaid_orders: number;
    discounted_orders: number;
    collection_rate: number;
    profit_margin: number;
    avg_order_value: number;
    avg_discount_pct: number;
    deltas: {
      revenue_pct: number | null;
      collected_pct: number | null;
      expenses_pct: number | null;
      profit_pct: number | null;
      orders_pct: number | null;
    };
  };
  timeline: TimelinePoint[];
  monthly_12m: MonthlyPoint[];
  payment_methods: Array<{ method: string; amount: number; collected: number; count: number }>;
  expense_categories: Array<{ category: string; amount: number; count: number }>;
  top_tests_by_revenue: TestMetricRow[];
  top_tests_by_count: TestMetricRow[];
  weekdays: WeekdayRow[];
  gender: {
    male: { count: number; revenue: number; orders: number };
    female: { count: number; revenue: number; orders: number };
    other: { count: number; revenue: number; orders: number };
  };
  physicians: Array<{ physician: string; visits: number; revenue: number }>;
  top_unpaid: Array<{
    id: number;
    transaction_id: string;
    patient_name: string;
    date: string;
    final_payment: number;
    amount_paid: number;
    remaining_fees: number;
  }>;
}

const RANGE_OPTIONS: Array<{ key: RangeKey; labelKey: string; fallback: string }> = [
  { key: '7d', labelKey: 'financials.range_7d', fallback: '7 Days' },
  { key: '30d', labelKey: 'financials.range_30d', fallback: '30 Days' },
  { key: '90d', labelKey: 'financials.range_90d', fallback: '90 Days' },
  { key: 'ytd', labelKey: 'financials.range_ytd', fallback: 'This Year' },
  { key: 'all', labelKey: 'financials.range_all', fallback: 'All Time' },
];

function DeltaBadge({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value === null || value === undefined) return null;
  const isPositive = value > 0;
  const isZero = Math.abs(value) < 0.05;
  const tone = isZero ? 'flat' : (invert ? !isPositive : isPositive) ? 'up' : 'down';
  const arrow = isZero ? '•' : isPositive ? '▲' : '▼';
  return (
    <span className={`fin-delta ${tone}`}>
      {arrow} {Math.abs(value).toFixed(1)}%
    </span>
  );
}

type BuiltInChartId =
  | 'cashflow'
  | 'payment_methods'
  | 'monthly_12m'
  | 'expense_categories'
  | 'test_relation'
  | 'weekday_relation'
  | 'flow'
  | 'insights';

const BUILTIN_CHART_SEEDS: Record<BuiltInChartId, Omit<CustomChartConfig, 'id'>> = {
  cashflow: {
    title: 'Cash Flow & Net Profit Timeline',
    chartType: 'combo',
    dimension: 'date',
    yMetric: 'collected',
    y2Metric: 'expenses',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#2dd4bf',
    span: 'full',
  },
  payment_methods: {
    title: 'Payment Methods Mix',
    chartType: 'doughnut',
    dimension: 'payment_method',
    yMetric: 'collected',
    y2Metric: '',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#38bdf8',
    span: 'half',
  },
  monthly_12m: {
    title: '12-Month Revenue vs. Profit Margin',
    chartType: 'combo',
    dimension: 'month',
    yMetric: 'collected',
    y2Metric: 'margin_pct',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#38bdf8',
    span: 'full',
  },
  expense_categories: {
    title: 'Expense Breakdown by Category',
    chartType: 'doughnut',
    dimension: 'expense_category',
    yMetric: 'amount',
    y2Metric: '',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#ef6b6b',
    span: 'half',
  },
  test_relation: {
    title: 'Test Revenue vs. Order Demand',
    chartType: 'combo',
    dimension: 'test',
    yMetric: 'revenue',
    y2Metric: 'count',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#2dd4bf',
    span: 'half',
  },
  weekday_relation: {
    title: 'Weekday Performance Relation',
    chartType: 'combo',
    dimension: 'weekday',
    yMetric: 'revenue',
    y2Metric: 'orders',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#a78bfa',
    span: 'half',
  },
  flow: {
    title: 'Revenue vs. Profit Over Time',
    chartType: 'bar',
    dimension: 'date',
    yMetric: 'billed',
    y2Metric: 'profit',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#34d399',
    span: 'half',
  },
  insights: {
    title: 'Revenue by Patient Gender',
    chartType: 'doughnut',
    dimension: 'gender',
    yMetric: 'revenue',
    y2Metric: '',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#f472b6',
    span: 'half',
  },
};

const GRAPHS_PAGE_SIZE = 5;

const BUILTIN_CHART_ORDER: BuiltInChartId[] = [
  'cashflow',
  'payment_methods',
  'monthly_12m',
  'expense_categories',
  'test_relation',
  'weekday_relation',
  'flow',
  'insights',
];

function makeBlankChartConfig(): CustomChartConfig {
  return {
    id: `custom_${Date.now()}`,
    title: '',
    chartType: 'combo',
    dimension: 'test',
    xMetric: 'count',
    yMetric: 'revenue',
    y2Metric: 'count',
    swapAxes: false,
    xAxisLabel: '',
    yAxisLabel: '',
    y2AxisLabel: '',
    color: '#2dd4bf',
    span: 'half',
  };
}

export default function FinancialOverviewTab() {
  const { t } = useTranslations();
  const tokens = useThemeTokens();

  const [range, setRange] = useState<RangeKey>(() => {
    const fromUrl = typeof window.getInitialSubTab === 'function' ? window.getInitialSubTab('financial-overview') : null;
    return fromUrl === '7d' || fromUrl === '30d' || fromUrl === '90d' || fromUrl === 'ytd' || fromUrl === 'all'
      ? fromUrl
      : '30d';
  });
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  const [activeView, setActiveView] = useState<'overview' | 'recommendations'>(() => {
    const fromUrl = window.getInitialSubTab?.('financial-overview');
    return fromUrl === 'recommendations' ? 'recommendations' : 'overview';
  });
  const [recommendationsCount, setRecommendationsCount] = useState<number>(0);

  const [timelineMode, setTimelineMode] = useState<'profit' | 'collections'>('profit');
  const [testSortMode, setTestSortMode] = useState<'revenue' | 'count'>('revenue');
  const [insightsTab, setInsightsTab] = useState<'demographics' | 'physicians' | 'unpaid'>('demographics');

  // Custom & Editable Financial Graphs state (persisted in DB via /api/financial/custom-charts)
  const [customCharts, setCustomCharts] = useState<CustomChartConfig[]>([]);
  const [builtInOverrides, setBuiltInOverrides] = useState<Record<string, CustomChartConfig>>({});
  const [hiddenBuiltInIds, setHiddenBuiltInIds] = useState<string[]>([]);
  const [dashboardPinnedIds, setDashboardPinnedIds] = useState<string[]>([]);
  const [stagedNewGraph, setStagedNewGraph] = useState<CustomChartConfig | null>(null);
  const [visibleGraphCount, setVisibleGraphCount] = useState<number>(GRAPHS_PAGE_SIZE);
  const [builderTarget, setBuilderTarget] = useState<
    | { kind: 'new'; initial: CustomChartConfig }
    | { kind: 'staged'; initial: CustomChartConfig }
    | { kind: 'custom'; initial: CustomChartConfig }
    | { kind: 'builtin'; builtInId: BuiltInChartId; initial: CustomChartConfig }
    | null
  >(null);

  useEffect(() => {
    window.setSubTabUrl?.('financial-overview', activeView === 'recommendations' ? 'recommendations' : range, true);
  }, [range, activeView]);

  useEffect(() => {
    if (!data) return;
    const w = window as unknown as { __labAssistantContext?: Record<string, unknown> };
    w.__labAssistantContext = {
      ...(w.__labAssistantContext || {}),
      financial: {
        range,
        activeView,
        kpis: data.kpis,
        topTestName: data.top_tests_by_revenue[0]?.name,
        topTestRevenue: data.top_tests_by_revenue[0]?.revenue,
        topPhysicianName: data.physicians[0]?.physician,
        topPhysicianRevenue: data.physicians[0]?.revenue,
        recommendationsCount,
      },
    };
  }, [data, range, activeView, recommendationsCount]);

  useEffect(() => {
    const onSubTab = (e: Event) => {
      const detail = (e as CustomEvent<{ tabName?: string; subtab?: string }>).detail;
      if (detail?.tabName === 'financial-overview') {
        const s = detail.subtab;
        if (s === 'recommendations') {
          setActiveView('recommendations');
        } else if (s === '7d' || s === '30d' || s === '90d' || s === 'ytd' || s === 'all') {
          setActiveView('overview');
          setRange(s);
        } else if (s === 'overview') {
          setActiveView('overview');
        }
      }
    };
    window.addEventListener('lab:subtab-changed', onSubTab);
    return () => window.removeEventListener('lab:subtab-changed', onSubTab);
  }, []);

  useEffect(() => {
    let cancelled = false;
    function loadSaved() {
      apiFetch('/api/financial/custom-charts')
        .then((res) => (res.ok ? res.json() : null))
        .then((saved) => {
          if (!cancelled && saved) {
            setCustomCharts(Array.isArray(saved.customCharts) ? saved.customCharts : []);
            setBuiltInOverrides(saved.builtInOverrides || {});
            setHiddenBuiltInIds(Array.isArray(saved.hiddenBuiltInIds) ? saved.hiddenBuiltInIds : []);
            setDashboardPinnedIds(Array.isArray(saved.dashboardPinnedIds) ? saved.dashboardPinnedIds : []);
          }
        })
        .catch(() => {});
    }
    loadSaved();
    const onChartsUpdated = () => loadSaved();
    window.addEventListener('lab:financial-charts-updated', onChartsUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('lab:financial-charts-updated', onChartsUpdated);
    };
  }, []);

  async function persistChartLayout(
    nextCustom: CustomChartConfig[],
    nextOverrides: Record<string, CustomChartConfig>,
    nextHidden: string[],
    nextPinned: string[] = dashboardPinnedIds
  ) {
    setCustomCharts(nextCustom);
    setBuiltInOverrides(nextOverrides);
    setHiddenBuiltInIds(nextHidden);
    setDashboardPinnedIds(nextPinned);
    try {
      const res = await apiFetch('/api/financial/custom-charts', {
        method: 'PUT',
        body: JSON.stringify({
          customCharts: nextCustom,
          builtInOverrides: nextOverrides,
          hiddenBuiltInIds: nextHidden,
          dashboardPinnedIds: nextPinned,
        }),
      });
      if (!res.ok) {
        window.showAlert('Failed to save custom graph layout.', 'error');
      } else {
        window.dispatchEvent(new CustomEvent('lab:financial-charts-updated'));
      }
    } catch {
      window.showAlert('Error saving custom graph layout.', 'error');
    }
  }

  function handleTogglePinToDashboard(chartId: string) {
    const isPinned = dashboardPinnedIds.includes(chartId);
    const nextPinned = isPinned
      ? dashboardPinnedIds.filter((id) => id !== chartId)
      : [...dashboardPinnedIds, chartId];
    persistChartLayout(customCharts, builtInOverrides, hiddenBuiltInIds, nextPinned);
    window.showAlert(
      isPinned
        ? t('financials.unpinned_from_dashboard', 'Graph removed from Main Dashboard.')
        : t('financials.pinned_to_dashboard', 'Graph pinned to Main Dashboard!'),
      isPinned ? 'info' : 'success'
    );
  }

  function openBuiltInEditor(id: BuiltInChartId) {
    const existing = builtInOverrides[id];
    const initial: CustomChartConfig = existing
      ? { ...existing }
      : { id, ...BUILTIN_CHART_SEEDS[id] };
    setBuilderTarget({ kind: 'builtin', builtInId: id, initial });
  }

  function handleHideBuiltIn(id: BuiltInChartId) {
    if (!window.confirm('Remove this graph from your Financial dashboard? You can restore default graphs anytime.')) {
      return;
    }
    const nextHidden = hiddenBuiltInIds.includes(id) ? hiddenBuiltInIds : [...hiddenBuiltInIds, id];
    persistChartLayout(customCharts, builtInOverrides, nextHidden);
    window.showAlert('Graph removed from dashboard.', 'info');
  }

  function handleDeleteCustomChart(chartId: string) {
    if (!window.confirm('Delete this custom graph?')) return;
    const nextCustom = customCharts.filter((c) => c.id !== chartId);
    const nextPinned = dashboardPinnedIds.filter((id) => id !== chartId);
    persistChartLayout(nextCustom, builtInOverrides, hiddenBuiltInIds, nextPinned);
    window.showAlert('Custom graph deleted.', 'info');
  }

  function handleSaveFromBuilder(cfg: CustomChartConfig) {
    if (!builderTarget) return;
    if (builderTarget.kind === 'new' || builderTarget.kind === 'staged') {
      // Display the newly configured graph inside the dashed staging frame first;
      // user clicks "Confirm & Add to Graphs" to finalize it into the dashboard graphs.
      setStagedNewGraph(cfg);
      window.showAlert(
        t('financials.graph_staged_preview', 'Graph ready in preview frame — review it and click Confirm to add to your graphs!'),
        'info'
      );
    } else if (builderTarget.kind === 'custom') {
      const nextCustom = customCharts.map((c) => (c.id === cfg.id ? cfg : c));
      persistChartLayout(nextCustom, builtInOverrides, hiddenBuiltInIds);
      window.showAlert('Custom graph updated!', 'success');
    } else {
      const nextOverrides = { ...builtInOverrides, [builderTarget.builtInId]: { ...cfg, id: builderTarget.builtInId } };
      persistChartLayout(customCharts, nextOverrides, hiddenBuiltInIds);
      window.showAlert('Graph customization saved!', 'success');
    }
    setBuilderTarget(null);
  }

  function handleConfirmStagedGraph() {
    if (!stagedNewGraph) return;
    const finalized: CustomChartConfig = {
      ...stagedNewGraph,
      id: stagedNewGraph.id || `custom_${Date.now()}`,
    };
    persistChartLayout([finalized, ...customCharts], builtInOverrides, hiddenBuiltInIds);
    setStagedNewGraph(null);
    window.showAlert(
      t('financials.graph_confirmed_added', 'Graph confirmed and added to your Financial graphs!'),
      'success'
    );
  }

  function handleRestoreDefaults() {
    if (!window.confirm('Restore all built-in graphs to their original defaults? (Your custom graphs will stay.)')) {
      return;
    }
    persistChartLayout(customCharts, {}, []);
    window.showAlert('Default financial graphs restored.', 'success');
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch(`/api/financial/overview-analytics?range=${range}`)
      .then((res) => (res.ok ? (res.json() as Promise<AnalyticsResponse>) : null))
      .then((json) => {
        if (!cancelled && json) setData(json);
      })
      .catch((err) => console.error('Failed to load financial analytics:', err))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, refreshTick]);

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    const offTabClick = onNavTabClick('financial-overview', onRefresh);
    window.addEventListener('lab:refresh-financial-overview', onRefresh);
    return () => {
      offTabClick();
      window.removeEventListener('lab:refresh-financial-overview', onRefresh);
    };
  }, []);

  // Preserve daily revenue-milestone notification (today beats yesterday)
  useEffect(() => {
    if (!data) return;
    const { daily_rev, yesterday_rev } = data.headlines;
    if (daily_rev > yesterday_rev && yesterday_rev > 0) {
      const lastNotifDate = localStorage.getItem('last_rev_notif_date');
      if (lastNotifDate !== data.today) {
        window.addNotification(
          t(
            'alerts.revenue_milestone',
            "Great job! Today's revenue ({today} EGP) surpassed yesterday's ({yesterday} EGP).",
            { today: daily_rev.toFixed(2), yesterday: yesterday_rev.toFixed(2) }
          ),
          'success',
          {
            key: 'revenue-milestone',
            targetTab: 'financial-overview',
            permission: 'financial-overview',
          }
        );
        localStorage.setItem('last_rev_notif_date', data.today);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.headlines.daily_rev, data?.today]);

  if (!data && loading) {
    return (
      <div style={{ padding: 30, color: 'var(--muted)', textAlign: 'center' }}>
        {t('financials.loading', 'Loading financial analytics dashboard...')}
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ padding: 30, color: 'var(--warn)', textAlign: 'center' }}>
        {t('financials.load_error', 'Unable to load financial analytics.')}
      </div>
    );
  }

  const { headlines, kpis } = data;
  const activeRangeLabel = RANGE_OPTIONS.find((r) => r.key === range);
  const rangeName = activeRangeLabel ? t(activeRangeLabel.labelKey, activeRangeLabel.fallback) : range;

  const pmTotal = data.payment_methods.reduce((s, p) => s + p.collected, 0) || 1;
  const expTotal = data.expense_categories.reduce((s, e) => s + e.amount, 0) || 1;
  const activeTests = testSortMode === 'revenue' ? data.top_tests_by_revenue : data.top_tests_by_count;

  const flowItems = [
    { label: t('financials.gross_billed', 'Gross Billed'), value: kpis.gross_billed, color: '#38bdf8' },
    { label: t('financials.discounts_given', 'Discounts Given'), value: kpis.discounts, color: '#a78bfa' },
    { label: t('financials.net_billed', 'Net Billed'), value: kpis.net_billed, color: '#2dd4bf' },
    { label: t('financials.cash_collected', 'Cash Collected'), value: kpis.collected, color: '#34d399' },
    { label: t('financials.outstanding', 'Outstanding'), value: kpis.outstanding, color: '#f4b860' },
    { label: t('financials.expenses', 'Expenses'), value: kpis.expenses, color: '#ef6b6b' },
    {
      label: t('financials.net_profit', 'Net Profit'),
      value: kpis.net_profit,
      color: kpis.net_profit >= 0 ? '#5cd1a3' : '#ef6b6b',
    },
  ];

  const peakDay = [...data.weekdays].sort((a, b) => b.revenue - a.revenue)[0];
  const topRevenueTest = data.top_tests_by_revenue[0];
  const hasBuiltInModifications =
    hiddenBuiltInIds.length > 0 || Object.keys(builtInOverrides).length > 0;

  const isBuiltInVisible = (id: BuiltInChartId) => !hiddenBuiltInIds.includes(id);

  function renderBuiltInCardActions(id: BuiltInChartId) {
    const isPinned = dashboardPinnedIds.includes(id);
    return (
      <div className="fin-card-actions">
        <button
          type="button"
          className={`fin-icon-action${isPinned ? ' pinned' : ''}`}
          title={isPinned ? 'Shown on Main Dashboard (click to remove)' : 'Show this graph on Main Dashboard'}
          onClick={() => handleTogglePinToDashboard(id)}
        >
          📌
        </button>
        <button
          type="button"
          className="fin-icon-action"
          title="Edit graph relation, type, or axis names"
          onClick={() => openBuiltInEditor(id)}
        >
          ✏️
        </button>
        <button
          type="button"
          className="fin-icon-action danger"
          title="Delete / remove graph"
          onClick={() => handleHideBuiltIn(id)}
        >
          🗑️
        </button>
      </div>
    );
  }

  function renderOverriddenCard(id: BuiltInChartId, height = 290, isFullSpan = false) {
    const cfg = builtInOverrides[id];
    if (!cfg) return null;
    const full = cfg.span === 'full' || isFullSpan;
    return (
      <div key={`builtin-${id}`} className={`fin-chart-card${full ? ' fin-span-full' : ''}`}>
        <div className="fin-chart-head">
          <div>
            <h3 className="fin-chart-title">✨ {resolveChartTitle(cfg)}</h3>
            <p className="fin-chart-subtitle">
              Customized graph · Click ✏️ to edit relation/axes or 🗑️ to remove
            </p>
          </div>
          {renderBuiltInCardActions(id)}
        </div>
        <div style={{ position: 'relative', height, width: '100%' }}>
          <DynamicCustomChart config={cfg} source={data!} tokens={tokens} />
        </div>
      </div>
    );
  }

  function renderCustomGraphCard(cfg: CustomChartConfig) {
    return (
      <div
        key={`custom-${cfg.id}`}
        className={`fin-chart-card${cfg.span === 'full' ? ' fin-span-full' : ''}`}
      >
        <div className="fin-chart-head">
          <div>
            <h3 className="fin-chart-title">✨ {resolveChartTitle(cfg)}</h3>
            <p className="fin-chart-subtitle">Custom Graph · {rangeName}</p>
          </div>
          <div className="fin-card-actions">
            <button
              type="button"
              className={`fin-icon-action${dashboardPinnedIds.includes(cfg.id) ? ' pinned' : ''}`}
              title={
                dashboardPinnedIds.includes(cfg.id)
                  ? 'Shown on Main Dashboard (click to remove)'
                  : 'Show this graph on Main Dashboard'
              }
              onClick={() => handleTogglePinToDashboard(cfg.id)}
            >
              📌
            </button>
            <button
              type="button"
              className="fin-icon-action"
              title="Edit custom graph relation, type, or axes"
              onClick={() => setBuilderTarget({ kind: 'custom', initial: { ...cfg } })}
            >
              ✏️
            </button>
            <button
              type="button"
              className="fin-icon-action danger"
              title="Delete custom graph"
              onClick={() => handleDeleteCustomChart(cfg.id)}
            >
              🗑️
            </button>
          </div>
        </div>
        <div style={{ position: 'relative', height: 300, width: '100%' }}>
          <DynamicCustomChart config={cfg} source={data!} tokens={tokens} />
        </div>
      </div>
    );
  }

  function renderBuiltInGraphCard(id: BuiltInChartId) {
    const defaultSpanFull = BUILTIN_CHART_SEEDS[id].span === 'full';
    if (builtInOverrides[id]) {
      return renderOverriddenCard(id, 295, builtInOverrides[id].span === 'full');
    }

    switch (id) {
      case 'cashflow':
        return (
          <div key="builtin-cashflow" className={`fin-chart-card${defaultSpanFull ? ' fin-span-full' : ''}`}>
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">
                  💹{' '}
                  {timelineMode === 'profit'
                    ? t('financials.cashflow_profit_title', 'Cash Flow & Net Profit Timeline')
                    : t('financials.billing_collection_title', 'Billed vs. Collected vs. Outstanding')}
                </h3>
                <p className="fin-chart-subtitle">
                  {t('financials.cashflow_subtitle', 'Comparing inflows, outflows, and net profitability across')} {rangeName}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="fin-mini-tabs">
                  <button
                    type="button"
                    className={`fin-mini-tab${timelineMode === 'profit' ? ' active' : ''}`}
                    onClick={() => setTimelineMode('profit')}
                  >
                    {t('financials.mode_profit', 'Revenue vs Profit')}
                  </button>
                  <button
                    type="button"
                    className={`fin-mini-tab${timelineMode === 'collections' ? ' active' : ''}`}
                    onClick={() => setTimelineMode('collections')}
                  >
                    {t('financials.mode_collections', 'Billed vs Collected')}
                  </button>
                </div>
                {renderBuiltInCardActions('cashflow')}
              </div>
            </div>
            <div style={{ position: 'relative', height: 300, width: '100%' }}>
              <CashFlowComboChart data={data!.timeline} mode={timelineMode} tokens={tokens} />
            </div>
          </div>
        );

      case 'payment_methods':
        return (
          <div key="builtin-payment_methods" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">💳 {t('financials.payment_methods', 'Payment Methods Mix')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.payment_methods_sub', 'Share of collected cash by channel')}
                </p>
              </div>
              {renderBuiltInCardActions('payment_methods')}
            </div>
            {data!.payment_methods.length === 0 ? (
              <p style={{ color: 'var(--muted)', textAlign: 'center', margin: 'auto' }}>No transactions in this range.</p>
            ) : (
              <>
                <div style={{ position: 'relative', height: 195, width: '100%' }}>
                  <SimpleDoughnutChart
                    labels={data!.payment_methods.map((p) => p.method)}
                    values={data!.payment_methods.map((p) => p.collected)}
                    tokens={tokens}
                  />
                </div>
                <div className="fin-breakdown-list">
                  {data!.payment_methods.map((pm, idx) => (
                    <div key={pm.method} className="fin-breakdown-row">
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text)', fontWeight: 600 }}>
                        <span className="fin-dot" style={{ background: PALETTE[idx % PALETTE.length] }} />
                        {pm.method} <span style={{ color: 'var(--muted)', fontWeight: 400 }}>({pm.count})</span>
                      </span>
                      <span style={{ fontWeight: 700, color: 'var(--text)' }}>
                        {formatMoney(pm.collected)} EGP{' '}
                        <span style={{ color: 'var(--muted)', fontWeight: 500 }}>
                          ({((pm.collected / pmTotal) * 100).toFixed(0)}%)
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        );

      case 'monthly_12m':
        return (
          <div key="builtin-monthly_12m" className={`fin-chart-card${defaultSpanFull ? ' fin-span-full' : ''}`}>
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">📅 {t('financials.monthly_12m_title', '12-Month Revenue, Expenses & Profit Margin')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.monthly_12m_sub', 'Year-round seasonality comparing collected inflows against operating expenses & margin %')}
                </p>
              </div>
              {renderBuiltInCardActions('monthly_12m')}
            </div>
            <div style={{ position: 'relative', height: 290, width: '100%' }}>
              <MonthlyPerformanceComboChart data={data!.monthly_12m} tokens={tokens} />
            </div>
          </div>
        );

      case 'expense_categories':
        return (
          <div key="builtin-expense_categories" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">🧾 {t('financials.expense_breakdown', 'Expense Breakdown')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.expense_breakdown_sub', 'Where money goes across categories')}
                </p>
              </div>
              {renderBuiltInCardActions('expense_categories')}
            </div>
            {data!.expense_categories.length === 0 ? (
              <p style={{ color: 'var(--muted)', textAlign: 'center', margin: 'auto' }}>
                {t('financials.no_expenses', 'No expenses recorded in this period.')}
              </p>
            ) : (
              <>
                <div style={{ position: 'relative', height: 185, width: '100%' }}>
                  <SimpleDoughnutChart
                    labels={data!.expense_categories.map((e) => e.category)}
                    values={data!.expense_categories.map((e) => e.amount)}
                    colors={['#ef6b6b', '#f4b860', '#a78bfa', '#f472b6', '#38bdf8', '#fb923c']}
                    tokens={tokens}
                  />
                </div>
                <div className="fin-breakdown-list">
                  {data!.expense_categories.map((ec, idx) => {
                    const expColors = ['#ef6b6b', '#f4b860', '#a78bfa', '#f472b6', '#38bdf8', '#fb923c'];
                    return (
                      <div key={ec.category} className="fin-breakdown-row">
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, textTransform: 'capitalize', color: 'var(--text)', fontWeight: 600 }}>
                          <span className="fin-dot" style={{ background: expColors[idx % expColors.length] }} />
                          {ec.category.replace(/_/g, ' ')} ({ec.count})
                        </span>
                        <span style={{ fontWeight: 700, color: 'var(--danger)' }}>
                          {formatMoney(ec.amount)} EGP ({((ec.amount / expTotal) * 100).toFixed(0)}%)
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        );

      case 'test_relation':
        return (
          <div key="builtin-test_relation" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">🧪 {t('financials.test_relation_title', 'Test Revenue vs. Order Demand Relation')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.test_relation_sub', 'Bars = Revenue (EGP) · Line = Times Ordered — spot high-margin vs high-volume tests')}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="fin-mini-tabs">
                  <button
                    type="button"
                    className={`fin-mini-tab${testSortMode === 'revenue' ? ' active' : ''}`}
                    onClick={() => setTestSortMode('revenue')}
                  >
                    {t('financials.by_revenue', 'Top Revenue')}
                  </button>
                  <button
                    type="button"
                    className={`fin-mini-tab${testSortMode === 'count' ? ' active' : ''}`}
                    onClick={() => setTestSortMode('count')}
                  >
                    {t('financials.by_demand', 'Top Demand')}
                  </button>
                </div>
                {renderBuiltInCardActions('test_relation')}
              </div>
            </div>
            {activeTests.length === 0 ? (
              <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 40 }}>No test orders in this period.</p>
            ) : (
              <div style={{ position: 'relative', height: 290, width: '100%' }}>
                <TestRevenueVsDemandChart data={activeTests} tokens={tokens} />
              </div>
            )}
          </div>
        );

      case 'weekday_relation':
        return (
          <div key="builtin-weekday_relation" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">📆 {t('financials.weekday_relation_title', 'Weekday Performance Relation')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.weekday_relation_sub', 'Revenue vs. Order Volume by day of week — identify peak clinic days')}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {peakDay && peakDay.revenue > 0 && (
                  <span className="pill info">
                    🏆 {t('financials.peak_day', 'Peak')}: {peakDay.day}
                  </span>
                )}
                {renderBuiltInCardActions('weekday_relation')}
              </div>
            </div>
            <div style={{ position: 'relative', height: 290, width: '100%' }}>
              <WeekdayPerformanceChart data={data!.weekdays} tokens={tokens} />
            </div>
          </div>
        );

      case 'flow':
        return (
          <div key="builtin-flow" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">🔀 {t('financials.flow_title', 'Revenue-to-Profit Flow Breakdown')}</h3>
                <p className="fin-chart-subtitle">
                  {t('financials.flow_sub', 'How Gross Billed translates through Discounts, Collections, and Expenses into Net Profit')}
                </p>
              </div>
              {renderBuiltInCardActions('flow')}
            </div>
            <div style={{ position: 'relative', height: 295, width: '100%' }}>
              <FinancialFlowBarChart items={flowItems} tokens={tokens} />
            </div>
          </div>
        );

      case 'insights':
        return (
          <div key="builtin-insights" className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">
                  {insightsTab === 'demographics'
                    ? `👥 ${t('financials.demographics', 'Patient Demographics & Revenue')}`
                    : insightsTab === 'physicians'
                    ? `🩺 ${t('financials.top_physicians', 'Top Referring Physicians')}`
                    : `🚩 ${t('financials.top_unpaid', 'Largest Unpaid Balances')}`}
                </h3>
                <p className="fin-chart-subtitle">
                  {insightsTab === 'demographics'
                    ? t('financials.gender_rev_sub', 'Patient count & revenue contribution by gender')
                    : insightsTab === 'physicians'
                    ? t('financials.physicians_sub', 'Revenue and visit volume attributed to referring doctors')
                    : t('financials.unpaid_sub', 'Highest remaining fees pending collection')}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="fin-mini-tabs">
                  <button
                    type="button"
                    className={`fin-mini-tab${insightsTab === 'demographics' ? ' active' : ''}`}
                    onClick={() => setInsightsTab('demographics')}
                  >
                    {t('financials.tab_gender', 'Gender')}
                  </button>
                  <button
                    type="button"
                    className={`fin-mini-tab${insightsTab === 'physicians' ? ' active' : ''}`}
                    onClick={() => setInsightsTab('physicians')}
                  >
                    {t('financials.tab_doctors', 'Doctors')}
                  </button>
                  <button
                    type="button"
                    className={`fin-mini-tab${insightsTab === 'unpaid' ? ' active' : ''}`}
                    onClick={() => setInsightsTab('unpaid')}
                  >
                    {t('financials.tab_unpaid', 'Unpaid')} ({data!.top_unpaid.length})
                  </button>
                </div>
                {renderBuiltInCardActions('insights')}
              </div>
            </div>

            {insightsTab === 'demographics' && (
              <>
                <div style={{ position: 'relative', height: 195, width: '100%' }}>
                  <SimpleDoughnutChart
                    labels={['Male', 'Female']}
                    values={[data!.gender.male.count, data!.gender.female.count]}
                    colors={['#38bdf8', '#f472b6']}
                    unit="patients"
                    tokens={tokens}
                  />
                </div>
                <div className="fin-breakdown-list">
                  <div className="fin-breakdown-row">
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                      <span className="fin-dot" style={{ background: '#38bdf8' }} />
                      Male ({data!.gender.male.count} patients · {data!.gender.male.orders} orders)
                    </span>
                    <strong style={{ color: 'var(--teal)' }}>{formatMoney(data!.gender.male.revenue)} EGP</strong>
                  </div>
                  <div className="fin-breakdown-row">
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                      <span className="fin-dot" style={{ background: '#f472b6' }} />
                      Female ({data!.gender.female.count} patients · {data!.gender.female.orders} orders)
                    </span>
                    <strong style={{ color: 'var(--teal)' }}>{formatMoney(data!.gender.female.revenue)} EGP</strong>
                  </div>
                </div>
              </>
            )}

            {insightsTab === 'physicians' &&
              (data!.physicians.length === 0 ? (
                <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 40 }}>No physician referral data in this range.</p>
              ) : (
                <>
                  <div style={{ position: 'relative', height: 190, width: '100%' }}>
                    <FinancialFlowBarChart
                      items={data!.physicians.map((ph, idx) => ({
                        label: `${ph.physician} (${ph.visits})`,
                        value: ph.revenue,
                        color: PALETTE[idx % PALETTE.length],
                      }))}
                      tokens={tokens}
                    />
                  </div>
                  <div className="fin-breakdown-list" style={{ maxHeight: 115, marginTop: 8 }}>
                    {data!.physicians.map((ph, idx) => (
                      <div
                        key={ph.physician}
                        className="fin-breakdown-row clickable-card"
                        title="Click to inspect physician & view their filtered visits or transactions"
                        onClick={() =>
                          setDetail({
                            title: ph.physician,
                            subtitle: `Referring Physician · ${rangeName}`,
                            badge: { label: `${formatMoney(ph.revenue)} EGP`, tone: 'ok' },
                            description: 'Click below to open Visits or Transactions filtered specifically to this physician.',
                            fields: [
                              { label: 'Referred Visits', value: String(ph.visits) },
                              { label: 'Total Revenue', value: `${formatMoney(ph.revenue)} EGP` },
                              { label: 'Avg Ticket Value', value: `${formatMoney(ph.visits > 0 ? ph.revenue / ph.visits : 0)} EGP` },
                            ],
                            actions: [
                              {
                                label: `🏠 Visits by ${ph.physician}`,
                                primary: true,
                                onClick: () => {
                                  setDetail(null);
                                  window.showTab('dashboard');
                                  setTimeout(() => {
                                    window.dispatchEvent(new CustomEvent('lab:filter-dashboard-visits', { detail: { physician: ph.physician } }));
                                  }, 40);
                                },
                              },
                              {
                                label: `🧾 Transactions by ${ph.physician}`,
                                onClick: () => {
                                  setDetail(null);
                                  window.showTab('transaction-history');
                                  setTimeout(() => {
                                    window.dispatchEvent(new CustomEvent('lab:filter-transactions', { detail: { physician: ph.physician } }));
                                  }, 40);
                                },
                              },
                            ],
                          })
                        }
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                          <span className="fin-dot" style={{ background: PALETTE[idx % PALETTE.length] }} />
                          {ph.physician} ({ph.visits} visits)
                        </span>
                        <strong style={{ color: 'var(--teal)' }}>{formatMoney(ph.revenue)} EGP</strong>
                      </div>
                    ))}
                  </div>
                </>
              ))}

            {insightsTab === 'unpaid' &&
              (data!.top_unpaid.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 44, color: 'var(--ok)', fontWeight: 600 }}>
                  ✅ {t('financials.no_unpaid', 'Zero unpaid balances in this period!')}
                </div>
              ) : (
                <div className="fin-breakdown-list" style={{ maxHeight: 280 }}>
                  {data!.top_unpaid.map((u) => (
                    <div
                      key={u.id}
                      className="fin-breakdown-row clickable-card"
                      onClick={() =>
                        setDetail({
                          title: u.patient_name,
                          subtitle: `Transaction #${u.transaction_id} · ${u.date}`,
                          badge: { label: `${formatMoney(u.remaining_fees)} EGP Due`, tone: 'warn' },
                          description: 'Patient has an open remaining balance from a partial payment.',
                          fields: [
                            { label: 'Total Due', value: `${formatMoney(u.final_payment)} EGP` },
                            { label: 'Amount Paid', value: `${formatMoney(u.amount_paid)} EGP` },
                            { label: 'Remaining Fees', value: `${formatMoney(u.remaining_fees)} EGP` },
                            { label: 'Date', value: u.date },
                          ],
                          actions: [
                            {
                              label: '🧾 Complete Payment in Transaction History',
                              primary: true,
                              onClick: () => window.showTab('transaction-history'),
                            },
                          ],
                        })
                      }
                    >
                      <div>
                        <div style={{ fontWeight: 700, color: 'var(--text)' }}>{u.patient_name}</div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {u.date} · Paid {formatMoney(u.amount_paid)} / {formatMoney(u.final_payment)} EGP
                        </div>
                      </div>
                      <span className="pill warn">🚩 {formatMoney(u.remaining_fees)} EGP</span>
                    </div>
                  ))}
                </div>
              ))}
          </div>
        );
    }
  }

  // Unified ordered list of all configured graphs (custom first, then visible built-in graphs)
  // Sliced to `visibleGraphCount` (5 per batch) so unloaded charts never mount Chart.js canvases in memory.
  type ConfiguredGraphEntry =
    | { kind: 'custom'; cfg: CustomChartConfig }
    | { kind: 'builtin'; id: BuiltInChartId };

  const allConfiguredGraphs: ConfiguredGraphEntry[] = [
    ...customCharts.map((cfg): ConfiguredGraphEntry => ({ kind: 'custom', cfg })),
    ...BUILTIN_CHART_ORDER.filter((id) => isBuiltInVisible(id)).map(
      (id): ConfiguredGraphEntry => ({ kind: 'builtin', id })
    ),
  ];
  const visibleConfiguredGraphs = allConfiguredGraphs.slice(0, visibleGraphCount);
  const remainingGraphsCount = Math.max(0, allConfiguredGraphs.length - visibleConfiguredGraphs.length);

  return (
    <>
      {/* ==================== HEADER & TIME-RANGE SWITCHER ==================== */}
      <div className="fin-header">
        <div>
          <h1 style={{ marginBottom: 4 }}>📊 {t('financials.title', 'Financial Intelligence Dashboard')}</h1>
          <p style={{ color: 'var(--muted)', margin: 0 }}>
            {t(
              'financials.subtitle_fancy',
              'Real-time P&L, cash collections, expense relations, and test profitability analytics'
            )}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="fin-range-bar">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`fin-range-btn${range === opt.key ? ' active' : ''}`}
                onClick={() => {
                  setRange(opt.key);
                  if (activeView === 'overview') {
                    window.setSubTabUrl?.('financial-overview', opt.key);
                  }
                }}
              >
                {t(opt.labelKey, opt.fallback)}
              </button>
            ))}
          </div>
          {hasBuiltInModifications && (
            <button
              type="button"
              className="btn ghost"
              onClick={handleRestoreDefaults}
              title="Restore default graphs"
            >
              ↺ {t('financials.restore_defaults', 'Restore Defaults')}
            </button>
          )}
          <button
            type="button"
            className="btn ghost"
            style={{ borderColor: 'var(--teal)', color: 'var(--teal)' }}
            onClick={() => window.dispatchEvent(new CustomEvent('lab:open-assistant'))}
            title="Ask the Lab Assistant to explain any metric, chart, or recommendation"
          >
            🤖 {t('financials.ask_assistant', 'Ask Assistant')}
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setRefreshTick((n) => n + 1)}
            disabled={loading}
            title="Refresh Analytics"
          >
            🔄 {loading ? '...' : t('actions.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      {/* ==================== FINANCIAL SUB-TAB SWITCHER (OVERVIEW vs RECOMMENDATIONS) ==================== */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 20, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={activeView === 'overview' ? 'btn' : 'btn ghost'}
          style={activeView === 'overview' ? { background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' } : undefined}
          onClick={() => {
            setActiveView('overview');
            window.setSubTabUrl?.('financial-overview', range);
          }}
        >
          📊 {t('financials.subtab_overview', 'Overview & Graphs')}
        </button>
        <button
          type="button"
          className={activeView === 'recommendations' ? 'btn' : 'btn ghost'}
          style={
            activeView === 'recommendations'
              ? { background: 'linear-gradient(135deg, #f59e0b, #14b8a6)', color: '#04121d', fontWeight: 'bold' }
              : { borderColor: 'var(--gold)', color: 'var(--gold)' }
          }
          onClick={() => {
            setActiveView('recommendations');
            window.setSubTabUrl?.('financial-overview', 'recommendations');
          }}
        >
          💡 {t('financials.subtab_recommendations', 'Recommendations & A/B Lab')}
          {recommendationsCount > 0 && (
            <span
              style={{
                marginLeft: 8,
                padding: '1px 7px',
                borderRadius: 99,
                fontSize: 11,
                background: activeView === 'recommendations' ? 'rgba(4,18,29,0.22)' : 'rgba(245,158,11,0.2)',
              }}
            >
              {recommendationsCount}
            </span>
          )}
        </button>
      </div>

      {activeView === 'recommendations' ? (
        <FinancialRecommendationsTab
          range={range}
          refreshTick={refreshTick}
          tokens={tokens}
          onCountChange={setRecommendationsCount}
          onGoToOverviewGraphs={() => {
            setActiveView('overview');
            window.setSubTabUrl?.('financial-overview', range);
          }}
          onAddGraphToFinancials={(cfg) => {
            persistChartLayout([...customCharts, cfg], builtInOverrides, hiddenBuiltInIds);
            setActiveView('overview');
            window.setSubTabUrl?.('financial-overview', range);
            window.showAlert(`Added "${cfg.title}" to Financial Graphs — you can edit or pin 📌 it to the Main Dashboard!`, 'success');
          }}
        />
      ) : (
        <>
      {/* ==================== CATEGORY 1: ADD & CONFIGURE NEW GRAPH ==================== */}
      <div className="fin-section-heading">
        <div>
          <h2 className="fin-section-heading-title">
            ✨ {t('financials.section_add_graph', 'Add & Configure New Graph')}
          </h2>
          <p className="fin-section-heading-sub">
            {t(
              'financials.section_add_graph_sub',
              'Build a custom graph by choosing any financial relation, chart type, and axis labels — preview it here before confirming.'
            )}
          </p>
        </div>
      </div>
      <div className={`fin-new-graph-frame${stagedNewGraph ? ' has-preview' : ''}`}>
        {!stagedNewGraph ? (
          <button
            type="button"
            className="fin-new-graph-trigger"
            onClick={() => setBuilderTarget({ kind: 'new', initial: makeBlankChartConfig() })}
          >
            <span className="fin-new-graph-plus">＋</span>
            <span className="fin-new-graph-label">
              {customCharts.length === 0
                ? t('financials.add_first_graph', '+ Add Your First Graph')
                : t('financials.configure_new_graph', '+ Configure New Graph')}
            </span>
            <span className="fin-new-graph-hint">
              {customCharts.length === 0
                ? t(
                    'financials.add_first_graph_hint',
                    'Choose any financial relation, chart type, and custom axis labels — preview it right inside this frame, then confirm to add it.'
                  )
                : t(
                    'financials.configure_new_graph_hint',
                    'Build a new custom graph and preview it right here before confirming it into your graphs.'
                  )}
            </span>
          </button>
        ) : (
          <div className="fin-staged-graph-wrap">
            <div className="fin-chart-head" style={{ marginBottom: 14 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h3 className="fin-chart-title" style={{ margin: 0 }}>
                    ✨ {resolveChartTitle(stagedNewGraph)}
                  </h3>
                  <span className="pill warn" style={{ fontSize: 11, fontWeight: 700 }}>
                    {t('financials.preview_confirm_badge', 'Preview · Click Confirm to Add')}
                  </span>
                </div>
                <p className="fin-chart-subtitle" style={{ marginTop: 4 }}>
                  {t(
                    'financials.staged_preview_desc',
                    'Review your configured graph below. Click Confirm to add it to your Financial graphs, or Edit to adjust relations & axes.'
                  )}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setBuilderTarget({ kind: 'staged', initial: { ...stagedNewGraph } })}
                >
                  ✏️ {t('actions.edit', 'Edit')}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ color: 'var(--danger)', borderColor: 'rgba(239, 68, 68, 0.35)' }}
                  onClick={() => setStagedNewGraph(null)}
                >
                  🗑️ {t('actions.discard', 'Discard')}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '9px 18px' }}
                  onClick={handleConfirmStagedGraph}
                >
                  ✅ {t('financials.confirm_add_graph', 'Confirm & Add to Graphs')}
                </button>
              </div>
            </div>
            <div style={{ position: 'relative', height: 290, width: '100%' }}>
              <DynamicCustomChart config={stagedNewGraph} source={data} tokens={tokens} />
            </div>
          </div>
        )}
      </div>

      {/* ==================== CATEGORY 2: FINANCIAL SUMMARY & KPI CARDS ==================== */}
      <div className="fin-section-heading">
        <div>
          <h2 className="fin-section-heading-title">
            💳 {t('financials.section_cards', 'Financial Summary & KPI Cards')}
          </h2>
          <p className="fin-section-heading-sub">
            {t(
              'financials.section_cards_sub',
              'Headline daily, monthly, and yearly revenue alongside key performance metrics for the selected period'
            )}{' '}
            (<strong>{rangeName}</strong>).
          </p>
        </div>
      </div>
      <div className="fin-headline-strip">
        <div
          className="fin-headline-pill clickable-card"
          onClick={() =>
            setDetail({
              title: t('financials.daily_revenue', 'Daily Revenue'),
              subtitle: `Date: ${data.today}`,
              badge: { label: `${formatMoney(headlines.daily_rev)} EGP`, tone: 'ok' },
              description:
                'Total billed revenue recorded today across all patient orders, compared against yesterday.',
              fields: [
                { label: 'Today Revenue', value: `${formatMoney(headlines.daily_rev)} EGP` },
                { label: 'Yesterday Revenue', value: `${formatMoney(headlines.yesterday_rev)} EGP` },
                { label: 'This Month Revenue', value: `${formatMoney(headlines.monthly_rev)} EGP` },
                { label: 'This Year Revenue', value: `${formatMoney(headlines.yearly_rev)} EGP` },
              ],
              actions: [
                {
                  label: '🧾 Open Transaction History',
                  primary: true,
                  onClick: () => window.showTab('transaction-history'),
                },
              ],
            })
          }
        >
          <div>
            <div className="fin-kpi-label">{t('financials.daily_revenue', 'Daily Revenue')}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: 'var(--ok)', marginTop: 4 }}>
              {formatMoney(headlines.daily_rev)} <span style={{ fontSize: 12, opacity: 0.8 }}>EGP</span>
            </div>
          </div>
          <span className="pill ok">{t('financials.today_badge', 'Today')}</span>
        </div>

        <div
          className="fin-headline-pill clickable-card"
          onClick={() =>
            setDetail({
              title: t('financials.monthly_revenue', 'Monthly Revenue'),
              subtitle: `Month: ${data.today.slice(0, 7)}`,
              badge: { label: `${formatMoney(headlines.monthly_rev)} EGP`, tone: 'info' },
              description: 'Total billed revenue accumulated during the current calendar month.',
              fields: [
                { label: 'Monthly Revenue', value: `${formatMoney(headlines.monthly_rev)} EGP` },
                { label: 'Daily Revenue', value: `${formatMoney(headlines.daily_rev)} EGP` },
                { label: 'Yearly Revenue', value: `${formatMoney(headlines.yearly_rev)} EGP` },
                {
                  label: 'Top Revenue Test',
                  value: topRevenueTest
                    ? `${topRevenueTest.name} (${formatMoney(topRevenueTest.revenue)} EGP)`
                    : '—',
                },
              ],
              actions: [
                { label: '🗓️ Open Day Close', primary: true, onClick: () => window.showTab('day-close') },
              ],
            })
          }
        >
          <div>
            <div className="fin-kpi-label">{t('financials.monthly_revenue', 'Monthly Revenue')}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: 'var(--teal)', marginTop: 4 }}>
              {formatMoney(headlines.monthly_rev)} <span style={{ fontSize: 12, opacity: 0.8 }}>EGP</span>
            </div>
          </div>
          <span className="pill info">{data.today.slice(0, 7)}</span>
        </div>

        <div
          className="fin-headline-pill clickable-card"
          onClick={() =>
            setDetail({
              title: t('financials.yearly_revenue', 'Yearly Revenue'),
              subtitle: `Year: ${data.today.slice(0, 4)}`,
              badge: { label: `${formatMoney(headlines.yearly_rev)} EGP`, tone: 'info' },
              description: 'Year-to-date billed laboratory revenue alongside overall patient & order totals.',
              fields: [
                { label: 'Yearly Revenue', value: `${formatMoney(headlines.yearly_rev)} EGP` },
                { label: 'Total Patients', value: String(headlines.total_patients) },
                { label: 'Total Transactions', value: String(headlines.total_transactions) },
                {
                  label: 'Peak Weekday',
                  value: peakDay ? `${peakDay.day} (${formatMoney(peakDay.revenue)} EGP)` : '—',
                },
              ],
              actions: [
                {
                  label: '🧾 Open Transaction History',
                  primary: true,
                  onClick: () => window.showTab('transaction-history'),
                },
              ],
            })
          }
        >
          <div>
            <div className="fin-kpi-label">{t('financials.yearly_revenue', 'Yearly Revenue')}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: '#38bdf8', marginTop: 4 }}>
              {formatMoney(headlines.yearly_rev)} <span style={{ fontSize: 12, opacity: 0.8 }}>EGP</span>
            </div>
          </div>
          <span className="pill ghost">{data.today.slice(0, 4)}</span>
        </div>
      </div>

      {/* ==================== 6 EXECUTIVE KPI CARDS (SCOPED TO RANGE) ==================== */}
      <div className="fin-kpi-grid">
        {/* 1. Net Billed Revenue */}
        <div
          className="fin-kpi-card clickable-card"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #0ea5e9, #2dd4bf)' }}
          onClick={() =>
            setDetail({
              title: `${t('financials.net_billed', 'Net Billed Revenue')} (${rangeName})`,
              badge: { label: `${formatMoney(kpis.net_billed)} EGP`, tone: 'info' },
              description: 'Total invoice value after discounts during the selected period.',
              fields: [
                { label: 'Gross Billed (Before Discount)', value: `${formatMoney(kpis.gross_billed)} EGP` },
                { label: 'Total Discounts', value: `${formatMoney(kpis.discounts)} EGP (${kpis.avg_discount_pct}%)` },
                { label: 'Net Billed', value: `${formatMoney(kpis.net_billed)} EGP` },
                { label: 'Orders Count', value: String(kpis.orders) },
              ],
              actions: [{ label: '🧾 Open Transaction History', primary: true, onClick: () => window.showTab('transaction-history') }],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.net_billed', 'Net Billed')} · {rangeName}</span>
            <span className="fin-kpi-icon">💰</span>
          </div>
          <div className="fin-kpi-val">
            {formatMoney(kpis.net_billed)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>{kpis.orders} {t('financials.orders', 'orders')}</span>
            <DeltaBadge value={kpis.deltas.revenue_pct} />
          </div>
        </div>

        {/* 2. Cash Collected & Collection Rate */}
        <div
          className="fin-kpi-card clickable-card"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #059669, #34d399)' }}
          onClick={() =>
            setDetail({
              title: `${t('financials.cash_collected', 'Cash Collected')} (${rangeName})`,
              badge: { label: `${kpis.collection_rate}% Collected`, tone: 'ok' },
              description: 'Actual payments received against orders created in the selected timeframe.',
              fields: [
                { label: 'Cash Collected', value: `${formatMoney(kpis.collected)} EGP` },
                { label: 'Net Billed', value: `${formatMoney(kpis.net_billed)} EGP` },
                { label: 'Collection Rate', value: `${kpis.collection_rate}%` },
                { label: 'Remaining Receivables', value: `${formatMoney(kpis.outstanding)} EGP` },
              ],
              actions: [{ label: '🧾 Open Transaction History', primary: true, onClick: () => window.showTab('transaction-history') }],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.cash_collected', 'Cash Collected')}</span>
            <span className="fin-kpi-icon">💵</span>
          </div>
          <div className="fin-kpi-val" style={{ color: 'var(--ok)' }}>
            {formatMoney(kpis.collected)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-progress-track">
            <div
              className="fin-progress-fill"
              style={{
                width: `${Math.min(100, Math.max(0, kpis.collection_rate))}%`,
                background: 'linear-gradient(90deg, #059669, #34d399)',
              }}
            />
          </div>
          <div className="fin-kpi-sub">
            <span>{t('financials.collection_rate', 'Collection rate')}: <strong>{kpis.collection_rate}%</strong></span>
            <DeltaBadge value={kpis.deltas.collected_pct} />
          </div>
        </div>

        {/* 3. Total Expenses */}
        <div
          className="fin-kpi-card clickable-card"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #dc2626, #fb7185)' }}
          onClick={() =>
            setDetail({
              title: `${t('financials.expenses', 'Total Expenses')} (${rangeName})`,
              badge: { label: `${formatMoney(kpis.expenses)} EGP`, tone: 'danger' },
              description: 'All outgoing operational payments (bills, rent, supplies, lab referrals, services) logged in Payments.',
              fields: [
                { label: 'Total Expenses', value: `${formatMoney(kpis.expenses)} EGP` },
                {
                  label: 'Top Category',
                  value: data.expense_categories[0]
                    ? `${data.expense_categories[0].category} (${formatMoney(data.expense_categories[0].amount)} EGP)`
                    : '—',
                },
                {
                  label: 'Expense-to-Revenue Ratio',
                  value: kpis.collected > 0 ? `${((kpis.expenses / kpis.collected) * 100).toFixed(1)}%` : '0%',
                },
              ],
              actions: [{ label: '💸 Open Payments Tab', primary: true, onClick: () => window.showTab('payments') }],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.expenses', 'Total Expenses')}</span>
            <span className="fin-kpi-icon">💸</span>
          </div>
          <div className="fin-kpi-val" style={{ color: 'var(--danger)' }}>
            {formatMoney(kpis.expenses)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>{data.expense_categories.length} {t('financials.categories', 'categories')}</span>
            <DeltaBadge value={kpis.deltas.expenses_pct} invert />
          </div>
        </div>

        {/* 4. Net Profit & Margin */}
        <div
          className="fin-kpi-card clickable-card"
          style={{
            ['--kpi-accent' as string]:
              kpis.net_profit >= 0
                ? 'linear-gradient(90deg, #10b981, #eab308)'
                : 'linear-gradient(90deg, #ef4444, #f97316)',
          }}
          onClick={() =>
            setDetail({
              title: `${t('financials.net_profit', 'Net Profit')} (${rangeName})`,
              badge: {
                label: `${kpis.profit_margin >= 0 ? '+' : ''}${kpis.profit_margin}% Margin`,
                tone: kpis.net_profit >= 0 ? 'ok' : 'danger',
              },
              description: 'Cash Collected minus Total Expenses for the active date range.',
              fields: [
                { label: 'Cash Collected', value: `${formatMoney(kpis.collected)} EGP` },
                { label: 'Total Expenses', value: `${formatMoney(kpis.expenses)} EGP` },
                { label: 'Net Profit', value: `${formatMoney(kpis.net_profit)} EGP` },
                { label: 'Profit Margin', value: `${kpis.profit_margin}%` },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.net_profit', 'Net Profit & Margin')}</span>
            <span className="fin-kpi-icon">📈</span>
          </div>
          <div className="fin-kpi-val" style={{ color: kpis.net_profit >= 0 ? 'var(--mint)' : 'var(--danger)' }}>
            {formatMoney(kpis.net_profit)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>{t('financials.profit_margin', 'Margin')}: <strong>{kpis.profit_margin}%</strong></span>
            <DeltaBadge value={kpis.deltas.profit_pct} />
          </div>
        </div>

        {/* 5. Outstanding Receivables */}
        <div
          className="fin-kpi-card clickable-card"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #f59e0b, #fbbf24)' }}
          onClick={() =>
            setDetail({
              title: `${t('financials.outstanding', 'Outstanding Receivables')} (${rangeName})`,
              badge: { label: `${kpis.unpaid_orders} Unpaid`, tone: kpis.outstanding > 0 ? 'warn' : 'ok' },
              description: 'Remaining unpaid patient balances from partial payments in the selected period.',
              fields: [
                { label: 'Total Outstanding', value: `${formatMoney(kpis.outstanding)} EGP` },
                { label: 'Orders with Remaining Fees', value: String(kpis.unpaid_orders) },
                { label: 'Collection Rate', value: `${kpis.collection_rate}%` },
              ],
              actions: [{ label: '🧾 Settle in Transaction History', primary: true, onClick: () => window.showTab('transaction-history') }],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.outstanding', 'Outstanding Receivables')}</span>
            <span className="fin-kpi-icon">🚩</span>
          </div>
          <div className="fin-kpi-val" style={{ color: kpis.outstanding > 0 ? 'var(--warn)' : 'var(--ok)' }}>
            {formatMoney(kpis.outstanding)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>{kpis.unpaid_orders} {t('financials.unpaid_orders', 'unpaid orders')}</span>
            <span style={{ color: 'var(--teal)', fontWeight: 600 }}>{t('financials.click_details', 'Details →')}</span>
          </div>
        </div>

        {/* 6. Average Order Value & Discounts */}
        <div
          className="fin-kpi-card clickable-card"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #8b5cf6, #ec4899)' }}
          onClick={() =>
            setDetail({
              title: `${t('financials.aov_discounts', 'Avg Order Value & Discounts')} (${rangeName})`,
              badge: { label: `${formatMoney(kpis.avg_order_value)} EGP / order`, tone: 'info' },
              description: 'Measures average ticket size per visit and total revenue impact of applied discounts.',
              fields: [
                { label: 'Average Order Value (AOV)', value: `${formatMoney(kpis.avg_order_value)} EGP` },
                { label: 'Total Discounts Granted', value: `${formatMoney(kpis.discounts)} EGP` },
                { label: 'Discounted Orders', value: `${kpis.discounted_orders} / ${kpis.orders}` },
                { label: 'Effective Discount Rate', value: `${kpis.avg_discount_pct}%` },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">{t('financials.avg_order_value', 'Avg Order Value')}</span>
            <span className="fin-kpi-icon">🧾</span>
          </div>
          <div className="fin-kpi-val">
            {formatMoney(kpis.avg_order_value)} <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>{t('financials.discounts_given', 'Discounts')}: <strong>{formatMoney(kpis.discounts)} EGP</strong></span>
            <span className="pill ghost">{kpis.avg_discount_pct}%</span>
          </div>
        </div>
      </div>

      {/* ==================== CATEGORY 3: CONFIGURED GRAPHS (5 AT A TIME + LOAD MORE) ==================== */}
      <div className="fin-section-heading">
        <div>
          <h2 className="fin-section-heading-title">
            📈 {t('financials.section_configured_graphs', 'Configured Graphs')}
            <span className="pill info" style={{ fontSize: 11, fontWeight: 700 }}>
              {visibleConfiguredGraphs.length} / {allConfiguredGraphs.length}
            </span>
          </h2>
          <p className="fin-section-heading-sub">
            {t(
              'financials.section_configured_graphs_sub',
              'Displays 5 graphs per batch to keep memory usage low. Click Load More below to render additional graphs.'
            )}
          </p>
        </div>
      </div>

      {allConfiguredGraphs.length === 0 ? (
        <div
          className="glass-panel"
          style={{ padding: 32, textAlign: 'center', color: 'var(--muted)', marginBottom: 24 }}
        >
          <p style={{ margin: '0 0 12px', fontSize: 14 }}>
            No configured graphs are currently displayed.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
              onClick={() => setBuilderTarget({ kind: 'new', initial: makeBlankChartConfig() })}
            >
              ＋ Add Your First Graph
            </button>
            {hasBuiltInModifications && (
              <button type="button" className="btn ghost" onClick={handleRestoreDefaults}>
                ↺ Restore Default Graphs
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="fin-custom-grid">
            {visibleConfiguredGraphs.map((entry) =>
              entry.kind === 'custom'
                ? renderCustomGraphCard(entry.cfg)
                : renderBuiltInGraphCard(entry.id)
            )}
          </div>

          {allConfiguredGraphs.length > GRAPHS_PAGE_SIZE && (
            <div className="fin-load-more-bar">
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                Showing <strong style={{ color: 'var(--text)' }}>{visibleConfiguredGraphs.length}</strong> of{' '}
                <strong style={{ color: 'var(--teal)' }}>{allConfiguredGraphs.length}</strong> configured graphs
                {remainingGraphsCount > 0
                  ? ` · ${remainingGraphsCount} more not mounted yet (saving memory)`
                  : ' · All graphs loaded'}
              </div>
              <div className="fin-load-more-actions">
                {remainingGraphsCount > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '9px 20px' }}
                      onClick={() => setVisibleGraphCount((c) => c + GRAPHS_PAGE_SIZE)}
                    >
                      ⬇️ {t('financials.load_more_graphs', 'Load More Graphs')} (+{Math.min(GRAPHS_PAGE_SIZE, remainingGraphsCount)})
                    </button>
                    {remainingGraphsCount > GRAPHS_PAGE_SIZE && (
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => setVisibleGraphCount(allConfiguredGraphs.length)}
                      >
                        Show All ({allConfiguredGraphs.length})
                      </button>
                    )}
                  </>
                )}
                {visibleGraphCount > GRAPHS_PAGE_SIZE && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => setVisibleGraphCount(GRAPHS_PAGE_SIZE)}
                  >
                    ⬆️ {t('financials.show_less_graphs', 'Show Less (Back to 5)')}
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
        </>
      )}

      {builderTarget && (
        <CustomGraphModal
          initial={builderTarget.initial}
          isEditing={builderTarget.kind === 'custom' || builderTarget.kind === 'builtin'}
          saveLabel={
            builderTarget.kind === 'new' || builderTarget.kind === 'staged'
              ? '✨ Preview Inside Frame'
              : '💾 Save Changes'
          }
          source={data}
          tokens={tokens}
          onSave={handleSaveFromBuilder}
          onDelete={
            builderTarget.kind === 'custom'
              ? () => {
                  const id = builderTarget.initial.id;
                  setBuilderTarget(null);
                  handleDeleteCustomChart(id);
                }
              : builderTarget.kind === 'builtin'
              ? () => {
                  const bid = builderTarget.builtInId;
                  setBuilderTarget(null);
                  handleHideBuiltIn(bid);
                }
              : undefined
          }
          onClose={() => setBuilderTarget(null)}
        />
      )}

      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}
