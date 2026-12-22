import { useEffect, useMemo, useRef, useState } from 'react';
import { PALETTE, formatMoney, type ThemeTokens } from './financialCharts';

export type ChartDimensionKey =
  | 'date'
  | 'month'
  | 'weekday'
  | 'test'
  | 'payment_method'
  | 'expense_category'
  | 'physician'
  | 'gender';

export type CustomChartType =
  | 'bar'
  | 'horizontal_bar'
  | 'line'
  | 'area'
  | 'combo'
  | 'doughnut'
  | 'pie'
  | 'polarArea'
  | 'radar'
  | 'scatter';

export interface CustomChartConfig {
  id: string;
  title: string;
  chartType: CustomChartType;
  dimension: ChartDimensionKey;
  xMetric?: string; // used in scatter mode
  yMetric: string;
  y2Metric: string; // optional secondary series/axis
  swapAxes: boolean;
  xAxisLabel: string;
  yAxisLabel: string;
  y2AxisLabel: string;
  color: string;
  span: 'half' | 'full';
}

export interface AnalyticsDatasetSource {
  timeline: Array<{ label: string; billed: number; collected: number; outstanding: number; expenses: number; profit: number; orders: number }>;
  monthly_12m: Array<{ month: string; billed: number; collected: number; expenses: number; profit: number; margin_pct: number; orders: number }>;
  weekdays: Array<{ day: string; revenue: number; collected: number; orders: number }>;
  top_tests_by_revenue: Array<{ name: string; count: number; revenue: number; gross_revenue: number; avg_price?: number }>;
  payment_methods: Array<{ method: string; amount: number; collected: number; count: number }>;
  expense_categories: Array<{ category: string; amount: number; count: number }>;
  physicians: Array<{ physician: string; visits: number; revenue: number }>;
  gender: {
    male: { count: number; revenue: number; orders: number };
    female: { count: number; revenue: number; orders: number };
    other: { count: number; revenue: number; orders: number };
  };
}

export interface MetricDef {
  key: string;
  label: string;
  unit: string;
}

export interface DimensionDef {
  key: ChartDimensionKey;
  label: string;
  metrics: MetricDef[];
}

export const DIMENSIONS: DimensionDef[] = [
  {
    key: 'date',
    label: 'Date (Active Range)',
    metrics: [
      { key: 'collected', label: 'Cash Collected', unit: 'EGP' },
      { key: 'billed', label: 'Net Billed', unit: 'EGP' },
      { key: 'expenses', label: 'Expenses', unit: 'EGP' },
      { key: 'profit', label: 'Net Profit', unit: 'EGP' },
      { key: 'outstanding', label: 'Outstanding Fees', unit: 'EGP' },
      { key: 'orders', label: 'Order Count', unit: 'orders' },
    ],
  },
  {
    key: 'month',
    label: 'Month (12 Months)',
    metrics: [
      { key: 'collected', label: 'Cash Collected', unit: 'EGP' },
      { key: 'billed', label: 'Net Billed', unit: 'EGP' },
      { key: 'expenses', label: 'Expenses', unit: 'EGP' },
      { key: 'profit', label: 'Net Profit', unit: 'EGP' },
      { key: 'margin_pct', label: 'Profit Margin', unit: '%' },
      { key: 'orders', label: 'Order Count', unit: 'orders' },
    ],
  },
  {
    key: 'weekday',
    label: 'Day of Week',
    metrics: [
      { key: 'revenue', label: 'Revenue', unit: 'EGP' },
      { key: 'collected', label: 'Cash Collected', unit: 'EGP' },
      { key: 'orders', label: 'Order Count', unit: 'orders' },
    ],
  },
  {
    key: 'test',
    label: 'Lab Test',
    metrics: [
      { key: 'revenue', label: 'Net Revenue', unit: 'EGP' },
      { key: 'gross_revenue', label: 'Gross Revenue', unit: 'EGP' },
      { key: 'count', label: 'Times Ordered', unit: 'orders' },
      { key: 'avg_price', label: 'Average Price', unit: 'EGP' },
    ],
  },
  {
    key: 'payment_method',
    label: 'Payment Method',
    metrics: [
      { key: 'collected', label: 'Cash Collected', unit: 'EGP' },
      { key: 'amount', label: 'Total Billed', unit: 'EGP' },
      { key: 'count', label: 'Transactions', unit: 'txns' },
    ],
  },
  {
    key: 'expense_category',
    label: 'Expense Category',
    metrics: [
      { key: 'amount', label: 'Expense Amount', unit: 'EGP' },
      { key: 'count', label: 'Payment Count', unit: 'items' },
    ],
  },
  {
    key: 'physician',
    label: 'Referring Physician',
    metrics: [
      { key: 'revenue', label: 'Revenue', unit: 'EGP' },
      { key: 'visits', label: 'Visits', unit: 'visits' },
    ],
  },
  {
    key: 'gender',
    label: 'Patient Gender',
    metrics: [
      { key: 'revenue', label: 'Revenue', unit: 'EGP' },
      { key: 'orders', label: 'Order Count', unit: 'orders' },
      { key: 'count', label: 'Patient Count', unit: 'patients' },
    ],
  },
];

