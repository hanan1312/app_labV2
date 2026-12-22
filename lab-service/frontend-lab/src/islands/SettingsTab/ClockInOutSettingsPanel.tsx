import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';

export interface BiometricConfigData {
  attendance_mode: 'manual' | 'fingerprint' | 'hybrid';
  fp_device_brand: 'zkteco' | 'hikvision' | 'suprema' | 'generic_webhook';
  fp_connection_mode: 'push_webhook' | 'direct_tcp';
  fp_device_name: string;
  fp_device_ip: string;
  fp_device_port: number;
  fp_device_sn: string;
  fp_comm_key_set: boolean;
  fp_api_token: string;
  fp_debounce_seconds: number;
  fp_auto_sync_interval: number;
  fp_allow_manual_override: boolean;
  fp_last_sync_at: string;
  fp_last_status: string;
  fp_last_message: string;
}

interface MappedEmployee {
  id: number;
  name: string;
  role: string;
  status: string;
  photo_path: string;
  fingerprint_device_id: string;
  clocked_in: boolean;
  clock_in_since: string | null;
}

interface PunchLogRow {
  id: number;
  employee_id: number | null;
  employee_name: string;
  device_user_id: string;
  device_name: string;
  device_sn: string;
  action: 'clock_in' | 'clock_out' | 'ignored_debounce' | 'unmapped_user';
  punch_time: string;
  source: string;
  session_id: number | null;
  duration_minutes: number | null;
  note: string;
}

interface BiometricEndpoints {
  webhook_url: string;
  adms_server_url: string;
  adms_host: string;
}

const DEFAULT_CFG: BiometricConfigData = {
  attendance_mode: 'manual',
  fp_device_brand: 'zkteco',
  fp_connection_mode: 'push_webhook',
  fp_device_name: 'Main Entrance Biometric Terminal',
  fp_device_ip: '',
  fp_device_port: 4370,
  fp_device_sn: '',
  fp_comm_key_set: false,
  fp_api_token: '',
  fp_debounce_seconds: 60,
  fp_auto_sync_interval: 60,
  fp_allow_manual_override: true,
  fp_last_sync_at: '',
  fp_last_status: '',
  fp_last_message: '',
};

const BRAND_OPTIONS: Array<{
  id: BiometricConfigData['fp_device_brand'];
  name: string;
  tagline: string;
  defaultPort: number;
  icon: string;
}> = [
  { id: 'zkteco', name: 'ZKTeco / iClock', tagline: 'ADMS Cloud Push & TCP 4370', defaultPort: 4370, icon: '🖐️' },
  { id: 'hikvision', name: 'Hikvision', tagline: 'ISAPI / Access Terminal Webhook', defaultPort: 80, icon: '📡' },
  { id: 'suprema', name: 'Suprema BioStar', tagline: 'BioStar Webhook / Bridge', defaultPort: 443, icon: '🔐' },
  { id: 'generic_webhook', name: 'Generic / Custom Bridge', tagline: 'Any Device via HTTP JSON POST', defaultPort: 4370, icon: '🔌' },
];

const inputStyle = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
} as const;

const labelStyle = {
  fontWeight: 600 as const,
  marginBottom: 6,
  display: 'block',
  color: 'var(--muted)',
  fontSize: 12,
};

const cardStyle = {
  background: 'var(--subpanel-bg)',
  padding: 20,
  borderRadius: 14,
  border: '1px solid var(--border)',
  marginBottom: 18,
};

