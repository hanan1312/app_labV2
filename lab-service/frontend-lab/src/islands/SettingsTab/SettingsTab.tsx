import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import ClockInOutSettingsPanel from './ClockInOutSettingsPanel';
import CamerasSettingsPanel from './CamerasSettingsPanel';

interface LabSettings {
  theme: string;
  lab_name: string;
  lab_subtitle: string;
  require_results_approval: boolean;
  logo_path: string;
  cover_path: string;
  signature_path: string;
  signature_title: string;
  show_report_background: boolean;
  show_logo_on_report: boolean;
  lab_director: string;
  doctor_qualification: string;
  doctor_reg_no: string;
  tech_name: string;
  tech_qualification: string;
  tech_institute: string;
  lab_phone: string;
  lab_email: string;
  lab_address: string;
  social_facebook: string;
  social_instagram: string;
  social_twitter: string;
  report_footer_note: string;
  smtp_provider: string;
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  smtp_password_set: boolean;
  smtp_from: string;
  smtp_ssl: boolean;
  gdrive_backup_enabled: boolean;
  gdrive_backup_frequency: string;
  gdrive_client_id: string;
  gdrive_client_secret_set: boolean;
  gdrive_refresh_token_set: boolean;
  gdrive_folder_id: string;
  gdrive_last_backup_at: string;
  gdrive_last_backup_status: string;
  gdrive_last_backup_message: string;
  gdrive_next_backup_at: string;
  master_ip_lock_enabled: boolean;
  master_ip_lock_mode: 'first_ip' | 'allowed_list';
  master_bound_ip: string;
  master_allowed_ips: string;
  current_client_ip: string;
  is_master: boolean;
}

type SettingsSubTab =
  | 'appearance'
  | 'identity'
  | 'report-branding'
  | 'results'
  | 'clock-in-out'
  | 'cameras'
  | 'email'
  | 'backup'
  | 'master-ip';

const EMPTY_SETTINGS: LabSettings = {
  theme: 'dark',
  lab_name: '',
  lab_subtitle: '',
  require_results_approval: false,
  logo_path: 'https://via.placeholder.com/100?text=Lab+Logo',
  cover_path:
    'https://images.unsplash.com/photo-1579154204601-01588f351e67?ixlib=rb-4.0.3&auto=format&fit=crop&w=1000&q=80',
  signature_path: 'https://via.placeholder.com/150x60?text=Signature',
  signature_title: '',
  show_report_background: true,
  show_logo_on_report: true,
  lab_director: '',
  doctor_qualification: '',
  doctor_reg_no: '',
  tech_name: '',
  tech_qualification: '',
  tech_institute: '',
  lab_phone: '',
  lab_email: '',
  lab_address: '',
  social_facebook: '',
  social_instagram: '',
  social_twitter: '',
  report_footer_note: '',
  smtp_provider: 'gmail',
  smtp_host: 'smtp.gmail.com',
  smtp_port: 587,
  smtp_user: '',
  smtp_password_set: false,
  smtp_from: '',
  smtp_ssl: false,
  gdrive_backup_enabled: false,
  gdrive_backup_frequency: '24h',
  gdrive_client_id: '',
  gdrive_client_secret_set: false,
  gdrive_refresh_token_set: false,
  gdrive_folder_id: '',
  gdrive_last_backup_at: '',
  gdrive_last_backup_status: '',
  gdrive_last_backup_message: '',
  gdrive_next_backup_at: '',
  master_ip_lock_enabled: false,
  master_ip_lock_mode: 'first_ip',
  master_bound_ip: '',
  master_allowed_ips: '',
  current_client_ip: '',
  is_master: false,
};

const SMTP_PRESETS: Record<string, { host: string; port: number; ssl: boolean; note: string }> = {
  gmail: { host: 'smtp.gmail.com', port: 587, ssl: false, note: 'Requires a Gmail App Password (2FA enabled).' },
  outlook: { host: 'smtp.office365.com', port: 587, ssl: false, note: 'Requires an Outlook/Microsoft App Password.' },
  other: { host: '', port: 587, ssl: false, note: 'Enter your custom SMTP server details.' },
};

interface ThemePaletteOption {
  id: string;
  nameKey: string;
  nameFallback: string;
  taglineKey: string;
  taglineFallback: string;
  modeLabel: string;
  previewBg: string;
  previewSidebar: string;
  previewCard: string;
  previewAccent: string;
  swatches: [string, string, string, string];
}

const THEME_PALETTES: ThemePaletteOption[] = [
  {
    id: 'midnight-teal',
    nameKey: 'settings.theme_midnight_name',
    nameFallback: 'Midnight Clinical',
    taglineKey: 'settings.theme_midnight_desc',
    taglineFallback: 'Obsidian navy glass with surgical cyan & luminous mint accents.',
    modeLabel: 'Dark',
    previewBg: 'linear-gradient(135deg, #06101e 0%, #0d2742 100%)',
    previewSidebar: '#0a192c',
    previewCard: 'rgba(14, 34, 58, 0.92)',
    previewAccent: 'linear-gradient(135deg, #0284c7, #2dd4bf)',
    swatches: ['#06101e', '#0e223a', '#0284c7', '#5eead4'],
  },
  {
    id: 'royal-obsidian',
    nameKey: 'settings.theme_royal_name',
    nameFallback: 'Royal Obsidian & Gold',
    taglineKey: 'settings.theme_royal_desc',
    taglineFallback: 'Smoked onyx charcoal paired with brushed champagne gold highlights.',
    modeLabel: 'Dark',
    previewBg: 'linear-gradient(135deg, #0d0e17 0%, #241d35 100%)',
    previewSidebar: '#141522',
    previewCard: 'rgba(27, 29, 46, 0.92)',
    previewAccent: 'linear-gradient(135deg, #b88435, #ebd08f)',
    swatches: ['#0d0e17', '#1b1d2e', '#c9973e', '#f3d79e'],
  },
  {
    id: 'emerald-noir',
    nameKey: 'settings.theme_emerald_name',
    nameFallback: 'Emerald Biotech',
    taglineKey: 'settings.theme_emerald_desc',
    taglineFallback: 'Deep pine-slate surfaces accented with calm biotech jade & emerald.',
    modeLabel: 'Dark',
    previewBg: 'linear-gradient(135deg, #051513 0%, #0d3630 100%)',
    previewSidebar: '#091f1c',
    previewCard: 'rgba(14, 43, 39, 0.92)',
    previewAccent: 'linear-gradient(135deg, #059669, #34d399)',
    swatches: ['#051513', '#0e2b27', '#0d9488', '#6ee7b7'],
  },
  {
    id: 'arctic-pearl',
    nameKey: 'settings.theme_arctic_name',
    nameFallback: 'Arctic Pearl',
    taglineKey: 'settings.theme_arctic_desc',
    taglineFallback: 'Crisp clinical alabaster & frosted white cards with sapphire-teal depth.',
    modeLabel: 'Light',
    previewBg: 'linear-gradient(135deg, #eef4f9 0%, #dceaf5 100%)',
    previewSidebar: '#ffffff',
    previewCard: 'rgba(255, 255, 255, 0.95)',
    previewAccent: 'linear-gradient(135deg, #0f766e, #0284c7)',
    swatches: ['#eef4f9', '#ffffff', '#0f766e', '#0284c7'],
  },
  {
    id: 'warm-ivory',
    nameKey: 'settings.theme_ivory_name',
    nameFallback: 'Champagne Ivory',
    taglineKey: 'settings.theme_ivory_desc',
    taglineFallback: 'Warm porcelain & linen tones accented with burgundy rose and burnished bronze.',
    modeLabel: 'Light',
    previewBg: 'linear-gradient(135deg, #f7f2ea 0%, #efe2d1 100%)',
    previewSidebar: '#fffdf9',
    previewCard: 'rgba(255, 253, 249, 0.96)',
    previewAccent: 'linear-gradient(135deg, #8b3a52, #c48436)',
    swatches: ['#f7f2ea', '#fffdf9', '#8b3a52', '#c48436'],
  },
];