export const CHART_TYPES: Array<{ key: CustomChartType; label: string; icon: string }> = [
  { key: 'bar', label: 'Vertical Bar', icon: '📊' },
  { key: 'horizontal_bar', label: 'Horizontal Bar', icon: '📶' },
  { key: 'line', label: 'Line Chart', icon: '📈' },
  { key: 'area', label: 'Gradient Area', icon: '🏔️' },
  { key: 'combo', label: 'Combo (Bar + Line)', icon: '🔀' },
  { key: 'doughnut', label: 'Doughnut', icon: '🍩' },
  { key: 'pie', label: 'Pie Chart', icon: '🥧' },
  { key: 'polarArea', label: 'Polar Area', icon: '🧭' },
  { key: 'radar', label: 'Radar Chart', icon: '🕸️' },
  { key: 'scatter', label: 'Scatter (X vs Y)', icon: '✨' },
];

export const SWATCH_COLORS = [
  '#2dd4bf',
  '#38bdf8',
  '#a78bfa',
  '#f59e0b',
  '#34d399',
  '#f472b6',
  '#ef6b6b',
  '#60a5fa',
];

export function getDimensionDef(key: ChartDimensionKey): DimensionDef {
  return DIMENSIONS.find((d) => d.key === key) || DIMENSIONS[0];
}

export function getMetricDef(dimKey: ChartDimensionKey, metricKey: string): MetricDef {
  const dim = getDimensionDef(dimKey);
  return dim.metrics.find((m) => m.key === metricKey) || dim.metrics[0];
}

export function resolveChartTitle(cfg: CustomChartConfig): string {
  if (cfg.title.trim()) return cfg.title.trim();
  const dim = getDimensionDef(cfg.dimension);
  const y1 = getMetricDef(cfg.dimension, cfg.yMetric);
  if (cfg.chartType === 'scatter') {
    const xm = getMetricDef(cfg.dimension, cfg.xMetric || dim.metrics[0].key);
    return `${y1.label} vs. ${xm.label} (${dim.label})`;
  }
  if (cfg.y2Metric) {
    const y2 = getMetricDef(cfg.dimension, cfg.y2Metric);
    return `${y1.label} vs. ${y2.label} by ${dim.label}`;
  }
  return `${y1.label} by ${dim.label}`;
}

export function resolveAxisLabels(cfg: CustomChartConfig) {
  const dim = getDimensionDef(cfg.dimension);
  const y1 = getMetricDef(cfg.dimension, cfg.yMetric);
  const y2 = cfg.y2Metric ? getMetricDef(cfg.dimension, cfg.y2Metric) : null;
  const xScatter = getMetricDef(cfg.dimension, cfg.xMetric || dim.metrics[0].key);

  const defaultX = cfg.chartType === 'scatter' ? `${xScatter.label} (${xScatter.unit})` : dim.label;
  const defaultY = `${y1.label} (${y1.unit})`;
  const defaultY2 = y2 ? `${y2.label} (${y2.unit})` : '';

  const xText = cfg.xAxisLabel.trim() || defaultX;
  const yText = cfg.yAxisLabel.trim() || defaultY;
  const y2Text = cfg.y2AxisLabel.trim() || defaultY2;

  return {
    defaultX,
    defaultY,
    defaultY2,
    xText: cfg.swapAxes ? yText : xText,
    yText: cfg.swapAxes ? xText : yText,
    y2Text,
  };
}

