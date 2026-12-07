import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';

interface LabSettings {
  theme: string;
  lab_name: string;
  lab_subtitle: string;
  msg_enabled: boolean;
  msg_method: string;
  msg_phone: string;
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
}

const EMPTY_SETTINGS: LabSettings = {
  theme: 'dark',
  lab_name: '',
  lab_subtitle: '',
  msg_enabled: false,
  msg_method: 'whatsapp',
  msg_phone: '',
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
  padding: '10px',
  borderRadius: 4,
  border: '1px solid var(--border-strong)',
  background: 'rgba(0,0,0,0.22)',
  color: 'var(--text)',
};

const fieldLabelStyle = {
  fontWeight: 'bold' as const,
  marginBottom: 5,
  display: 'block',
  color: 'var(--muted)',
  fontSize: 12,
};

const panelStyle = {
  marginBottom: 30,
  background: 'var(--subpanel-bg)',
  padding: 20,
  borderRadius: 10,
  border: '1px solid var(--border)',
};

// One row per settings.report_branding field -> its LabSettings key, matches the fixed
// 2-column grid in index_lab.html's original markup (script_lab.js's reportBrandingFields
// map did the same job for the vanilla version).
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

export default function SettingsTab() {
  const { t } = useTranslations();
  const { user } = useCurrentUser();
  const canEdit = !user || user.role === 'admin' || user.permissions.includes('settings');

  const [settings, setSettings] = useState<LabSettings>(EMPTY_SETTINGS);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [coverFilename, setCoverFilename] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [testEmailTo, setTestEmailTo] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [gdriveClientSecret, setGdriveClientSecret] = useState('');
  const [gdriveRefreshToken, setGdriveRefreshToken] = useState('');
  const [testingGdrive, setTestingGdrive] = useState(false);
  const [backingUpGdrive, setBackingUpGdrive] = useState(false);
  const [customThemeEnabled, setCustomThemeEnabled] = useState(false);

  useEffect(() => {
    apiFetch('/api/lab/settings')
      .then((res) => {
        if (!res.ok) throw new Error('Failed to fetch settings');
        return res.json();
      })
      .then((data: Partial<LabSettings>) => {
        setSettings((prev) => ({ ...prev, ...data }));
        if (data.theme && CUSTOM_THEME_IDS.has(data.theme)) {
          setCustomThemeEnabled(true);
        } else if (data.theme === 'light') {
          setCustomThemeEnabled(true);
        }
      })
      .catch(() => setLoadError(true));
  }, []);

  async function handleToggleCustomTheme(enabled: boolean) {
    setCustomThemeEnabled(enabled);
    if (!enabled) {
      setField('theme', 'dark');
      await window.setTheme('dark');
      window.showAlert(t('settings.theme_reset_ok', 'Restored classic default theme.'), 'success');
    } else {
      const nextTheme = CUSTOM_THEME_IDS.has(settings.theme) ? settings.theme : 'midnight-teal';
      setField('theme', nextTheme);
      await window.setTheme(nextTheme);
    }
  }

  async function handleSelectPalette(themeId: string) {
    setCustomThemeEnabled(true);
    setField('theme', themeId);
    await window.setTheme(themeId);
    const chosen = THEME_PALETTES.find((p) => p.id === themeId);
    window.showAlert(
      t('settings.theme_applied', 'Theme changed to {name}!', {
        name: chosen ? t(chosen.nameKey, chosen.nameFallback) : themeId,
      }),
      'success'
    );
  }

  function setField<K extends keyof LabSettings>(key: K, value: LabSettings[K]) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  async function handleImagePicked(key: 'logo_path' | 'cover_path' | 'signature_path', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await fileToDataUrl(file);
    setField(key, dataUrl);
    if (key === 'cover_path') setCoverFilename(file.name);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...settings,
        ...(smtpPassword ? { smtp_password: smtpPassword } : {}),
        ...(gdriveClientSecret ? { gdrive_client_secret: gdriveClientSecret } : {}),
        ...(gdriveRefreshToken ? { gdrive_refresh_token: gdriveRefreshToken } : {}),
      };
      const res = await apiFetch('/api/lab/settings', { method: 'POST', body: JSON.stringify(payload) });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (body.settings) {
          setSettings((prev) => ({ ...prev, ...body.settings }));
        } else {
          if (smtpPassword) setField('smtp_password_set', true);
          if (gdriveClientSecret) setField('gdrive_client_secret_set', true);
          if (gdriveRefreshToken) setField('gdrive_refresh_token_set', true);
        }
        if (smtpPassword) setSmtpPassword('');
        if (gdriveClientSecret) setGdriveClientSecret('');
        if (gdriveRefreshToken) setGdriveRefreshToken('');
        window.showAlert(t('alerts.settings_saved_server', 'Settings saved to server!'), 'success');
        await window.applyGlobalSettings();
      } else {
        window.showAlert(t('alerts.settings_save_failed', 'Failed to save settings.'), 'error');
      }
      // const res = await apiFetch('/api/lab/settings', { method: 'POST', body: JSON.stringify(settings) });
      // if (res.ok) {
      //   window.showAlert(t('alerts.settings_saved_server', 'Settings saved to server!'), 'success');
      //   // Refreshes sidebar logo/name, page background, and theme app-wide — still vanilla,
      //   // cross-cutting beyond this tab (see globals.d.ts).
      //   await window.applyGlobalSettings();
      // } else {
      //   window.showAlert(t('alerts.settings_save_failed', 'Failed to save settings.'), 'error');
      // }
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loadError) {
    return <p style={{ color: 'var(--warn)', padding: 20 }}>Could not connect to database.</p>;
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

  return (
    <>
      <div style={{ marginBottom: 24 }}>
        <h1>{t('settings.title', 'System Settings')}</h1>
        <p style={{ color: 'var(--muted)' }}>
          {t('settings.subtitle', 'Manage laboratory branding and visual interface')}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="settings-panel">
        <div style={{ padding: 20 }}>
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
          </div>

          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginBottom: 15 }}>{t('settings.messaging_settings', 'Messaging Settings')}</h3>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={settings.msg_enabled}
                  onChange={(e) => setField('msg_enabled', e.target.checked)}
                  style={{ marginRight: 10, width: 16, height: 16 }}
                />
                {t('settings.enable_notifications', 'Enable Automatic Notifications')}
              </label>
              {settings.msg_enabled && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <label style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                    {t('settings.method_label', 'Method:')}
                  </label>
                  <select
                    value={settings.msg_method}
                    onChange={(e) => setField('msg_method', e.target.value)}
                    style={{ padding: '6px 12px', borderRadius: 4, background: 'rgba(0,0,0,0.3)', color: 'white', border: '1px solid rgba(255,255,255,0.1)' }}
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">Direct SMS</option>
                  </select>
                </div>
              )}
            </div>

            <div style={{ marginBottom: 10 }}>
              <label style={fieldLabelStyle}>{t('settings.lab_phone_sender', 'Lab Phone Number (Sender)')}</label>
              <input
                type="tel"
                style={textInputStyle}
                placeholder="e.g. +201000000000"
                value={settings.msg_phone}
                onChange={(e) => setField('msg_phone', e.target.value)}
              />
            </div>

            <div style={{ marginTop: 15, paddingTop: 15, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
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
          </div>

          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginBottom: 6 }}>Email (SMTP)</h3>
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

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', paddingTop: 15, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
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
          </div>

          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 8 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginBottom: 4 }}>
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
                  style={{ padding: '7px 12px', borderRadius: 4, background: 'rgba(0,0,0,0.3)', color: 'white', border: '1px solid rgba(255,255,255,0.1)' }}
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
                borderRadius: 6,
                background: 'rgba(0,0,0,0.22)',
                border: '1px solid rgba(255,255,255,0.08)',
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
                  style={{ background: 'var(--teal)', color: '#04121d' }}
                  onClick={handleBackupNow}
                  disabled={!canEdit || backingUpGdrive || testingGdrive}
                >
                  {backingUpGdrive ? t('settings.gdrive_backing_up', 'Backing up...') : `☁️ ${t('settings.gdrive_backup_now', 'Backup Now')}`}
                </button>
              </div>
            </div>

            <details style={{ fontSize: 12, color: 'var(--muted)' }}>
              <summary style={{ cursor: 'pointer', color: 'var(--teal)', fontWeight: 600 }}>
                {t('settings.gdrive_setup_help', 'How to get Google Drive OAuth credentials (4 steps)')}
              </summary>
              <ol style={{ marginTop: 8, paddingLeft: 18, lineHeight: 1.7 }}>
                <li>In Google Cloud Console, enable the <strong>Google Drive API</strong> and create an <strong>OAuth 2.0 Web Client ID</strong> with authorized redirect URI <code>https://developers.google.com/oauthplayground</code>.</li>
                <li>Open <strong>OAuth 2.0 Playground</strong>, click the gear icon (⚙️), tick <em>Use your own OAuth credentials</em>, and enter your Client ID &amp; Client Secret.</li>
                <li>Select scope <code>https://www.googleapis.com/auth/drive</code>, authorize with your Google account, and click <strong>Exchange authorization code for tokens</strong> to copy the <strong>Refresh Token</strong>.</li>
                <li>Paste the credentials above, click <strong>Update</strong> to save, then click <strong>Test Connection</strong> or <strong>Backup Now</strong>. (For a specific Drive folder, copy the ID from <code>drive.google.com/drive/folders/&lt;FOLDER_ID&gt;</code>.)</li>
              </ol>
            </details>
          </div>
          
          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginBottom: 15 }}>{t('settings.lab_identity', 'Lab Identity')}</h3>
            <label style={fieldLabelStyle}>{t('settings.lab_name', 'Lab Name')}</label>
            <input
              type="text"
              style={{ ...textInputStyle, marginBottom: 15 }}
              placeholder="e.g. Helix Lab"
              value={settings.lab_name}
              onChange={(e) => setField('lab_name', e.target.value)}
            />
            <label style={fieldLabelStyle}>{t('settings.lab_subtitle', 'Lab Subtitle')}</label>
            <input
              type="text"
              style={textInputStyle}
              placeholder="e.g. Diagnostics OS"
              value={settings.lab_subtitle}
              onChange={(e) => setField('lab_subtitle', e.target.value)}
            />
          </div>

          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginBottom: 15 }}>{t('settings.report_branding', 'Report Branding')}</h3>
            <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 15 }}>
              {t('settings.report_branding_hint', 'Shown on the header/footer of generated lab reports.')}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15 }}>
              {REPORT_BRANDING_FIELDS.map(({ key, labelKey, fallback, type }, idx) => (
                <>
                  <div key={key}>
                    <label style={fieldLabelStyle}>{t(labelKey, fallback)}</label>
                    <input
                      type={type || 'text'}
                      style={textInputStyle}
                      value={settings[key] as string}
                      onChange={(e) => setField(key, e.target.value as LabSettings[typeof key])}
                    />
                  </div>
                  {/* Empty spacer cells after doctor_reg_no (idx 2) and tech_institute (idx 5),
                      matching index_lab.html's original 2-column grid grouping. */}
                  {(idx === 2 || idx === 5) && <div key={`${key}-spacer`} />}
                </>
              ))}
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={fieldLabelStyle}>{t('settings.lab_address', 'Lab Address')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="e.g. 123 Street, City"
                  value={settings.lab_address}
                  onChange={(e) => setField('lab_address', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_facebook', 'Facebook')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="facebook.com/yourlab"
                  value={settings.social_facebook}
                  onChange={(e) => setField('social_facebook', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_instagram', 'Instagram')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="instagram.com/yourlab"
                  value={settings.social_instagram}
                  onChange={(e) => setField('social_instagram', e.target.value)}
                />
              </div>
              <div>
                <label style={fieldLabelStyle}>{t('settings.social_twitter', 'Twitter / X')}</label>
                <input
                  type="text"
                  style={textInputStyle}
                  placeholder="x.com/yourlab"
                  value={settings.social_twitter}
                  onChange={(e) => setField('social_twitter', e.target.value)}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={fieldLabelStyle}>{t('settings.report_footer_note', 'Report Footer Note')}</label>
                <textarea
                  rows={2}
                  style={{ ...textInputStyle, resize: 'vertical' }}
                  placeholder="e.g. This report is not valid for medical legal purpose."
                  value={settings.report_footer_note}
                  onChange={(e) => setField('report_footer_note', e.target.value)}
                />
              </div>
            </div>
          </div>

          <div style={{ textAlign: 'center', marginBottom: 40, marginTop: 10 }}>
            <div className="logo-preview-wrapper">
              <img src={settings.logo_path} alt="Lab Logo" />
            </div>
            <label className="btn ghost" style={{ cursor: 'pointer', marginTop: 10, fontSize: 12, padding: '6px 12px' }}>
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

          <div style={{ textAlign: 'center', marginBottom: 40 }}>
            <div className="logo-preview-wrapper">
              <img src={settings.signature_path} alt="Pathologist Signature" />
            </div>
            <p style={{ fontSize: 11, color: 'var(--muted)', margin: '6px 0 0' }}>
              {t('settings.signature_shown_note', 'Shown at the bottom-left of every generated report.')}
            </p>
            <label className="btn ghost" style={{ cursor: 'pointer', marginTop: 10, fontSize: 12, padding: '6px 12px' }}>
              {t('settings.change_signature', 'Change Signature')}
              <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImagePicked('signature_path', e)} />
            </label>
            <div style={{ maxWidth: 280, margin: '12px auto 0' }}>
              <label style={fieldLabelStyle}>{t('settings.signature_title', 'Signature Title')}</label>
              <input
                type="text"
                style={textInputStyle}
                placeholder="e.g. Consultant Pathologist"
                value={settings.signature_title}
                onChange={(e) => setField('signature_title', e.target.value)}
              />
            </div>
          </div>

          <div style={{ marginBottom: 0 }}>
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
          </div>
        </div>

        <div className="cover-image-container">
          <img src={settings.cover_path} alt="Cover Preview" />
        </div>

        <div className="settings-footer">
          {!canEdit && (
            <p style={{ color: 'var(--warn)', fontSize: 12, marginBottom: 8 }}>
              {t('settings.no_settings_permission', 'You do not have permission to change settings.')}
            </p>
          )}
          <button
            type="submit"
            className="btn"
            disabled={!canEdit || saving}
            style={{ background: '#007bff', color: 'white', border: 'none', padding: '8px 24px', borderRadius: 4, fontSize: 14, opacity: !canEdit || saving ? 0.6 : 1 }}
          >
            {t('actions.update', 'Update')}
          </button>
        </div>
      </form>
    </>
  );
}