const CUSTOM_THEME_IDS = new Set(THEME_PALETTES.map((p) => p.id));

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const textInputStyle = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
};

const fieldLabelStyle = {
  fontWeight: 600 as const,
  marginBottom: 6,
  display: 'block',
  color: 'var(--muted)',
  fontSize: 12,
};

const panelStyle = {
  marginBottom: 0,
  background: 'var(--subpanel-bg)',
  padding: 22,
  borderRadius: 14,
  border: '1px solid var(--border)',
};

const REPORT_BRANDING_FIELDS: Array<{ key: keyof LabSettings; labelKey: string; fallback: string; type?: string }> = [
  { key: 'lab_director', labelKey: 'settings.doctor_name', fallback: 'Doctor Name' },
  { key: 'doctor_qualification', labelKey: 'settings.doctor_qualification', fallback: 'Doctor Qualification' },
  { key: 'doctor_reg_no', labelKey: 'settings.doctor_reg_no', fallback: 'Doctor Reg. No.' },
  { key: 'tech_name', labelKey: 'settings.tech_name', fallback: 'Lab Technician Name' },
  { key: 'tech_qualification', labelKey: 'settings.tech_qualification', fallback: 'Technician Qualification' },
  { key: 'tech_institute', labelKey: 'settings.tech_institute', fallback: 'Technician Institute' },
  { key: 'lab_phone', labelKey: 'settings.lab_phone', fallback: 'Lab Phone', type: 'tel' },
  { key: 'lab_email', labelKey: 'settings.lab_email', fallback: 'Lab Email', type: 'email' },
];

const SUBTAB_FIELDS: Record<SettingsSubTab, Array<keyof LabSettings>> = {
  appearance: ['theme'],
  identity: ['lab_name', 'lab_subtitle', 'logo_path', 'show_logo_on_report', 'cover_path', 'show_report_background'],
  'report-branding': [
    'lab_director',
    'doctor_qualification',
    'doctor_reg_no',
    'tech_name',
    'tech_qualification',
    'tech_institute',
    'lab_phone',
    'lab_email',
    'lab_address',
    'social_facebook',
    'social_instagram',
    'social_twitter',
    'report_footer_note',
    'signature_path',
    'signature_title',
  ],
  results: ['require_results_approval'],
  'clock-in-out': [],
  cameras: [],
  email: ['smtp_provider', 'smtp_host', 'smtp_port', 'smtp_user', 'smtp_from', 'smtp_ssl'],
  backup: ['gdrive_backup_enabled', 'gdrive_backup_frequency', 'gdrive_client_id', 'gdrive_folder_id'],
  'master-ip': ['master_ip_lock_enabled', 'master_ip_lock_mode', 'master_bound_ip', 'master_allowed_ips'],
};