function extractRows(source: AnalyticsDatasetSource, dimension: ChartDimensionKey): Array<{ label: string; values: Record<string, number> }> {
  switch (dimension) {
    case 'date':
      return source.timeline.map((r) => ({
        label: r.label.length === 10 ? r.label.slice(5) : r.label,
        values: {
          billed: r.billed,
          collected: r.collected,
          expenses: r.expenses,
          profit: r.profit,
          outstanding: r.outstanding,
          orders: r.orders,
        },
      }));
    case 'month':
      return source.monthly_12m.map((r) => ({
        label: r.month,
        values: {
          billed: r.billed,
          collected: r.collected,
          expenses: r.expenses,
          profit: r.profit,
          margin_pct: r.margin_pct,
          orders: r.orders,
        },
      }));
    case 'weekday':
      return source.weekdays.map((r) => ({
        label: r.day,
        values: { revenue: r.revenue, collected: r.collected, orders: r.orders },
      }));
    case 'test':
      return source.top_tests_by_revenue.map((r) => ({
        label: r.name.length > 20 ? `${r.name.slice(0, 19)}…` : r.name,
        values: {
          revenue: r.revenue,
          gross_revenue: r.gross_revenue,
          count: r.count,
          avg_price: r.avg_price ?? (r.count ? r.revenue / r.count : 0),
        },
      }));
    case 'payment_method':
      return source.payment_methods.map((r) => ({
        label: r.method,
        values: { collected: r.collected, amount: r.amount, count: r.count },
      }));
    case 'expense_category':
      return source.expense_categories.map((r) => ({
        label: r.category.replace(/_/g, ' '),
        values: { amount: r.amount, count: r.count },
      }));
    case 'physician':
      return source.physicians.map((r) => ({
        label: r.physician,
        values: { revenue: r.revenue, visits: r.visits },
      }));
    case 'gender': {
      const list = [
        { label: 'Male', values: source.gender.male },
        { label: 'Female', values: source.gender.female },
      ];
      if (source.gender.other.count > 0 || source.gender.other.revenue > 0) {
        list.push({ label: 'Other', values: source.gender.other });
      }
      return list;
    }
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(45, 212, 191, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function DynamicCustomChart({
  config,
  source,
  tokens,
}: {
  config: CustomChartConfig;
  source: AnalyticsDatasetSource;
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  const rows = useMemo(() => extractRows(source, config.dimension), [source, config.dimension]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dim = getDimensionDef(config.dimension);
    const y1Def = getMetricDef(config.dimension, config.yMetric);
    const y2Def = config.y2Metric ? getMetricDef(config.dimension, config.y2Metric) : null;
    const xScatterDef = getMetricDef(config.dimension, config.xMetric || dim.metrics[0].key);
    const axisLabels = resolveAxisLabels(config);
    const primaryColor = config.color || '#2dd4bf';
    const secondaryColor = primaryColor === '#f59e0b' ? '#38bdf8' : '#f59e0b';

    const tooltipStyle = {
      backgroundColor: tokens.isLight ? 'rgba(15, 23, 42, 0.94)' : 'rgba(6, 16, 30, 0.95)',
      titleColor: '#f8fafc',
      bodyColor: '#e2e8f0',
      borderColor: primaryColor,
      borderWidth: 1,
      padding: 11,
      cornerRadius: 10,
    };

    const labels = rows.map((r) => r.label);
    const y1Data = rows.map((r) => r.values[y1Def.key] ?? 0);
    const y2Data = y2Def ? rows.map((r) => r.values[y2Def.key] ?? 0) : [];

    const isCircular = config.chartType === 'doughnut' || config.chartType === 'pie' || config.chartType === 'polarArea';
    const isRadar = config.chartType === 'radar';
    const isScatter = config.chartType === 'scatter';

    if (isScatter) {
      const pts = rows.map((r) => {
        const xv = r.values[xScatterDef.key] ?? 0;
        const yv = r.values[y1Def.key] ?? 0;
        return {
          x: config.swapAxes ? yv : xv,
          y: config.swapAxes ? xv : yv,
          _label: r.label,
        };
      });
      chartRef.current = new window.Chart(ctx, {
        type: 'scatter',
        data: {
          datasets: [
            {
              label: `${y1Def.label} vs ${xScatterDef.label}`,
              data: pts,
              backgroundColor: hexToRgba(primaryColor, 0.78),
              borderColor: primaryColor,
              pointRadius: 7,
              pointHoverRadius: 9,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: tokens.muted, usePointStyle: true } },
            tooltip: {
              ...tooltipStyle,
              callbacks: {
                label: (item: { raw: { _label?: string; x: number; y: number } }) =>
                  ` ${item.raw._label || ''}: (${formatMoney(item.raw.x)}, ${formatMoney(item.raw.y)})`,
              },
            },
          },
          scales: {
            x: {
              grid: { color: tokens.border },
              ticks: { color: tokens.muted },
              title: { display: true, text: axisLabels.xText, color: tokens.text, font: { weight: 600, size: 12 } },
            },
            y: {
              grid: { color: tokens.border },
              ticks: { color: tokens.muted },
              title: { display: true, text: axisLabels.yText, color: tokens.text, font: { weight: 600, size: 12 } },
            },
          },
        },
      });
    } else if (isCircular) {
      const total = y1Data.reduce((a, b) => a + b, 0) || 1;
      chartRef.current = new window.Chart(ctx, {
        type: config.chartType,
        data: {
          labels,
          datasets: [
            {
              label: axisLabels.yText,
              data: y1Data,
              backgroundColor: labels.map((_, i) => hexToRgba(PALETTE[i % PALETTE.length], 0.82)),
              borderColor: tokens.isLight ? '#ffffff' : 'rgba(10, 25, 44, 0.85)',
              borderWidth: 2,
              hoverOffset: 8,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: config.chartType === 'doughnut' ? '64%' : undefined,
          plugins: {
            legend: { position: 'bottom', labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8 } },
            tooltip: {
              ...tooltipStyle,
              callbacks: {
                label: (item: { label: string; parsed: number | { r: number } }) => {
                  const val = typeof item.parsed === 'number' ? item.parsed : item.parsed.r;
                  return ` ${item.label}: ${formatMoney(val)} ${y1Def.unit} (${((val / total) * 100).toFixed(1)}%)`;
                },
              },
            },
          },
          scales:
            config.chartType === 'polarArea'
              ? { r: { grid: { color: tokens.border }, ticks: { color: tokens.muted, backdropColor: 'transparent' } } }
              : undefined,
        },
      });
    } else if (isRadar) {
      const datasets: Record<string, unknown>[] = [
        {
          label: config.yAxisLabel.trim() || y1Def.label,
          data: y1Data,
          borderColor: primaryColor,
          backgroundColor: hexToRgba(primaryColor, 0.25),
          borderWidth: 2.5,
          pointBackgroundColor: primaryColor,
        },
      ];
      if (y2Def) {
        datasets.push({
          label: config.y2AxisLabel.trim() || y2Def.label,
          data: y2Data,
          borderColor: secondaryColor,
          backgroundColor: hexToRgba(secondaryColor, 0.2),
          borderWidth: 2.5,
          pointBackgroundColor: secondaryColor,
        });
      }
      chartRef.current = new window.Chart(ctx, {
        type: 'radar',
        data: { labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'top', labels: { color: tokens.muted, usePointStyle: true } },
            tooltip: tooltipStyle,
          },
          scales: {
            r: {
              grid: { color: tokens.border },
              angleLines: { color: tokens.border },
              pointLabels: { color: tokens.text, font: { size: 11.5 } },
              ticks: { color: tokens.muted, backdropColor: 'transparent' },
            },
          },
        },
      });
    } else {
      // Bar, Horizontal Bar, Line, Area, Combo
      const isHorizontal = config.chartType === 'horizontal_bar' || (config.swapAxes && config.chartType !== 'combo');
      const baseType = config.chartType === 'line' || config.chartType === 'area' ? 'line' : 'bar';
      const needsDualAxis = Boolean(y2Def && !isHorizontal && y1Def.unit !== y2Def.unit);

      const grad = ctx.createLinearGradient(0, 0, 0, Math.max(canvas.height, 220));
      grad.addColorStop(0, hexToRgba(primaryColor, baseType === 'line' ? 0.42 : 0.85));
      grad.addColorStop(1, hexToRgba(primaryColor, baseType === 'line' ? 0.02 : 0.32));

      const datasets: Record<string, unknown>[] = [
        {
          type: config.chartType === 'combo' ? 'bar' : baseType,
          label: config.yAxisLabel.trim() || `${y1Def.label} (${y1Def.unit})`,
          data: y1Data,
          backgroundColor: config.chartType === 'area' || baseType === 'bar' ? grad : primaryColor,
          borderColor: primaryColor,
          borderWidth: baseType === 'line' ? 3 : 1,
          borderRadius: baseType === 'bar' ? 7 : 0,
          fill: config.chartType === 'area',
          tension: 0.35,
          pointRadius: baseType === 'line' ? 4 : 0,
          yAxisID: isHorizontal ? undefined : 'y',
          order: 2,
        },
      ];

      if (y2Def) {
        const y2Type = config.chartType === 'combo' || baseType === 'line' ? 'line' : 'bar';
        datasets.push({
          type: y2Type,
          label: config.y2AxisLabel.trim() || `${y2Def.label} (${y2Def.unit})`,
          data: y2Data,
          backgroundColor: y2Type === 'bar' ? hexToRgba(secondaryColor, 0.72) : secondaryColor,
          borderColor: secondaryColor,
          borderWidth: y2Type === 'line' ? 3 : 1,
          borderRadius: y2Type === 'bar' ? 7 : 0,
          tension: 0.35,
          pointRadius: y2Type === 'line' ? 4.5 : 0,
          yAxisID: isHorizontal ? undefined : needsDualAxis ? 'y1' : 'y',
          order: 1,
        });
      }

      const scales: Record<string, unknown> = {
        x: {
          grid: { color: isHorizontal ? tokens.border : 'transparent', display: isHorizontal },
          ticks: { color: tokens.muted, maxTicksLimit: 12 },
          title: {
            display: true,
            text: config.chartType === 'horizontal_bar' ? axisLabels.yText : axisLabels.xText,
            color: tokens.text,
            font: { weight: 600, size: 12 },
          },
        },
        y: {
          beginAtZero: true,
          position: 'left',
          grid: { color: isHorizontal ? 'transparent' : tokens.border, display: !isHorizontal },
          ticks: { color: tokens.muted },
          title: {
            display: true,
            text: config.chartType === 'horizontal_bar' ? axisLabels.xText : axisLabels.yText,
            color: tokens.text,
            font: { weight: 600, size: 12 },
          },
        },
      };

      if (needsDualAxis && y2Def) {
        scales.y1 = {
          beginAtZero: true,
          position: 'right',
          grid: { drawOnChartArea: false },
          ticks: { color: secondaryColor },
          title: {
            display: true,
            text: axisLabels.y2Text,
            color: secondaryColor,
            font: { weight: 600, size: 12 },
          },
        };
      }

      chartRef.current = new window.Chart(ctx, {
        type: baseType,
        data: { labels, datasets },
        options: {
          indexAxis: isHorizontal ? 'y' : 'x',
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              display: datasets.length > 1 || baseType === 'line',
              position: 'top',
              labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 12 },
            },
            tooltip: tooltipStyle,
          },
          scales,
        },
      });
    }

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [config, rows, tokens]);

  return <canvas ref={canvasRef} />;
}

