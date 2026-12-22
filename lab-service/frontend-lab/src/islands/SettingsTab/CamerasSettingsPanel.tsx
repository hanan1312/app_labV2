import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';

interface CameraBrandPreset {
  label: string;
  stream_type: string;
  port: number;
  stream_path: string;
  snapshot_path?: string;
  hint?: string;
}

interface LabCameraItem {
  id: number;
  name: string;
  location: string;
  brand: string;
  stream_type: string;
  ip_address: string;
  port: number;
  stream_path: string;
  stream_url: string;
  effective_url_preview: string;
  username: string;
  password_set: boolean;
  is_enabled: boolean;
  display_order: number;
  last_status: 'online' | 'offline' | 'untested' | string;
  last_checked_at: string;
  last_message: string;
}

interface DiscoveredDevice {
  ip_address: string;
  open_ports: Array<{ port: number; protocol: string; label: string }>;
  onvif_detected: boolean;
  suggested_brand: string;
  suggested_stream_type: string;
  suggested_port: number;
  suggested_stream_path: string;
  already_added: boolean;
}

interface CamerasGlobalConfig {
  cameras_enabled: boolean;
  cameras_subnet: string;
  cameras_default_layout: string;
  cameras_refresh_ms: number;
  cameras_show_timestamps: boolean;
}

interface CameraFormState {
  id: number | null;
  name: string;
  location: string;
  brand: string;
  stream_type: string;
  ip_address: string;
  port: number;
  stream_path: string;
  stream_url: string;
  username: string;
  password: string;
  password_set: boolean;
  clear_password: boolean;
  is_enabled: boolean;
}

interface Props {
  canEdit: boolean;
  resetSignal: number;
  onDirtyChange: (dirty: boolean) => void;
}

const EMPTY_GLOBAL: CamerasGlobalConfig = {
  cameras_enabled: true,
  cameras_subnet: '',
  cameras_default_layout: 'auto',
  cameras_refresh_ms: 1500,
  cameras_show_timestamps: true,
};

const EMPTY_FORM: CameraFormState = {
  id: null,
  name: '',
  location: '',
  brand: 'hikvision',
  stream_type: 'rtsp',
  ip_address: '',
  port: 554,
  stream_path: '/Streaming/Channels/102',
  stream_url: '',
  username: 'admin',
  password: '',
  password_set: false,
  clear_password: false,
  is_enabled: true,
};

const inputStyle = {
  width: '100%',
  padding: '9px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
  fontSize: 13,
};

