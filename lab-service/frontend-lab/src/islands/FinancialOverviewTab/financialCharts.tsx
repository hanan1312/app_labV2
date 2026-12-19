import { useEffect, useRef, useState } from 'react';

export interface ThemeTokens {
  text: string;
  muted: string;
  border: string;
  teal: string;
  mint: string;
  ok: string;
  gold: string;
  warn: string;
  danger: string;
  brand: string;
  isLight: boolean;
}

function readThemeTokens(): ThemeTokens {
  const cs = getComputedStyle(document.body);
  const get = (v: string, fb: string) => cs.getPropertyValue(v).trim() || fb;
  const isLight = document.body.classList.contains('light-mode');
  return {
    text: get('--text', isLight ? '#0f172a' : '#e6f1f7'),
    muted: get('--muted', isLight ? '#52657a' : '#8aa6b8'),
    border: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)',
    teal: get('--teal', '#5cbdb9'),
    mint: get('--mint', '#7ce0c2'),
    ok: get('--ok', '#5cd1a3'),
    gold: get('--gold', '#e8c07a'),
    warn: get('--warn', '#f4b860'),
    danger: get('--danger', '#ef6b6b'),
    brand: get('--brand', '#2d8a9e'),
    isLight,
  };
}

export function useThemeTokens(): ThemeTokens {
  const [tokens, setTokens] = useState<ThemeTokens>(() => readThemeTokens());

  useEffect(() => {
    const sync = () => setTokens(readThemeTokens());
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  return tokens;
}

export const PALETTE = [
  '#2dd4bf',
  '#38bdf8',
  '#f59e0b',
  '#a78bfa',
  '#f472b6',
  '#34d399',
  '#fb7185',
  '#60a5fa',
  '#fbbf24',
  '#818cf8',
];

export function formatMoney(val: number): string {
  return Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function makeVerticalGradient(
  ctx: CanvasRenderingContext2D,
  height: number,
  topColor: string,
  bottomColor: string
) {
  const g = ctx.createLinearGradient(0, 0, 0, Math.max(height, 200));
  g.addColorStop(0, topColor);
  g.addColorStop(1, bottomColor);
  return g;
}

function commonTooltip(tokens: ThemeTokens) {
  return {
    backgroundColor: tokens.isLight ? 'rgba(15, 23, 42, 0.94)' : 'rgba(6, 16, 30, 0.95)',
    titleColor: '#f8fafc',
    bodyColor: '#e2e8f0',
    borderColor: tokens.teal,
    borderWidth: 1,
    padding: 11,
    cornerRadius: 10,
    displayColors: true,
  };
}

export interface TimelinePoint {
  label: string;
  billed: number;
  collected: number;
  outstanding: number;
  expenses: number;
  profit: number;
  orders: number;
}

export function CashFlowComboChart({
  data,
  mode,
  tokens,
}: {
  data: TimelinePoint[];
  mode: 'profit' | 'collections';
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const labels = data.map((d) => (d.label.length === 10 ? d.label.slice(5) : d.label));
    const revGrad = makeVerticalGradient(ctx, canvas.height, 'rgba(45, 212, 191, 0.42)', 'rgba(45, 212, 191, 0.02)');
    const expGrad = makeVerticalGradient(ctx, canvas.height, 'rgba(239, 107, 107, 0.72)', 'rgba(239, 107, 107, 0.25)');
    const colGrad = makeVerticalGradient(ctx, canvas.height, 'rgba(92, 209, 163, 0.45)', 'rgba(92, 209, 163, 0.03)');

    const datasets =
      mode === 'profit'
        ? [
            {
              type: 'bar',
              label: 'Cash Collected (EGP)',
              data: data.map((d) => d.collected),
              backgroundColor: 'rgba(45, 212, 191, 0.72)',
              borderColor: tokens.teal,
              borderWidth: 1,
              borderRadius: 6,
              order: 2,
            },
            {
              type: 'bar',
              label: 'Expenses (EGP)',
              data: data.map((d) => d.expenses),
              backgroundColor: expGrad,
              borderColor: tokens.danger,
              borderWidth: 1,
              borderRadius: 6,
              order: 2,
            },
            {
              type: 'line',
              label: 'Net Profit (EGP)',
              data: data.map((d) => d.profit),
              borderColor: tokens.gold,
              backgroundColor: revGrad,
              borderWidth: 3,
              tension: 0.35,
              fill: false,
              pointRadius: data.length > 35 ? 2 : 4,
              pointHoverRadius: 6,
              pointBackgroundColor: tokens.gold,
              order: 1,
            },
          ]
        : [
            {
              type: 'line',
              label: 'Net Billed (EGP)',
              data: data.map((d) => d.billed),
              borderColor: '#38bdf8',
              borderWidth: 2.5,
              borderDash: [5, 4],
              tension: 0.35,
              fill: false,
              pointRadius: data.length > 35 ? 1.5 : 3,
              order: 1,
            },
            {
              type: 'line',
              label: 'Cash Collected (EGP)',
              data: data.map((d) => d.collected),
              borderColor: tokens.ok,
              backgroundColor: colGrad,
              borderWidth: 3,
              tension: 0.35,
              fill: true,
              pointRadius: data.length > 35 ? 1.5 : 3.5,
              order: 2,
            },
            {
              type: 'bar',
              label: 'Outstanding (EGP)',
              data: data.map((d) => d.outstanding),
              backgroundColor: 'rgba(244, 184, 96, 0.75)',
              borderColor: tokens.warn,
              borderWidth: 1,
              borderRadius: 5,
              order: 3,
            },
          ];

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 14 },
          },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              label: (item: { dataset: { label?: string }; parsed: { y: number } }) =>
                ` ${item.dataset.label}: ${formatMoney(item.parsed.y)} EGP`,
            },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: tokens.border },
            ticks: { color: tokens.muted, callback: (v: number | string) => `${formatMoney(Number(v))}` },
          },
          x: {
            grid: { display: false },
            ticks: { color: tokens.muted, maxTicksLimit: 12 },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data, mode, tokens]);

  return <canvas ref={canvasRef} />;
}