export function CustomGraphModal({
  initial,
  isEditing,
  saveLabel,
  source,
  tokens,
  onSave,
  onDelete,
  onClose,
}: {
  initial: CustomChartConfig;
  isEditing: boolean;
  saveLabel?: string;
  source: AnalyticsDatasetSource;
  tokens: ThemeTokens;
  onSave: (cfg: CustomChartConfig) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<CustomChartConfig>(initial);
  const dim = getDimensionDef(draft.dimension);
  const axisLabels = resolveAxisLabels(draft);

  function handleDimensionChange(newDimKey: ChartDimensionKey) {
    const newDim = getDimensionDef(newDimKey);
    const first = newDim.metrics[0]?.key || '';
    const second = newDim.metrics[1]?.key || '';
    setDraft((prev) => ({
      ...prev,
      dimension: newDimKey,
      yMetric: first,
      xMetric: second || first,
      y2Metric: prev.y2Metric ? (second !== first ? second : '') : '',
    }));
  }

  const inputStyle = {
    width: '100%',
    padding: '9px 11px',
    borderRadius: 8,
    border: '1px solid var(--border-strong)',
    background: 'var(--bg-2)',
    color: 'var(--text)',
    fontSize: 13,
  };

  const labelStyle = {
    display: 'block',
    fontSize: 11.5,
    fontWeight: 600 as const,
    color: 'var(--muted)',
    marginBottom: 5,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.04em',
  };

  const supportsDualY = !['doughnut', 'pie', 'polarArea', 'scatter'].includes(draft.chartType);
  const supportsAxes = !['doughnut', 'pie', 'polarArea', 'radar'].includes(draft.chartType);

  return (
    <div className="modal" style={{ display: 'block', zIndex: 1200 }}>
      <div className="modal-content glass-panel fin-builder-modal-content">
        <span className="close" onClick={onClose}>
          &times;
        </span>
        <h2 style={{ margin: '0 0 4px', color: 'var(--text)' }}>
          {isEditing ? '✏️ Customize Graph' : '✨ Create Custom Financial Graph'}
        </h2>
        <p style={{ margin: '0 0 18px', fontSize: 12.5, color: 'var(--muted)' }}>
          Pick what relation to plot, choose the graph style, assign variables to axes, and optionally rename each axis.
        </p>

        <div className="fin-builder-layout">
          {/* Left: Builder Form */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
            <div>
              <label style={labelStyle}>Graph Type</label>
              <select
                style={inputStyle}
                value={draft.chartType}
                onChange={(e) => setDraft({ ...draft, chartType: e.target.value as CustomChartType })}
              >
                {CHART_TYPES.map((ct) => (
                  <option key={ct.key} value={ct.key}>
                    {ct.icon} {ct.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={labelStyle}>
                {draft.chartType === 'scatter' ? 'Data Grouping (Points Represent)' : 'X-Axis Variable (Group / Compare By)'}
              </label>
              <select
                style={inputStyle}
                value={draft.dimension}
                onChange={(e) => handleDimensionChange(e.target.value as ChartDimensionKey)}
              >
                {DIMENSIONS.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            {draft.chartType === 'scatter' && (
              <div>
                <label style={labelStyle}>X-Axis Numeric Metric</label>
                <select
                  style={inputStyle}
                  value={draft.xMetric || dim.metrics[0]?.key}
                  onChange={(e) => setDraft({ ...draft, xMetric: e.target.value })}
                >
                  {dim.metrics.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label} ({m.unit})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: supportsDualY ? '1fr 1fr' : '1fr', gap: 10 }}>
              <div>
                <label style={labelStyle}>Y-Axis Primary Metric</label>
                <select
                  style={inputStyle}
                  value={draft.yMetric}
                  onChange={(e) => setDraft({ ...draft, yMetric: e.target.value })}
                >
                  {dim.metrics.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label} ({m.unit})
                    </option>
                  ))}
                </select>
              </div>

              {supportsDualY && (
                <div>
                  <label style={labelStyle}>Compare With (Optional Y2)</label>
                  <select
                    style={inputStyle}
                    value={draft.y2Metric}
                    onChange={(e) => setDraft({ ...draft, y2Metric: e.target.value })}
                  >
                    <option value="">None (Single Series)</option>
                    {dim.metrics
                      .filter((m) => m.key !== draft.yMetric)
                      .map((m) => (
                        <option key={m.key} value={m.key}>
                          {m.label} ({m.unit})
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            {supportsAxes && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: 'var(--text)', fontSize: 12.5, margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={draft.swapAxes}
                    onChange={(e) => setDraft({ ...draft, swapAxes: e.target.checked })}
                  />
                  <span>Swap X &amp; Y Axes (flip horizontal / vertical orientation)</span>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={labelStyle}>X-Axis Name (Optional)</label>
                    <input
                      type="text"
                      style={inputStyle}
                      placeholder={`Auto: ${axisLabels.defaultX}`}
                      value={draft.xAxisLabel}
                      onChange={(e) => setDraft({ ...draft, xAxisLabel: e.target.value })}
                    />
                  </div>
                  <div>
                    <label style={labelStyle}>Y-Axis Name (Optional)</label>
                    <input
                      type="text"
                      style={inputStyle}
                      placeholder={`Auto: ${axisLabels.defaultY}`}
                      value={draft.yAxisLabel}
                      onChange={(e) => setDraft({ ...draft, yAxisLabel: e.target.value })}
                    />
                  </div>
                </div>

                {draft.y2Metric && supportsDualY && (
                  <div>
                    <label style={labelStyle}>Secondary Y-Axis Name (Optional)</label>
                    <input
                      type="text"
                      style={inputStyle}
                      placeholder={`Auto: ${axisLabels.defaultY2}`}
                      value={draft.y2AxisLabel}
                      onChange={(e) => setDraft({ ...draft, y2AxisLabel: e.target.value })}
                    />
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 10 }}>
              <div>
                <label style={labelStyle}>Chart Title (Optional)</label>
                <input
                  type="text"
                  style={inputStyle}
                  placeholder={`Auto: ${resolveChartTitle({ ...draft, title: '' })}`}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </div>
              <div>
                <label style={labelStyle}>Card Width</label>
                <select
                  style={inputStyle}
                  value={draft.span}
                  onChange={(e) => setDraft({ ...draft, span: e.target.value as 'half' | 'full' })}
                >
                  <option value="half">Half Width (1/2)</option>
                  <option value="full">Full Width (Wide)</option>
                </select>
              </div>
            </div>

            <div>
              <label style={labelStyle}>Accent Color</label>
              <div className="fin-swatch-row">
                {SWATCH_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`fin-swatch-btn${draft.color === hex ? ' active' : ''}`}
                    style={{ background: hex }}
                    onClick={() => setDraft({ ...draft, color: hex })}
                    title={hex}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Right: Live Preview */}
          <div className="fin-builder-preview">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--teal)', letterSpacing: '0.06em' }}>
                  Live Preview
                </div>
                <h3 style={{ margin: '2px 0 0', fontSize: 15, color: 'var(--text)' }}>{resolveChartTitle(draft)}</h3>
              </div>
              <span className="pill info">
                {CHART_TYPES.find((c) => c.key === draft.chartType)?.icon}{' '}
                {CHART_TYPES.find((c) => c.key === draft.chartType)?.label}
              </span>
            </div>

            <div style={{ position: 'relative', height: 300, width: '100%' }}>
              <DynamicCustomChart config={draft} source={source} tokens={tokens} />
            </div>

            {supportsAxes && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--muted)', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <span><strong>X:</strong> {axisLabels.xText}</span>
                <span>·</span>
                <span><strong>Y:</strong> {axisLabels.yText}</span>
                {draft.y2Metric && supportsDualY && (
                  <>
                    <span>·</span>
                    <span><strong>Y2:</strong> {axisLabels.y2Text}</span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 10 }}>
          <div>
            {isEditing && onDelete && (
              <button type="button" className="btn btn-danger" onClick={onDelete}>
                🗑️ Delete Graph
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn" onClick={() => onSave(draft)}>
              {saveLabel || (isEditing ? '💾 Save Changes' : '✨ Preview in Frame')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
