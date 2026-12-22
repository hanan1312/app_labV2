import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { onNavTabClick } from '../../lib/onNavTabClick';
import { PaginationControls } from '../../lib/PaginationControls';

type PeriodMode = 'hours' | 'day' | 'month' | 'year' | 'all';
type DownloadFormat = 'log' | 'csv' | 'json';

interface SystemLogRow {
  id: number;
  timestamp: string | null;
  timestamp_display: string;
  level: string;
  source: string;
  category: string;
  message: string;
  details: string;
  method: string;
  path: string;
  status_code: number | null;
  duration_ms: number | null;
  username: string;
  ip_address: string;
}

interface SystemLogsResponse {
  items: SystemLogRow[];
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
  period_label: string;
  server_today: string;
  server_month: string;
  server_year: string;
  is_master: boolean;
  summary: {
    total: number;
    errors: number;
    critical: number;
    warnings: number;
    info: number;
    avg_duration_ms: number;
  };
}

const HOUR_PRESETS = [1, 3, 6, 12, 24, 48];
const SOURCE_OPTIONS = [
  { key: 'all', label: 'All Sources' },
  { key: 'backend', label: 'Backend / Python' },
  { key: 'frontend', label: 'Frontend / Browser JS' },
  { key: 'http', label: 'HTTP / API Calls' },
  { key: 'whatsapp', label: 'WhatsApp Service' },
  { key: 'biometric', label: 'Biometric Fingerprint' },
  { key: 'cameras', label: 'Wi-Fi Cameras' },
  { key: 'backup', label: 'Database Backup' },
  { key: 'system', label: 'System Lifecycle' },
];

function getTodayStr() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getCurrentMonthStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function levelBadgeStyle(level: string): { bg: string; color: string; border: string; icon: string } {
  switch ((level || '').toUpperCase()) {
    case 'CRITICAL':
      return { bg: 'rgba(220, 38, 38, 0.22)', color: '#fca5a5', border: 'rgba(239, 68, 68, 0.55)', icon: '🔥' };
    case 'ERROR':
      return { bg: 'rgba(239, 68, 68, 0.16)', color: '#f87171', border: 'rgba(239, 68, 68, 0.45)', icon: '🚨' };
    case 'WARNING':
      return { bg: 'rgba(245, 158, 11, 0.16)', color: '#fbbf24', border: 'rgba(245, 158, 11, 0.45)', icon: '⚠️' };
    case 'DEBUG':
      return { bg: 'rgba(148, 163, 184, 0.14)', color: '#94a3b8', border: 'rgba(148, 163, 184, 0.3)', icon: '🐞' };
    default:
      return { bg: 'rgba(45, 212, 191, 0.14)', color: 'var(--teal)', border: 'rgba(45, 212, 191, 0.35)', icon: 'ℹ️' };
  }
}