export function SimpleDoughnutChart({
  labels,
  values,
  colors,
  unit = 'EGP',
  tokens,
}: {
  labels: string[];
  values: number[];
  colors?: string[];
  unit?: string;
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const total = values.reduce((a, b) => a + b, 0) || 1;

    chartRef.current = new window.Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [
          {
            data: values,
            backgroundColor: colors || labels.map((_, i) => PALETTE[i % PALETTE.length]),
            borderWidth: 2,
            borderColor: tokens.isLight ? '#ffffff' : 'rgba(10, 25, 44, 0.85)',
            hoverOffset: 8,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '66%',
        plugins: {
          legend: {
            position: 'bottom',
            labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 12 },
          },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              label: (item: { label: string; parsed: number }) => {
                const pct = ((item.parsed / total) * 100).toFixed(1);
                return ` ${item.label}: ${formatMoney(item.parsed)} ${unit} (${pct}%)`;
              },
            },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [labels, values, colors, unit, tokens]);

  return <canvas ref={canvasRef} />;
}

export interface MonthlyPoint {
  month: string;
  billed: number;
  collected: number;
  expenses: number;
  profit: number;
  margin_pct: number;
  orders: number;
}

export function MonthlyPerformanceComboChart({
  data,
  tokens,
}: {
  data: MonthlyPoint[];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map((d) => d.month),
        datasets: [
          {
            type: 'bar',
            label: 'Collected Revenue (EGP)',
            data: data.map((d) => d.collected),
            backgroundColor: 'rgba(56, 189, 248, 0.72)',
            borderColor: '#38bdf8',
            borderWidth: 1,
            borderRadius: 6,
            yAxisID: 'y',
            order: 2,
          },
          {
            type: 'bar',
            label: 'Expenses (EGP)',
            data: data.map((d) => d.expenses),
            backgroundColor: 'rgba(239, 107, 107, 0.68)',
            borderColor: tokens.danger,
            borderWidth: 1,
            borderRadius: 6,
            yAxisID: 'y',
            order: 2,
          },
          {
            type: 'line',
            label: 'Profit Margin (%)',
            data: data.map((d) => d.margin_pct),
            borderColor: tokens.ok,
            backgroundColor: tokens.ok,
            borderWidth: 3,
            tension: 0.35,
            pointRadius: 4,
            pointHoverRadius: 6,
            yAxisID: 'y1',
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 14 },
          },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              label: (item: { dataset: { label?: string; yAxisID?: string }; parsed: { y: number } }) =>
                item.dataset.yAxisID === 'y1'
                  ? ` ${item.dataset.label}: ${item.parsed.y.toFixed(1)}%`
                  : ` ${item.dataset.label}: ${formatMoney(item.parsed.y)} EGP`,
            },
          },
        },
        scales: {
          y: {
            position: 'left',
            beginAtZero: true,
            grid: { color: tokens.border },
            ticks: { color: tokens.muted, callback: (v: number | string) => formatMoney(Number(v)) },
          },
          y1: {
            position: 'right',
            grid: { drawOnChartArea: false },
            ticks: { color: tokens.ok, callback: (v: number | string) => `${v}%` },
          },
          x: {
            grid: { display: false },
            ticks: { color: tokens.muted },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data, tokens]);

  return <canvas ref={canvasRef} />;
}

export interface TestMetricRow {
  name: string;
  count: number;
  revenue: number;
  gross_revenue: number;
  avg_price?: number;
}