const labelStyle = {
  fontWeight: 600 as const,
  marginBottom: 5,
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

export default function CamerasSettingsPanel({ canEdit, resetSignal, onDirtyChange }: Props) {
  const { t } = useTranslations();

  const [loading, setLoading] = useState(true);
  const [globalCfg, setGlobalCfg] = useState<CamerasGlobalConfig>(EMPTY_GLOBAL);
  const [savedGlobal, setSavedGlobal] = useState<CamerasGlobalConfig>(EMPTY_GLOBAL);
  const savedGlobalRef = useRef<CamerasGlobalConfig>(EMPTY_GLOBAL);

  const [localIp, setLocalIp] = useState('');
  const [detectedSubnet, setDetectedSubnet] = useState('192.168.1.0/24');
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);
  const [roleSlug, setRoleSlug] = useState('master');
  const [presets, setPresets] = useState<Record<string, CameraBrandPreset>>({});
  const [cameras, setCameras] = useState<LabCameraItem[]>([]);

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<{
    subnet: string;
    scanned_hosts: number;
    duration_ms: number;
    devices: DiscoveredDevice[];
  } | null>(null);

  const [form, setForm] = useState<CameraFormState>(EMPTY_FORM);
  const [savingCam, setSavingCam] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [previewCamId, setPreviewCamId] = useState<number | null>(null);
  const [previewTick, setPreviewTick] = useState(0);

  const loadConfig = useCallback(async () => {
    try {
      const res = await apiFetch('/api/cameras/config');
      if (!res.ok) throw new Error('Failed to load camera config');
      const data = await res.json();
      const nextGlobal: CamerasGlobalConfig = {
        cameras_enabled: data.cameras_enabled !== false,
        cameras_subnet: data.cameras_subnet || data.detected_subnet || '',
        cameras_default_layout: data.cameras_default_layout || 'auto',
        cameras_refresh_ms: Number(data.cameras_refresh_ms || 1500),
        cameras_show_timestamps: data.cameras_show_timestamps !== false,
      };
      savedGlobalRef.current = nextGlobal;
      setGlobalCfg(nextGlobal);
      setSavedGlobal(nextGlobal);
      setLocalIp(data.local_ip || '');
      setDetectedSubnet(data.detected_subnet || '192.168.1.0/24');
      setFfmpegAvailable(Boolean(data.ffmpeg_available));
      setRoleSlug(data.role_slug || 'master');
      setPresets(data.brand_presets || {});
      setCameras(Array.isArray(data.cameras) ? data.cameras : []);
    } catch {
      // handled silently if permission restricted
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (resetSignal > 0) {
      setGlobalCfg(savedGlobalRef.current);
    }
  }, [resetSignal]);

  const isDirty = useMemo(() => {
    return (
      globalCfg.cameras_enabled !== savedGlobal.cameras_enabled ||
      globalCfg.cameras_subnet !== savedGlobal.cameras_subnet ||
      globalCfg.cameras_default_layout !== savedGlobal.cameras_default_layout ||
      Number(globalCfg.cameras_refresh_ms) !== Number(savedGlobal.cameras_refresh_ms) ||
      globalCfg.cameras_show_timestamps !== savedGlobal.cameras_show_timestamps
    );
  }, [globalCfg, savedGlobal]);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  async function handleSaveGlobal() {
    if (!canEdit) return;
    setSavingGlobal(true);
    try {
      const res = await apiFetch('/api/cameras/config', {
        method: 'POST',
        body: JSON.stringify(globalCfg),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(data.error || t('cameras.save_failed', 'Failed to save camera settings.'), 'error');
        return;
      }
      const persisted: CamerasGlobalConfig = {
        cameras_enabled: data.cameras_enabled !== false,
        cameras_subnet: data.cameras_subnet || globalCfg.cameras_subnet,
        cameras_default_layout: data.cameras_default_layout || 'auto',
        cameras_refresh_ms: Number(data.cameras_refresh_ms || 1500),
        cameras_show_timestamps: data.cameras_show_timestamps !== false,
      };
      savedGlobalRef.current = persisted;
      setGlobalCfg(persisted);
      setSavedGlobal(persisted);
      window.showAlert?.(t('cameras.settings_saved', 'Camera wall settings saved!'), 'success');
      if (typeof (window as unknown as { applyGlobalSettings?: () => Promise<void> }).applyGlobalSettings === 'function') {
        await (window as unknown as { applyGlobalSettings: () => Promise<void> }).applyGlobalSettings();
      }
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSavingGlobal(false);
    }
  }

  async function handleDiscover() {
    if (!canEdit) return;
    setScanning(true);
    try {
      const res = await apiFetch('/api/cameras/discover', {
        method: 'POST',
        body: JSON.stringify({ subnet: globalCfg.cameras_subnet || detectedSubnet }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(data.error || t('cameras.scan_failed', 'Wi-Fi network scan failed.'), 'error');
        return;
      }
      setScanResult({
        subnet: data.subnet || globalCfg.cameras_subnet,
        scanned_hosts: Number(data.scanned_hosts || 0),
        duration_ms: Number(data.duration_ms || 0),
        devices: Array.isArray(data.devices) ? data.devices : [],
      });
      const foundCount = Array.isArray(data.devices) ? data.devices.length : 0;
      window.showAlert?.(
        foundCount > 0
          ? t('cameras.scan_found', 'Found {n} potential camera device(s) on your Wi-Fi network.').replace('{n}', String(foundCount))
          : t('cameras.scan_none', 'Scan finished — no open camera ports detected automatically. You can still add a camera manually by IP.'),
        foundCount > 0 ? 'success' : 'info'
      );
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setScanning(false);
    }
  }

  function applyBrandPreset(brandKey: string) {
    const preset = presets[brandKey];
    setForm((prev) => ({
      ...prev,
      brand: brandKey,
      ...(preset
        ? {
            stream_type: preset.stream_type,
            port: preset.port,
            stream_path: preset.stream_path,
          }
        : {}),
    }));
  }

  function fillFromDiscovered(dev: DiscoveredDevice) {
    setForm({
      ...EMPTY_FORM,
      name: `Camera ${dev.ip_address.split('.').pop() || ''}`.trim(),
      brand: dev.suggested_brand || 'generic_rtsp',
      stream_type: dev.suggested_stream_type || 'rtsp',
      ip_address: dev.ip_address,
      port: dev.suggested_port || 554,
      stream_path: dev.suggested_stream_path || '/stream1',
      username: 'admin',
      is_enabled: true,
    });
  }

  function startEditCamera(cam: LabCameraItem) {
    setForm({
      id: cam.id,
      name: cam.name,
      location: cam.location,
      brand: cam.brand || 'generic_rtsp',
      stream_type: cam.stream_type || 'rtsp',
      ip_address: cam.ip_address || '',
      port: cam.port || 554,
      stream_path: cam.stream_path || '',
      stream_url: cam.stream_url || '',
      username: cam.username || '',
      password: '',
      password_set: cam.password_set,
      clear_password: false,
      is_enabled: cam.is_enabled,
    });
  }

  async function handleSaveCamera(e: FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    if (!form.name.trim()) {
      window.showAlert?.(t('cameras.name_required', 'Please enter a camera name.'), 'warn');
      return;
    }
    if (!form.ip_address.trim() && !form.stream_url.trim()) {
      window.showAlert?.(t('cameras.ip_or_url_required', 'Enter the camera IP address on your Wi-Fi router or a full Stream URL.'), 'warn');
      return;
    }

    setSavingCam(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        location: form.location.trim(),
        brand: form.brand,
        stream_type: form.stream_type,
        ip_address: form.ip_address.trim(),
        port: Number(form.port) || 554,
        stream_path: form.stream_path.trim(),
        stream_url: form.stream_url.trim(),
        username: form.username.trim(),
        is_enabled: form.is_enabled,
      };
      if (form.clear_password) {
        payload.clear_password = true;
      } else if (form.password) {
        payload.password = form.password;
      }

      const url = form.id ? `/api/cameras/${form.id}` : '/api/cameras';
      const method = form.id ? 'PUT' : 'POST';
      const res = await apiFetch(url, { method, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert?.(data.error || t('cameras.cam_save_failed', 'Failed to save camera.'), 'error');
        return;
      }
      window.showAlert?.(
        form.id
          ? t('cameras.cam_updated', 'Camera updated!')
          : t('cameras.cam_added', 'Camera added to Wi-Fi monitor wall!'),
        'success'
      );
      setForm(EMPTY_FORM);
      await loadConfig();
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSavingCam(false);
    }
  }

  async function handleToggleCameraEnabled(cam: LabCameraItem) {
    if (!canEdit) return;
    try {
      const res = await apiFetch(`/api/cameras/${cam.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_enabled: !cam.is_enabled }),
      });
      if (res.ok) {
        const data = await res.json();
        setCameras((prev) => prev.map((c) => (c.id === cam.id ? data.camera : c)));
      }
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    }
  }

  async function handleTestCamera(cam: LabCameraItem) {
    setTestingId(cam.id);
    try {
      const res = await apiFetch(`/api/cameras/${cam.id}/test`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (data.camera) {
        setCameras((prev) => prev.map((c) => (c.id === cam.id ? data.camera : c)));
      }
      if (res.ok && data.success) {
        window.showAlert?.(`✅ ${cam.name}: ${data.message || 'Online'}`, 'success');
      } else {
        window.showAlert?.(`❌ ${cam.name}: ${data.message || data.error || 'Unreachable'}`, 'error');
      }
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleDeleteCamera(cam: LabCameraItem) {
    if (!canEdit) return;
    if (!window.confirm(t('cameras.delete_confirm', `Remove camera "${cam.name}"?`))) return;
    try {
      const res = await apiFetch(`/api/cameras/${cam.id}`, { method: 'DELETE' });
      if (res.ok) {
        setCameras((prev) => prev.filter((c) => c.id !== cam.id));
        if (form.id === cam.id) setForm(EMPTY_FORM);
        if (previewCamId === cam.id) setPreviewCamId(null);
        window.showAlert?.(t('cameras.cam_deleted', 'Camera removed.'), 'success');
      }
    } catch {
      window.showAlert?.(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    }
  }

  async function handleMoveCamera(index: number, delta: number) {
    if (!canEdit) return;
    const target = index + delta;
    if (target < 0 || target >= cameras.length) return;
    const reordered = [...cameras];
    const [item] = reordered.splice(index, 1);
    reordered.splice(target, 0, item);
    setCameras(reordered);
    try {
      await apiFetch('/api/cameras/reorder', {
        method: 'POST',
        body: JSON.stringify({ ids: reordered.map((c) => c.id) }),
      });
    } catch {
      loadConfig();
    }
  }

  function openCameraWall() {
    window.open(`/${roleSlug}/cameras`, '_blank', 'noopener');
  }

  function openManageAccess() {
    window.showTab?.('security');
    window.dispatchEvent(new CustomEvent('lab:open-security-users'));
  }

  const enabledCount = cameras.filter((c) => c.is_enabled).length;
  const onlineCount = cameras.filter((c) => c.last_status === 'online').length;
  const currentPreset = presets[form.brand];

  const constructedPreviewUrl = useMemo(() => {
    if (form.stream_url.trim()) return form.stream_url.trim();
    if (!form.ip_address.trim()) return '';
    const scheme = form.stream_type === 'rtsp' ? 'rtsp' : 'http';
    const path = form.stream_path.trim()
      ? form.stream_path.trim().startsWith('/')
        ? form.stream_path.trim()
        : `/${form.stream_path.trim()}`
      : '';
    return `${scheme}://${form.ip_address.trim()}:${form.port || 554}${path}`;
  }, [form.stream_url, form.ip_address, form.stream_type, form.port, form.stream_path]);

  if (loading) {
    return (
      <div style={{ ...cardStyle, textAlign: 'center', color: 'var(--muted)', padding: 36 }}>
        {t('cameras.loading', 'Loading Wi-Fi camera configuration...')}
      </div>
    );
  }

  return (
    <div>
      {/* 1. HERO STATUS BANNER */}
      <div
        style={{
          ...cardStyle,
          background:
            'linear-gradient(135deg, rgba(14, 165, 233, 0.14) 0%, rgba(45, 212, 191, 0.08) 55%, var(--subpanel-bg) 100%)',
          border: '1px solid var(--border-strong)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 14 }}>
          <div style={{ maxWidth: 640 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
              <h3 style={{ margin: 0, color: 'var(--text)', fontSize: 18 }}>
                📹 {t('cameras.panel_title', 'Wi-Fi Router Cameras & Split-Screen Monitor')}
              </h3>
              <span
                className="pill"
                style={{
                  background: globalCfg.cameras_enabled ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.16)',
                  color: globalCfg.cameras_enabled ? 'var(--ok)' : 'var(--danger)',
                  border: `1px solid ${globalCfg.cameras_enabled ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                  fontWeight: 700,
                }}
              >
                {globalCfg.cameras_enabled
                  ? `● ${t('cameras.status_enabled', 'Active')}`
                  : `○ ${t('cameras.status_disabled', 'Disabled')}`}
              </span>
              <span
                className="pill"
                style={{
                  background: ffmpegAvailable ? 'var(--accent-soft)' : 'rgba(244,184,96,0.16)',
                  color: ffmpegAvailable ? 'var(--teal)' : 'var(--warn)',
                  border: '1px solid var(--border-strong)',
                  fontSize: 11.5,
                }}
              >
                {ffmpegAvailable
                  ? `✓ ${t('cameras.rtsp_ready', 'RTSP Live Engine Ready')}`
                  : `⚠ ${t('cameras.rtsp_missing', 'Install ffmpeg for RTSP streams')}`}
              </span>
            </div>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13, lineHeight: 1.55 }}>
              {t(
                'cameras.panel_desc',
                'Connect IP cameras on your local Wi-Fi router (Hikvision, Dahua, TP-Link Tapo, EZVIZ, Reolink, Phone IP Webcam, or ESP32-CAM) and display them in a separate auto-split live monitor window. Grant user/admin access anytime from Security → Manage Access.'
              )}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 12, fontSize: 12, color: 'var(--muted)' }}>
              <span>
                🌐 {t('cameras.server_wifi_ip', 'Server Wi-Fi IP')}:{' '}
                <strong style={{ color: 'var(--text)', fontFamily: 'monospace' }}>{localIp || '—'}</strong>
              </span>
              <span>
                📷 {t('cameras.total_configured', 'Configured')}:{' '}
                <strong style={{ color: 'var(--text)' }}>{cameras.length}</strong>
              </span>
              <span>
                🖥️ {t('cameras.displaying_on_wall', 'Enabled on Split Wall')}:{' '}
                <strong style={{ color: 'var(--teal)' }}>{enabledCount}</strong>
              </span>
              <span>
                ✅ {t('cameras.verified_online', 'Verified Online')}:{' '}
                <strong style={{ color: 'var(--ok)' }}>{onlineCount}</strong>
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              onClick={openCameraWall}
              style={{ padding: '10px 18px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              🖥️ {t('cameras.open_live_wall', 'Open Live Split-Screen Window ↗')}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={openManageAccess}
              style={{ padding: '7px 14px', fontSize: 12 }}
            >
              🔐 {t('cameras.manage_access_btn', 'Manage User / Admin Camera Access')}
            </button>
          </div>
        </div>
      </div>

      {/* 2. GLOBAL SPLIT-WALL & WI-FI ROUTER SETTINGS */}
      <div style={cardStyle}>
        <h4 style={{ margin: '0 0 12px', color: 'var(--text)', fontSize: 15 }}>
          ⚙️ {t('cameras.global_settings_title', 'Split-Screen Wall & Wi-Fi Router Settings')}
        </h4>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14, marginBottom: 14 }}>
          <div>
            <label style={labelStyle}>{t('cameras.wifi_subnet_label', 'Wi-Fi Router Subnet (CIDR)')}</label>
            <input
              type="text"
              style={{ ...inputStyle, fontFamily: 'monospace' }}
              placeholder={detectedSubnet}
              value={globalCfg.cameras_subnet}
              disabled={!canEdit}
              onChange={(e) => setGlobalCfg((prev) => ({ ...prev, cameras_subnet: e.target.value }))}
            />
          </div>

          <div>
            <label style={labelStyle}>{t('cameras.default_layout_label', 'Default Split Window Layout')}</label>
            <select
              style={inputStyle}
              value={globalCfg.cameras_default_layout}
              disabled={!canEdit}
              onChange={(e) => setGlobalCfg((prev) => ({ ...prev, cameras_default_layout: e.target.value }))}
            >
              <option value="auto">{t('cameras.layout_auto', 'Auto-Split by Camera Count (Recommended)')}</option>
              <option value="1x1">1 × 1 (Single Focus)</option>
              <option value="2x1">2 × 1 (Side by Side)</option>
              <option value="2x2">2 × 2 (Quad Split)</option>
              <option value="3x2">3 × 2 (6 Cameras)</option>
              <option value="3x3">3 × 3 (9 Cameras)</option>
            </select>
          </div>

          <div>
            <label style={labelStyle}>{t('cameras.refresh_ms_label', 'Snapshot Refresh Rate (ms)')}</label>
            <input
              type="number"
              min={400}
              max={30000}
              step={100}
              style={inputStyle}
              value={globalCfg.cameras_refresh_ms}
              disabled={!canEdit}
              onChange={(e) =>
                setGlobalCfg((prev) => ({ ...prev, cameras_refresh_ms: Number(e.target.value) || 1500 }))
              }
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 22, marginBottom: 14 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}>
            <input
              type="checkbox"
              checked={globalCfg.cameras_enabled}
              disabled={!canEdit}
              onChange={(e) => setGlobalCfg((prev) => ({ ...prev, cameras_enabled: e.target.checked }))}
              style={{ width: 16, height: 16, margin: 0 }}
            />
            <span>{t('cameras.enable_system', 'Enable Live Camera Wall & Topbar Button for Authorized Users')}</span>
          </label>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}>
            <input
              type="checkbox"
              checked={globalCfg.cameras_show_timestamps}
              disabled={!canEdit}
              onChange={(e) => setGlobalCfg((prev) => ({ ...prev, cameras_show_timestamps: e.target.checked }))}
              style={{ width: 16, height: 16, margin: 0 }}
            />
            <span>{t('cameras.show_timestamps', 'Overlay Live Clock Timestamp on Feeds')}</span>
          </label>
        </div>

        <div className="settings-save-bar">
          <div style={{ fontSize: 12.5 }}>
            {!canEdit ? (
              <span style={{ color: 'var(--warn)' }}>
                {t('settings.no_settings_permission', 'You do not have permission to change settings.')}
              </span>
            ) : isDirty ? (
              <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
                ● {t('settings.unsaved_edits', 'You have unsaved edits in this tab')}
              </span>
            ) : (
              <span style={{ color: 'var(--muted)' }}>
                ✓ {t('settings.all_saved', 'All changes in this tab are saved')}
              </span>
            )}
          </div>
          <button
            type="button"
            className={isDirty && canEdit ? 'btn' : 'btn ghost'}
            disabled={!canEdit || savingGlobal || !isDirty}
            onClick={handleSaveGlobal}
            style={{ padding: '9px 20px', fontWeight: 700 }}
          >
            💾 {savingGlobal ? t('whatsapp.saving', 'Saving...') : t('cameras.save_settings', 'Save Camera Settings')}
          </button>
        </div>
      </div>

      {/* 3. WI-FI ROUTER AUTO-DISCOVERY */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h4 style={{ margin: '0 0 4px', color: 'var(--text)', fontSize: 15 }}>
              📡 {t('cameras.discover_title', 'Auto-Discover Cameras on Same Wi-Fi Router')}
            </h4>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
              {t(
                'cameras.discover_desc',
                'Scans your Wi-Fi router subnet using ONVIF WS-Discovery and standard camera ports (RTSP 554, MJPEG 8080/8081, ESP32 81, Hikvision 8000, Dahua 37777).'
              )}
            </p>
          </div>
          <button
            type="button"
            className="btn"
            disabled={!canEdit || scanning}
            onClick={handleDiscover}
            style={{ padding: '9px 16px', fontWeight: 700 }}
          >
            {scanning
              ? `⏳ ${t('cameras.scanning', 'Scanning Wi-Fi Router...')}`
              : `📡 ${t('cameras.scan_now', 'Scan Wi-Fi Network')}`}
          </button>
        </div>

        {scanResult && (
          <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: 'var(--bg-2)', border: '1px solid var(--border)' }}>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
              {t('cameras.scan_summary', 'Scanned {hosts} IP addresses in {subnet} ({ms}ms)')
                .replace('{hosts}', String(scanResult.scanned_hosts))
                .replace('{subnet}', scanResult.subnet)
                .replace('{ms}', String(scanResult.duration_ms))}
            </div>
            {scanResult.devices.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                {t('cameras.scan_empty', 'No camera ports responded automatically. Make sure cameras are powered on, connected to the same Wi-Fi router, and RTSP/ONVIF is enabled in the camera app.')}
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {scanResult.devices.map((dev) => (
                  <div
                    key={dev.ip_address}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 10,
                      padding: '9px 12px',
                      borderRadius: 9,
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <code style={{ fontWeight: 700, color: 'var(--teal)', fontSize: 13 }}>{dev.ip_address}</code>
                      {dev.onvif_detected && (
                        <span className="pill" style={{ background: 'rgba(16,185,129,0.16)', color: 'var(--ok)', fontSize: 11 }}>
                          ONVIF
                        </span>
                      )}
                      {dev.open_ports.map((p) => (
                        <span
                          key={p.port}
                          className="pill"
                          style={{ background: 'var(--bg-2)', color: 'var(--muted)', border: '1px solid var(--border)', fontSize: 11 }}
                        >
                          :{p.port} ({p.label})
                        </span>
                      ))}
                    </div>
                    {dev.already_added ? (
                      <span style={{ fontSize: 12, color: 'var(--ok)', fontWeight: 600 }}>✓ {t('cameras.already_added', 'Already Added')}</span>
                    ) : (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 12px', fontSize: 12 }}
                        onClick={() => fillFromDiscovered(dev)}
                      >
                        ➕ {t('cameras.use_discovered', 'Add This Camera')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. ADD / EDIT CAMERA FORM */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h4 style={{ margin: 0, color: 'var(--text)', fontSize: 15 }}>
            {form.id
              ? `✏️ ${t('cameras.edit_camera_title', 'Edit Camera')}: ${form.name}`
              : `➕ ${t('cameras.add_camera_title', 'Add Wi-Fi IP Camera')}`}
          </h4>
          {form.id && (
            <button
              type="button"
              className="btn ghost"
              style={{ padding: '5px 12px', fontSize: 12 }}
              onClick={() => setForm(EMPTY_FORM)}
            >
              ✕ {t('actions.cancel', 'Cancel Edit')}
            </button>
          )}
        </div>

        <form onSubmit={handleSaveCamera}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={labelStyle}>{t('cameras.cam_name', 'Camera Name')} *</label>
              <input
                type="text"
                style={inputStyle}
                placeholder="e.g. Reception Desk"
                value={form.name}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              />
            </div>

            <div>
              <label style={labelStyle}>{t('cameras.cam_location', 'Room / Zone (Optional)')}</label>
              <input
                type="text"
                style={inputStyle}
                placeholder="e.g. Entrance / Sampling Room"
                value={form.location}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
              />
            </div>

            <div>
              <label style={labelStyle}>{t('cameras.cam_brand', 'Camera Brand Preset')}</label>
              <select
                style={inputStyle}
                value={form.brand}
                disabled={!canEdit}
                onChange={(e) => applyBrandPreset(e.target.value)}
              >
                {Object.entries(presets).map(([key, pr]) => (
                  <option key={key} value={key}>
                    {pr.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={labelStyle}>{t('cameras.stream_protocol', 'Stream Protocol')}</label>
              <select
                style={inputStyle}
                value={form.stream_type}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, stream_type: e.target.value }))}
              >
                <option value="rtsp">RTSP (Live Video via Server Proxy)</option>
                <option value="mjpeg">HTTP MJPEG (Direct Live Stream)</option>
                <option value="snapshot">HTTP JPEG Snapshot (Auto-Refresh)</option>
                <option value="iframe">Web UI / Embed Iframe URL</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 2fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={labelStyle}>{t('cameras.ip_address', 'Camera Wi-Fi IP Address')}</label>
              <input
                type="text"
                style={{ ...inputStyle, fontFamily: 'monospace' }}
                placeholder="192.168.1.50"
                value={form.ip_address}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, ip_address: e.target.value }))}
              />
            </div>
            <div>
              <label style={labelStyle}>{t('cameras.port', 'Port')}</label>
              <input
                type="number"
                min={1}
                max={65535}
                style={{ ...inputStyle, fontFamily: 'monospace' }}
                value={form.port}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, port: Number(e.target.value) || 554 }))}
              />
            </div>
            <div>
              <label style={labelStyle}>{t('cameras.stream_path', 'Stream Path')}</label>
              <input
                type="text"
                style={{ ...inputStyle, fontFamily: 'monospace' }}
                placeholder="/Streaming/Channels/102"
                value={form.stream_path}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, stream_path: e.target.value }))}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={labelStyle}>{t('cameras.username', 'Camera Username (Optional)')}</label>
              <input
                type="text"
                style={inputStyle}
                placeholder="admin"
                value={form.username}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))}
              />
            </div>
            <div>
              <label style={labelStyle}>{t('cameras.password', 'Camera Password (Optional)')}</label>
              <input
                type="password"
                style={inputStyle}
                placeholder={form.password_set ? '•••••••• (saved — leave blank to keep)' : 'Camera password / verification code'}
                value={form.password}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, password: e.target.value, clear_password: false }))}
              />
            </div>
            <div>
              <label style={labelStyle}>{t('cameras.custom_url', 'Full Stream URL Override (Optional)')}</label>
              <input
                type="text"
                style={{ ...inputStyle, fontFamily: 'monospace' }}
                placeholder="rtsp://192.168.1.50:554/stream1"
                value={form.stream_url}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, stream_url: e.target.value }))}
              />
            </div>
          </div>

          {currentPreset?.hint && (
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
              💡 <strong>{currentPreset.label}:</strong> {currentPreset.hint}
            </div>
          )}

          {constructedPreviewUrl && (
            <div
              style={{
                fontSize: 12,
                color: 'var(--teal)',
                background: 'var(--bg-2)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '7px 11px',
                fontFamily: 'monospace',
                marginBottom: 12,
                wordBreak: 'break-all',
              }}
            >
              🔗 {t('cameras.resolved_url', 'Stream URL')}: {constructedPreviewUrl}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}>
              <input
                type="checkbox"
                checked={form.is_enabled}
                disabled={!canEdit}
                onChange={(e) => setForm((p) => ({ ...p, is_enabled: e.target.checked }))}
                style={{ width: 16, height: 16, margin: 0 }}
              />
              <span>{t('cameras.include_in_wall', 'Display this camera in the split-screen monitor window')}</span>
            </label>

            <button type="submit" className="btn" disabled={!canEdit || savingCam} style={{ padding: '9px 20px', fontWeight: 700 }}>
              {savingCam
                ? t('whatsapp.saving', 'Saving...')
                : form.id
                  ? `💾 ${t('cameras.update_camera', 'Update Camera')}`
                  : `➕ ${t('cameras.add_camera', 'Add Camera')}`}
            </button>
          </div>
        </form>
      </div>

      {/* 5. CONFIGURED CAMERAS LIST */}
      <div style={{ ...cardStyle, marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
          <div>
            <h4 style={{ margin: 0, color: 'var(--text)', fontSize: 15 }}>
              🎥 {t('cameras.configured_list_title', 'Connected Cameras')} ({cameras.length})
            </h4>
            <p style={{ margin: '3px 0 0', color: 'var(--muted)', fontSize: 12 }}>
              {t(
                'cameras.split_hint',
                'The separate Cameras Monitor window automatically splits its screen to match the exact number of enabled cameras below.'
              )}
            </p>
          </div>
          {cameras.length > 0 && (
            <button type="button" className="btn ghost" style={{ fontSize: 12 }} onClick={openCameraWall}>
              🖥️ {t('cameras.launch_wall_count', 'Launch {n}-Camera Split View ↗').replace('{n}', String(enabledCount))}
            </button>
          )}
        </div>

        {cameras.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '28px 16px',
              borderRadius: 12,
              border: '1px dashed var(--border-strong)',
              color: 'var(--muted)',
              fontSize: 13,
            }}
          >
            {t('cameras.no_cameras_yet', 'No cameras added yet. Scan your Wi-Fi router above or add a camera IP address manually.')}
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {cameras.map((cam, idx) => {
              const statusColor =
                cam.last_status === 'online'
                  ? 'var(--ok)'
                  : cam.last_status === 'offline'
                    ? 'var(--danger)'
                    : 'var(--muted)';
              return (
                <div
                  key={cam.id}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--bg-2)',
                    border: `1px solid ${cam.is_enabled ? 'var(--border-strong)' : 'var(--border)'}`,
                    opacity: cam.is_enabled ? 1 : 0.72,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div style={{ minWidth: 220 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: 14.5, color: 'var(--text)' }}>
                          #{idx + 1} · {cam.name}
                        </span>
                        {cam.location && (
                          <span className="pill" style={{ background: 'var(--surface)', color: 'var(--muted)', fontSize: 11 }}>
                            📍 {cam.location}
                          </span>
                        )}
                        <span
                          className="pill"
                          style={{
                            background: 'var(--surface)',
                            color: statusColor,
                            border: `1px solid ${statusColor}`,
                            fontSize: 11,
                            fontWeight: 700,
                            textTransform: 'uppercase',
                          }}
                        >
                          ● {cam.last_status || 'untested'}
                        </span>
                        <span
                          className="pill"
                          style={{ background: 'var(--accent-soft)', color: 'var(--teal)', fontSize: 11, textTransform: 'uppercase' }}
                        >
                          {cam.stream_type}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--muted)', fontFamily: 'monospace', marginTop: 5, wordBreak: 'break-all' }}>
                        {cam.effective_url_preview || `${cam.ip_address}:${cam.port}`}
                        {cam.username ? ` · user: ${cam.username}` : ''}
                      </div>
                      {cam.last_message && (
                        <div style={{ fontSize: 11.5, color: statusColor, marginTop: 4 }}>
                          {cam.last_message}
                          {cam.last_checked_at ? ` (${cam.last_checked_at})` : ''}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 10px', fontSize: 12 }}
                        disabled={!canEdit}
                        onClick={() => handleToggleCameraEnabled(cam)}
                      >
                        {cam.is_enabled ? `👁️ ${t('cameras.enabled_btn', 'Displaying')}` : `🚫 ${t('cameras.hidden_btn', 'Hidden')}`}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 10px', fontSize: 12 }}
                        disabled={testingId === cam.id}
                        onClick={() => handleTestCamera(cam)}
                      >
                        {testingId === cam.id ? '⏳' : '📡'} {t('cameras.test_btn', 'Test')}
                      </button>
                      {cam.stream_type !== 'iframe' && (
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '5px 10px', fontSize: 12 }}
                          onClick={() => {
                            if (previewCamId === cam.id) {
                              setPreviewCamId(null);
                            } else {
                              setPreviewCamId(cam.id);
                              setPreviewTick((n) => n + 1);
                            }
                          }}
                        >
                          🖼️ {t('cameras.preview_btn', 'Preview')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 9px', fontSize: 12 }}
                        disabled={!canEdit || idx === 0}
                        onClick={() => handleMoveCamera(idx, -1)}
                        title="Move Up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 9px', fontSize: 12 }}
                        disabled={!canEdit || idx === cameras.length - 1}
                        onClick={() => handleMoveCamera(idx, 1)}
                        title="Move Down"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 10px', fontSize: 12 }}
                        disabled={!canEdit}
                        onClick={() => startEditCamera(cam)}
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '5px 10px', fontSize: 12, color: 'var(--danger)' }}
                        disabled={!canEdit}
                        onClick={() => handleDeleteCamera(cam)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>

                  {previewCamId === cam.id && (
                    <div
                      style={{
                        marginTop: 12,
                        padding: 10,
                        borderRadius: 10,
                        background: '#050a12',
                        border: '1px solid var(--border-strong)',
                        textAlign: 'center',
                      }}
                    >
                      <img
                        src={`/api/cameras/${cam.id}/snapshot?t=${previewTick}`}
                        alt={cam.name}
                        style={{ maxWidth: '100%', maxHeight: 260, borderRadius: 8, display: 'inline-block' }}
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                      />
                      <div style={{ marginTop: 8, display: 'flex', justifyContent: 'center', gap: 8 }}>
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() => setPreviewTick((n) => n + 1)}
                        >
                          🔄 {t('cameras.refresh_preview', 'Refresh Frame')}
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() => setPreviewCamId(null)}
                        >
                          ✕ {t('actions.close', 'Close')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