export default function SystemLogsTab() {
  const { t } = useTranslations();

  const [period, setPeriod] = useState<PeriodMode>('day');
  const [hours, setHours] = useState<number>(6);
  const [selectedDay, setSelectedDay] = useState<string>(getTodayStr);
  const [selectedMonth, setSelectedMonth] = useState<string>(getCurrentMonthStr);
  const [selectedYear, setSelectedYear] = useState<string>(() => String(new Date().getFullYear()));
  const [level, setLevel] = useState<string>('ALL');
  const [source, setSource] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [downloadFormat, setDownloadFormat] = useState<DownloadFormat>('log');

  const [page, setPage] = useState<number>(1);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<boolean>(false);
  const [data, setData] = useState<SystemLogsResponse | null>(null);
  const [inspectRow, setInspectRow] = useState<SystemLogRow | null>(null);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  const queryParamsString = useMemo(() => {
    const p = new URLSearchParams();
    p.set('period', period);
    if (period === 'hours') p.set('hours', String(hours));
    if (period === 'day') p.set('date', selectedDay);
    if (period === 'month') p.set('month', selectedMonth);
    if (period === 'year') p.set('year', selectedYear);
    if (level && level !== 'ALL') p.set('level', level);
    if (source && source !== 'all') p.set('source', source);
    if (search.trim()) p.set('search', search.trim());
    return p.toString();
  }, [period, hours, selectedDay, selectedMonth, selectedYear, level, source, search]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/system-logs?${queryParamsString}&page=${page}&per_page=50`);
      if (!res.ok) throw new Error('Failed to load system logs');
      const json: SystemLogsResponse = await res.json();
      setData(json);
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [queryParamsString, page]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs, refreshTick]);

  useEffect(() => {
    const offClick = onNavTabClick('system-logs', () => setRefreshTick((n) => n + 1));
    const onRefresh = () => setRefreshTick((n) => n + 1);
    window.addEventListener('lab:refresh-system-logs', onRefresh);
    return () => {
      offClick();
      window.removeEventListener('lab:refresh-system-logs', onRefresh);
    };
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      const tabEl = document.getElementById('system-logs');
      if (tabEl && tabEl.classList.contains('active')) {
        setRefreshTick((n) => n + 1);
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [autoRefresh]);

  function handlePeriodChange(next: PeriodMode) {
    setPeriod(next);
    setPage(1);
  }

  function handleDownload(fmt: DownloadFormat = downloadFormat) {
    const url = `/api/system-logs/download?${queryParamsString}&format=${fmt}`;
    const link = document.createElement('a');
    link.href = url;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.showAlert?.(
      t('system_logs.download_started', 'Downloading filtered system logs ({fmt})...').replace('{fmt}', fmt.toUpperCase()),
      'success'
    );
  }

  async function handleClearOldLogs() {
    if (!window.confirm(t('system_logs.clear_confirm', 'Delete system logs older than 30 days?'))) return;
    try {
      const res = await apiFetch('/api/system-logs/clear?older_than_days=30', { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(body.error || 'Failed to clear logs.', 'error');
        return;
      }
      window.showAlert?.(`Cleared ${body.deleted ?? 0} old log entries.`, 'success');
      setRefreshTick((n) => n + 1);
    } catch {
      window.showAlert?.('Failed to clear logs.', 'error');
    }
  }

  function copyDetails(row: SystemLogRow) {
    const text = [
      `[${row.timestamp_display}] [${row.level}] [${row.source}/${row.category}]`,
      `Message: ${row.message}`,
      row.method || row.path ? `Endpoint: ${row.method} ${row.path} (HTTP ${row.status_code ?? '-'}, ${row.duration_ms ?? '-'}ms)` : '',
      row.username ? `User: ${row.username} (${row.ip_address})` : '',
      row.details ? `\nDetails / Stack Trace:\n${row.details}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    navigator.clipboard?.writeText(text).then(
      () => window.showAlert?.('Log trace copied to clipboard!', 'success'),
      () => {}
    );
  }

  const currentYearNum = new Date().getFullYear();
  const yearOptions = Array.from({ length: 6 }, (_, i) => String(currentYearNum - i));
  const summary = data?.summary || { total: 0, errors: 0, critical: 0, warnings: 0, info: 0, avg_duration_ms: 0 };

  return (
    <div>
      {/* HEADER & DOWNLOAD CONTROLS */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: 14,
          marginBottom: 18,
        }}
      >
        <div>
          <h1 style={{ margin: 0, color: 'var(--text)' }}>
            📜 {t('system_logs.title', 'System Logs & Diagnostics')}
          </h1>
          <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 13 }}>
            {t(
              'system_logs.subtitle',
              'Track backend exceptions, frontend runtime errors, HTTP status codes, response speeds, and integration health.'
            )}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 11px',
              borderRadius: 8,
              background: 'var(--bg-2)',
              border: '1px solid var(--border)',
              fontSize: 12,
              color: 'var(--text)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              style={{ margin: 0, width: 14, height: 14 }}
            />
            <span>{t('system_logs.live_refresh', 'Live (10s)')}</span>
          </label>

          <button
            type="button"
            className="btn ghost"
            onClick={() => setRefreshTick((n) => n + 1)}
            disabled={loading}
          >
            🔄 {loading ? '...' : t('actions.refresh', 'Refresh')}
          </button>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 6px',
              borderRadius: 10,
              background: 'var(--subpanel-bg)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <select
              value={downloadFormat}
              onChange={(e) => setDownloadFormat(e.target.value as DownloadFormat)}
              style={{
                padding: '5px 8px',
                borderRadius: 7,
                background: 'var(--bg-2)',
                color: 'var(--text)',
                border: '1px solid var(--border)',
                fontSize: 12,
                fontWeight: 600,
              }}
              title="Choose log download format"
            >
              <option value="log">.LOG (Text)</option>
              <option value="csv">.CSV (Excel)</option>
              <option value="json">.JSON</option>
            </select>
            <button
              type="button"
              className="btn"
              onClick={() => handleDownload(downloadFormat)}
              style={{ padding: '7px 14px', fontWeight: 700, fontSize: 12.5 }}
              title="Download all logs matching the active time & level filters"
            >
              ⬇️ {t('system_logs.download_btn', 'Download Logs')}
            </button>
          </div>

          {data?.is_master && (
            <button
              type="button"
              className="btn ghost"
              style={{ color: 'var(--muted)', fontSize: 12 }}
              onClick={handleClearOldLogs}
              title="Remove log entries older than 30 days"
            >
              🧹 {t('system_logs.clean_old', 'Clean >30d')}
            </button>
          )}
        </div>
      </div>

      {/* KPI SUMMARY STRIP */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
          gap: 12,
          marginBottom: 18,
        }}
      >
        <div
          className="card clickable-card"
          style={{
            padding: 14,
            borderColor: level === 'ALL' ? 'var(--teal)' : undefined,
          }}
          onClick={() => {
            setLevel('ALL');
            setPage(1);
          }}
        >
          <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            📊 {t('system_logs.kpi_total', 'Total Events')}
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text)', marginTop: 4 }}>{summary.total}</div>
          <div style={{ fontSize: 11, color: 'var(--teal)', marginTop: 2 }}>{data?.period_label || 'Selected Period'}</div>
        </div>

        <div
          className="card clickable-card"
          style={{
            padding: 14,
            borderColor: level === 'ERRORS' ? 'var(--danger)' : undefined,
          }}
          onClick={() => {
            setLevel(level === 'ERRORS' ? 'ALL' : 'ERRORS');
            setPage(1);
          }}
        >
          <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            🚨 {t('system_logs.kpi_errors', 'Errors & Critical')}
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: summary.errors > 0 ? '#f87171' : 'var(--ok)', marginTop: 4 }}>
            {summary.errors}
          </div>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
            {summary.critical > 0 ? `${summary.critical} critical` : 'Click to filter errors'}
          </div>
        </div>

        <div
          className="card clickable-card"
          style={{
            padding: 14,
            borderColor: level === 'WARNING' ? 'var(--warn)' : undefined,
          }}
          onClick={() => {
            setLevel(level === 'WARNING' ? 'ALL' : 'WARNING');
            setPage(1);
          }}
        >
          <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            ⚠️ {t('system_logs.kpi_warnings', 'Warnings (4xx / Slow)')}
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--warn)', marginTop: 4 }}>{summary.warnings}</div>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>Click to filter warnings</div>
        </div>

        <div
          className="card clickable-card"
          style={{
            padding: 14,
            borderColor: level === 'INFO' ? 'var(--teal)' : undefined,
          }}
          onClick={() => {
            setLevel(level === 'INFO' ? 'ALL' : 'INFO');
            setPage(1);
          }}
        >
          <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            ℹ️ {t('system_logs.kpi_info', 'System & API Info')}
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--teal)', marginTop: 4 }}>{summary.info}</div>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>Writes, startup & health</div>
        </div>

        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            ⚡ {t('system_logs.kpi_latency', 'Avg API Speed')}
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text)', marginTop: 4 }}>
            {summary.avg_duration_ms} <span style={{ fontSize: 12, color: 'var(--muted)' }}>ms</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>Measured server latency</div>
        </div>
      </div>

      {/* TIME PERIOD FILTER BAR (HOURS / DAY / MONTH / YEAR / ALL) */}
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginRight: 4 }}>
              🕒 {t('system_logs.filter_period', 'Period:')}
            </span>
            {(
              [
                { id: 'hours', icon: '⏱️', label: t('system_logs.period_hours', 'By Hours') },
                { id: 'day', icon: '📅', label: t('system_logs.period_day', 'By Day') },
                { id: 'month', icon: '🗓️', label: t('system_logs.period_month', 'By Month') },
                { id: 'year', icon: '📆', label: t('system_logs.period_year', 'By Year') },
                { id: 'all', icon: '🌐', label: t('system_logs.period_all', 'All Time') },
              ] as Array<{ id: PeriodMode; icon: string; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={period === opt.id ? 'btn' : 'btn ghost'}
                style={
                  period === opt.id
                    ? { background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '6px 12px', fontSize: 12.5 }
                    : { padding: '6px 12px', fontSize: 12.5 }
                }
                onClick={() => handlePeriodChange(opt.id)}
              >
                {opt.icon} {opt.label}
              </button>
            ))}
          </div>

          {/* Context-aware value picker for the active period */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {period === 'hours' && (
              <>
                {HOUR_PRESETS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    className={hours === h ? 'btn' : 'btn ghost'}
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => {
                      setHours(h);
                      setPage(1);
                    }}
                  >
                    {h}h
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={hours}
                  onChange={(e) => {
                    setHours(Math.max(1, Math.min(720, Number(e.target.value) || 1)));
                    setPage(1);
                  }}
                  style={{
                    width: 68,
                    padding: '5px 8px',
                    borderRadius: 7,
                    background: 'var(--bg-2)',
                    color: 'var(--text)',
                    border: '1px solid var(--border-strong)',
                    fontSize: 12.5,
                  }}
                  title="Custom number of hours"
                />
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>hrs</span>
              </>
            )}

            {period === 'day' && (
              <input
                type="date"
                value={selectedDay}
                onChange={(e) => {
                  setSelectedDay(e.target.value);
                  setPage(1);
                }}
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-2)',
                  color: 'var(--text)',
                  border: '1px solid var(--border-strong)',
                  fontSize: 13,
                }}
              />
            )}

            {period === 'month' && (
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setPage(1);
                }}
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-2)',
                  color: 'var(--text)',
                  border: '1px solid var(--border-strong)',
                  fontSize: 13,
                }}
              />
            )}

            {period === 'year' && (
              <select
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setPage(1);
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  background: 'var(--bg-2)',
                  color: 'var(--text)',
                  border: '1px solid var(--border-strong)',
                  fontSize: 13,
                }}
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* LEVEL, SOURCE & SEARCH FILTERS */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, 1fr) minmax(170px, 1fr) 2fr', gap: 10 }}>
          <select
            value={level}
            onChange={(e) => {
              setLevel(e.target.value);
              setPage(1);
            }}
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--bg-2)',
              color: 'var(--text)',
              border: '1px solid var(--border-strong)',
              fontSize: 12.5,
            }}
          >
            <option value="ALL">All Levels</option>
            <option value="ERRORS">🚨 Errors & Critical Only</option>
            <option value="CRITICAL">🔥 Critical</option>
            <option value="ERROR">🚨 Error</option>
            <option value="WARNING">⚠️ Warning</option>
            <option value="INFO">ℹ️ Info</option>
          </select>

          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(1);
            }}
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--bg-2)',
              color: 'var(--text)',
              border: '1px solid var(--border-strong)',
              fontSize: 12.5,
            }}
          >
            {SOURCE_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="search-box" style={{ margin: 0 }}>
            <span className="search-icon">⌕</span>
            <input
              type="text"
              placeholder={t('system_logs.search_placeholder', 'Search error message, endpoint path, user, or stack trace...')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>
      </div>

      {/* LOGS TABLE */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {loadError ? (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--warn)' }}>
            {t('system_logs.load_error', 'Unable to load system logs. Make sure you have System Logs permission.')}
          </div>
        ) : (
          <div className="table-container" style={{ margin: 0, overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 158 }}>{t('system_logs.th_time', 'Time (Cairo)')}</th>
                  <th style={{ width: 105 }}>{t('system_logs.th_level', 'Level')}</th>
                  <th style={{ width: 115 }}>{t('system_logs.th_source', 'Source')}</th>
                  <th style={{ width: 165 }}>{t('system_logs.th_endpoint', 'HTTP / Latency')}</th>
                  <th>{t('system_logs.th_message', 'Message')}</th>
                  <th style={{ width: 110 }}>{t('system_logs.th_user', 'User')}</th>
                </tr>
              </thead>
              <tbody>
                {!data || data.items.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 34, color: 'var(--muted)' }}>
                      {loading
                        ? t('alerts.loading', 'Loading...')
                        : t('system_logs.no_logs', 'No system log entries match the selected time window and filters.')}
                    </td>
                  </tr>
                ) : (
                  data.items.map((row) => {
                    const st = levelBadgeStyle(row.level);
                    return (
                      <tr
                        key={row.id}
                        onClick={() => setInspectRow(row)}
                        style={{
                          cursor: 'pointer',
                          background:
                            row.level === 'ERROR' || row.level === 'CRITICAL'
                              ? 'rgba(239, 68, 68, 0.06)'
                              : row.level === 'WARNING'
                                ? 'rgba(245, 158, 11, 0.05)'
                                : undefined,
                        }}
                        title="Click to inspect full details & stack trace"
                      >
                        <td style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                          {row.timestamp_display}
                        </td>
                        <td>
                          <span
                            className="pill"
                            style={{
                              background: st.bg,
                              color: st.color,
                              border: `1px solid ${st.border}`,
                              fontSize: 10.5,
                              fontWeight: 700,
                            }}
                          >
                            {st.icon} {row.level}
                          </span>
                        </td>
                        <td>
                          <span
                            className="pill"
                            style={{
                              background: 'var(--bg-2)',
                              color: 'var(--text)',
                              border: '1px solid var(--border)',
                              fontSize: 11,
                            }}
                          >
                            {row.source}
                          </span>
                        </td>
                        <td style={{ fontFamily: 'monospace', fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                          {row.status_code != null ? (
                            <span>
                              <strong>{row.method || 'HTTP'}</strong>{' '}
                              <span
                                style={{
                                  color:
                                    row.status_code >= 500
                                      ? '#f87171'
                                      : row.status_code >= 400
                                        ? '#fbbf24'
                                        : 'var(--ok)',
                                  fontWeight: 700,
                                }}
                              >
                                {row.status_code}
                              </span>
                              {row.duration_ms != null ? ` · ${row.duration_ms}ms` : ''}
                            </span>
                          ) : (
                            row.category || '—'
                          )}
                        </td>
                        <td style={{ maxWidth: 460 }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', wordBreak: 'break-word' }}>
                            {row.message}
                          </div>
                          {row.path && (
                            <div style={{ fontSize: 11, color: 'var(--muted)', fontFamily: 'monospace', marginTop: 2 }}>
                              {row.path}
                            </div>
                          )}
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                          {row.username || 'system'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > 0 && (
          <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)' }}>
            <PaginationControls
              state={{
                page: data.page,
                total: data.total,
                total_pages: data.total_pages,
              }}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      {/* LOG DETAIL & STACK TRACE MODAL */}
      {inspectRow && (
        <div
          className="modal"
          style={{ display: 'block' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectRow(null);
          }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 760, maxHeight: '86vh', overflowY: 'auto' }}>
            <span className="close" onClick={() => setInspectRow(null)}>
              &times;
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12, paddingRight: 28 }}>
              <h2 style={{ margin: 0, fontSize: 18, color: 'var(--text)' }}>📜 Log Entry #{inspectRow.id}</h2>
              <span
                className="pill"
                style={{
                  background: levelBadgeStyle(inspectRow.level).bg,
                  color: levelBadgeStyle(inspectRow.level).color,
                  border: `1px solid ${levelBadgeStyle(inspectRow.level).border}`,
                  fontWeight: 700,
                }}
              >
                {levelBadgeStyle(inspectRow.level).icon} {inspectRow.level}
              </span>
              <span className="pill info">{inspectRow.source} / {inspectRow.category}</span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 10,
                padding: 12,
                borderRadius: 10,
                background: 'var(--bg-2)',
                border: '1px solid var(--border)',
                marginBottom: 14,
                fontSize: 12.5,
              }}
            >
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>Timestamp (Cairo)</div>
                <strong style={{ fontFamily: 'monospace' }}>{inspectRow.timestamp_display}</strong>
              </div>
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>User &amp; IP</div>
                <strong>{inspectRow.username || 'system'}</strong>{' '}
                {inspectRow.ip_address && <span style={{ color: 'var(--muted)' }}>({inspectRow.ip_address})</span>}
              </div>
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>Endpoint / Status</div>
                <strong style={{ fontFamily: 'monospace' }}>
                  {inspectRow.method || '—'} {inspectRow.status_code ?? '—'}
                  {inspectRow.duration_ms != null ? ` (${inspectRow.duration_ms}ms)` : ''}
                </strong>
              </div>
            </div>

            {inspectRow.path && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 700, marginBottom: 4 }}>Path / URL</div>
                <code style={{ display: 'block', padding: '8px 10px', borderRadius: 8, background: 'var(--bg-2)', border: '1px solid var(--border)', wordBreak: 'break-all' }}>
                  {inspectRow.path}
                </code>
              </div>
            )}

            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 700, marginBottom: 4 }}>Message</div>
              <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-2)', border: '1px solid var(--border)', color: 'var(--text)', fontSize: 13.5, lineHeight: 1.5 }}>
                {inspectRow.message}
              </div>
            </div>

            {inspectRow.details && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 700, marginBottom: 4 }}>
                  Stack Trace / Diagnostic Details
                </div>
                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 8,
                    background: '#050a12',
                    color: '#e2e8f0',
                    border: '1px solid var(--border-strong)',
                    fontSize: 12,
                    lineHeight: 1.5,
                    overflowX: 'auto',
                    maxHeight: 320,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {inspectRow.details}
                </pre>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" className="btn ghost" onClick={() => copyDetails(inspectRow)}>
                📋 Copy Trace
              </button>
              <button type="button" className="btn" onClick={() => setInspectRow(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
