import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';
import { formatMoney, type ThemeTokens } from './financialCharts';
import type { CustomChartConfig } from './CustomGraphBuilder';

interface ABGroupStats {
  orders: number;
  unique_patients: number;
  revenue: number;
  avg_order_value: number;
  avg_tests_per_order: number;
  repeat_rate_pct?: number;
  label?: string;
  total_revenue?: number;
}

interface DiscountCandidate {
  test_name: string;
  catalog_price: number;
  orders: number;
  unique_patients: number;
  revenue: number;
  gross_revenue: number;
  discounted_orders: number;
  full_price_orders: number;
  avg_discount_pct: number;
  avg_basket_when_discounted: number;
  avg_basket_when_full_price: number;
  observed_basket_lift_pct: number;
  recommended_discount_pct: number;
  recommended_fraction_egp: number;
  break_even_volume_lift_pct: number;
  projected_monthly_uplift_egp: number;
  opportunity_score: number;
  category_tag: string;
  reason: string;
}

interface BundleCampaign {
  bundle_name: string;
  tests: string[];
  co_occurrences: number;
  combined_price: number;
  suggested_discount_pct: number;
  suggested_fraction_egp: number;
  bundle_price: number;
  est_additional_orders_monthly: number;
  projected_monthly_uplift_egp: number;
  reason: string;
}

interface PhysicianOpportunity {
  physician: string;
  visits: number;
  unique_patients: number;
  revenue: number;
  avg_order_value: number;
  recent_visits: number;
  prior_visits: number;
  trend_pct: number;
  tier: string;
  top_tests: string[];
  recommended_campaign: string;
  projected_monthly_uplift_egp: number;
  priority: number;
}

interface EvaluatedABTest {
  id: number;
  name: string;
  target_type: 'test' | 'bundle' | 'physician';
  target_name: string;
  control_discount_pct: number;
  control_fraction_discount: number;
  variant_discount_pct: number;
  variant_fraction_discount: number;
  start_date: string;
  end_date: string;
  status: 'draft' | 'running' | 'completed';
  notes: string;
  created_by: string;
  created_at: string;
  control: ABGroupStats;
  variant: ABGroupStats;
  aov_lift_pct: number;
  revenue_lift_pct: number;
  orders_lift_pct: number;
  confidence_pct: number;
  verdict: string;
}

export interface RecommendationsResponse {
  range: string;
  today: string;
  summary: {
    total_recommendations: number;
    high_impact_discount_count: number;
    bundle_campaigns_count: number;
    physician_opportunities_count: number;
    active_ab_tests_count: number;
    estimated_monthly_revenue_uplift: number;
    total_fraction_discounts: number;
  };
  global_ab_insight: {
    control: ABGroupStats & { label: string; total_revenue: number; repeat_rate_pct: number };
    variant: ABGroupStats & { label: string; total_revenue: number; repeat_rate_pct: number };
    aov_lift_pct: number;
    tests_per_order_lift_pct: number;
    repeat_rate_lift_pct: number;
    verdict: string;
  };
  discount_candidates: DiscountCandidate[];
  bundle_campaigns: BundleCampaign[];
  physician_opportunities: PhysicianOpportunity[];
  ab_tests: EvaluatedABTest[];
  catalog_tests: Array<{ name: string; price: number }>;
}

interface Props {
  range: string;
  refreshTick: number;
  tokens: ThemeTokens;
  onAddGraphToFinancials: (cfg: CustomChartConfig) => void;
  onGoToOverviewGraphs?: () => void;
  onCountChange?: (count: number) => void;
}

function DiscountOpportunityChart({
  items,
  tokens,
}: {
  items: DiscountCandidate[];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !window.Chart) return;
    chartRef.current?.destroy();
    const top = items.slice(0, 8);
    if (top.length === 0) return;

    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: top.map((c) => (c.test_name.length > 18 ? `${c.test_name.slice(0, 17)}…` : c.test_name)),
        datasets: [
          {
            type: 'bar',
            label: 'Current Revenue (EGP)',
            data: top.map((c) => c.revenue),
            backgroundColor: 'rgba(56, 189, 248, 0.72)',
            borderColor: '#38bdf8',
            borderWidth: 1,
            borderRadius: 6,
            yAxisID: 'y',
          },
          {
            type: 'bar',
            label: 'Est. Monthly Uplift (EGP)',
            data: top.map((c) => c.projected_monthly_uplift_egp),
            backgroundColor: 'rgba(45, 212, 191, 0.85)',
            borderColor: '#2dd4bf',
            borderWidth: 1,
            borderRadius: 6,
            yAxisID: 'y',
          },
          {
            type: 'line',
            label: 'Opportunity Score',
            data: top.map((c) => c.opportunity_score),
            borderColor: '#f59e0b',
            backgroundColor: '#f59e0b',
            borderWidth: 2.5,
            pointRadius: 4,
            tension: 0.35,
            yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: tokens.text, usePointStyle: true, padding: 14 } },
        },
        scales: {
          x: { ticks: { color: tokens.muted, font: { size: 11 } }, grid: { display: false } },
          y: {
            position: 'left',
            ticks: { color: tokens.muted },
            grid: { color: tokens.border },
            title: { display: true, text: 'EGP', color: tokens.muted },
          },
          y1: {
            position: 'right',
            min: 0,
            max: 100,
            ticks: { color: '#f59e0b' },
            grid: { drawOnChartArea: false },
            title: { display: true, text: 'Score (0-100)', color: '#f59e0b' },
          },
        },
      },
    });

    return () => chartRef.current?.destroy();
  }, [items, tokens]);

  if (items.length === 0) {
    return <div style={{ color: 'var(--muted)', textAlign: 'center', padding: 40 }}>No test data available in this range yet.</div>;
  }
  return <canvas ref={canvasRef} />;
}

function PhysicianGrowthChart({
  items,
  tokens,
}: {
  items: PhysicianOpportunity[];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !window.Chart) return;
    chartRef.current?.destroy();
    const top = items.slice(0, 8);
    if (top.length === 0) return;

    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    const barColors = top.map((p) => {
      if (p.tier.includes('Re-Engage')) return 'rgba(239, 107, 107, 0.85)';
      if (p.tier.includes('Champion')) return 'rgba(45, 212, 191, 0.85)';
      if (p.tier.includes('Rising')) return 'rgba(245, 158, 11, 0.85)';
      return 'rgba(56, 189, 248, 0.8)';
    });

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: top.map((p) => (p.physician.length > 20 ? `${p.physician.slice(0, 19)}…` : p.physician)),
        datasets: [
          {
            type: 'bar',
            label: 'Referral Revenue (EGP)',
            data: top.map((p) => p.revenue),
            backgroundColor: barColors,
            borderRadius: 6,
            yAxisID: 'y',
          },
          {
            type: 'line',
            label: 'Referred Visits',
            data: top.map((p) => p.visits),
            borderColor: '#a78bfa',
            backgroundColor: '#a78bfa',
            borderWidth: 2.5,
            pointRadius: 4,
            tension: 0.3,
            yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: tokens.text, usePointStyle: true, padding: 14 } },
        },
        scales: {
          x: { ticks: { color: tokens.muted, font: { size: 11 } }, grid: { display: false } },
          y: {
            position: 'left',
            ticks: { color: tokens.muted },
            grid: { color: tokens.border },
            title: { display: true, text: 'Revenue (EGP)', color: tokens.muted },
          },
          y1: {
            position: 'right',
            ticks: { color: '#a78bfa' },
            grid: { drawOnChartArea: false },
            title: { display: true, text: 'Visits', color: '#a78bfa' },
          },
        },
      },
    });

    return () => chartRef.current?.destroy();
  }, [items, tokens]);

  if (items.length === 0) {
    return (
      <div style={{ color: 'var(--muted)', textAlign: 'center', padding: 40 }}>
        No referred physician visits found in this range — enter physician names when booking patient tests to unlock outreach insights.
      </div>
    );
  }
  return <canvas ref={canvasRef} />;
}