function normalizeVal(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

const VALID_SETTINGS_SUBTABS = new Set<SettingsSubTab>([
  'appearance',
  'identity',
  'report-branding',
  'results',
  'clock-in-out',
  'cameras',
  'email',
  'backup',
  'master-ip',
]);

export default function SettingsTab() {
  const { t } = useTranslations();
  const { user, isMaster: hookIsMaster } = useCurrentUser();

  const [activeSubTab, setActiveSubTab] = useState<SettingsSubTab>(() => {
    const fromUrl = typeof window.getInitialSubTab === 'function' ? window.getInitialSubTab('settings') : null;
    return fromUrl && VALID_SETTINGS_SUBTABS.has(fromUrl as SettingsSubTab)
      ? (fromUrl as SettingsSubTab)
      : 'appearance';
  });
  const [settings, setSettings] = useState<LabSettings>(EMPTY_SETTINGS);
  const [savedSnapshot, setSavedSnapshot] = useState<LabSettings>(EMPTY_SETTINGS);
  const savedSnapshotRef = useRef<LabSettings>(EMPTY_SETTINGS);
  const [loadError, setLoadError] = useState(false);
  const [savingTab, setSavingTab] = useState<SettingsSubTab | null>(null);
  const [coverFilename, setCoverFilename] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [testEmailTo, setTestEmailTo] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [gdriveClientSecret, setGdriveClientSecret] = useState('');
  const [gdriveRefreshToken, setGdriveRefreshToken] = useState('');
  const [testingGdrive, setTestingGdrive] = useState(false);
  const [backingUpGdrive, setBackingUpGdrive] = useState(false);
  const [customThemeEnabled, setCustomThemeEnabled] = useState(false);
  const [clockInOutDirty, setClockInOutDirty] = useState(false);
  const [clockInOutResetTick, setClockInOutResetTick] = useState(0);
  const [camerasDirty, setCamerasDirty] = useState(false);
  const [camerasResetTick, setCamerasResetTick] = useState(0);

  const isMaster = user ? hookIsMaster : settings.is_master;
  const canEdit = isMaster;

  useEffect(() => {
    if (!isMaster && activeSubTab !== 'appearance') {
      setActiveSubTab('appearance');
    }
  }, [isMaster, activeSubTab]);

  useEffect(() => {
    savedSnapshotRef.current = savedSnapshot;
  }, [savedSnapshot]);

  const resetUnsavedEdits = useCallback(() => {
    const snap = savedSnapshotRef.current;
    setSettings(snap);
    setSmtpPassword('');
    setGdriveClientSecret('');
    setGdriveRefreshToken('');
    setCoverFilename('');
    setClockInOutResetTick((n) => n + 1);
    setCamerasResetTick((n) => n + 1);
    setCustomThemeEnabled(Boolean(snap.theme && (CUSTOM_THEME_IDS.has(snap.theme) || snap.theme === 'light')));
    if (typeof window.applyThemeToDOM === 'function' && snap.theme) {
      window.applyThemeToDOM(snap.theme);
    }
  }, []);

  const selectSubTab = useCallback((tab: SettingsSubTab) => {
    setActiveSubTab(tab);
    if (typeof window.setSubTabUrl === 'function') {
      window.setSubTabUrl('settings', tab);
    }
  }, []);

  useEffect(() => {
    if (typeof window.setSubTabUrl === 'function') {
      window.setSubTabUrl('settings', activeSubTab, true);
    }
  }, [activeSubTab]);

  useEffect(() => {
    const onSubTab = (e: Event) => {
      const detail = (e as CustomEvent<{ tabName?: string; subtab?: string }>).detail;
      if (detail?.tabName === 'settings' && detail.subtab && VALID_SETTINGS_SUBTABS.has(detail.subtab as SettingsSubTab)) {
        setActiveSubTab(isMaster ? (detail.subtab as SettingsSubTab) : 'appearance');
      }
    };
    window.addEventListener('lab:subtab-changed', onSubTab);
    return () => window.removeEventListener('lab:subtab-changed', onSubTab);
  }, [isMaster]);

  // Automatically discard unsaved settings edits & theme previews whenever user leaves the Settings tab
  useEffect(() => {
    const onTabChanged = (e: Event) => {
      const tabName = (e as CustomEvent<{ tabName?: string }>).detail?.tabName;
      if (tabName && tabName !== 'settings') {
        resetUnsavedEdits();
      }
    };
    window.addEventListener('lab:tab-changed', onTabChanged);

    const settingsEl = document.getElementById('settings');
    let wasActive = Boolean(settingsEl?.classList.contains('active'));
    const observer = settingsEl
      ? new MutationObserver(() => {
          const isNowActive = settingsEl.classList.contains('active');
          if (wasActive && !isNowActive) {
            resetUnsavedEdits();
          }
          wasActive = isNowActive;
        })
      : null;
    if (settingsEl && observer) {
      observer.observe(settingsEl, { attributes: true, attributeFilter: ['class'] });
    }

    return () => {
      window.removeEventListener('lab:tab-changed', onTabChanged);
      observer?.disconnect();
    };
  }, [resetUnsavedEdits]);

  useEffect(() => {
    apiFetch('/api/lab/settings')
      .then((res) => {
        if (!res.ok) throw new Error('Failed to fetch settings');
        return res.json();
      })
      .then((data: Partial<LabSettings>) => {
        const merged: LabSettings = {
          ...EMPTY_SETTINGS,
          ...data,
          master_ip_lock_mode: data.master_ip_lock_mode === 'allowed_list' ? 'allowed_list' : 'first_ip',
        };
        savedSnapshotRef.current = merged;
        setSettings(merged);
        setSavedSnapshot(merged);
        if (merged.theme && (CUSTOM_THEME_IDS.has(merged.theme) || merged.theme === 'light')) {
          setCustomThemeEnabled(true);
        } else {
          setCustomThemeEnabled(false);
        }
      })
      .catch(() => setLoadError(true));
  }, []);

  function setField<K extends keyof LabSettings>(key: K, value: LabSettings[K]) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  function isSubTabDirty(tab: SettingsSubTab): boolean {
    const keys = SUBTAB_FIELDS[tab];
    for (const k of keys) {
      if (normalizeVal(settings[k]) !== normalizeVal(savedSnapshot[k])) {
        return true;
      }
    }
    if (tab === 'email' && smtpPassword.trim().length > 0) return true;
    if (tab === 'backup' && (gdriveClientSecret.trim().length > 0 || gdriveRefreshToken.trim().length > 0)) {
      return true;
    }
    return false;
  }

  const dirtyMap = useMemo(() => {
    return {
      appearance: isSubTabDirty('appearance'),
      identity: isSubTabDirty('identity'),
      'report-branding': isSubTabDirty('report-branding'),
      results: isSubTabDirty('results'),
      email: isSubTabDirty('email'),
      backup: isSubTabDirty('backup'),
      'master-ip': isSubTabDirty('master-ip'),
      'clock-in-out': clockInOutDirty,
      cameras: camerasDirty,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, savedSnapshot, smtpPassword, gdriveClientSecret, gdriveRefreshToken, clockInOutDirty, camerasDirty]);

  function previewTheme(themeId: string) {
    if (typeof window.applyThemeToDOM === 'function') {
      window.applyThemeToDOM(themeId);
    }
  }

  function handleToggleCustomTheme(enabled: boolean) {
    setCustomThemeEnabled(enabled);
    if (!enabled) {
      setField('theme', 'dark');
      previewTheme('dark');
    } else {
      const nextTheme = CUSTOM_THEME_IDS.has(settings.theme) ? settings.theme : 'midnight-teal';
      setField('theme', nextTheme);
      previewTheme(nextTheme);
    }
  }

  function handleSelectPalette(themeId: string) {
    setCustomThemeEnabled(true);
    setField('theme', themeId);
    previewTheme(themeId);
  }

  async function handleImagePicked(key: 'logo_path' | 'cover_path' | 'signature_path', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await fileToDataUrl(file);
    setField(key, dataUrl);
    if (key === 'cover_path') setCoverFilename(file.name);
  }

  async function handleSaveSubTab(tab: SettingsSubTab) {
    if (tab !== 'appearance' && !canEdit) return;
    if (tab === 'master-ip' && !isMaster) return;
    if (!isSubTabDirty(tab)) {
      window.showAlert(t('settings.no_changes_to_save', 'No new edits to save in this tab.'), 'info');
      return;
    }

    // Any logged-in user (regular user or Admin) can save their personal Appearance theme
    if (tab === 'appearance' && !canEdit) {
      setSavingTab(tab);
      try {
        const res = await apiFetch('/api/lab/settings/theme', {
          method: 'POST',
          body: JSON.stringify({ theme: settings.theme }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          window.showAlert(body.error || t('alerts.settings_save_failed', 'Failed to save appearance.'), 'error');
          return;
        }
        const savedTheme = body.theme || settings.theme;
        localStorage.setItem('theme', savedTheme);
        window.applyThemeToDOM?.(savedTheme);
        const nextSnap: LabSettings = { ...savedSnapshotRef.current, theme: savedTheme };
        savedSnapshotRef.current = nextSnap;
        setSavedSnapshot(nextSnap);
        setSettings((prev) => ({ ...prev, theme: savedTheme }));
        window.showAlert(t('alerts.appearance_saved_personal', 'Appearance preference saved!'), 'success');
      } catch {
        window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
      } finally {
        setSavingTab(null);
      }
      return;
    }

    setSavingTab(tab);
    try {
      const payload: Record<string, unknown> = {};
      for (const k of SUBTAB_FIELDS[tab]) {
        payload[k] = settings[k];
      }
      if (tab === 'email' && smtpPassword) {
        payload.smtp_password = smtpPassword;
      }
      if (tab === 'backup') {
        if (gdriveClientSecret) payload.gdrive_client_secret = gdriveClientSecret;
        if (gdriveRefreshToken) payload.gdrive_refresh_token = gdriveRefreshToken;
      }
      if (tab === 'master-ip' && settings.master_bound_ip === '' && savedSnapshot.master_bound_ip !== '') {
        payload.master_bound_ip_clear = true;
      }

      const res = await apiFetch('/api/lab/settings', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || t('alerts.settings_save_failed', 'Failed to save settings.'), 'error');
        return;
      }

      if (body.settings) {
        const updatedServer: LabSettings = {
          ...savedSnapshot,
          ...body.settings,
          master_ip_lock_mode: body.settings.master_ip_lock_mode === 'allowed_list' ? 'allowed_list' : 'first_ip',
        };
        // Only overwrite the saved fields in our live draft so unsaved edits in OTHER sub-tabs are preserved!
        setSavedSnapshot(updatedServer);
        setSettings((prev) => {
          const next = { ...prev };
          for (const k of SUBTAB_FIELDS[tab]) {
            (next as Record<string, unknown>)[k] = updatedServer[k];
          }
          next.smtp_password_set = updatedServer.smtp_password_set;
          next.gdrive_client_secret_set = updatedServer.gdrive_client_secret_set;
          next.gdrive_refresh_token_set = updatedServer.gdrive_refresh_token_set;
          next.gdrive_next_backup_at = updatedServer.gdrive_next_backup_at;
          next.current_client_ip = updatedServer.current_client_ip;
          return next;
        });
      } else {
        setSavedSnapshot((prev) => {
          const next = { ...prev };
          for (const k of SUBTAB_FIELDS[tab]) {
            (next as Record<string, unknown>)[k] = settings[k];
          }
          return next;
        });
      }

      if (tab === 'email' && smtpPassword) setSmtpPassword('');
      if (tab === 'backup') {
        if (gdriveClientSecret) setGdriveClientSecret('');
        if (gdriveRefreshToken) setGdriveRefreshToken('');
      }
      if (tab === 'appearance') {
        localStorage.setItem('theme', settings.theme);
      }

      window.showAlert(t('alerts.settings_saved_server', 'Settings saved to server!'), 'success');
      if (typeof window.applyGlobalSettings === 'function') {
        await window.applyGlobalSettings();
      }
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSavingTab(null);
    }
  }

  function handleProviderChange(provider: string) {
    setField('smtp_provider', provider);
    const preset = SMTP_PRESETS[provider];
    if (preset && provider !== 'other') {
      setField('smtp_host', preset.host);
      setField('smtp_port', preset.port);
      setField('smtp_ssl', preset.ssl);
    }
  }

  async function handleSendTestEmail() {
    if (!testEmailTo.trim()) {
      window.showAlert('Enter a recipient email address first.', 'warn');
      return;
    }
    setSendingTest(true);
    try {
      const res = await apiFetch('/api/lab/settings/test-email', {
        method: 'POST',
        body: JSON.stringify({ to_email: testEmailTo.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        window.showAlert(data.error || 'Failed to send test email.', 'error');
        return;
      }
      window.showAlert(data.message || 'Test email sent!', 'success');
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSendingTest(false);
    }
  }

  async function handleTestGdrive() {
    setTestingGdrive(true);
    try {
      const res = await apiFetch('/api/lab/settings/gdrive/test', {
        method: 'POST',
        body: JSON.stringify({
          gdrive_client_id: settings.gdrive_client_id,
          gdrive_folder_id: settings.gdrive_folder_id,
          ...(gdriveClientSecret ? { gdrive_client_secret: gdriveClientSecret } : {}),
          ...(gdriveRefreshToken ? { gdrive_refresh_token: gdriveRefreshToken } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(data.error || t('settings.gdrive_test_failed', 'Google Drive connection test failed.'), 'error');
        return;
      }
      window.showAlert(data.message || t('settings.gdrive_test_ok', 'Connected to Google Drive!'), 'success');
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setTestingGdrive(false);
    }
  }

  async function handleBackupNow() {
    setBackingUpGdrive(true);
    try {
      const res = await apiFetch('/api/lab/settings/gdrive/backup-now', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || t('settings.gdrive_backup_failed', 'Google Drive backup failed.');
        setSettings((prev) => ({
          ...prev,
          gdrive_last_backup_status: 'error',
          gdrive_last_backup_message: msg,
        }));
        window.showAlert(msg, 'error');
        return;
      }
      setSettings((prev) => ({
        ...prev,
        gdrive_last_backup_at: data.last_backup_at || prev.gdrive_last_backup_at,
        gdrive_last_backup_status: data.last_backup_status || 'success',
        gdrive_last_backup_message: data.last_backup_message || '',
        gdrive_next_backup_at: data.next_backup_at ?? prev.gdrive_next_backup_at,
      }));
      window.showAlert(
        data.last_backup_message || t('settings.gdrive_backup_ok', 'Database backed up to Google Drive!'),
        'success'
      );
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setBackingUpGdrive(false);
    }
  }

  function addCurrentIpToAllowedList() {
    const ip = (settings.current_client_ip || '').trim();
    if (!ip) return;
    const existing = settings.master_allowed_ips
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.includes(ip)) {
      existing.push(ip);
      setField('master_allowed_ips', existing.join(', '));
    }
  }

  if (loadError) {
    return <p style={{ color: 'var(--warn)', padding: 20 }}>Could not connect to database.</p>;
  }

  // Only Master sees the full Settings sub-tabs; Admins and all other users see Appearance only
  const tabs: Array<{ id: SettingsSubTab; icon: string; label: string }> = isMaster
    ? [
        { id: 'appearance', icon: '🎨', label: t('settings.subtab_appearance', 'Appearance') },
        { id: 'identity', icon: '🏥', label: t('settings.subtab_identity', 'Lab Identity') },
        { id: 'report-branding', icon: '📄', label: t('settings.subtab_report_branding', 'Report Branding') },
        { id: 'results', icon: '✅', label: t('settings.subtab_results', 'Results Workflow') },
        { id: 'clock-in-out', icon: '👆', label: t('settings.subtab_clock_in_out', 'Clock In / Out') },
        { id: 'cameras', icon: '📹', label: t('settings.subtab_cameras', 'Cameras') },
        { id: 'email', icon: '📧', label: t('settings.subtab_email', 'Email (SMTP)') },
        { id: 'backup', icon: '☁️', label: t('settings.subtab_backup', 'Database Backup') },
        { id: 'master-ip', icon: '🛡️', label: t('settings.subtab_master_ip', 'Master IP Lock') },
      ]
    : [{ id: 'appearance', icon: '🎨', label: t('settings.subtab_appearance', 'Appearance') }];

  function renderSubTabSaveBar(tab: SettingsSubTab, saveLabel: string) {
    const dirty = dirtyMap[tab];
    const isSaving = savingTab === tab;
    const allowed = tab === 'appearance' ? true : isMaster;
    return (
      <div className="settings-save-bar">
        <div style={{ fontSize: 12.5 }}>
          {!allowed ? (
            <span style={{ color: 'var(--warn)' }}>
              {t('settings.no_settings_permission', 'You do not have permission to change settings.')}
            </span>
          ) : dirty ? (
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
          className={dirty && allowed ? 'btn' : 'btn ghost'}
          disabled={!allowed || isSaving || !dirty}
          onClick={() => handleSaveSubTab(tab)}
          style={{
            padding: '10px 22px',
            fontWeight: 700,
          }}
        >
          💾 {isSaving ? t('whatsapp.saving', 'Saving...') : saveLabel}
        </button>
      </div>
    );
  }

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <h1>{t('settings.title', 'System Settings')}</h1>
        <p style={{ color: 'var(--muted)' }}>
          {t('settings.subtitle', 'Manage laboratory branding and visual interface')}
        </p>
      </div>

      {/* Sub-tab Navigation Bar */}
      <div className="settings-subtabs">
        {tabs.map((tab) => {
          const isActive = activeSubTab === tab.id;
          const isDirty = dirtyMap[tab.id];
          return (
            <button
              key={tab.id}
              type="button"
              className={`subtab-btn${isActive ? ' active' : ''}`}
              onClick={() => selectSubTab(tab.id)}
            >
              <span>{tab.icon}</span>
              <span>{tab.label}</span>
              {isDirty && (
                <span
                  className="subtab-dirty-dot"
                  title={t('settings.unsaved_edits', 'Unsaved edits')}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="settings-panel" style={{ padding: 20 }}>
        {/* ==================== SUB-TAB 1: APPEARANCE ==================== */}
        {activeSubTab === 'appearance' && (
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 8 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginBottom: 4 }}>
                  🎨 {t('settings.appearance_title', 'Appearance & Color Themes')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                  {t('settings.appearance_desc', 'Optional — keep the classic default look or choose one of 5 curated professional color palettes.')}
                </p>
              </div>
              {customThemeEnabled && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => handleToggleCustomTheme(false)}
                  style={{ fontSize: 12, padding: '6px 12px' }}
                >
                  ↺ {t('settings.theme_reset_btn', 'Reset to Default')}
                </button>
              )}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: 'var(--text)', margin: '12px 0 4px' }}>
              <input
                type="checkbox"
                checked={customThemeEnabled}
                onChange={(e) => handleToggleCustomTheme(e.target.checked)}
                style={{ width: 16, height: 16, margin: 0, padding: 0 }}
              />
              <span>{t('settings.theme_enable_custom', 'Enable Custom Color Palette (Optional)')}</span>
            </label>

            {customThemeEnabled && (
              <div className="theme-palette-grid">
                {THEME_PALETTES.map((palette) => {
                  const isActive =
                    settings.theme === palette.id ||
                    (settings.theme === 'light' && palette.id === 'arctic-pearl');
                  return (
                    <button
                      key={palette.id}
                      type="button"
                      className={`theme-palette-card${isActive ? ' active' : ''}`}
                      onClick={() => handleSelectPalette(palette.id)}
                    >
                      <div className="theme-mini-preview" style={{ background: palette.previewBg }}>
                        <div className="theme-mini-sidebar" style={{ background: palette.previewSidebar }}>
                          <div className="theme-mini-bar" style={{ background: palette.swatches[3], width: '90%' }} />
                          <div className="theme-mini-bar" style={{ background: palette.swatches[2], width: '70%' }} />
                          <div className="theme-mini-bar" style={{ background: palette.swatches[2], width: '80%', opacity: 0.4 }} />
                        </div>
                        <div className="theme-mini-content">
                          <div className="theme-mini-card" style={{ background: palette.previewCard }}>
                            <div className="theme-mini-bar" style={{ background: palette.swatches[2], width: '48%' }} />
                            <div className="theme-mini-pill" style={{ background: palette.previewAccent }} />
                          </div>
                          <div className="theme-mini-card" style={{ background: palette.previewCard, opacity: 0.85 }}>
                            <div className="theme-mini-bar" style={{ background: palette.swatches[3], width: '65%' }} />
                          </div>
                        </div>
                      </div>

                      <div className="theme-card-head">
                        <span className="theme-card-name">{t(palette.nameKey, palette.nameFallback)}</span>
                        {isActive && (
                          <span className="theme-active-badge">✓ {t('settings.theme_active', 'Active')}</span>
                        )}
                      </div>
                      <div className="theme-card-tagline">{t(palette.taglineKey, palette.taglineFallback)}</div>
                      <div className="theme-swatches">
                        {palette.swatches.map((hex, i) => (
                          <span key={i} className="theme-swatch-dot" style={{ background: hex }} title={hex} />
                        ))}
                        <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--muted)', fontWeight: 600 }}>
                          {palette.modeLabel}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {renderSubTabSaveBar('appearance', t('settings.save_appearance', 'Save Appearance'))}
          </div>
        )}

        {/* ==================== SUB-TAB 2: LAB IDENTITY & VISUAL ASSETS ==================== */}
        {activeSubTab === 'identity' && (
          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 6 }}>
              🏥 {t('settings.lab_identity', 'Lab Identity & Visual Branding')}
            </h3>
            <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0, marginBottom: 18 }}>
              {t('settings.lab_identity_desc', 'Live preview of your laboratory name, description, logo, and page background as they appear across the app and login screen.')}
            </p>

            {/* Live Brand + Cover Preview Banner */}
            <div
              className="identity-live-banner"
              style={{
                backgroundImage: settings.cover_path ? `url('${settings.cover_path}')` : undefined,
              }}
            >
              <div className="identity-live-banner-overlay" />
              <div className="identity-live-banner-content">
                <img src={settings.logo_path} alt="Lab Logo Preview" className="identity-live-logo" />
                <div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', lineHeight: 1.2 }}>
                    {settings.lab_name || 'Helix Lab'}
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--teal)', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', marginTop: 4 }}>
                    {settings.lab_subtitle || 'Pathological Analysis'}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    <span className="pill ok">{settings.show_logo_on_report ? '✓ Logo on Reports' : 'Logo Hidden on Reports'}</span>
                    <span className="pill info">{settings.show_report_background ? '✓ Cover on Reports' : 'Cover App-Only'}</span>
                  </div>
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16, marginBottom: 24 }}>
              <div>
                <label style={fieldLabelStyle}>{t('settings.lab_name', 'Lab Name')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="e.g. Helix Lab"
                  value={settings.lab_name}
                  onChange={(e) => setField('lab_name', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.lab_subtitle', 'Lab Subtitle / Description')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="e.g. Medical Analysis & Diagnostics"
                  value={settings.lab_subtitle}
                  onChange={(e) => setField('lab_subtitle', e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 24, paddingTop: 18, borderTop: '1px solid var(--border)', marginBottom: 18 }}>
              <div style={{ textAlign: 'center' }}>
                <div className="logo-preview-wrapper">
                  <img src={settings.logo_path} alt="Lab Logo" />
                </div>
                <label className="btn ghost" style={{ cursor: 'pointer', marginTop: 10, fontSize: 12, padding: '6px 12px', display: 'inline-block' }}>
                  {t('settings.change_logo', 'Change Logo')}
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImagePicked('logo_path', e)} />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10, fontSize: 13, color: 'var(--ok)', fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.show_logo_on_report}
                    onChange={(e) => setField('show_logo_on_report', e.target.checked)}
                    style={{ width: 'auto', flex: 'none', padding: 0, margin: 0 }}
                  />
                  <span>{t('settings.show_logo_on_report', 'Show this logo on generated reports')}</span>
                </label>
              </div>

              <div>
                <label style={{ fontWeight: 'bold', marginBottom: 10, display: 'block', color: 'var(--text)' }}>
                  {t('settings.cover', 'Cover')}
                </label>
                <div className="custom-file-input-group">
                  <input type="text" readOnly placeholder={t('settings.choose_file', 'Choose file')} value={coverFilename} />
                  <label className="browse-btn">
                    {t('settings.browse', 'Browse')}
                    <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImagePicked('cover_path', e)} />
                  </label>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize: 13, color: 'var(--ok)', fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.show_report_background}
                    onChange={(e) => setField('show_report_background', e.target.checked)}
                    style={{ width: 'auto', flex: 'none', padding: 0, margin: 0 }}
                  />
                  <span>{t('settings.show_report_background', 'Show this cover as a background on generated reports')}</span>
                </label>
                <div className="cover-image-container" style={{ marginTop: 14, maxHeight: 200, overflow: 'hidden', borderRadius: 8 }}>
                  <img src={settings.cover_path} alt="Cover Preview" />
                </div>
              </div>
            </div>

            {renderSubTabSaveBar('identity', t('settings.save_identity', 'Save Lab Identity'))}
          </div>
        )}

        {/* ==================== SUB-TAB 3: REPORT BRANDING & SIGNATURE ==================== */}
        {activeSubTab === 'report-branding' && (
          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 6 }}>
              📄 {t('settings.report_branding', 'Report Branding')}
            </h3>
            <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 16 }}>
              {t('settings.report_branding_hint', 'Shown on the header/footer of generated lab reports.')}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15, marginBottom: 24 }}>
              {REPORT_BRANDING_FIELDS.map(({ key, labelKey, fallback, type }, idx) => (
                <Fragment key={key}>
                  <div>
                    <label style={fieldLabelStyle}>{t(labelKey, fallback)}</label>
                    <input
                      type={type || 'text'}
                      style={textInputStyle}
                      value={(settings[key] as string) || ''}
                      onChange={(e) => setField(key, e.target.value as LabSettings[typeof key])}
                    />
                  </div>
                  {(idx === 2 || idx === 5) && <div />}
                </Fragment>
              ))}
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={fieldLabelStyle}>{t('settings.lab_address', 'Lab Address')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="e.g. 123 Street, City"
                  value={settings.lab_address || ''}
                  onChange={(e) => setField('lab_address', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_facebook', 'Facebook')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="facebook.com/yourlab"
                  value={settings.social_facebook || ''}
                  onChange={(e) => setField('social_facebook', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_instagram', 'Instagram')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="instagram.com/yourlab"
                  value={settings.social_instagram || ''}
                  onChange={(e) => setField('social_instagram', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_twitter', 'Twitter / X')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="x.com/yourlab"
                  value={settings.social_twitter || ''}
                  onChange={(e) => setField('social_twitter', e.target.value)}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={fieldLabelStyle}>{t('settings.report_footer_note', 'Report Footer Note')}</label>
                <textarea
                  rows={2}
                  style={{ ...textInputStyle, resize: 'vertical' }}
                  placeholder="e.g. This report is not valid for medical legal purpose."
                  value={settings.report_footer_note || ''}
                  onChange={(e) => setField('report_footer_note', e.target.value)}
                />
              </div>
            </div>

            <div style={{ textAlign: 'center', paddingTop: 20, borderTop: '1px solid var(--border)', marginBottom: 18 }}>
              <div className="logo-preview-wrapper">
                <img src={settings.signature_path} alt="Pathologist Signature" />
              </div>
              <p style={{ fontSize: 11, color: 'var(--muted)', margin: '6px 0 0' }}>
                {t('settings.signature_shown_note', 'Shown at the bottom-left of every generated report.')}
              </p>
              <label className="btn ghost" style={{ cursor: 'pointer', marginTop: 10, fontSize: 12, padding: '6px 12px', display: 'inline-block' }}>
                {t('settings.change_signature', 'Change Signature')}
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImagePicked('signature_path', e)} />
              </label>
              <div style={{ maxWidth: 320, margin: '12px auto 0', textAlign: 'left' }}>
                <label style={fieldLabelStyle}>{t('settings.signature_title', 'Signature Title')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="e.g. Consultant Pathologist"
                  value={settings.signature_title || ''}
                  onChange={(e) => setField('signature_title', e.target.value)}
                />
              </div>
            </div>

            {renderSubTabSaveBar('report-branding', t('settings.save_report_branding', 'Save Report Branding'))}
          </div>
        )}

        {/* ==================== SUB-TAB 4: RESULTS WORKFLOW ==================== */}
        {activeSubTab === 'results' && (
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 15 }}>
              <div>
                <h3 style={{ color: 'var(--text)', margin: 0 }}>
                  ✅ {t('settings.results_workflow', 'Results Delivery & WhatsApp')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, margin: '4px 0 0' }}>
                  {t('settings.whatsapp_moved_hint', 'WhatsApp & SMS service URL, API key, custom client message, and auto-send preferences are managed in the dedicated WhatsApp tab.')}
                </p>
              </div>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  window.showTab?.('whatsapp');
                  window.dispatchEvent(new CustomEvent('lab:refresh-whatsapp'));
                }}
              >
                💬 {t('settings.open_whatsapp_tab', 'Open WhatsApp Configuration')}
              </button>
            </div>

            <div style={{ paddingTop: 14, borderTop: '1px solid var(--border)', marginBottom: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={settings.require_results_approval}
                  onChange={(e) => setField('require_results_approval', e.target.checked)}
                  style={{ marginRight: 10, width: 16, height: 16 }}
                />
                <span>{t('settings.require_results_approval', 'Require manual approval before sending results')}</span>
              </label>
            </div>

            {renderSubTabSaveBar('results', t('settings.save_results_workflow', 'Save Results Workflow'))}
          </div>
        )}

        {/* ==================== SUB-TAB 5: EMAIL (SMTP) ==================== */}
        {activeSubTab === 'email' && (
          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 6 }}>📧 Email (SMTP)</h3>
            <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 15 }}>
              Used for password-reset links and temporary passwords. {SMTP_PRESETS[settings.smtp_provider]?.note}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15, marginBottom: 15 }}>
              <div>
                <label style={fieldLabelStyle}>Provider</label>
                <select
                  style={textInputStyle}
                  value={settings.smtp_provider}
                  onChange={(e) => handleProviderChange(e.target.value)}
                >
                  <option value="gmail">Gmail</option>
                  <option value="outlook">Outlook / Office 365</option>
                  <option value="other">Other (Custom SMTP)</option>
                </select>
              </div>
              <div>
                <label style={fieldLabelStyle}>SMTP Server</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="smtp.gmail.com"
                  value={settings.smtp_host}
                  onChange={(e) => setField('smtp_host', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>Port</label>
                <input
                  type="number"
                  style={textInputStyle}
                  value={settings.smtp_port}
                  onChange={(e) => setField('smtp_port', Number(e.target.value) || 587)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>From Address (optional)</label>
                <input
                  type="email"
                  style={textInputStyle}
                  placeholder="noreply@yourlab.com"
                  value={settings.smtp_from}
                  onChange={(e) => setField('smtp_from', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>SMTP Username</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="yourlab@gmail.com"
                  value={settings.smtp_user}
                  onChange={(e) => setField('smtp_user', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>SMTP Password / App Password</label>
                <input
                  type="password"
                  style={textInputStyle}
                  placeholder={settings.smtp_password_set ? '•••••••• (saved — leave blank to keep)' : 'Enter app password'}
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                />
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: 'var(--text)', marginBottom: 15 }}>
              <input
                type="checkbox"
                checked={settings.smtp_ssl}
                onChange={(e) => setField('smtp_ssl', e.target.checked)}
                style={{ width: 16, height: 16, margin: 0, padding: 0 }}
              />
              <span>Use SSL (port 465)</span>
            </label>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', paddingTop: 15, borderTop: '1px solid var(--border)', marginBottom: 16 }}>
              <input
                type="email"
                style={{ ...textInputStyle, maxWidth: 280 }}
                placeholder="Send test email to..."
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
              />
              <button
                type="button"
                className="btn ghost"
                onClick={handleSendTestEmail}
                disabled={!canEdit || sendingTest}
              >
                {sendingTest ? 'Sending...' : 'Send Test Email'}
              </button>
            </div>

            {renderSubTabSaveBar('email', t('settings.save_email', 'Save Email Settings'))}
          </div>
        )}

        {/* ==================== SUB-TAB 6: DATABASE BACKUP ==================== */}
        {activeSubTab === 'backup' && (
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 8 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 4 }}>
                  ☁️ {t('settings.gdrive_backup_title', 'Automatic Google Drive Backup')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                  {t('settings.gdrive_backup_desc', 'Automatically upload a consistent snapshot of the laboratory SQLite database to Google Drive.')}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <label style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                  {t('settings.gdrive_frequency', 'Backup Every:')}
                </label>
                <select
                  value={settings.gdrive_backup_frequency}
                  onChange={(e) => setField('gdrive_backup_frequency', e.target.value)}
                  style={{ padding: '7px 12px', borderRadius: 8, background: 'var(--bg-2)', color: 'var(--text)', border: '1px solid var(--border-strong)', width: 'auto' }}
                >
                  <option value="24h">{t('settings.gdrive_freq_24h', 'Every 24 Hours')}</option>
                  <option value="1w">{t('settings.gdrive_freq_1w', 'Every 1 Week')}</option>
                  <option value="1m">{t('settings.gdrive_freq_1m', 'Every 1 Month')}</option>
                </select>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: 'var(--text)', margin: '14px 0 16px' }}>
              <input
                type="checkbox"
                checked={settings.gdrive_backup_enabled}
                onChange={(e) => setField('gdrive_backup_enabled', e.target.checked)}
                style={{ width: 16, height: 16, margin: 0, padding: 0 }}
              />
              <span>{t('settings.gdrive_enable', 'Enable Automatic Google Drive Backup')}</span>
            </label>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15, marginBottom: 15 }}>
              <div>
                <label style={fieldLabelStyle}>{t('settings.gdrive_client_id', 'Google OAuth Client ID')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="123456789-xxxx.apps.googleusercontent.com"
                  value={settings.gdrive_client_id}
                  onChange={(e) => setField('gdrive_client_id', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.gdrive_client_secret', 'Google OAuth Client Secret')}</label>
                <input
                  type="password"
                  style={textInputStyle}
                  placeholder={
                    settings.gdrive_client_secret_set
                      ? '•••••••• (saved — leave blank to keep)'
                      : 'GOCSPX-...'
                  }
                  value={gdriveClientSecret}
                  onChange={(e) => setGdriveClientSecret(e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.gdrive_refresh_token', 'OAuth Refresh Token')}</label>
                <input
                  type="password"
                  style={textInputStyle}
                  placeholder={
                    settings.gdrive_refresh_token_set
                      ? '•••••••• (saved — leave blank to keep)'
                      : '1//04...'
                  }
                  value={gdriveRefreshToken}
                  onChange={(e) => setGdriveRefreshToken(e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.gdrive_folder_id', 'Google Drive Folder ID (optional)')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="Leave blank for My Drive root"
                  value={settings.gdrive_folder_id}
                  onChange={(e) => setField('gdrive_folder_id', e.target.value)}
                />
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
                padding: '12px 14px',
                borderRadius: 10,
                background: 'var(--bg-2)',
                border: '1px solid var(--border)',
                marginBottom: 14,
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ color: 'var(--text)' }}>
                  <strong>{t('settings.gdrive_last_backup', 'Last Backup')}:</strong>{' '}
                  {settings.gdrive_last_backup_at ? (
                    <>
                      <span>{settings.gdrive_last_backup_at}</span>{' '}
                      {settings.gdrive_last_backup_status === 'success' && (
                        <span className="pill ok" style={{ marginLeft: 6, fontSize: 11 }}>
                          {t('settings.gdrive_status_ok', 'Success')}
                        </span>
                      )}
                      {settings.gdrive_last_backup_status === 'error' && (
                        <span className="pill danger" style={{ marginLeft: 6, fontSize: 11 }}>
                          {t('settings.gdrive_status_error', 'Failed')}
                        </span>
                      )}
                    </>
                  ) : (
                    <span style={{ color: 'var(--muted)' }}>{t('settings.gdrive_never', 'Never')}</span>
                  )}
                </div>
                {settings.gdrive_last_backup_message && (
                  <div style={{ color: settings.gdrive_last_backup_status === 'error' ? 'var(--danger)' : 'var(--muted)' }}>
                    {settings.gdrive_last_backup_message}
                  </div>
                )}
                {settings.gdrive_backup_enabled && settings.gdrive_next_backup_at && (
                  <div style={{ color: 'var(--teal)' }}>
                    <strong>{t('settings.gdrive_next_backup', 'Next Scheduled Backup')}:</strong> {settings.gdrive_next_backup_at}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={handleTestGdrive}
                  disabled={!canEdit || testingGdrive || backingUpGdrive}
                >
                  {testingGdrive ? t('settings.gdrive_testing', 'Testing...') : `🔌 ${t('settings.gdrive_test_btn', 'Test Connection')}`}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={handleBackupNow}
                  disabled={!canEdit || backingUpGdrive || testingGdrive}
                >
                  {backingUpGdrive ? t('settings.gdrive_backing_up', 'Backing up...') : `☁️ ${t('settings.gdrive_backup_now', 'Backup Now')}`}
                </button>
              </div>
            </div>

            <details style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
              <summary style={{ cursor: 'pointer', color: 'var(--teal)', fontWeight: 600 }}>
                {t('settings.gdrive_setup_help', 'How to get Google Drive OAuth credentials (4 steps)')}
              </summary>
              <ol style={{ marginTop: 8, paddingLeft: 18, lineHeight: 1.7 }}>
                <li>In Google Cloud Console, enable the <strong>Google Drive API</strong> and create an <strong>OAuth 2.0 Web Client ID</strong> with authorized redirect URI <code>https://developers.google.com/oauthplayground</code>.</li>
                <li>Open <strong>OAuth 2.0 Playground</strong>, click the gear icon (⚙️), tick <em>Use your own OAuth credentials</em>, and enter your Client ID &amp; Client Secret.</li>
                <li>Select scope <code>https://www.googleapis.com/auth/drive</code>, authorize with your Google account, and click <strong>Exchange authorization code for tokens</strong> to copy the <strong>Refresh Token</strong>.</li>
                <li>Paste the credentials above, click <strong>Save Backup Settings</strong>, then click <strong>Test Connection</strong> or <strong>Backup Now</strong>. (For a specific Drive folder, copy the ID from <code>drive.google.com/drive/folders/&lt;FOLDER_ID&gt;</code>.)</li>
              </ol>
            </details>

            {renderSubTabSaveBar('backup', t('settings.save_backup', 'Save Backup Settings'))}
          </div>
        )}

        {/* ==================== SUB-TAB 7: MASTER IP LOCK (MASTER ONLY) ==================== */}
        {activeSubTab === 'master-ip' && isMaster && (
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 4 }}>
                  🛡️ {t('settings.master_ip_title', 'Master URL (/master) IP Access Lock')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                  {t(
                    'settings.master_ip_desc',
                    'Close Ip:port/master to the first IP that logs in as Master, or open it exclusively to specific IP address(es) you assign.'
                  )}
                </p>
              </div>
              <div
                style={{
                  padding: '6px 12px',
                  borderRadius: 999,
                  background: 'rgba(92, 189, 185, 0.14)',
                  border: '1px solid rgba(92, 189, 185, 0.4)',
                  fontSize: 12,
                  color: 'var(--teal)',
                  fontWeight: 600,
                }}
              >
                {t('settings.your_current_ip', 'Your current IP:')}{' '}
                <code>{settings.current_client_ip || 'Unknown'}</code>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: 'var(--text)', marginBottom: 18 }}>
              <input
                type="checkbox"
                checked={settings.master_ip_lock_enabled}
                onChange={(e) => setField('master_ip_lock_enabled', e.target.checked)}
                style={{ width: 16, height: 16, margin: 0 }}
              />
              <span>
                <strong>{t('settings.master_ip_enable', 'Enable IP restriction on /master')}</strong>
              </span>
            </label>

            {settings.master_ip_lock_enabled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginBottom: 16 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 14,
                      borderRadius: 8,
                      cursor: 'pointer',
                      border:
                        settings.master_ip_lock_mode === 'first_ip'
                          ? '1px solid var(--teal)'
                          : '1px solid var(--border)',
                      background:
                        settings.master_ip_lock_mode === 'first_ip'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-2)',
                    }}
                  >
                    <input
                      type="radio"
                      name="master_ip_lock_mode"
                      checked={settings.master_ip_lock_mode === 'first_ip'}
                      onChange={() => setField('master_ip_lock_mode', 'first_ip')}
                      style={{ marginTop: 3 }}
                    />
                    <span>
                      <strong style={{ color: 'var(--text)', display: 'block', marginBottom: 4 }}>
                        {t('settings.master_ip_mode_first', 'Lock to First Login IP')}
                      </strong>
                      <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {t(
                          'settings.master_ip_mode_first_desc',
                          'Automatically captures the first IP that logs in as Master and blocks /master from all other IPs.'
                        )}
                      </span>
                    </span>
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 14,
                      borderRadius: 8,
                      cursor: 'pointer',
                      border:
                        settings.master_ip_lock_mode === 'allowed_list'
                          ? '1px solid var(--teal)'
                          : '1px solid var(--border)',
                      background:
                        settings.master_ip_lock_mode === 'allowed_list'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-2)',
                    }}
                  >
                    <input
                      type="radio"
                      name="master_ip_lock_mode"
                      checked={settings.master_ip_lock_mode === 'allowed_list'}
                      onChange={() => setField('master_ip_lock_mode', 'allowed_list')}
                      style={{ marginTop: 3 }}
                    />
                    <span>
                      <strong style={{ color: 'var(--text)', display: 'block', marginBottom: 4 }}>
                        {t('settings.master_ip_mode_list', 'Open Only to Assigned IP(s)')}
                      </strong>
                      <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {t(
                          'settings.master_ip_mode_list_desc',
                          'Specify one or more exact IP addresses or CIDR ranges (e.g. 192.168.1.10, 192.168.1.0/24).'
                        )}
                      </span>
                    </span>
                  </label>
                </div>

                {settings.master_ip_lock_mode === 'first_ip' ? (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: 10,
                      background: 'var(--bg-2)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <label style={fieldLabelStyle}>{t('settings.master_bound_ip_label', 'Locked First-Login IP Address')}</label>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="text"
                        style={{ ...textInputStyle, flex: 1, minWidth: 220 }}
                        placeholder={t('settings.master_bound_ip_empty', 'Not bound yet — will auto-capture on next Master login')}
                        value={settings.master_bound_ip}
                        onChange={(e) => setField('master_bound_ip', e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          if (settings.current_client_ip) {
                            setField('master_bound_ip', settings.current_client_ip);
                          }
                        }}
                        disabled={!settings.current_client_ip}
                      >
                        📍 {t('settings.use_my_ip', 'Use My Current IP')}
                      </button>
                      {settings.master_bound_ip && (
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
                          onClick={() => setField('master_bound_ip', '')}
                        >
                          ↺ {t('settings.clear_bound_ip', 'Clear (Capture Next Login)')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: 10,
                      background: 'var(--bg-2)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 10 }}>
                      <label style={{ ...fieldLabelStyle, marginBottom: 0 }}>
                        {t('settings.master_allowed_ips_label', 'Assigned Allowed IP Address(es)')}
                      </label>
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ fontSize: 12, padding: '5px 10px' }}
                        onClick={addCurrentIpToAllowedList}
                        disabled={!settings.current_client_ip}
                      >
                        ➕ {t('settings.add_my_ip', 'Add My Current IP')}
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      style={{ ...textInputStyle, resize: 'vertical', fontFamily: 'monospace' }}
                      placeholder="127.0.0.1, 192.168.1.50, 192.168.1.0/24"
                      value={settings.master_allowed_ips}
                      onChange={(e) => setField('master_allowed_ips', e.target.value)}
                    />
                    <small style={{ color: 'var(--muted)', fontSize: 11, display: 'block', marginTop: 6 }}>
                      {t(
                        'settings.master_allowed_ips_hint',
                        'Separate multiple IP addresses or CIDR ranges with commas or new lines. Make sure your own IP is included before saving.'
                      )}
                    </small>
                  </div>
                )}
              </div>
            )}

            {renderSubTabSaveBar('master-ip', t('settings.save_master_ip', 'Save Master IP Lock'))}
          </div>
        )}

        {/* ==================== CLOCK IN / OUT CONFIGURATION ==================== */}
        {activeSubTab === 'clock-in-out' && (
          <ClockInOutSettingsPanel
            canEdit={canEdit}
            resetSignal={clockInOutResetTick}
            onDirtyChange={setClockInOutDirty}
          />
        )}

        {/* ==================== WI-FI CAMERAS CONFIGURATION ==================== */}
        {activeSubTab === 'cameras' && (
          <CamerasSettingsPanel
            canEdit={canEdit}
            resetSignal={camerasResetTick}
            onDirtyChange={setCamerasDirty}
          />
        )}
      </div>
    </>
  );
}
