import {
  CashFlowComboChart,
  FinancialFlowBarChart,
  MonthlyPerformanceComboChart,
  PALETTE,
  SimpleDoughnutChart,
  TestRevenueVsDemandChart,
  WeekdayPerformanceChart,
  formatMoney,
  type MonthlyPoint,
  type TestMetricRow,
  type ThemeTokens,
  type TimelinePoint,
  type WeekdayRow,
} from './financialCharts';
import {
  DynamicCustomChart,
  resolveChartTitle,
  type CustomChartConfig,
} from './CustomGraphBuilder';

export type RangeKey = '7d' | '30d' | '90d' | 'ytd' | 'all';

export interface AnalyticsResponse {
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

export type BuiltInChartId =
  | 'cashflow'
  | 'payment_methods'
  | 'monthly_12m'
  | 'expense_categories'
  | 'test_relation'
  | 'weekday_relation'
  | 'flow'
  | 'insights';

export const BUILTIN_CHART_IDS: BuiltInChartId[] = [
  'cashflow',
  'payment_methods',
  'monthly_12m',
  'expense_categories',
  'test_relation',
  'weekday_relation',
  'flow',
  'insights',
];

export const BUILTIN_CHART_LABELS: Record<
  BuiltInChartId,
  { icon: string; title: string; subtitle: string; defaultSpan: 'half' | 'full' }
> = {
  cashflow: {
    icon: '💹',
    title: 'Cash Flow & Net Profit Timeline',
    subtitle: 'Inflows, expenses & net profitability over time',
    defaultSpan: 'full',
  },
  payment_methods: {
    icon: '💳',
    title: 'Payment Methods Mix',
    subtitle: 'Share of collected cash by payment channel',
    defaultSpan: 'half',
  },
  monthly_12m: {
    icon: '📅',
    title: '12-Month Revenue, Expenses & Profit Margin',
    subtitle: 'Monthly seasonality & margin % across the year',
    defaultSpan: 'full',
  },
  expense_categories: {
    icon: '🧾',
    title: 'Expense Breakdown by Category',
    subtitle: 'Operating costs across categories',
    defaultSpan: 'half',
  },
  test_relation: {
    icon: '🧪',
    title: 'Test Revenue vs. Order Demand',
    subtitle: 'Top lab tests comparing revenue against order volume',
    defaultSpan: 'half',
  },
  weekday_relation: {
    icon: '📆',
    title: 'Weekday Performance Relation',
    subtitle: 'Revenue vs. order volume by day of week',
    defaultSpan: 'half',
  },
  flow: {
    icon: '🔀',
    title: 'Revenue-to-Profit Flow Breakdown',
    subtitle: 'Gross Billed → Discounts → Collections → Net Profit',
    defaultSpan: 'half',
  },
  insights: {
    icon: '👥',
    title: 'Patient Demographics & Revenue',
    subtitle: 'Patient count & revenue contribution by gender',
    defaultSpan: 'half',
  },
};

export interface FinancialChartPrefs {
  customCharts: CustomChartConfig[];
  builtInOverrides: Record<string, CustomChartConfig>;
  hiddenBuiltInIds: string[];
  dashboardPinnedIds: string[];
  dashboardRange: RangeKey;
  hideDefaultDemandChart: boolean;
  pinnedGraphUsers?: Record<string, number[]>;
}

export function resolvePinnedChartMeta(
  chartId: string,
  prefs: FinancialChartPrefs
): { id: string; icon: string; title: string; subtitle: string; span: 'half' | 'full'; isCustom: boolean } | null {
  const custom = prefs.customCharts.find((c) => c.id === chartId);
  if (custom) {
    return {
      id: custom.id,
      icon: '✨',
      title: resolveChartTitle(custom),
      subtitle: 'Custom Financial Graph',
      span: custom.span === 'full' ? 'full' : 'half',
      isCustom: true,
    };
  }
  if ((BUILTIN_CHART_IDS as string[]).includes(chartId)) {
    const bid = chartId as BuiltInChartId;
    const override = prefs.builtInOverrides[bid];
    const meta = BUILTIN_CHART_LABELS[bid];
    if (override) {
      return {
        id: bid,
        icon: '✨',
        title: resolveChartTitle(override),
        subtitle: meta.subtitle,
        span: override.span === 'full' ? 'full' : 'half',
        isCustom: false,
      };
    }
    return {
      id: bid,
      icon: meta.icon,
      title: meta.title,
      subtitle: meta.subtitle,
      span: meta.defaultSpan,
      isCustom: false,
    };
  }
  return null;
}

export function PinnedFinancialChartBody({
  chartId,
  prefs,
  data,
  tokens,
  height = 250,
}: {
  chartId: string;
  prefs: FinancialChartPrefs;
  data: AnalyticsResponse;
  tokens: ThemeTokens;
  height?: number;
}) {
  const custom = prefs.customCharts.find((c) => c.id === chartId);
  if (custom) {
    return (
      <div style={{ position: 'relative', height, width: '100%' }}>
        <DynamicCustomChart config={custom} source={data} tokens={tokens} />
      </div>
    );
  }

  const override = prefs.builtInOverrides[chartId];
  if (override) {
    return (
      <div style={{ position: 'relative', height, width: '100%' }}>
        <DynamicCustomChart config={override} source={data} tokens={tokens} />
      </div>
    );
  }

  switch (chartId as BuiltInChartId) {
    case 'cashflow':
      return (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <CashFlowComboChart data={data.timeline} mode="profit" tokens={tokens} />
        </div>
      );
    case 'payment_methods': {
      if (data.payment_methods.length === 0) {
        return <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 36 }}>No transactions in this range.</p>;
      }
      const pmTotal = data.payment_methods.reduce((s, p) => s + p.collected, 0) || 1;
      return (
        <>
          <div style={{ position: 'relative', height: Math.max(170, height - 65), width: '100%' }}>
            <SimpleDoughnutChart
              labels={data.payment_methods.map((p) => p.method)}
              values={data.payment_methods.map((p) => p.collected)}
              tokens={tokens}
            />
          </div>
          <div className="fin-breakdown-list" style={{ maxHeight: 110 }}>
            {data.payment_methods.slice(0, 4).map((pm, idx) => (
              <div key={pm.method} className="fin-breakdown-row">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                  <span className="fin-dot" style={{ background: PALETTE[idx % PALETTE.length] }} />
                  {pm.method}
                </span>
                <span style={{ fontWeight: 700 }}>
                  {formatMoney(pm.collected)} EGP ({((pm.collected / pmTotal) * 100).toFixed(0)}%)
                </span>
              </div>
            ))}
          </div>
        </>
      );
    }
    case 'monthly_12m':
      return (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <MonthlyPerformanceComboChart data={data.monthly_12m} tokens={tokens} />
        </div>
      );
    case 'expense_categories': {
      if (data.expense_categories.length === 0) {
        return <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 36 }}>No expenses recorded in this period.</p>;
      }
      const expColors = ['#ef6b6b', '#f4b860', '#a78bfa', '#f472b6', '#38bdf8', '#fb923c'];
      const expTotal = data.expense_categories.reduce((s, e) => s + e.amount, 0) || 1;
      return (
        <>
          <div style={{ position: 'relative', height: Math.max(170, height - 65), width: '100%' }}>
            <SimpleDoughnutChart
              labels={data.expense_categories.map((e) => e.category)}
              values={data.expense_categories.map((e) => e.amount)}
              colors={expColors}
              tokens={tokens}
            />
          </div>
          <div className="fin-breakdown-list" style={{ maxHeight: 110 }}>
            {data.expense_categories.slice(0, 4).map((ec, idx) => (
              <div key={ec.category} className="fin-breakdown-row">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, textTransform: 'capitalize', fontWeight: 600 }}>
                  <span className="fin-dot" style={{ background: expColors[idx % expColors.length] }} />
                  {ec.category.replace(/_/g, ' ')}
                </span>
                <span style={{ fontWeight: 700, color: 'var(--danger)' }}>
                  {formatMoney(ec.amount)} EGP ({((ec.amount / expTotal) * 100).toFixed(0)}%)
                </span>
              </div>
            ))}
          </div>
        </>
      );
    }
    case 'test_relation':
      return data.top_tests_by_revenue.length === 0 ? (
        <p style={{ color: 'var(--muted)', textAlign: 'center', padding: 36 }}>No test orders in this period.</p>
      ) : (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <TestRevenueVsDemandChart data={data.top_tests_by_revenue} tokens={tokens} />
        </div>
      );
    case 'weekday_relation':
      return (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <WeekdayPerformanceChart data={data.weekdays} tokens={tokens} />
        </div>
      );
    case 'flow': {
      const k = data.kpis;
      const items = [
        { label: 'Gross Billed', value: k.gross_billed, color: '#38bdf8' },
        { label: 'Discounts', value: k.discounts, color: '#a78bfa' },
        { label: 'Net Billed', value: k.net_billed, color: '#2dd4bf' },
        { label: 'Collected', value: k.collected, color: '#34d399' },
        { label: 'Outstanding', value: k.outstanding, color: '#f4b860' },
        { label: 'Expenses', value: k.expenses, color: '#ef6b6b' },
        { label: 'Net Profit', value: k.net_profit, color: k.net_profit >= 0 ? '#5cd1a3' : '#ef6b6b' },
      ];
      return (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <FinancialFlowBarChart items={items} tokens={tokens} />
        </div>
      );
    }
    case 'insights':
      return (
        <div style={{ position: 'relative', height, width: '100%' }}>
          <SimpleDoughnutChart
            labels={['Male', 'Female']}
            values={[data.gender.male.count, data.gender.female.count]}
            colors={['#38bdf8', '#f472b6']}
            unit="patients"
            tokens={tokens}
          />
        </div>
      );
    default:
      return null;
  }
}