function GlobalABComparisonChart({
  insight,
  tokens,
}: {
  insight: RecommendationsResponse['global_ab_insight'];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !window.Chart) return;
    chartRef.current?.destroy();
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: ['Avg Order Value (EGP)', 'Orders Count', 'Repeat Patient Rate (%)'],
        datasets: [
          {
            label: 'Control A (Full Price)',
            data: [
              insight.control.avg_order_value,
              insight.control.orders,
              insight.control.repeat_rate_pct,
            ],
            backgroundColor: 'rgba(148, 163, 184, 0.72)',
            borderColor: '#94a3b8',
            borderWidth: 1,
            borderRadius: 6,
          },
          {
            label: 'Variant B (Discounted)',
            data: [
              insight.variant.avg_order_value,
              insight.variant.orders,
              insight.variant.repeat_rate_pct,
            ],
            backgroundColor: 'rgba(45, 212, 191, 0.85)',
            borderColor: '#2dd4bf',
            borderWidth: 1,
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: tokens.text, usePointStyle: true, padding: 14 } },
        },
        scales: {
          x: { ticks: { color: tokens.muted }, grid: { display: false } },
          y: { ticks: { color: tokens.muted }, grid: { color: tokens.border } },
        },
      },
    });

    return () => chartRef.current?.destroy();
  }, [insight, tokens]);

  return <canvas ref={canvasRef} />;
}