export function TestRevenueVsDemandChart({
  data,
  tokens,
}: {
  data: TestMetricRow[];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const barGrad = makeVerticalGradient(ctx, canvas.height, 'rgba(45, 212, 191, 0.85)', 'rgba(14, 165, 233, 0.45)');

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map((d) => (d.name.length > 18 ? `${d.name.slice(0, 17)}…` : d.name)),
        datasets: [
          {
            type: 'bar',
            label: 'Revenue (EGP)',
            data: data.map((d) => d.revenue),
            backgroundColor: barGrad,
            borderColor: tokens.teal,
            borderWidth: 1,
            borderRadius: 7,
            yAxisID: 'y',
            order: 2,
          },
          {
            type: 'line',
            label: 'Times Ordered',
            data: data.map((d) => d.count),
            borderColor: tokens.gold,
            backgroundColor: tokens.gold,
            borderWidth: 3,
            tension: 0.3,
            pointRadius: 5,
            pointHoverRadius: 7,
            yAxisID: 'y1',
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 12 },
          },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              title: (items: Array<{ dataIndex: number }>) => data[items[0]?.dataIndex ?? 0]?.name || '',
              label: (item: { dataset: { label?: string; yAxisID?: string }; parsed: { y: number } }) =>
                item.dataset.yAxisID === 'y1'
                  ? ` ${item.dataset.label}: ${item.parsed.y} orders`
                  : ` ${item.dataset.label}: ${formatMoney(item.parsed.y)} EGP`,
            },
          },
        },
        scales: {
          y: {
            position: 'left',
            beginAtZero: true,
            grid: { color: tokens.border },
            ticks: { color: tokens.muted, callback: (v: number | string) => formatMoney(Number(v)) },
          },
          y1: {
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: { color: tokens.gold, precision: 0 },
          },
          x: {
            grid: { display: false },
            ticks: { color: tokens.muted },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data, tokens]);

  return <canvas ref={canvasRef} />;
}

export interface WeekdayRow {
  day: string;
  revenue: number;
  collected: number;
  orders: number;
}

export function WeekdayPerformanceChart({
  data,
  tokens,
}: {
  data: WeekdayRow[];
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const barGrad = makeVerticalGradient(ctx, canvas.height, 'rgba(167, 139, 250, 0.85)', 'rgba(99, 102, 241, 0.35)');

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map((d) => d.day),
        datasets: [
          {
            type: 'bar',
            label: 'Revenue (EGP)',
            data: data.map((d) => d.revenue),
            backgroundColor: barGrad,
            borderColor: '#a78bfa',
            borderWidth: 1,
            borderRadius: 7,
            yAxisID: 'y',
            order: 2,
          },
          {
            type: 'line',
            label: 'Order Count',
            data: data.map((d) => d.orders),
            borderColor: tokens.teal,
            backgroundColor: tokens.teal,
            borderWidth: 3,
            tension: 0.35,
            pointRadius: 4,
            yAxisID: 'y1',
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            labels: { color: tokens.muted, usePointStyle: true, boxWidth: 8, padding: 12 },
          },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              label: (item: { dataset: { label?: string; yAxisID?: string }; parsed: { y: number } }) =>
                item.dataset.yAxisID === 'y1'
                  ? ` ${item.dataset.label}: ${item.parsed.y} orders`
                  : ` ${item.dataset.label}: ${formatMoney(item.parsed.y)} EGP`,
            },
          },
        },
        scales: {
          y: {
            position: 'left',
            beginAtZero: true,
            grid: { color: tokens.border },
            ticks: { color: tokens.muted, callback: (v: number | string) => formatMoney(Number(v)) },
          },
          y1: {
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: { color: tokens.teal, precision: 0 },
          },
          x: {
            grid: { display: false },
            ticks: { color: tokens.muted },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data, tokens]);

  return <canvas ref={canvasRef} />;
}

export function FinancialFlowBarChart({
  items,
  tokens,
}: {
  items: Array<{ label: string; value: number; color: string }>;
  tokens: ThemeTokens;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<{ destroy: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window.Chart === 'undefined') return;
    chartRef.current?.destroy();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    chartRef.current = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: items.map((i) => i.label),
        datasets: [
          {
            label: 'Amount (EGP)',
            data: items.map((i) => i.value),
            backgroundColor: items.map((i) => i.color),
            borderRadius: 7,
            barThickness: 22,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            ...commonTooltip(tokens),
            callbacks: {
              label: (item: { parsed: { x: number } }) => ` ${formatMoney(item.parsed.x)} EGP`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: tokens.border },
            ticks: { color: tokens.muted, callback: (v: number | string) => formatMoney(Number(v)) },
          },
          y: {
            grid: { display: false },
            ticks: { color: tokens.text, font: { weight: 600 } },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [items, tokens]);

  return <canvas ref={canvasRef} />;
}