export default function ClockInOutSettingsPanel({
  canEdit,
  resetSignal,
  onDirtyChange,
}: {
  canEdit: boolean;
  resetSignal: number;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useTranslations();

  const [cfg, setCfg] = useState<BiometricConfigData>(DEFAULT_CFG);
  const [savedCfg, setSavedCfg] = useState<BiometricConfigData>(DEFAULT_CFG);
  const savedCfgRef = useRef<BiometricConfigData>(DEFAULT_CFG);
  const [commKeyInput, setCommKeyInput] = useState('');
  const [endpoints, setEndpoints] = useState<BiometricEndpoints>({
    webhook_url: '',
    adms_server_url: '',
    adms_host: '',
  });
  const [employees, setEmployees] = useState<MappedEmployee[]>([]);
  const [mappingDraft, setMappingDraft] = useState<Record<number, string>>({});
  const [savedMappings, setSavedMappings] = useState<Record<number, string>>({});
  const [empSearch, setEmpSearch] = useState('');
  const [recentLogs, setRecentLogs] = useState<PunchLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingMappings, setSavingMappings] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [scanningEmpId, setScanningEmpId] = useState<number | null>(null);
  const [lastPulseBanner, setLastPulseBanner] = useState<{ text: string; tone: 'ok' | 'danger' | 'warn' } | null>(null);

  const applyServerState = useCallback((data: {
    config?: Partial<BiometricConfigData>;
    endpoints?: BiometricEndpoints;
    employees?: MappedEmployee[];
    recent_logs?: PunchLogRow[];
  }) => {
    if (data.config) {
      const next: BiometricConfigData = { ...DEFAULT_CFG, ...data.config };
      setCfg(next);
      setSavedCfg(next);
      savedCfgRef.current = next;
    }
    if (data.endpoints) setEndpoints(data.endpoints);
    if (Array.isArray(data.employees)) {
      setEmployees(data.employees);
      const map: Record<number, string> = {};
      for (const e of data.employees) map[e.id] = e.fingerprint_device_id || '';
      setMappingDraft(map);
      setSavedMappings(map);
    }
    if (Array.isArray(data.recent_logs)) setRecentLogs(data.recent_logs);
  }, []);

  const loadBiometricState = useCallback(async () => {
    try {
      const res = await apiFetch('/api/biometric/config');
      if (res.ok) {
        applyServerState(await res.json());
      }
    } catch (err) {
      console.error('Failed to load biometric config:', err);
    } finally {
      setLoading(false);
    }
  }, [applyServerState]);

  useEffect(() => {
    loadBiometricState();
  }, [loadBiometricState]);

  // Reset unsaved edits whenever parent SettingsTab signals user left Settings
  useEffect(() => {
    if (resetSignal > 0) {
      setCfg(savedCfgRef.current);
      setCommKeyInput('');
      setMappingDraft(savedMappings);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  const configDirty = useMemo(() => {
    const keys: Array<keyof BiometricConfigData> = [
      'attendance_mode',
      'fp_device_brand',
      'fp_connection_mode',
      'fp_device_name',
      'fp_device_ip',
      'fp_device_port',
      'fp_device_sn',
      'fp_debounce_seconds',
      'fp_auto_sync_interval',
      'fp_allow_manual_override',
    ];
    if (commKeyInput.trim()) return true;
    return keys.some((k) => String(cfg[k] ?? '') !== String(savedCfg[k] ?? ''));
  }, [cfg, savedCfg, commKeyInput]);

  const mappingsDirty = useMemo(() => {
    return employees.some((e) => (mappingDraft[e.id] || '').trim() !== (savedMappings[e.id] || '').trim());
  }, [employees, mappingDraft, savedMappings]);

  useEffect(() => {
    onDirtyChange?.(configDirty || mappingsDirty);
  }, [configDirty, mappingsDirty, onDirtyChange]);

  const mappedCount = useMemo(
    () => employees.filter((e) => (mappingDraft[e.id] || '').trim() !== '').length,
    [employees, mappingDraft]
  );
  const clockedInNow = useMemo(() => employees.filter((e) => e.clocked_in).length, [employees]);

  const filteredEmployees = useMemo(() => {
    const term = empSearch.trim().toLowerCase();
    if (!term) return employees;
    return employees.filter(
      (e) =>
        e.name.toLowerCase().includes(term) ||
        (e.role || '').toLowerCase().includes(term) ||
        (mappingDraft[e.id] || '').toLowerCase().includes(term)
    );
  }, [employees, empSearch, mappingDraft]);

  function copyToClipboard(text: string, label: string) {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => window.showAlert(`📋 Copied ${label} to clipboard!`, 'success'),
      () => window.showAlert('Copy failed — please select and copy manually.', 'warn')
    );
  }

  async function handleSaveConfig() {
    if (!canEdit) return;
    setSavingConfig(true);
    try {
      const payload: Record<string, unknown> = {
        attendance_mode: cfg.attendance_mode,
        fp_device_brand: cfg.fp_device_brand,
        fp_connection_mode: cfg.fp_connection_mode,
        fp_device_name: cfg.fp_device_name,
        fp_device_ip: cfg.fp_device_ip,
        fp_device_port: Number(cfg.fp_device_port) || 4370,
        fp_device_sn: cfg.fp_device_sn,
        fp_debounce_seconds: Number(cfg.fp_debounce_seconds) || 0,
        fp_auto_sync_interval: Number(cfg.fp_auto_sync_interval) || 60,
        fp_allow_manual_override: cfg.fp_allow_manual_override,
      };
      if (commKeyInput.trim()) payload.fp_comm_key = commKeyInput.trim();
      const res = await apiFetch('/api/biometric/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || 'Failed to save Clock In/Out configuration.', 'error');
        return;
      }
      setCommKeyInput('');
      applyServerState(body);
      window.dispatchEvent(new CustomEvent('lab:biometric-config-updated', { detail: body.config }));
      window.showAlert('✅ Clock In / Out configuration saved!', 'success');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleRegenerateToken() {
    if (!canEdit) return;
    if (!window.confirm('Regenerate Biometric API Token? Existing devices using the old token will need the new token.')) return;
    const res = await apiFetch('/api/biometric/regenerate-token', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.fp_api_token) {
      setCfg((c) => ({ ...c, fp_api_token: body.fp_api_token }));
      setSavedCfg((c) => ({ ...c, fp_api_token: body.fp_api_token }));
      savedCfgRef.current = { ...savedCfgRef.current, fp_api_token: body.fp_api_token };
      setShowToken(true);
      window.showAlert('🔑 New Biometric API Token generated!', 'success');
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    try {
      const res = await apiFetch('/api/biometric/test-connection', {
        method: 'POST',
        body: JSON.stringify({
          fp_connection_mode: cfg.fp_connection_mode,
          fp_device_ip: cfg.fp_device_ip,
          fp_device_port: Number(cfg.fp_device_port) || 4370,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        window.showAlert(`✅ ${body.message}`, 'success');
        loadBiometricState();
      } else {
        window.showAlert(`❌ ${body.error || 'Connection test failed.'}`, 'error');
        loadBiometricState();
      }
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSyncNow() {
    setSyncingNow(true);
    try {
      const res = await apiFetch('/api/biometric/sync-now', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success) {
        applyServerState(body);
        window.showAlert(`✅ Synced ${body.processed || 0} new punch(es) from fingerprint terminal!`, 'success');
      } else {
        window.showAlert(body.error || 'Device sync failed.', 'warn');
      }
    } finally {
      setSyncingNow(false);
    }
  }

  function handleAutoAssignIds() {
    const used = new Set(
      Object.values(mappingDraft)
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean)
    );
    let nextNum = 101;
    const nextDraft = { ...mappingDraft };
    for (const emp of employees) {
      if (!(nextDraft[emp.id] || '').trim()) {
        while (used.has(String(nextNum))) nextNum++;
        nextDraft[emp.id] = String(nextNum);
        used.add(String(nextNum));
        nextNum++;
      }
    }
    setMappingDraft(nextDraft);
    window.showAlert('✨ Auto-assigned sequential Device IDs (101, 102…) to unmapped employees — click Save Mappings to confirm.', 'info');
  }

  async function handleSaveMappings() {
    if (!canEdit) return;
    setSavingMappings(true);
    try {
      const mappings = employees.map((e) => ({
        employee_id: e.id,
        fingerprint_device_id: (mappingDraft[e.id] || '').trim(),
      }));
      const res = await apiFetch('/api/biometric/employees/mapping', {
        method: 'POST',
        body: JSON.stringify({ mappings }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || 'Failed to save employee mappings.', 'error');
        return;
      }
      applyServerState(body);
      window.showAlert(`✅ Saved fingerprint Device IDs for ${body.updated ?? 0} employee(s)!`, 'success');
    } finally {
      setSavingMappings(false);
    }
  }

  async function handleQuickAssignUnmapped(deviceUserId: string, employeeId: number) {
    if (!employeeId) return;
    const res = await apiFetch('/api/biometric/employees/mapping', {
      method: 'POST',
      body: JSON.stringify({ mappings: [{ employee_id: employeeId, fingerprint_device_id: deviceUserId }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      applyServerState(body);
      window.showAlert(`✅ Linked Fingerprint ID #${deviceUserId} cleanly!`, 'success');
    } else {
      window.showAlert(body.error || 'Failed to link Fingerprint ID.', 'error');
    }
  }

  async function handleSimulateScan(emp: MappedEmployee) {
    const fpId = (savedMappings[emp.id] || '').trim();
    if (!fpId) {
      window.showAlert('Assign & save a Fingerprint Device ID for this employee before testing a scan.', 'warn');
      return;
    }
    setScanningEmpId(emp.id);
    try {
      const res = await apiFetch('/api/biometric/simulate-punch', {
        method: 'POST',
        body: JSON.stringify({ employee_id: emp.id, device_user_id: fpId, bypass_debounce: true }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.ok) {
        if (body.state) applyServerState(body.state);
        else loadBiometricState();
        const isIn = body.action === 'clock_in';
        setLastPulseBanner({
          text: body.message || (isIn ? `🟢 ${emp.name} Clocked IN` : `🔴 ${emp.name} Clocked OUT`),
          tone: isIn ? 'ok' : 'danger',
        });
        window.showAlert(body.message || 'Biometric scan recorded!', 'success');
      } else {
        window.showAlert(body.message || body.error || 'Scan failed.', 'error');
      }
    } finally {
      setScanningEmpId(null);
    }
  }

  const sampleCurl = `curl -X POST "${endpoints.webhook_url || 'http://<SERVER_IP>:9050/api/biometric/punch'}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Biometric-Token: ${cfg.fp_api_token || '<TOKEN>'}" \\\n  -d '{"device_user_id": "101", "device_sn": "${cfg.fp_device_sn || 'ZK-TERM-01'}"}'`;

  if (loading) {
    return <div style={{ padding: 28, color: 'var(--muted)' }}>Loading Clock In / Out configuration...</div>;
  }

  const isBiometricActive = cfg.attendance_mode === 'fingerprint' || cfg.attendance_mode === 'hybrid';

  return (
    <div>
      {/* Hero Status Header */}
      <div
        style={{
          ...cardStyle,
          background:
            'linear-gradient(135deg, rgba(20, 184, 166, 0.14) 0%, rgba(14, 165, 233, 0.08) 60%, rgba(232, 192, 122, 0.1) 100%)',
          border: '1px solid rgba(92, 189, 185, 0.35)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 19, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 8 }}>
              👆 {t('settings.clock_inout_title', 'Clock In / Out Configuration & Biometric Fingerprint Integration')}
            </h3>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', maxWidth: 740 }}>
              {t(
                'settings.clock_inout_desc',
                'Choose between traditional manual HR attendance or connect an office fingerprint terminal so each employee’s 1st scan clocks them IN, 2nd scan clocks them OUT, 3rd scan starts a split shift, and so on automatically.'
              )}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ padding: '8px 14px', borderRadius: 10, background: 'rgba(0,0,0,0.28)', border: '1px solid var(--border)', textAlign: 'center', minWidth: 108 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', color: 'var(--muted)' }}>Active Mode</div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: isBiometricActive ? 'var(--teal)' : 'var(--gold)', marginTop: 2 }}>
                {cfg.attendance_mode === 'fingerprint'
                  ? '👆 Fingerprint'
                  : cfg.attendance_mode === 'hybrid'
                    ? '⚡ Hybrid'
                    : '🖱️ Manual'}
              </div>
            </div>
            <div style={{ padding: '8px 14px', borderRadius: 10, background: 'rgba(0,0,0,0.28)', border: '1px solid var(--border)', textAlign: 'center', minWidth: 108 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', color: 'var(--muted)' }}>Mapped Staff</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>
                {mappedCount} / {employees.length}
              </div>
            </div>
            <div style={{ padding: '8px 14px', borderRadius: 10, background: 'rgba(0,0,0,0.28)', border: '1px solid var(--border)', textAlign: 'center', minWidth: 108 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', color: 'var(--muted)' }}>In Office Now</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ok)', marginTop: 2 }}>{clockedInNow}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Mode Selection Cards */}
      <div style={cardStyle}>
        <h4 style={{ margin: '0 0 12px', color: 'var(--text)', fontSize: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          1. Select Attendance Recording Method
        </h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 }}>
          {[
            {
              id: 'manual' as const,
              icon: '🖱️',
              title: 'Manual Input (Traditional)',
              badge: 'Classic HR Mode',
              desc: 'HR & Admins clock employees IN and OUT directly inside the HR & Staff screen — no hardware required.',
            },
            {
              id: 'fingerprint' as const,
              icon: '👆',
              title: 'Fingerprint Biometric Device',
              badge: 'Automated Hardware',
              desc: 'Office fingerprint terminal controls attendance automatically: 1st finger = Clock In, 2nd finger = Clock Out.',
            },
            {
              id: 'hybrid' as const,
              icon: '⚡',
              title: 'Hybrid (Fingerprint + Manual)',
              badge: 'Recommended',
              desc: 'Fingerprint terminal logs daily scans automatically, while HR can still punch or adjust sessions manually anytime.',
            },
          ].map((opt) => {
            const active = cfg.attendance_mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={!canEdit}
                onClick={() => setCfg((c) => ({ ...c, attendance_mode: opt.id }))}
                style={{
                  textAlign: 'left',
                  padding: 16,
                  borderRadius: 12,
                  cursor: canEdit ? 'pointer' : 'not-allowed',
                  transition: 'all 0.2s ease',
                  border: active ? '2px solid var(--teal)' : '1px solid var(--border)',
                  background: active
                    ? 'linear-gradient(135deg, rgba(20, 184, 166, 0.16), rgba(14, 165, 233, 0.08))'
                    : 'var(--bg-2)',
                  boxShadow: active ? '0 0 0 3px rgba(92, 189, 185, 0.16)' : 'none',
                  color: 'var(--text)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 24 }}>{opt.icon}</span>
                  <span
                    className={`pill ${active ? 'ok' : 'info'}`}
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                  >
                    {active ? '✓ Selected' : opt.badge}
                  </span>
                </div>
                <div style={{ fontWeight: 700, fontSize: 14.5, marginBottom: 5 }}>{opt.title}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>{opt.desc}</div>
              </button>
            );
          })}
        </div>

        {/* Visual Alternating Fingerprint Logic Diagram */}
        {isBiometricActive && (
          <div
            style={{
              marginTop: 16,
              padding: '12px 16px',
              borderRadius: 10,
              background: 'rgba(0,0,0,0.22)',
              border: '1px dashed rgba(92, 189, 185, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              fontSize: 12.5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span className="pill ok">👆 1st Fingerprint ➔ Clock IN</span>
              <span style={{ color: 'var(--muted)' }}>→</span>
              <span className="pill danger">👆 2nd Fingerprint ➔ Clock OUT</span>
              <span style={{ color: 'var(--muted)' }}>→</span>
              <span className="pill info">👆 3rd Fingerprint ➔ Split Shift IN</span>
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--gold)' }}>
              🛡️ Anti-double-tap protection: ignores twin taps within {cfg.fp_debounce_seconds}s
            </span>
          </div>
        )}
      </div>

      {/* Fingerprint Device Configuration (shown in Fingerprint & Hybrid modes) */}
      {isBiometricActive && (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <h4 style={{ margin: 0, color: 'var(--text)', fontSize: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              2. Fingerprint Terminal &amp; Connection Setup
            </h4>
            {cfg.fp_last_status && (
              <span
                className={`pill ${cfg.fp_last_status === 'online' || cfg.fp_last_status === 'synced' ? 'ok' : 'danger'}`}
                title={cfg.fp_last_message || ''}
              >
                {cfg.fp_last_status === 'online' || cfg.fp_last_status === 'synced' ? '● ' : '✕ '}
                {cfg.fp_last_message || cfg.fp_last_status}
                {cfg.fp_last_sync_at ? ` (${cfg.fp_last_sync_at})` : ''}
              </span>
            )}
          </div>

          {/* Device Brand Selector */}
          <label style={labelStyle}>Fingerprint Terminal Brand / Protocol</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10, marginBottom: 16 }}>
            {BRAND_OPTIONS.map((b) => {
              const selected = cfg.fp_device_brand === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={!canEdit}
                  onClick={() =>
                    setCfg((c) => ({
                      ...c,
                      fp_device_brand: b.id,
                      fp_device_port: c.fp_device_ip ? c.fp_device_port : b.defaultPort,
                    }))
                  }
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 10,
                    cursor: canEdit ? 'pointer' : 'not-allowed',
                    border: selected ? '1.5px solid var(--teal)' : '1px solid var(--border)',
                    background: selected ? 'rgba(92, 189, 185, 0.14)' : 'var(--bg-2)',
                    color: 'var(--text)',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    {b.icon} {b.name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>{b.tagline}</div>
                </button>
              );
            })}
          </div>

          {/* Connection Mode Switcher */}
          <label style={labelStyle}>Connection Mode</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, marginBottom: 16 }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                padding: 13,
                borderRadius: 10,
                cursor: 'pointer',
                border: cfg.fp_connection_mode === 'push_webhook' ? '1.5px solid var(--teal)' : '1px solid var(--border)',
                background: cfg.fp_connection_mode === 'push_webhook' ? 'rgba(92, 189, 185, 0.12)' : 'var(--bg-2)',
              }}
            >
              <input
                type="radio"
                name="fp_connection_mode"
                checked={cfg.fp_connection_mode === 'push_webhook'}
                onChange={() => setCfg((c) => ({ ...c, fp_connection_mode: 'push_webhook' }))}
                style={{ marginTop: 3 }}
              />
              <span>
                <strong style={{ display: 'block', fontSize: 13, color: 'var(--text)' }}>
                  🌐 Real-Time Push / Webhook &amp; ZKTeco ADMS (Recommended)
                </strong>
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  Device pushes each fingerprint scan straight to this app in real time. Works on LAN or cloud VPS with zero extra drivers.
                </span>
              </span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                padding: 13,
                borderRadius: 10,
                cursor: 'pointer',
                border: cfg.fp_connection_mode === 'direct_tcp' ? '1.5px solid var(--teal)' : '1px solid var(--border)',
                background: cfg.fp_connection_mode === 'direct_tcp' ? 'rgba(92, 189, 185, 0.12)' : 'var(--bg-2)',
              }}
            >
              <input
                type="radio"
                name="fp_connection_mode"
                checked={cfg.fp_connection_mode === 'direct_tcp'}
                onChange={() => setCfg((c) => ({ ...c, fp_connection_mode: 'direct_tcp' }))}
                style={{ marginTop: 3 }}
              />
              <span>
                <strong style={{ display: 'block', fontSize: 13, color: 'var(--text)' }}>
                  🔌 Direct LAN Device Connection (IP &amp; Port)
                </strong>
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  Connect directly to a fingerprint terminal on your local office network (e.g., ZKTeco TCP port 4370).
                </span>
              </span>
            </label>
          </div>

          {/* Core Device Fields */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginBottom: 14 }}>
            <div>
              <label style={labelStyle}>Terminal Display Name</label>
              <input
                type="text"
                style={inputStyle}
                placeholder="e.g. Main Entrance Biometric Terminal"
                value={cfg.fp_device_name}
                onChange={(e) => setCfg((c) => ({ ...c, fp_device_name: e.target.value }))}
              />
            </div>
            <div>
              <label style={labelStyle}>Device Serial Number (Optional Security Lock)</label>
              <input
                type="text"
                style={inputStyle}
                placeholder="e.g. CKPG224160089 (leave blank for any)"
                value={cfg.fp_device_sn}
                onChange={(e) => setCfg((c) => ({ ...c, fp_device_sn: e.target.value }))}
              />
            </div>
            <div>
              <label style={labelStyle}>Anti-Double-Tap Debounce (Seconds)</label>
              <input
                type="number"
                min={0}
                max={3600}
                style={inputStyle}
                value={cfg.fp_debounce_seconds}
                onChange={(e) => setCfg((c) => ({ ...c, fp_debounce_seconds: Math.max(0, Number(e.target.value) || 0) }))}
              />
            </div>
          </div>

          {/* Direct LAN Fields */}
          {cfg.fp_connection_mode === 'direct_tcp' && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 12,
                padding: 14,
                borderRadius: 10,
                background: 'rgba(0,0,0,0.2)',
                border: '1px solid var(--border)',
                marginBottom: 14,
              }}
            >
              <div>
                <label style={labelStyle}>Device LAN IP Address *</label>
                <input
                  type="text"
                  style={inputStyle}
                  placeholder="e.g. 192.168.1.201"
                  value={cfg.fp_device_ip}
                  onChange={(e) => setCfg((c) => ({ ...c, fp_device_ip: e.target.value }))}
                />
              </div>
              <div>
                <label style={labelStyle}>Device Port</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  style={inputStyle}
                  value={cfg.fp_device_port}
                  onChange={(e) => setCfg((c) => ({ ...c, fp_device_port: Number(e.target.value) || 4370 }))}
                />
              </div>
              <div>
                <label style={labelStyle}>Comm Key / Password {cfg.fp_comm_key_set ? '(Saved ✓)' : '(Optional)'}</label>
                <input
                  type="password"
                  style={inputStyle}
                  placeholder={cfg.fp_comm_key_set ? '•••••••• (unchanged)' : '0 (default)'}
                  value={commKeyInput}
                  onChange={(e) => setCommKeyInput(e.target.value)}
                />
              </div>
              <div>
                <label style={labelStyle}>Auto-Sync Interval (Seconds)</label>
                <input
                  type="number"
                  min={10}
                  max={3600}
                  style={inputStyle}
                  value={cfg.fp_auto_sync_interval}
                  onChange={(e) => setCfg((c) => ({ ...c, fp_auto_sync_interval: Number(e.target.value) || 60 }))}
                />
              </div>
            </div>
          )}

          {/* Push Webhook & ADMS Integration Credentials */}
          <div
            style={{
              padding: 16,
              borderRadius: 10,
              background: 'rgba(0,0,0,0.22)',
              border: '1px solid var(--border)',
              marginBottom: 14,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--teal)', marginBottom: 10 }}>
              🔗 Live Integration Endpoints &amp; Security Token
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 12, marginBottom: 12 }}>
              <div>
                <label style={labelStyle}>JSON Webhook Endpoint (POST)</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="text" readOnly style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 12 }} value={endpoints.webhook_url} />
                  <button type="button" className="btn ghost" onClick={() => copyToClipboard(endpoints.webhook_url, 'Webhook URL')}>
                    📋
                  </button>
                </div>
              </div>
              <div>
                <label style={labelStyle}>ZKTeco / iClock ADMS Cloud Server URL</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="text" readOnly style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 12 }} value={endpoints.adms_server_url} />
                  <button type="button" className="btn ghost" onClick={() => copyToClipboard(endpoints.adms_server_url, 'ADMS URL')}>
                    📋
                  </button>
                </div>
              </div>
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={labelStyle}>Biometric Webhook API Token (Header: X-Biometric-Token)</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  type={showToken ? 'text' : 'password'}
                  readOnly
                  style={{ ...inputStyle, flex: 1, minWidth: 240, fontFamily: 'monospace', fontSize: 12 }}
                  value={cfg.fp_api_token}
                />
                <button type="button" className="btn ghost" onClick={() => setShowToken((v) => !v)}>
                  {showToken ? '🙈 Hide' : '👁️ Show'}
                </button>
                <button type="button" className="btn ghost" onClick={() => copyToClipboard(cfg.fp_api_token, 'API Token')}>
                  📋 Copy
                </button>
                {canEdit && (
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
                    onClick={handleRegenerateToken}
                  >
                    🔄 Rotate
                  </button>
                )}
              </div>
            </div>

            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--gold)', fontWeight: 600 }}>
                📖 Quick Setup Guide (ZKTeco ADMS + HTTP Webhook Example)
              </summary>
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--muted)', lineHeight: 1.65 }}>
                <ol style={{ margin: '0 0 10px 18px', padding: 0 }}>
                  <li>On your fingerprint device, enroll each employee’s finger and note their <strong>User ID / PIN</strong> (e.g., <code>101</code>, <code>102</code>).</li>
                  <li>Enter those exact IDs in the <strong>Employee Biometric Mapping</strong> table below and click <strong>Save Mappings</strong>.</li>
                  <li>
                    <strong>For ZKTeco ADMS terminals:</strong> Open <em>Comm → Cloud Server Settings</em> on the device and enter Server Address{' '}
                    <code>{endpoints.adms_host}</code> (it automatically pushes to <code>/iclock/cdata</code>).
                  </li>
                  <li>
                    <strong>For Hikvision / Suprema / Custom Bridge:</strong> Send a POST request with header <code>X-Biometric-Token</code>:
                  </li>
                </ol>
                <div style={{ position: 'relative' }}>
                  <pre
                    style={{
                      margin: 0,
                      padding: 12,
                      borderRadius: 8,
                      background: 'rgba(0,0,0,0.45)',
                      color: '#a7f3d0',
                      fontSize: 11.5,
                      overflowX: 'auto',
                    }}
                  >
                    {sampleCurl}
                  </pre>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ position: 'absolute', top: 6, right: 6, padding: '3px 8px', fontSize: 11 }}
                    onClick={() => copyToClipboard(sampleCurl, 'cURL snippet')}
                  >
                    📋 Copy cURL
                  </button>
                </div>
              </div>
            </details>
          </div>

          {/* Allow Manual Override Toggle (when Fingerprint-only mode selected) */}
          {cfg.attendance_mode === 'fingerprint' && (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 8,
                background: 'var(--bg-2)',
                border: '1px solid var(--border)',
                marginBottom: 14,
                cursor: 'pointer',
                fontSize: 13,
              }}
            >
              <input
                type="checkbox"
                checked={cfg.fp_allow_manual_override}
                onChange={(e) => setCfg((c) => ({ ...c, fp_allow_manual_override: e.target.checked }))}
              />
              <span>
                <strong>Allow Admin / HR Manual Override</strong>{' '}
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                  (if unchecked, only the fingerprint terminal and Master account can clock staff in/out)
                </span>
              </span>
            </label>
          )}

          {/* Connection Test & Sync Row */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn ghost"
              style={{ borderColor: 'var(--teal)', color: 'var(--teal)' }}
              disabled={testingConn}
              onClick={handleTestConnection}
            >
              {testingConn ? 'Testing…' : '🔌 Test Connection'}
            </button>
            {cfg.fp_connection_mode === 'direct_tcp' && (
              <button
                type="button"
                className="btn ghost"
                style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}
                disabled={syncingNow}
                onClick={handleSyncNow}
              >
                {syncingNow ? 'Syncing…' : '🔄 Pull Punches from Device Now'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Dedicated Save Bar for Mode & Device Configuration */}
      <div className="settings-save-bar" style={{ marginBottom: 20 }}>
        <div style={{ fontSize: 12.5 }}>
          {!canEdit ? (
            <span style={{ color: 'var(--warn)' }}>You do not have permission to change settings.</span>
          ) : configDirty ? (
            <span style={{ color: 'var(--warn)', fontWeight: 600 }}>● You have unsaved Clock In/Out configuration edits</span>
          ) : (
            <span style={{ color: 'var(--muted)' }}>✓ Clock In / Out configuration is saved</span>
          )}
        </div>
        <button
          type="button"
          className={configDirty && canEdit ? 'btn' : 'btn ghost'}
          disabled={!canEdit || savingConfig || !configDirty}
          onClick={handleSaveConfig}
          style={{
            padding: '10px 22px',
            background: configDirty && canEdit ? 'var(--teal)' : undefined,
            color: configDirty && canEdit ? '#04121d' : undefined,
            fontWeight: 700,
          }}
        >
          {savingConfig ? 'Saving…' : '💾 Save Clock In / Out Configuration'}
        </button>
      </div>

      {/* Employee Fingerprint ID Mapping + Interactive Live Test Scanner */}
      {isBiometricActive && (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <div>
              <h4 style={{ margin: '0 0 4px', color: 'var(--text)', fontSize: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                3. Employee Biometric ID Mapping &amp; Live Fingerprint Test Pad
              </h4>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>
                Match each employee to their enrolled User ID / PIN on the fingerprint terminal, then click <strong>👆 Test Scan</strong> to verify 1st tap = Clock In &amp; 2nd tap = Clock Out live.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canEdit && (
                <>
                  <button type="button" className="btn ghost" style={{ fontSize: 12 }} onClick={handleAutoAssignIds}>
                    ✨ Auto-Assign IDs
                  </button>
                  <button
                    type="button"
                    className={mappingsDirty ? 'btn' : 'btn ghost'}
                    disabled={savingMappings || !mappingsDirty}
                    onClick={handleSaveMappings}
                    style={{
                      fontSize: 12,
                      background: mappingsDirty ? 'var(--teal)' : undefined,
                      color: mappingsDirty ? '#04121d' : undefined,
                      fontWeight: 700,
                    }}
                  >
                    {savingMappings ? 'Saving…' : '💾 Save Employee IDs'}
                  </button>
                </>
              )}
            </div>
          </div>

          {lastPulseBanner && (
            <div
              style={{
                marginBottom: 12,
                padding: '10px 14px',
                borderRadius: 10,
                background:
                  lastPulseBanner.tone === 'ok'
                    ? 'rgba(16, 185, 129, 0.16)'
                    : 'rgba(239, 68, 68, 0.16)',
                border:
                  lastPulseBanner.tone === 'ok'
                    ? '1px solid rgba(16, 185, 129, 0.5)'
                    : '1px solid rgba(239, 68, 68, 0.5)',
                color: lastPulseBanner.tone === 'ok' ? 'var(--ok)' : 'var(--danger)',
                fontWeight: 600,
                fontSize: 13,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span>{lastPulseBanner.text}</span>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={() => setLastPulseBanner(null)}
              >
                ✕
              </button>
            </div>
          )}

          <div className="search-box" style={{ margin: '0 0 12px 0', maxWidth: 360 }}>
            <span className="search-icon">⌕</span>
            <input
              type="text"
              placeholder="Filter employees by name, role, or Fingerprint ID..."
              value={empSearch}
              onChange={(e) => setEmpSearch(e.target.value)}
            />
          </div>

          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Role</th>
                  <th>Live Office Status</th>
                  <th style={{ width: 190 }}>Device Fingerprint ID</th>
                  <th style={{ textAlign: 'right', width: 190 }}>Live Test Scan</th>
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: 22, color: 'var(--muted)' }}>
                      No employees found. Add staff in <strong>HR &amp; Staff</strong> first.
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => {
                    const isSavedMapped = Boolean((savedMappings[emp.id] || '').trim());
                    const isScanning = scanningEmpId === emp.id;
                    return (
                      <tr key={emp.id}>
                        <td style={{ fontWeight: 600, color: 'var(--text)' }}>{emp.name}</td>
                        <td style={{ color: 'var(--muted)' }}>{emp.role || '—'}</td>
                        <td>
                          {emp.clocked_in ? (
                            <span className="pill ok">🟢 In since {emp.clock_in_since?.split(' ')[1] || emp.clock_in_since}</span>
                          ) : (
                            <span className="pill ghost">⚪ Clocked Out</span>
                          )}
                        </td>
                        <td>
                          <input
                            type="text"
                            disabled={!canEdit}
                            placeholder="e.g. 101"
                            style={{ ...inputStyle, padding: '6px 10px', fontFamily: 'monospace' }}
                            value={mappingDraft[emp.id] ?? ''}
                            onChange={(e) =>
                              setMappingDraft((prev) => ({ ...prev, [emp.id]: e.target.value }))
                            }
                          />
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={!isSavedMapped || isScanning}
                            onClick={() => handleSimulateScan(emp)}
                            title={
                              isSavedMapped
                                ? emp.clocked_in
                                  ? 'Simulate 2nd fingerprint scan -> Clock Out'
                                  : 'Simulate 1st fingerprint scan -> Clock In'
                                : 'Enter & save a Device Fingerprint ID first'
                            }
                            style={{
                              padding: '5px 11px',
                              fontSize: 12,
                              borderColor: isSavedMapped
                                ? emp.clocked_in
                                  ? 'var(--danger)'
                                  : 'var(--ok)'
                                : undefined,
                              color: isSavedMapped
                                ? emp.clocked_in
                                  ? 'var(--danger)'
                                  : 'var(--ok)'
                                : 'var(--muted)',
                            }}
                          >
                            {isScanning
                              ? 'Scanning…'
                              : emp.clocked_in
                                ? '👆 Scan Out'
                                : '👆 Scan In'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Live Biometric Punch Activity Feed */}
      {isBiometricActive && (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h4 style={{ margin: 0, color: 'var(--text)', fontSize: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              4. 📡 Recent Fingerprint Scan Activity
            </h4>
            <button type="button" className="btn ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={loadBiometricState}>
              ↻ Refresh Feed
            </button>
          </div>
          {recentLogs.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
              No biometric scans recorded yet. Use <strong>👆 Scan In / Out</strong> above or scan on your office terminal to see real-time events here.
            </div>
          ) : (
            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Employee</th>
                    <th>Device ID</th>
                    <th>Result</th>
                    <th>Source</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {recentLogs.map((log) => (
                    <tr key={log.id}>
                      <td style={{ color: 'var(--muted)', whiteSpace: 'nowrap', fontSize: 12 }}>{log.punch_time}</td>
                      <td style={{ fontWeight: 600 }}>
                        {log.employee_name || (
                          <span style={{ color: 'var(--warn)' }}>Unmapped ID #{log.device_user_id}</span>
                        )}
                      </td>
                      <td style={{ fontFamily: 'monospace', color: 'var(--teal)' }}>#{log.device_user_id}</td>
                      <td>
                        {log.action === 'clock_in' ? (
                          <span className="pill ok">🟢 Clock In</span>
                        ) : log.action === 'clock_out' ? (
                          <span className="pill danger">🔴 Clock Out</span>
                        ) : log.action === 'ignored_debounce' ? (
                          <span className="pill info">🛡️ Double-Tap Ignored</span>
                        ) : (
                          <span className="pill warn">⚠️ Unmapped</span>
                        )}
                      </td>
                      <td>
                        <span className="pill ghost" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                          {log.source}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {log.action === 'unmapped_user' && canEdit ? (
                          <select
                            defaultValue=""
                            style={{ ...inputStyle, padding: '4px 8px', width: 'auto', fontSize: 12 }}
                            onChange={(e) => {
                              const empId = Number(e.target.value);
                              if (empId) handleQuickAssignUnmapped(log.device_user_id, empId);
                            }}
                          >
                            <option value="">Assign #{log.device_user_id} to employee…</option>
                            {employees.map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          log.note || '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