export default function FinancialRecommendationsTab({
  range,
  refreshTick,
  tokens,
  onAddGraphToFinancials,
  onGoToOverviewGraphs,
  onCountChange,
}: Props) {
  const [data, setData] = useState<RecommendationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [localTick, setLocalTick] = useState(0);
  const [section, setSection] = useState<'all' | 'discounts' | 'ab' | 'bundles' | 'physicians'>('all');
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  // New A/B Test Modal state
  const [abModalOpen, setAbModalOpen] = useState(false);
  const [abForm, setAbForm] = useState({
    name: '',
    target_type: 'test' as 'test' | 'bundle' | 'physician',
    target_name: '',
    control_discount_pct: '0',
    variant_discount_pct: '15',
    variant_fraction_discount: '0',
    start_date: '',
    end_date: '',
    notes: '',
  });
  const [savingAb, setSavingAb] = useState(false);

  // Interactive What-If Discount & Fraction Discount Elasticity Simulator
  const [simTestName, setSimTestName] = useState('');
  const [simDiscountPct, setSimDiscountPct] = useState(15);
  const [simFractionEgp, setSimFractionEgp] = useState(0);
  const [simExpectedLiftPct, setSimExpectedLiftPct] = useState(30);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch(`/api/financial/recommendations?range=${encodeURIComponent(range)}`)
      .then((res) => (res.ok ? (res.json() as Promise<RecommendationsResponse>) : null))
      .then((json) => {
        if (!cancelled && json) {
          setData(json);
          onCountChange?.(json.summary.total_recommendations);
          if (!simTestName && json.discount_candidates.length > 0) {
            setSimTestName(json.discount_candidates[0].test_name);
          }
        }
      })
      .catch((err) => console.error('Failed to load recommendations:', err))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, refreshTick, localTick]);

  const simBaseTest = useMemo(() => {
    if (!data) return null;
    const fromCand = data.discount_candidates.find((c) => c.test_name === simTestName);
    if (fromCand) {
      return {
        name: fromCand.test_name,
        price: fromCand.catalog_price || 200,
        monthlyOrders: Math.max(4, Math.round(fromCand.orders * (range === '7d' ? 4 : range === '30d' ? 1 : 0.35))),
      };
    }
    const fromCat = data.catalog_tests.find((t) => t.name === simTestName);
    return {
      name: fromCat?.name || 'Sample Test',
      price: fromCat?.price || 250,
      monthlyOrders: 15,
    };
  }, [data, simTestName, range]);

  const simCalc = useMemo(() => {
    const price = simBaseTest?.price || 250;
    const baseOrders = simBaseTest?.monthlyOrders || 15;
    const afterPct = Math.max(0, price * (1 - simDiscountPct / 100));
    const netPrice = Math.max(0, afterPct - Math.min(afterPct, simFractionEgp));
    const effDiscountPct = price > 0 ? ((price - netPrice) / price) * 100 : 0;
    const breakEvenLiftPct = effDiscountPct >= 99 ? 999 : (effDiscountPct / (100 - effDiscountPct)) * 100;
    const baseMonthlyRev = price * baseOrders;
    const projOrders = baseOrders * (1 + simExpectedLiftPct / 100);
    const projMonthlyRev = netPrice * projOrders;
    const netDiff = projMonthlyRev - baseMonthlyRev;
    return {
      price,
      baseOrders,
      netPrice,
      effDiscountPct,
      breakEvenLiftPct,
      baseMonthlyRev,
      projOrders,
      projMonthlyRev,
      netDiff,
    };
  }, [simBaseTest, simDiscountPct, simFractionEgp, simExpectedLiftPct]);

  function openNewAbModal(preset?: {
    name?: string;
    target_type?: 'test' | 'bundle' | 'physician';
    target_name?: string;
    variant_discount_pct?: number;
    variant_fraction_discount?: number;
    notes?: string;
  }) {
    setAbForm({
      name: preset?.name || '',
      target_type: preset?.target_type || 'test',
      target_name: preset?.target_name || data?.discount_candidates[0]?.test_name || '',
      control_discount_pct: '0',
      variant_discount_pct: String(preset?.variant_discount_pct ?? 15),
      variant_fraction_discount: String(preset?.variant_fraction_discount ?? 0),
      start_date: data?.today || new Date().toISOString().slice(0, 10),
      end_date: '',
      notes: preset?.notes || '',
    });
    setAbModalOpen(true);
  }

  async function handleCreateAbTest(e: FormEvent) {
    e.preventDefault();
    if (!abForm.name.trim() || !abForm.target_name.trim()) {
      window.showAlert('Please enter an experiment name and target.', 'error');
      return;
    }
    setSavingAb(true);
    try {
      const res = await apiFetch('/api/financial/ab-tests', {
        method: 'POST',
        body: JSON.stringify({
          name: abForm.name.trim(),
          target_type: abForm.target_type,
          target_name: abForm.target_name.trim(),
          control_discount_pct: parseFloat(abForm.control_discount_pct) || 0,
          variant_discount_pct: parseFloat(abForm.variant_discount_pct) || 0,
          variant_fraction_discount: parseFloat(abForm.variant_fraction_discount) || 0,
          start_date: abForm.start_date,
          end_date: abForm.end_date || null,
          status: 'running',
          notes: abForm.notes.trim(),
        }),
      });
      if (res.ok) {
        window.showAlert('A/B Test launched! Live patient transactions will now be tracked.', 'success');
        setAbModalOpen(false);
        setSection('ab');
        setLocalTick((n) => n + 1);
      } else {
        const body = await res.json().catch(() => ({}));
        window.showAlert(body.error || 'Failed to launch A/B test.', 'error');
      }
    } finally {
      setSavingAb(false);
    }
  }

  async function handleUpdateAbStatus(abId: number, status: 'running' | 'completed') {
    const res = await apiFetch(`/api/financial/ab-tests/${abId}`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      window.showAlert(`A/B test marked as ${status}.`, 'success');
      setLocalTick((n) => n + 1);
    }
  }

  async function handleDeleteAbTest(abId: number) {
    if (!window.confirm('Delete this A/B test experiment?')) return;
    const res = await apiFetch(`/api/financial/ab-tests/${abId}`, { method: 'DELETE' });
    if (res.ok) {
      window.showAlert('A/B test deleted.', 'info');
      setLocalTick((n) => n + 1);
    }
  }

  function redirectToVisits(filter: { physician?: string; test?: string }) {
    window.showTab('dashboard');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-dashboard-visits', { detail: filter }));
    }, 40);
  }

  function redirectToTransactions(filter: { physician?: string; test?: string; unpaidOnly?: boolean }) {
    window.showTab('transaction-history');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-transactions', { detail: filter }));
    }, 40);
  }

  function redirectToTests(filter: { search?: string; testNames?: string[]; label?: string }) {
    window.showTab('test-list');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('lab:filter-test-list', { detail: filter }));
    }, 40);
  }

  function plotTestsGraphInFinancials() {
    onAddGraphToFinancials({
      id: `custom-${Date.now()}`,
      title: 'Test Discount Targets — Revenue vs Demand',
      chartType: 'combo',
      dimension: 'test',
      yMetric: 'revenue',
      y2Metric: 'count',
      swapAxes: false,
      xAxisLabel: 'Lab Test',
      yAxisLabel: 'Net Revenue (EGP)',
      y2AxisLabel: 'Times Ordered',
      color: '#2dd4bf',
      span: 'full',
    });
  }

  function plotPhysiciansGraphInFinancials() {
    onAddGraphToFinancials({
      id: `custom-${Date.now()}`,
      title: 'Referring Physicians — Sales & Visits Impact',
      chartType: 'combo',
      dimension: 'physician',
      yMetric: 'revenue',
      y2Metric: 'visits',
      swapAxes: false,
      xAxisLabel: 'Referring Physician',
      yAxisLabel: 'Revenue (EGP)',
      y2AxisLabel: 'Referred Visits',
      color: '#a78bfa',
      span: 'full',
    });
  }

  if (loading && !data) {
    return (
      <div className="glass-panel" style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
        Analyzing patient transactions, test elasticity, physician referrals &amp; A/B performance…
      </div>
    );
  }
  if (!data) {
    return (
      <div className="glass-panel" style={{ padding: 30, textAlign: 'center', color: 'var(--danger)' }}>
        Unable to load financial recommendations.
      </div>
    );
  }

  const { summary, global_ab_insight, discount_candidates, bundle_campaigns, physician_opportunities, ab_tests } = data;

  return (
    <div>
      {/* ==================== EXECUTIVE IMPACT KPI STRIP ==================== */}
      <div className="fin-kpi-grid" style={{ marginBottom: 18 }}>
        <div
          className="fin-kpi-card clickable-card"
          title="Click to inspect sales uplift breakdown & jump to related tabs"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #10b981, #2dd4bf)' }}
          onClick={() =>
            setDetail({
              title: 'Estimated Monthly Sales Uplift',
              subtitle: `Timeframe: ${range.toUpperCase()} • Real Patient Data Model`,
              badge: { label: `+${formatMoney(summary.estimated_monthly_revenue_uplift)} EGP/mo`, tone: 'ok' },
              description:
                'Projected additional monthly revenue if you activate the top recommended test discounts, co-occurrence bundles, and physician outreach campaigns.',
              fields: [
                {
                  label: 'Top 5 Discount Targets Uplift',
                  value: `+${formatMoney(discount_candidates.slice(0, 5).reduce((s, c) => s + c.projected_monthly_uplift_egp, 0))} EGP/mo`,
                },
                {
                  label: 'Top 3 Promo Bundles Uplift',
                  value: `+${formatMoney(bundle_campaigns.slice(0, 3).reduce((s, b) => s + b.projected_monthly_uplift_egp, 0))} EGP/mo`,
                },
                {
                  label: 'Top 3 Physician Campaigns Uplift',
                  value: `+${formatMoney(physician_opportunities.slice(0, 3).reduce((s, p) => s + p.projected_monthly_uplift_egp, 0))} EGP/mo`,
                },
                {
                  label: 'Fraction Discounts Given (Period)',
                  value: `${formatMoney(summary.total_fraction_discounts)} EGP`,
                },
              ],
              actions: [
                ...(onGoToOverviewGraphs
                  ? [{ label: '📊 Open Financial Graphs', primary: true, onClick: () => { setDetail(null); onGoToOverviewGraphs(); } }]
                  : []),
                { label: '🧾 Open Transaction History', onClick: () => { setDetail(null); window.showTab('transaction-history'); } },
                { label: '🧬 Open Test List', onClick: () => { setDetail(null); window.showTab('test-list'); } },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">Est. Monthly Sales Uplift</span>
            <span className="fin-kpi-icon">🚀</span>
          </div>
          <div className="fin-kpi-val" style={{ color: 'var(--ok)' }}>
            +{formatMoney(summary.estimated_monthly_revenue_uplift)}{' '}
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>EGP</span>
          </div>
          <div className="fin-kpi-sub">
            <span>From top discount, bundle &amp; physician campaigns</span>
          </div>
        </div>

        <div
          className="fin-kpi-card clickable-card"
          title="Click to inspect full Control vs Variant A/B patient metrics"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #38bdf8, #818cf8)' }}
          onClick={() =>
            setDetail({
              title: 'Observed Patient A/B Benchmark',
              subtitle: 'Full Price (Control A) vs Discounted Orders (Variant B)',
              badge: {
                label: `${global_ab_insight.aov_lift_pct >= 0 ? '+' : ''}${global_ab_insight.aov_lift_pct}% AOV Lift`,
                tone: global_ab_insight.aov_lift_pct >= 0 ? 'ok' : 'warn',
              },
              description: global_ab_insight.verdict,
              fields: [
                { label: 'Control A (Full Price) Orders', value: `${global_ab_insight.control.orders} orders (${global_ab_insight.control.unique_patients} patients)` },
                { label: 'Variant B (Discounted) Orders', value: `${global_ab_insight.variant.orders} orders (${global_ab_insight.variant.unique_patients} patients)` },
                { label: 'Control A Avg Order Value', value: `${formatMoney(global_ab_insight.control.avg_order_value)} EGP` },
                { label: 'Variant B Avg Order Value', value: `${formatMoney(global_ab_insight.variant.avg_order_value)} EGP` },
                { label: 'Tests / Order (A vs B)', value: `${global_ab_insight.control.avg_tests_per_order} vs ${global_ab_insight.variant.avg_tests_per_order}` },
                { label: 'Repeat Patient Rate (A vs B)', value: `${global_ab_insight.control.repeat_rate_pct}% vs ${global_ab_insight.variant.repeat_rate_pct}%` },
              ],
              actions: [
                { label: '🧪 Open A/B Lab', primary: true, onClick: () => { setDetail(null); setSection('ab'); } },
                { label: '🧾 Open Transaction History', onClick: () => { setDetail(null); window.showTab('transaction-history'); } },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">Observed A/B Basket Lift</span>
            <span className="fin-kpi-icon">🧪</span>
          </div>
          <div className="fin-kpi-val" style={{ color: global_ab_insight.aov_lift_pct >= 0 ? 'var(--teal)' : 'var(--warn)' }}>
            {global_ab_insight.aov_lift_pct >= 0 ? '+' : ''}
            {global_ab_insight.aov_lift_pct}%
          </div>
          <div className="fin-kpi-sub">
            <span>
              Discounted: {formatMoney(global_ab_insight.variant.avg_order_value)} vs Full:{' '}
              {formatMoney(global_ab_insight.control.avg_order_value)} EGP
            </span>
          </div>
        </div>

        <div
          className="fin-kpi-card clickable-card"
          title="Click to inspect top discount test targets & open Test List"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #f59e0b, #fbbf24)' }}
          onClick={() =>
            setDetail({
              title: 'High-Impact Discount Tests',
              subtitle: `${summary.high_impact_discount_count} high-score tests • ${summary.bundle_campaigns_count} bundle promos`,
              badge: { label: `${summary.high_impact_discount_count} Priority Tests`, tone: 'warn' },
              description:
                'Tests scoring 70+ on Opportunity Score based on price, demand gap, and observed discounted basket lift.',
              fields: [
                { label: 'Top Recommended Test', value: discount_candidates[0] ? `${discount_candidates[0].test_name} (${discount_candidates[0].opportunity_score}/100)` : '—' },
                { label: 'Suggested Top Offer', value: discount_candidates[0] ? `${discount_candidates[0].recommended_discount_pct}% or -${formatMoney(discount_candidates[0].recommended_fraction_egp)} EGP` : '—' },
                { label: 'Bundle Campaigns Found', value: String(summary.bundle_campaigns_count) },
                { label: 'Total Fraction Discounts', value: `${formatMoney(summary.total_fraction_discounts)} EGP` },
              ],
              actions: [
                { label: '🎯 View Discount Targets', primary: true, onClick: () => { setDetail(null); setSection('discounts'); } },
                { label: '📊 Plot Tests in Financial Graphs', onClick: () => { setDetail(null); plotTestsGraphInFinancials(); } },
                { label: '🧬 Open Test List', onClick: () => { setDetail(null); window.showTab('test-list'); } },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">High-Impact Discount Tests</span>
            <span className="fin-kpi-icon">🎯</span>
          </div>
          <div className="fin-kpi-val">{summary.high_impact_discount_count}</div>
          <div className="fin-kpi-sub">
            <span>
              {summary.bundle_campaigns_count} bundle promos · {formatMoney(summary.total_fraction_discounts)} EGP fraction discounts
            </span>
          </div>
        </div>

        <div
          className="fin-kpi-card clickable-card"
          title="Click to inspect physician growth opportunities & active A/B tests"
          style={{ ['--kpi-accent' as string]: 'linear-gradient(90deg, #a78bfa, #f472b6)' }}
          onClick={() =>
            setDetail({
              title: 'Physician Outreach & Active A/B Tests',
              subtitle: `${summary.physician_opportunities_count} referring physicians • ${summary.active_ab_tests_count} running A/B tests`,
              badge: { label: `${summary.active_ab_tests_count} Live A/B`, tone: 'info' },
              description:
                'Track referring physicians who drive lab sales (champions, rising stars, and cooling partners needing follow-up) alongside active A/B pricing experiments.',
              fields: [
                { label: 'Top Physician Partner', value: physician_opportunities[0] ? `${physician_opportunities[0].physician} (${formatMoney(physician_opportunities[0].revenue)} EGP)` : '—' },
                { label: 'Cooling / Re-Engage MDs', value: String(physician_opportunities.filter((p) => p.tier.includes('Re-Engage')).length) },
                { label: 'Running A/B Experiments', value: String(summary.active_ab_tests_count) },
                { label: 'Total Saved A/B Experiments', value: String(ab_tests.length) },
              ],
              actions: [
                { label: '🩺 View Physician Campaigns', primary: true, onClick: () => { setDetail(null); setSection('physicians'); } },
                { label: '📊 Plot Physicians in Graphs', onClick: () => { setDetail(null); plotPhysiciansGraphInFinancials(); } },
                { label: '👥 Open Clients Directory', onClick: () => { setDetail(null); window.showTab('clients'); } },
              ],
            })
          }
        >
          <div className="fin-kpi-top">
            <span className="fin-kpi-label">Physician &amp; A/B Campaigns</span>
            <span className="fin-kpi-icon">🩺</span>
          </div>
          <div className="fin-kpi-val">
            {summary.physician_opportunities_count}{' '}
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>MDs</span> · {summary.active_ab_tests_count}{' '}
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>A/B</span>
          </div>
          <div className="fin-kpi-sub">
            <span>Actionable outreach &amp; live tests</span>
          </div>
        </div>
      </div>

      {/* ==================== SECTION FILTER BAR ==================== */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 18 }}>
        <div className="fin-range-bar">
          {[
            { key: 'all', label: '✨ All Insights' },
            { key: 'discounts', label: `🎯 Discount Targets (${discount_candidates.length})` },
            { key: 'ab', label: `🧪 A/B Lab & Simulator (${ab_tests.length})` },
            { key: 'bundles', label: `🎁 Promo Bundles (${bundle_campaigns.length})` },
            { key: 'physicians', label: `🩺 Physicians (${physician_opportunities.length})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`fin-range-btn${section === tab.key ? ' active' : ''}`}
              onClick={() => setSection(tab.key as typeof section)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn"
          style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' }}
          onClick={() => openNewAbModal()}
        >
          + 🧪 New A/B Test
        </button>
      </div>

      {/* ==================== CONNECTED FINANCIAL GRAPHS ROW ==================== */}
      {(section === 'all' || section === 'discounts' || section === 'physicians') && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 18, marginBottom: 20 }}>
          {(section === 'all' || section === 'discounts') && (
            <div className="fin-chart-card">
              <div className="fin-chart-head">
                <div>
                  <h3 className="fin-chart-title">🎯 Test Discount Opportunity &amp; Uplift Forecast</h3>
                  <p className="fin-chart-subtitle">Current revenue vs projected monthly uplift &amp; opportunity score</p>
                </div>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ fontSize: 11, padding: '5px 10px', borderColor: 'var(--teal)', color: 'var(--teal)' }}
                  onClick={plotTestsGraphInFinancials}
                  title="Add this relationship to Financial Overview Graphs (and pin to Main Dashboard)"
                >
                  📊 Plot in Financial Graphs
                </button>
              </div>
              <div style={{ position: 'relative', height: 270 }}>
                <DiscountOpportunityChart items={discount_candidates} tokens={tokens} />
              </div>
            </div>
          )}

          {(section === 'all' || section === 'physicians') && (
            <div className="fin-chart-card">
              <div className="fin-chart-head">
                <div>
                  <h3 className="fin-chart-title">🩺 Physician Referral Sales &amp; Growth Tiers</h3>
                  <p className="fin-chart-subtitle">Teal: Champions · Red: Cooling (Re-Engage) · Gold: High-Value Rising</p>
                </div>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ fontSize: 11, padding: '5px 10px', borderColor: '#a78bfa', color: '#a78bfa' }}
                  onClick={plotPhysiciansGraphInFinancials}
                  title="Add Physician Sales vs Visits to Financial Overview Graphs"
                >
                  📊 Plot in Financial Graphs
                </button>
              </div>
              <div style={{ position: 'relative', height: 270 }}>
                <PhysicianGrowthChart items={physician_opportunities} tokens={tokens} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== 1. TEST DISCOUNT CANDIDATES ==================== */}
      {(section === 'all' || section === 'discounts') && (
        <div className="fin-chart-card" style={{ marginBottom: 20 }}>
          <div className="fin-chart-head">
            <div>
              <h3 className="fin-chart-title">🎯 Recommended Tests for Discounts &amp; Promotions</h3>
              <p className="fin-chart-subtitle">
                Ranked by real patient demand, price elasticity, and discounted-vs-full-price basket lift
              </p>
            </div>
          </div>

          {discount_candidates.length === 0 ? (
            <div style={{ color: 'var(--muted)', padding: 20, textAlign: 'center' }}>
              Add lab tests and record transactions to generate discount recommendations.
            </div>
          ) : (
            <div className="table-container">
              <table style={{ width: '100%', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Test &amp; Strategy</th>
                    <th>Price</th>
                    <th>Orders / Rev</th>
                    <th>Score</th>
                    <th>Suggested Offer</th>
                    <th>Break-Even Lift</th>
                    <th>Est. Uplift / Mo</th>
                    <th style={{ textAlign: 'right' }}>A/B Action</th>
                  </tr>
                </thead>
                <tbody>
                  {discount_candidates.map((c) => {
                    const tagColor =
                      c.category_tag.includes('Elasticity')
                        ? 'var(--ok)'
                        : c.category_tag.includes('Margin')
                          ? 'var(--teal)'
                          : c.category_tag.includes('Dormant')
                            ? 'var(--warn)'
                            : '#38bdf8';
                    return (
                      <tr
                        key={c.test_name}
                        className="clickable-row"
                        title="Click to inspect full elasticity breakdown, simulate, or jump to Test List"
                        onClick={(e) => {
                          if (isInteractiveTarget(e)) return;
                          setDetail({
                            title: c.test_name,
                            subtitle: `Discount Strategy: ${c.category_tag}`,
                            badge: {
                              label: `Score ${c.opportunity_score}/100 · ${c.recommended_discount_pct}% OFF`,
                              tone: c.opportunity_score >= 80 ? 'ok' : 'warn',
                            },
                            description: c.reason,
                            fields: [
                              { label: 'Catalog Price', value: `${formatMoney(c.catalog_price)} EGP` },
                              { label: 'Orders / Unique Patients', value: `${c.orders} orders (${c.unique_patients} patients)` },
                              { label: 'Current Net Revenue', value: `${formatMoney(c.revenue)} EGP` },
                              { label: 'Gross Revenue', value: `${formatMoney(c.gross_revenue)} EGP` },
                              { label: 'Full-Price Avg Basket', value: c.full_price_orders > 0 ? `${formatMoney(c.avg_basket_when_full_price)} EGP (${c.full_price_orders} orders)` : '—' },
                              { label: 'Discounted Avg Basket', value: c.discounted_orders > 0 ? `${formatMoney(c.avg_basket_when_discounted)} EGP (${c.discounted_orders} orders)` : '—' },
                              { label: 'Observed Basket Lift', value: `${c.observed_basket_lift_pct >= 0 ? '+' : ''}${c.observed_basket_lift_pct}%` },
                              { label: 'Recommended Offer', value: `${c.recommended_discount_pct}% OFF or -${formatMoney(c.recommended_fraction_egp)} EGP flat` },
                              { label: 'Break-Even Volume Lift', value: `+${c.break_even_volume_lift_pct}% more orders needed` },
                              { label: 'Est. Monthly Revenue Uplift', value: `+${formatMoney(c.projected_monthly_uplift_egp)} EGP/mo` },
                            ],
                            actions: [
                              {
                                label: '🧪 Launch A/B Test',
                                primary: true,
                                onClick: () => {
                                  setDetail(null);
                                  openNewAbModal({
                                    name: `${c.test_name} — ${c.recommended_discount_pct}% Promo A/B`,
                                    target_type: 'test',
                                    target_name: c.test_name,
                                    variant_discount_pct: c.recommended_discount_pct,
                                    variant_fraction_discount: 0,
                                    notes: c.reason,
                                  });
                                },
                              },
                              {
                                label: '🧮 Load in Simulator',
                                onClick: () => {
                                  setDetail(null);
                                  setSimTestName(c.test_name);
                                  setSimDiscountPct(c.recommended_discount_pct);
                                  setSimFractionEgp(0);
                                  setSection('ab');
                                },
                              },
                              {
                                label: '📊 Plot in Financial Graphs',
                                onClick: () => {
                                  setDetail(null);
                                  plotTestsGraphInFinancials();
                                },
                              },
                              {
                                label: `🏠 Visits (${c.test_name})`,
                                onClick: () => {
                                  setDetail(null);
                                  redirectToVisits({ test: c.test_name });
                                },
                              },
                              {
                                label: `🧾 Transactions (${c.test_name})`,
                                onClick: () => {
                                  setDetail(null);
                                  redirectToTransactions({ test: c.test_name });
                                },
                              },
                              {
                                label: `🧬 Open in Test List`,
                                onClick: () => {
                                  setDetail(null);
                                  redirectToTests({ search: c.test_name });
                                },
                              },
                            ],
                          });
                        }}
                      >
                        <td style={{ maxWidth: 320 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{c.test_name}</strong>
                            <span
                              className="pill"
                              style={{ color: tagColor, border: `1px solid ${tagColor}`, background: 'transparent', fontSize: 10 }}
                            >
                              {c.category_tag}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>{c.reason}</div>
                        </td>
                        <td>{formatMoney(c.catalog_price)} EGP</td>
                        <td>
                          <strong>{c.orders}</strong> orders
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>{formatMoney(c.revenue)} EGP</div>
                        </td>
                        <td>
                          <strong style={{ color: c.opportunity_score >= 80 ? 'var(--ok)' : 'var(--gold)' }}>
                            {c.opportunity_score}/100
                          </strong>
                          <div style={{ width: 64, height: 5, background: 'rgba(255,255,255,0.1)', borderRadius: 3, marginTop: 3 }}>
                            <div
                              style={{
                                width: `${c.opportunity_score}%`,
                                height: '100%',
                                borderRadius: 3,
                                background: c.opportunity_score >= 80 ? 'var(--ok)' : 'var(--gold)',
                              }}
                            />
                          </div>
                        </td>
                        <td>
                          <strong style={{ color: 'var(--teal)' }}>{c.recommended_discount_pct}% OFF</strong>
                          <div style={{ fontSize: 11, color: 'var(--gold)' }}>
                            or -{formatMoney(c.recommended_fraction_egp)} EGP flat
                          </div>
                        </td>
                        <td style={{ color: 'var(--muted)' }}>+{c.break_even_volume_lift_pct}% vol</td>
                        <td style={{ color: 'var(--ok)', fontWeight: 'bold' }}>+{formatMoney(c.projected_monthly_uplift_egp)} EGP</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                            onClick={() =>
                              openNewAbModal({
                                name: `${c.test_name} — ${c.recommended_discount_pct}% Promo A/B`,
                                target_type: 'test',
                                target_name: c.test_name,
                                variant_discount_pct: c.recommended_discount_pct,
                                variant_fraction_discount: 0,
                                notes: c.reason,
                              })
                            }
                          >
                            🧪 A/B Test
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== 2. A/B TESTING LAB & ELASTICITY SIMULATOR ==================== */}
      {(section === 'all' || section === 'ab') && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 18, marginBottom: 20 }}>
          {/* Global A/B Real Historical Comparison */}
          <div className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">⚖️ Live Patient A/B Benchmark (Full Price vs Discounted)</h3>
                <p className="fin-chart-subtitle">{global_ab_insight.verdict}</p>
              </div>
            </div>
            <div style={{ position: 'relative', height: 220, marginBottom: 12 }}>
              <GlobalABComparisonChart insight={global_ab_insight} tokens={tokens} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
              <div
                className="clickable-card"
                title="Click to inspect Control A (Full Price) performance"
                style={{ padding: 10, borderRadius: 8, background: 'rgba(148,163,184,0.1)', border: '1px solid rgba(148,163,184,0.2)', cursor: 'pointer' }}
                onClick={() =>
                  setDetail({
                    title: 'Control Group A — Full Price Orders',
                    subtitle: `Timeframe: ${range.toUpperCase()}`,
                    badge: { label: `${global_ab_insight.control.orders} Orders`, tone: 'info' },
                    description: 'Baseline patient transactions billed at full catalog price (0% discount and 0 EGP fraction discount).',
                    fields: [
                      { label: 'Total Orders', value: String(global_ab_insight.control.orders) },
                      { label: 'Unique Patients', value: String(global_ab_insight.control.unique_patients) },
                      { label: 'Total Revenue', value: `${formatMoney(global_ab_insight.control.total_revenue)} EGP` },
                      { label: 'Avg Order Value (AOV)', value: `${formatMoney(global_ab_insight.control.avg_order_value)} EGP` },
                      { label: 'Avg Tests / Order', value: String(global_ab_insight.control.avg_tests_per_order) },
                      { label: 'Repeat Patient Rate', value: `${global_ab_insight.control.repeat_rate_pct}%` },
                    ],
                    actions: [
                      { label: '🧾 Open Transaction History', primary: true, onClick: () => { setDetail(null); window.showTab('transaction-history'); } },
                      ...(onGoToOverviewGraphs ? [{ label: '📊 Open Financial Graphs', onClick: () => { setDetail(null); onGoToOverviewGraphs(); } }] : []),
                    ],
                  })
                }
              >
                <div style={{ color: 'var(--muted)', fontWeight: 'bold' }}>Control A — Full Price</div>
                <div>{global_ab_insight.control.orders} orders · {global_ab_insight.control.unique_patients} patients</div>
                <div>AOV: <strong>{formatMoney(global_ab_insight.control.avg_order_value)} EGP</strong> · {global_ab_insight.control.avg_tests_per_order} tests/order</div>
              </div>
              <div
                className="clickable-card"
                title="Click to inspect Variant B (Discounted) performance"
                style={{ padding: 10, borderRadius: 8, background: 'rgba(45,212,191,0.1)', border: '1px solid rgba(45,212,191,0.28)', cursor: 'pointer' }}
                onClick={() =>
                  setDetail({
                    title: 'Variant Group B — Discounted Orders',
                    subtitle: `Timeframe: ${range.toUpperCase()}`,
                    badge: { label: `${global_ab_insight.variant.orders} Orders`, tone: 'ok' },
                    description: 'Patient transactions where a % discount or flat fraction discount (EGP) was applied.',
                    fields: [
                      { label: 'Total Orders', value: String(global_ab_insight.variant.orders) },
                      { label: 'Unique Patients', value: String(global_ab_insight.variant.unique_patients) },
                      { label: 'Total Revenue', value: `${formatMoney(global_ab_insight.variant.total_revenue)} EGP` },
                      { label: 'Avg Order Value (AOV)', value: `${formatMoney(global_ab_insight.variant.avg_order_value)} EGP` },
                      { label: 'Avg Tests / Order', value: String(global_ab_insight.variant.avg_tests_per_order) },
                      { label: 'Repeat Patient Rate', value: `${global_ab_insight.variant.repeat_rate_pct}%` },
                      { label: 'AOV Lift vs Control A', value: `${global_ab_insight.aov_lift_pct >= 0 ? '+' : ''}${global_ab_insight.aov_lift_pct}%` },
                      { label: 'Total Fraction Discounts', value: `${formatMoney(summary.total_fraction_discounts)} EGP` },
                    ],
                    actions: [
                      { label: '🧾 Open Transaction History', primary: true, onClick: () => { setDetail(null); window.showTab('transaction-history'); } },
                      { label: '🧪 Launch New A/B Test', onClick: () => { setDetail(null); openNewAbModal(); } },
                    ],
                  })
                }
              >
                <div style={{ color: 'var(--teal)', fontWeight: 'bold' }}>Variant B — Discounted (% / Fraction)</div>
                <div>{global_ab_insight.variant.orders} orders · {global_ab_insight.variant.unique_patients} patients</div>
                <div>AOV: <strong>{formatMoney(global_ab_insight.variant.avg_order_value)} EGP</strong> · {global_ab_insight.variant.avg_tests_per_order} tests/order</div>
              </div>
            </div>
          </div>

          {/* Interactive Discount & Fraction Discount Simulator */}
          <div className="fin-chart-card">
            <div className="fin-chart-head">
              <div>
                <h3 className="fin-chart-title">🧮 What-If A/B Discount &amp; Fraction Simulator</h3>
                <p className="fin-chart-subtitle">Simulate % discount + flat fraction discount before launching a campaign</p>
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Select Test to Simulate</label>
              <select
                style={{ width: '100%', marginTop: 4 }}
                value={simTestName}
                onChange={(e) => setSimTestName(e.target.value)}
              >
                {data.catalog_tests.map((ct) => (
                  <option key={ct.name} value={ct.name}>
                    {ct.name} ({formatMoney(ct.price)} EGP)
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 14 }}>
              <div>
                <label style={{ fontSize: 11, color: 'var(--muted)' }}>Discount %: <strong style={{ color: 'var(--teal)' }}>{simDiscountPct}%</strong></label>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={5}
                  style={{ width: '100%', marginTop: 6 }}
                  value={simDiscountPct}
                  onChange={(e) => setSimDiscountPct(Number(e.target.value))}
                />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--muted)' }}>Fraction EGP: <strong style={{ color: 'var(--gold)' }}>{simFractionEgp}</strong></label>
                <input
                  type="number"
                  min={0}
                  max={simCalc.price}
                  step={5}
                  style={{ width: '100%', marginTop: 4 }}
                  value={simFractionEgp}
                  onChange={(e) => setSimFractionEgp(Math.max(0, Number(e.target.value) || 0))}
                />
              </div>
              <div>
                <label style={{ fontSize: 11, color: 'var(--muted)' }}>Expected Vol Lift: <strong style={{ color: 'var(--ok)' }}>+{simExpectedLiftPct}%</strong></label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  style={{ width: '100%', marginTop: 6 }}
                  value={simExpectedLiftPct}
                  onChange={(e) => setSimExpectedLiftPct(Number(e.target.value))}
                />
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 10,
                padding: 12,
                borderRadius: 8,
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.1)',
                fontSize: 12,
                marginBottom: 12,
              }}
            >
              <div>
                <div style={{ color: 'var(--muted)' }}>Promo Net Price</div>
                <strong style={{ fontSize: 16, color: 'var(--teal)' }}>{formatMoney(simCalc.netPrice)} EGP</strong>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>Effective discount: {simCalc.effDiscountPct.toFixed(1)}%</div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)' }}>Break-Even Volume Needed</div>
                <strong style={{ fontSize: 16, color: 'var(--warn)' }}>+{simCalc.breakEvenLiftPct.toFixed(1)}%</strong>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {simExpectedLiftPct >= simCalc.breakEvenLiftPct ? '✅ Profitable lift target' : '⚠️ Below break-even lift'}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)' }}>Projected Monthly Rev</div>
                <strong>{formatMoney(simCalc.projMonthlyRev)} EGP</strong>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>vs {formatMoney(simCalc.baseMonthlyRev)} EGP baseline</div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)' }}>Net Monthly Impact</div>
                <strong style={{ fontSize: 16, color: simCalc.netDiff >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {simCalc.netDiff >= 0 ? '+' : ''}
                  {formatMoney(simCalc.netDiff)} EGP
                </strong>
              </div>
            </div>

            <button
              type="button"
              className="btn"
              style={{ width: '100%', background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' }}
              onClick={() =>
                openNewAbModal({
                  name: `${simBaseTest?.name || 'Test'} — ${simDiscountPct}%${simFractionEgp > 0 ? ` + ${simFractionEgp} EGP` : ''} A/B`,
                  target_type: 'test',
                  target_name: simBaseTest?.name || '',
                  variant_discount_pct: simDiscountPct,
                  variant_fraction_discount: simFractionEgp,
                  notes: `Simulated ${simDiscountPct}% + ${simFractionEgp} EGP fraction discount (break-even +${simCalc.breakEvenLiftPct.toFixed(1)}% volume).`,
                })
              }
            >
              🚀 Launch This Simulated A/B Experiment
            </button>
          </div>
        </div>
      )}

      {/* Saved / Running A/B Experiments Table */}
      {(section === 'all' || section === 'ab') && (
        <div className="fin-chart-card" style={{ marginBottom: 20 }}>
          <div className="fin-chart-head">
            <div>
              <h3 className="fin-chart-title">🧪 Active &amp; Historical A/B Experiments (Live Transaction Tracking)</h3>
              <p className="fin-chart-subtitle">
                Automatically compares Control (full-price) vs Variant (discounted) orders recorded since the start date
              </p>
            </div>
            <button type="button" className="btn ghost" style={{ fontSize: 12 }} onClick={() => openNewAbModal()}>
              + New Experiment
            </button>
          </div>

          {ab_tests.length === 0 ? (
            <div style={{ color: 'var(--muted)', padding: 24, textAlign: 'center' }}>
              No A/B experiments yet — click <strong>🧪 A/B Test</strong> on any recommended test, bundle, or physician below to start measuring real lift!
            </div>
          ) : (
            <div className="table-container">
              <table style={{ width: '100%', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Experiment &amp; Target</th>
                    <th>Variant Offer</th>
                    <th>Control A (Full Price)</th>
                    <th>Variant B (Promo)</th>
                    <th>Lift &amp; Confidence</th>
                    <th>Verdict</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {ab_tests.map((ab) => {
                    const verdictColor =
                      ab.verdict.includes('Variant B')
                        ? 'var(--ok)'
                        : ab.verdict.includes('Control A')
                          ? 'var(--danger)'
                          : 'var(--warn)';
                    return (
                      <tr
                        key={ab.id}
                        className="clickable-row"
                        title="Click to inspect full A/B experiment analytics & related tabs"
                        onClick={(e) => {
                          if (isInteractiveTarget(e)) return;
                          const variantOfferStr =
                            [
                              ab.variant_discount_pct > 0 ? `${ab.variant_discount_pct}%` : '',
                              ab.variant_fraction_discount > 0 ? `${formatMoney(ab.variant_fraction_discount)} EGP flat` : '',
                            ]
                              .filter(Boolean)
                              .join(' + ') || 'Promo';
                          setDetail({
                            title: ab.name,
                            subtitle: `${ab.target_type.toUpperCase()}: ${ab.target_name} • Since ${ab.start_date}${ab.end_date ? ` to ${ab.end_date}` : ''}`,
                            badge: {
                              label: `${ab.verdict} (${ab.confidence_pct}% conf.)`,
                              tone: ab.verdict.includes('Variant B') ? 'ok' : ab.verdict.includes('Control A') ? 'danger' : 'warn',
                            },
                            description: ab.notes || 'Live A/B experiment automatically comparing full-price Control A orders against promotional Variant B orders.',
                            fields: [
                              { label: 'Status', value: ab.status.toUpperCase() },
                              { label: 'Variant B Offer', value: variantOfferStr },
                              { label: 'Control A (Orders / Patients)', value: `${ab.control.orders} orders · ${ab.control.unique_patients} patients` },
                              { label: 'Variant B (Orders / Patients)', value: `${ab.variant.orders} orders · ${ab.variant.unique_patients} patients` },
                              { label: 'Control A Revenue & AOV', value: `${formatMoney(ab.control.revenue)} EGP (AOV: ${formatMoney(ab.control.avg_order_value)} EGP)` },
                              { label: 'Variant B Revenue & AOV', value: `${formatMoney(ab.variant.revenue)} EGP (AOV: ${formatMoney(ab.variant.avg_order_value)} EGP)` },
                              { label: 'AOV Lift', value: `${ab.aov_lift_pct >= 0 ? '+' : ''}${ab.aov_lift_pct}%` },
                              { label: 'Revenue Lift', value: `${ab.revenue_lift_pct >= 0 ? '+' : ''}${ab.revenue_lift_pct}%` },
                              { label: 'Statistical Confidence', value: `${ab.confidence_pct}%` },
                              { label: 'Created By', value: `${ab.created_by || 'admin'} (${ab.created_at || ab.start_date})` },
                            ],
                            actions: [
                              {
                                label: ab.status === 'running' ? '✅ Mark Completed' : '▶ Resume Experiment',
                                primary: true,
                                onClick: () => {
                                  setDetail(null);
                                  handleUpdateAbStatus(ab.id, ab.status === 'running' ? 'completed' : 'running');
                                },
                              },
                              {
                                label: '🏠 View Related Visits',
                                onClick: () => {
                                  setDetail(null);
                                  redirectToVisits(
                                    ab.target_type === 'physician'
                                      ? { physician: ab.target_name }
                                      : { test: ab.target_name }
                                  );
                                },
                              },
                              {
                                label: '🧾 View Related Transactions',
                                onClick: () => {
                                  setDetail(null);
                                  redirectToTransactions(
                                    ab.target_type === 'physician'
                                      ? { physician: ab.target_name }
                                      : { test: ab.target_name }
                                  );
                                },
                              },
                              ...(ab.target_type === 'physician'
                                ? [
                                    {
                                      label: '📊 Plot Physicians in Graphs',
                                      onClick: () => {
                                        setDetail(null);
                                        plotPhysiciansGraphInFinancials();
                                      },
                                    },
                                  ]
                                : [
                                    {
                                      label: '🧬 View in Test List',
                                      onClick: () => {
                                        setDetail(null);
                                        if (ab.target_type === 'bundle') {
                                          const parts = ab.target_name.split('+').map((s) => s.trim()).filter(Boolean);
                                          redirectToTests({ testNames: parts, label: `Bundle: ${ab.target_name}` });
                                        } else {
                                          redirectToTests({ search: ab.target_name });
                                        }
                                      },
                                    },
                                  ]),
                            ],
                          });
                        }}
                      >
                        <td>
                          <strong>{ab.name}</strong>
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {ab.target_type.toUpperCase()}: {ab.target_name} · Since {ab.start_date}
                          </div>
                        </td>
                        <td>
                          <span style={{ color: 'var(--teal)', fontWeight: 'bold' }}>
                            {ab.variant_discount_pct > 0 ? `${ab.variant_discount_pct}%` : ''}
                            {ab.variant_discount_pct > 0 && ab.variant_fraction_discount > 0 ? ' + ' : ''}
                            {ab.variant_fraction_discount > 0 ? `${formatMoney(ab.variant_fraction_discount)} EGP` : ''}
                            {ab.variant_discount_pct <= 0 && ab.variant_fraction_discount <= 0 ? 'Promo' : ''}
                          </span>
                        </td>
                        <td>
                          <strong>{ab.control.orders}</strong> orders · {formatMoney(ab.control.revenue)} EGP
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>AOV: {formatMoney(ab.control.avg_order_value)} EGP</div>
                        </td>
                        <td>
                          <strong>{ab.variant.orders}</strong> orders · {formatMoney(ab.variant.revenue)} EGP
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>AOV: {formatMoney(ab.variant.avg_order_value)} EGP</div>
                        </td>
                        <td>
                          <div style={{ color: ab.aov_lift_pct >= 0 ? 'var(--ok)' : 'var(--danger)', fontWeight: 'bold' }}>
                            AOV: {ab.aov_lift_pct >= 0 ? '+' : ''}{ab.aov_lift_pct}%
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Confidence: {ab.confidence_pct}%</div>
                        </td>
                        <td>
                          <span className="pill" style={{ color: verdictColor, border: `1px solid ${verdictColor}`, background: 'transparent' }}>
                            {ab.verdict}
                          </span>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 3 }}>Status: {ab.status}</div>
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {ab.status === 'running' ? (
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ padding: '3px 8px', fontSize: 11, marginRight: 5 }}
                              onClick={() => handleUpdateAbStatus(ab.id, 'completed')}
                            >
                              ✅ Complete
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ padding: '3px 8px', fontSize: 11, marginRight: 5 }}
                              onClick={() => handleUpdateAbStatus(ab.id, 'running')}
                            >
                              ▶ Resume
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: '3px 8px', fontSize: 11, borderColor: 'var(--danger)', color: 'var(--danger)' }}
                            onClick={() => handleDeleteAbTest(ab.id)}
                          >
                            🗑️
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== 3. SMART PROMOTION & BUNDLE CAMPAIGNS ==================== */}
      {(section === 'all' || section === 'bundles') && (
        <div className="fin-chart-card" style={{ marginBottom: 20 }}>
          <div className="fin-chart-head">
            <div>
              <h3 className="fin-chart-title">🎁 Recommended Promotion &amp; Bundle Campaigns</h3>
              <p className="fin-chart-subtitle">Frequently co-ordered test pairs that can be promoted together to boost basket size</p>
            </div>
          </div>

          {bundle_campaigns.length === 0 ? (
            <div style={{ color: 'var(--muted)', padding: 20, textAlign: 'center' }}>
              Record multi-test transactions to discover patient test bundles automatically.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 14 }}>
              {bundle_campaigns.map((b) => (
                <div
                  key={b.bundle_name}
                  className="clickable-card"
                  title="Click to inspect bundle pricing & launch or navigate to Test List"
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 10,
                    cursor: 'pointer',
                  }}
                  onClick={(e) => {
                    if (isInteractiveTarget(e)) return;
                    setDetail({
                      title: `Promo Bundle: ${b.bundle_name}`,
                      subtitle: `Co-ordered ${b.co_occurrences} time(s) • Suggested ${b.suggested_discount_pct}% Off`,
                      badge: { label: `+${formatMoney(b.projected_monthly_uplift_egp)} EGP/mo`, tone: 'ok' },
                      description: b.reason,
                      fields: [
                        { label: 'Included Tests', value: b.tests.join(' + '), fullWidth: true },
                        { label: 'Regular Combined Price', value: `${formatMoney(b.combined_price)} EGP` },
                        { label: 'Suggested Bundle Price', value: `${formatMoney(b.bundle_price)} EGP` },
                        { label: 'Suggested Discount', value: `${b.suggested_discount_pct}% (or -${formatMoney(b.suggested_fraction_egp)} EGP fraction)` },
                        { label: 'Est. Additional Bundles / Mo', value: `${b.est_additional_orders_monthly} bundles` },
                        { label: 'Historical Co-Occurrences', value: `${b.co_occurrences} visits` },
                        { label: 'Projected Monthly Uplift', value: `+${formatMoney(b.projected_monthly_uplift_egp)} EGP` },
                      ],
                      actions: [
                        {
                          label: '🧪 Launch Bundle A/B Test',
                          primary: true,
                          onClick: () => {
                            setDetail(null);
                            openNewAbModal({
                              name: `Bundle Promo: ${b.bundle_name}`,
                              target_type: 'bundle',
                              target_name: b.bundle_name,
                              variant_discount_pct: b.suggested_discount_pct,
                              variant_fraction_discount: 0,
                              notes: b.reason,
                            });
                          },
                        },
                        {
                          label: '🏠 Visits with Bundle',
                          onClick: () => {
                            setDetail(null);
                            redirectToVisits({ test: b.bundle_name });
                          },
                        },
                        {
                          label: '🧾 Transactions with Bundle',
                          onClick: () => {
                            setDetail(null);
                            redirectToTransactions({ test: b.bundle_name });
                          },
                        },
                        {
                          label: '🧬 View Bundle Tests',
                          onClick: () => {
                            setDetail(null);
                            redirectToTests({ testNames: b.tests, label: `Bundle: ${b.bundle_name}` });
                          },
                        },
                      ],
                    });
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                      <strong style={{ color: 'var(--text)', fontSize: 14 }}>🎁 {b.bundle_name}</strong>
                      <span className="pill ok">{b.suggested_discount_pct}% OFF</span>
                    </div>
                    <p style={{ fontSize: 12, color: 'var(--muted)', margin: '4px 0 10px' }}>{b.reason}</p>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <span>
                        Regular: <s style={{ color: 'var(--muted)' }}>{formatMoney(b.combined_price)} EGP</s> →{' '}
                        <strong style={{ color: 'var(--teal)' }}>{formatMoney(b.bundle_price)} EGP</strong>
                      </span>
                      <span style={{ color: 'var(--ok)', fontWeight: 'bold' }}>+{formatMoney(b.projected_monthly_uplift_egp)}/mo</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ width: '100%', fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)' }}
                    onClick={() =>
                      openNewAbModal({
                        name: `Bundle Promo: ${b.bundle_name}`,
                        target_type: 'bundle',
                        target_name: b.bundle_name,
                        variant_discount_pct: b.suggested_discount_pct,
                        variant_fraction_discount: 0,
                        notes: b.reason,
                      })
                    }
                  >
                    🧪 Launch Bundle A/B Test
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== 4. PHYSICIAN REFERRAL GROWTH & OUTREACH ==================== */}
      {(section === 'all' || section === 'physicians') && (
        <div className="fin-chart-card">
          <div className="fin-chart-head">
            <div>
              <h3 className="fin-chart-title">🩺 Physician Partnership &amp; Sales Growth Recommendations</h3>
              <p className="fin-chart-subtitle">
                Identify top growth champions, high-value rising doctors, and cooling referral partners to re-engage
              </p>
            </div>
          </div>

          {physician_opportunities.length === 0 ? (
            <div style={{ color: 'var(--muted)', padding: 20, textAlign: 'center' }}>
              No referred physician records found in this timeframe.
            </div>
          ) : (
            <div className="table-container">
              <table style={{ width: '100%', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Physician &amp; Tier</th>
                    <th>Referrals / Rev</th>
                    <th>Avg Ticket</th>
                    <th>Trend</th>
                    <th>Recommended Sales Campaign</th>
                    <th style={{ textAlign: 'right' }}>Track</th>
                  </tr>
                </thead>
                <tbody>
                  {physician_opportunities.map((p) => {
                    const tierColor =
                      p.tier.includes('Re-Engage')
                        ? 'var(--danger)'
                        : p.tier.includes('Champion')
                          ? 'var(--teal)'
                          : p.tier.includes('Rising')
                            ? 'var(--gold)'
                            : '#38bdf8';
                    return (
                      <tr
                        key={p.physician}
                        className="clickable-row"
                        title="Click to inspect physician referral analytics & campaign actions"
                        onClick={(e) => {
                          if (isInteractiveTarget(e)) return;
                          setDetail({
                            title: p.physician,
                            subtitle: `Physician Referral Tier: ${p.tier}`,
                            badge: {
                              label: `${p.trend_pct >= 0 ? '▲' : '▼'} ${Math.abs(p.trend_pct)}% Trend`,
                              tone: p.tier.includes('Re-Engage') ? 'danger' : p.tier.includes('Champion') ? 'ok' : 'warn',
                            },
                            description: p.recommended_campaign,
                            fields: [
                              { label: 'Total Referred Visits', value: String(p.visits) },
                              { label: 'Unique Patients Referred', value: String(p.unique_patients) },
                              { label: 'Total Referral Revenue', value: `${formatMoney(p.revenue)} EGP` },
                              { label: 'Average Ticket (AOV)', value: `${formatMoney(p.avg_order_value)} EGP` },
                              { label: 'Prior vs Recent Visits', value: `${p.prior_visits} → ${p.recent_visits} (${p.trend_pct >= 0 ? '+' : ''}${p.trend_pct}%)` },
                              { label: 'Est. Monthly Uplift', value: `+${formatMoney(p.projected_monthly_uplift_egp)} EGP/mo` },
                              { label: 'Top Referred Tests', value: p.top_tests.join(', ') || '—', fullWidth: true },
                            ],
                            actions: [
                              {
                                label: '🧪 Track Physician A/B Campaign',
                                primary: true,
                                onClick: () => {
                                  setDetail(null);
                                  openNewAbModal({
                                    name: `MD Campaign: ${p.physician}`,
                                    target_type: 'physician',
                                    target_name: p.physician,
                                    variant_discount_pct: p.tier.includes('Re-Engage') ? 15 : 10,
                                    variant_fraction_discount: 0,
                                    notes: p.recommended_campaign,
                                  });
                                },
                              },
                              {
                                label: `🏠 Visits by ${p.physician}`,
                                onClick: () => {
                                  setDetail(null);
                                  redirectToVisits({ physician: p.physician });
                                },
                              },
                              {
                                label: `🧾 Transactions by ${p.physician}`,
                                onClick: () => {
                                  setDetail(null);
                                  redirectToTransactions({ physician: p.physician });
                                },
                              },
                              ...(p.top_tests.length > 0
                                ? [
                                    {
                                      label: `🧬 Tests Referred by ${p.physician}`,
                                      onClick: () => {
                                        setDetail(null);
                                        redirectToTests({
                                          testNames: p.top_tests,
                                          label: `Tests referred by ${p.physician}`,
                                        });
                                      },
                                    },
                                  ]
                                : []),
                              {
                                label: '📊 Plot Physicians in Graphs',
                                onClick: () => {
                                  setDetail(null);
                                  plotPhysiciansGraphInFinancials();
                                },
                              },
                            ],
                          });
                        }}
                      >
                        <td>
                          <strong>{p.physician}</strong>
                          <div style={{ marginTop: 3 }}>
                            <span className="pill" style={{ color: tierColor, border: `1px solid ${tierColor}`, background: 'transparent', fontSize: 10 }}>
                              {p.tier}
                            </span>
                          </div>
                          {p.top_tests.length > 0 && (
                            <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 3 }}>
                              Top: {p.top_tests.join(', ')}
                            </div>
                          )}
                        </td>
                        <td>
                          <strong>{p.visits}</strong> visits
                          <div style={{ fontSize: 11, color: 'var(--ok)' }}>{formatMoney(p.revenue)} EGP</div>
                        </td>
                        <td>{formatMoney(p.avg_order_value)} EGP</td>
                        <td style={{ color: p.trend_pct < 0 ? 'var(--danger)' : 'var(--ok)', fontWeight: 'bold' }}>
                          {p.trend_pct >= 0 ? '▲' : '▼'} {Math.abs(p.trend_pct)}%
                          <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 'normal' }}>
                            {p.prior_visits} → {p.recent_visits}
                          </div>
                        </td>
                        <td style={{ maxWidth: 320 }}>
                          <div>{p.recommended_campaign}</div>
                          <div style={{ fontSize: 11, color: 'var(--ok)', marginTop: 2 }}>
                            Est. Uplift: +{formatMoney(p.projected_monthly_uplift_egp)} EGP/mo
                          </div>
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: '4px 9px', fontSize: 11, borderColor: tierColor, color: tierColor }}
                            onClick={() =>
                              openNewAbModal({
                                name: `MD Campaign: ${p.physician}`,
                                target_type: 'physician',
                                target_name: p.physician,
                                variant_discount_pct: p.tier.includes('Re-Engage') ? 15 : 10,
                                variant_fraction_discount: 0,
                                notes: p.recommended_campaign,
                              })
                            }
                          >
                            🧪 Track A/B
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== NEW A/B TEST MODAL ==================== */}
      {abModalOpen && (
        <div className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
            <span className="close" onClick={() => setAbModalOpen(false)}>
              &times;
            </span>
            <h2 style={{ marginBottom: 14, color: 'var(--text)' }}>🧪 Launch A/B Pricing / Promo Test</h2>

            <form onSubmit={handleCreateAbTest}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>Experiment Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Vitamin D 15% Off A/B Test"
                  style={{ width: '100%', marginTop: 4 }}
                  value={abForm.name}
                  onChange={(e) => setAbForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>Target Type</label>
                  <select
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.target_type}
                    onChange={(e) => setAbForm((f) => ({ ...f, target_type: e.target.value as 'test' | 'bundle' | 'physician' }))}
                  >
                    <option value="test">Lab Test</option>
                    <option value="bundle">Test Bundle (A + B)</option>
                    <option value="physician">Referring Physician</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>Target Name</label>
                  <input
                    type="text"
                    required
                    list="ab-target-suggestions"
                    placeholder="Test, Bundle (A + B), or Physician"
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.target_name}
                    onChange={(e) => setAbForm((f) => ({ ...f, target_name: e.target.value }))}
                  />
                  <datalist id="ab-target-suggestions">
                    {abForm.target_type === 'physician'
                      ? physician_opportunities.map((p) => <option key={p.physician} value={p.physician} />)
                      : abForm.target_type === 'bundle'
                        ? bundle_campaigns.map((b) => <option key={b.bundle_name} value={b.bundle_name} />)
                        : data.catalog_tests.map((ct) => <option key={ct.name} value={ct.name} />)}
                  </datalist>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Control A Disc (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.control_discount_pct}
                    onChange={(e) => setAbForm((f) => ({ ...f, control_discount_pct: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--teal)', textTransform: 'uppercase' }}>Variant B Disc (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.variant_discount_pct}
                    onChange={(e) => setAbForm((f) => ({ ...f, variant_discount_pct: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--gold)', textTransform: 'uppercase' }}>Variant Fraction (EGP)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.variant_fraction_discount}
                    onChange={(e) => setAbForm((f) => ({ ...f, variant_fraction_discount: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>Start Date</label>
                  <input
                    type="date"
                    required
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.start_date}
                    onChange={(e) => setAbForm((f) => ({ ...f, start_date: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>End Date (Optional)</label>
                  <input
                    type="date"
                    style={{ width: '100%', marginTop: 4 }}
                    value={abForm.end_date}
                    onChange={(e) => setAbForm((f) => ({ ...f, end_date: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 18 }}>
                <label style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase' }}>Campaign Hypothesis / Notes</label>
                <textarea
                  rows={2}
                  style={{ width: '100%', marginTop: 4 }}
                  value={abForm.notes}
                  onChange={(e) => setAbForm((f) => ({ ...f, notes: e.target.value }))}
                />
              </div>

              <div style={{ textAlign: 'right' }}>
                <button type="button" className="btn ghost" onClick={() => setAbModalOpen(false)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold', marginLeft: 10 }}
                  disabled={savingAb}
                >
                  🚀 Launch A/B Test
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </div>
  );
}
