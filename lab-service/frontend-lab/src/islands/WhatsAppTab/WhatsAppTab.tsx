import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import { onNavTabClick } from '../../lib/onNavTabClick';

interface WhatsAppConfig {
  msg_enabled: boolean;
  msg_method: string;
  msg_phone: string;
  wa_service_url: string;
  wa_api_mode: 'builtin' | 'v1_gateway';
  wa_pairing_url: string;
  effective_service_url: string;
  wa_api_key_set: boolean;
  wa_center_id: string;
  wa_public_base_url: string;
  wa_message_template: string;
  wa_default_message_template: string;
  wa_show_custom_msg_in_pairing: boolean;
  lab_name: string;
  lab_phone: string;
  can_manage: boolean;
  can_pair: boolean;
  is_master: boolean;
  role_slug: string;
}

const DEFAULT_TEMPLATE =
  'مرحباً {patient_name}،\n\nنتائج التحاليل الخاصة بك جاهزة الآن:\n\n{report_links}\n\n📋 لعرض السجل الطبي الكامل:\n{history_link}';

const EMPTY_CONFIG: WhatsAppConfig = {
  msg_enabled: false,
  msg_method: 'whatsapp',
  msg_phone: '',
  wa_service_url: '',
  wa_api_mode: 'builtin',
  wa_pairing_url: '',
  effective_service_url: 'http://localhost:5050',
  wa_api_key_set: false,
  wa_center_id: 'lab',
  wa_public_base_url: '',
  wa_message_template: '',
  wa_default_message_template: DEFAULT_TEMPLATE,
  wa_show_custom_msg_in_pairing: false,
  lab_name: '',
  lab_phone: '',
  can_manage: true,
  can_pair: false,
  is_master: false,
  role_slug: 'user',
};

const MESSAGE_VARIABLES = [
  '{patient_name}',
  '{report_links}',
  '{history_link}',
  '{lab_name}',
  '{lab_phone}',
];

const panelStyle = {
  marginBottom: 22,
  background: 'var(--glass-bg)',
  backdropFilter: 'blur(16px)',
  WebkitBackdropFilter: 'blur(16px)',
  padding: 22,
  borderRadius: 14,
  border: '1px solid var(--glass-border)',
  boxShadow: 'var(--glass-shadow)',
};

const fieldLabelStyle = {
  fontWeight: 600 as const,
  marginBottom: 6,
  display: 'block',
  color: 'var(--muted)',
  fontSize: 12,
};

const textInputStyle = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-2)',
  color: 'var(--text)',
};

export default function WhatsAppTab() {
  const { t } = useTranslations();
  const { user, isMaster: hookIsMaster } = useCurrentUser();

  const [config, setConfig] = useState<WhatsAppConfig>(EMPTY_CONFIG);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [testPhone, setTestPhone] = useState('');
  const [testMessage, setTestMessage] = useState('Hello from Helix Lab — WhatsApp connection test.');
  const [sendingTest, setSendingTest] = useState(false);

  const templateTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isMaster = config.is_master || hookIsMaster;
  const canManage =
    config.can_manage ||
    isMaster ||
    Boolean(user && (user.permissions.includes('whatsapp') || user.permissions.includes('settings')));
  const canPair = config.can_pair || isMaster || Boolean(user && user.permissions.includes('whatsapp_pairing'));

  const fetchConfig = useCallback(async () => {
    try {
      const res = await apiFetch('/api/whatsapp/config');
      if (!res.ok) throw new Error('Failed to load WhatsApp configuration');
      const data = await res.json();
      setConfig({ ...EMPTY_CONFIG, ...data });
    } catch {
      // Keep defaults on error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  useEffect(() => {
    const unbindNav = onNavTabClick('whatsapp', () => {
      fetchConfig();
    });
    const onRefresh = () => {
      fetchConfig();
    };
    window.addEventListener('lab:refresh-whatsapp', onRefresh);
    return () => {
      unbindNav();
      window.removeEventListener('lab:refresh-whatsapp', onRefresh);
    };
  }, [fetchConfig]);

  function setField<K extends keyof WhatsAppConfig>(key: K, value: WhatsAppConfig[K]) {
    setConfig((prev) => ({ ...prev, [key]: value }));
  }

  function insertVariable(token: string) {
    const current = config.wa_message_template || config.wa_default_message_template || DEFAULT_TEMPLATE;
    const ta = templateTextareaRef.current;
    if (ta) {
      const start = ta.selectionStart ?? current.length;
      const end = ta.selectionEnd ?? current.length;
      const updated = current.slice(0, start) + token + current.slice(end);
      setField('wa_message_template', updated);
      requestAnimationFrame(() => {
        ta.focus();
        ta.selectionStart = ta.selectionEnd = start + token.length;
      });
    } else {
      setField('wa_message_template', current + token);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!canManage) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        msg_enabled: config.msg_enabled,
        msg_method: config.msg_method,
        msg_phone: config.msg_phone,
        wa_service_url: config.wa_service_url,
        wa_api_mode: config.wa_api_mode,
        wa_pairing_url: config.wa_pairing_url,
        wa_center_id: config.wa_center_id,
        wa_public_base_url: config.wa_public_base_url,
        wa_message_template: config.wa_message_template,
      };
      if (isMaster) {
        payload.wa_show_custom_msg_in_pairing = config.wa_show_custom_msg_in_pairing;
      }
      if (clearApiKey) {
        payload.wa_api_key_clear = true;
      } else if (apiKeyInput.trim()) {
        payload.wa_api_key = apiKeyInput.trim();
      }

      const res = await apiFetch('/api/whatsapp/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || t('whatsapp.save_failed', 'Failed to save WhatsApp settings.'), 'error');
        return;
      }
      if (body.config) {
        setConfig((prev) => ({ ...prev, ...body.config }));
      }
      setApiKeyInput('');
      setClearApiKey(false);
      window.showAlert(t('whatsapp.saved', 'WhatsApp configuration saved!'), 'success');
      if (typeof window.applyGlobalSettings === 'function') {
        await window.applyGlobalSettings();
      }
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    setConnResult(null);
    try {
      const payload: Record<string, string> = {
        wa_service_url: config.wa_service_url,
        wa_api_mode: config.wa_api_mode,
        wa_pairing_url: config.wa_pairing_url,
        wa_center_id: config.wa_center_id || 'lab',
      };
      if (apiKeyInput.trim()) {
        payload.wa_api_key = apiKeyInput.trim();
      }
      const res = await apiFetch('/api/whatsapp/test-connection', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const msg = t('whatsapp.conn_ok', 'Standalone WhatsApp service reachable ({status}, {ms}ms).', {
          status: data.status || 'ok',
          ms: data.latency_ms ?? 0,
        });
        setConnResult({ ok: true, text: msg });
        window.showAlert(msg, 'success');
      } else {
        const err = data.error || t('whatsapp.conn_failed', 'Could not connect to WhatsApp service.');
        setConnResult({ ok: false, text: err });
        window.showAlert(err, 'error');
      }
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSendTestMessage() {
    if (!testPhone.trim()) {
      window.showAlert(t('whatsapp.enter_test_phone', 'Enter a recipient phone number first.'), 'warn');
      return;
    }
    setSendingTest(true);
    try {
      const res = await apiFetch('/api/whatsapp/test-message', {
        method: 'POST',
        body: JSON.stringify({
          phone: testPhone.trim(),
          message: testMessage.trim(),
          method: config.msg_method,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.showAlert(data.message || t('whatsapp.test_sent', 'Test message sent successfully!'), 'success');
      } else {
        window.showAlert(data.error || t('whatsapp.test_failed', 'Failed to send test message.'), 'error');
      }
    } catch {
      window.showAlert(t('alerts.server_connect_error', 'Error connecting to server.'), 'error');
    } finally {
      setSendingTest(false);
    }
  }

  if (loading) {
    return <div style={{ padding: 20, color: 'var(--muted)' }}>{t('whatsapp.loading', 'Loading WhatsApp configuration...')}</div>;
  }

  const displayedTemplate =
    config.wa_message_template || config.wa_default_message_template || DEFAULT_TEMPLATE;
  const previewBase = (config.wa_public_base_url || window.location.origin).replace(/\/+$/, '');
  const previewMessage = displayedTemplate
    .replace(/\{patient_name\}/g, 'Ahmed Mohamed')
    .replace(/\{report_links\}/g, `📄 التقرير 1:\n${previewBase}/static/reports/sample_report.pdf`)
    .replace(/\{history_link\}/g, `${previewBase}/patient-history/1042`)
    .replace(/\{lab_name\}/g, config.lab_name || 'Helix Lab')
    .replace(/\{lab_phone\}/g, config.lab_phone || '+201000000000');

  return (
    <div style={{ maxWidth: 960 }}>
      <div className="section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--text)' }}>
            💬 {t('whatsapp.title', 'WhatsApp & Messaging Service')}
          </h2>
          <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 13 }}>
            {t(
              'whatsapp.config_subtitle',
              'Configure your standalone WhatsApp server connection, automatic notifications, and client message template. Device Connection & Pairing opens in a separate tab from the WhatsApp icon in the top bar.'
            )}
          </p>
        </div>
        {canPair && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              if (typeof window.openWhatsAppPairingWindow === 'function') {
                window.openWhatsAppPairingWindow();
              } else {
                const slug = config.role_slug || user?.roleSlug || 'user';
                window.open(`/${slug}/whatsapp-pairing`, '_blank', 'noopener');
              }
            }}
          >
            🔗 {t('whatsapp.open_pairing_window', 'Open Device Pairing Window ↗')}
          </button>
        )}
      </div>

      {/* Configuration Form */}
      <form onSubmit={handleSave}>
        <fieldset disabled={!canManage} style={{ border: 'none', padding: 0, margin: 0 }}>
          {/* Standalone Service Connection */}
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10, marginBottom: 6 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 6 }}>
                  {t('whatsapp.service_connection_title', 'Standalone Service Connection')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0, marginBottom: 16 }}>
                  {t(
                    'whatsapp.service_connection_desc',
                    'Point the Lab service to your local whatsapp-service container/PM2 instance or any external compatible standalone WhatsApp server.'
                  )}
                </p>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {t('whatsapp.active_endpoint', 'Active endpoint:')}{' '}
                <code style={{ color: 'var(--teal)' }}>
                  {config.wa_api_mode === 'v1_gateway'
                    ? `${config.effective_service_url}/api/v1/messages/send`
                    : config.effective_service_url}
                </code>
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
              <div>
                <label style={fieldLabelStyle}>{t('whatsapp.api_mode', 'WhatsApp Service API Mode')}</label>
                <select
                  style={textInputStyle}
                  value={config.wa_api_mode}
                  onChange={(e) => setField('wa_api_mode', e.target.value as 'builtin' | 'v1_gateway')}
                >
                  <option value="v1_gateway">External Gateway (POST /api/v1/messages/send · X-API-Key)</option>
                  <option value="builtin">Built-in Standalone Service (POST /api/whatsapp/send)</option>
                </select>
                <small style={{ color: 'var(--muted)', fontSize: 11 }}>
                  {config.wa_api_mode === 'v1_gateway'
                    ? 'Sends JSON { to, text, sync: true } with X-API-Key header to /api/v1/messages/send.'
                    : 'Uses the companion whatsapp-service container/PM2 API.'}
                </small>
              </div>

              <div>
                <label style={fieldLabelStyle}>
                  {config.wa_api_mode === 'v1_gateway'
                    ? t('whatsapp.gateway_base_url', 'WhatsApp Gateway Base URL')
                    : t('whatsapp.service_url', 'WhatsApp Service URL')}
                </label>
                <input
                  type="url"
                  style={textInputStyle}
                  placeholder={config.wa_api_mode === 'v1_gateway' ? 'http://143.47.244.219:5000' : 'http://localhost:5050'}
                  value={config.wa_service_url}
                  onChange={(e) => setField('wa_service_url', e.target.value)}
                />
                <small style={{ color: 'var(--muted)', fontSize: 11 }}>
                  {config.wa_api_mode === 'v1_gateway'
                    ? 'Root URL without /admin/ (e.g. http://143.47.244.219:5000 or http://127.0.0.1:5000).'
                    : t('whatsapp.service_url_hint', 'Leave blank to use default/env (WA_SERVICE_URL or http://localhost:5050).')}
                </small>
              </div>

              <div>
                <label style={fieldLabelStyle}>{t('whatsapp.pairing_url', 'External QR Pairing Page URL (Optional)')}</label>
                <input
                  type="url"
                  style={textInputStyle}
                  placeholder="http://143.47.244.219:5000/admin/"
                  value={config.wa_pairing_url}
                  onChange={(e) => setField('wa_pairing_url', e.target.value)}
                />
                <small style={{ color: 'var(--muted)', fontSize: 11 }}>
                  When set, clicking the top-bar 💬 WhatsApp button redirects authorized users directly to this QR pairing link.
                </small>
              </div>

              {config.wa_api_mode !== 'v1_gateway' && (
                <div>
                  <label style={fieldLabelStyle}>{t('whatsapp.center_id', 'Center / Session ID')}</label>
                  <input
                    type="text"
                    style={textInputStyle}
                    placeholder="lab"
                    value={config.wa_center_id}
                    onChange={(e) => setField('wa_center_id', e.target.value)}
                  />
                  <small style={{ color: 'var(--muted)', fontSize: 11 }}>
                    {t('whatsapp.center_id_hint', 'Identifies which session to use when sharing one standalone WhatsApp server.')}
                  </small>
                </div>
              )}

              <div>
                <label style={fieldLabelStyle}>
                  {config.wa_api_mode === 'v1_gateway'
                    ? t('whatsapp.api_key_v1', 'X-API-Key (Live Key)')
                    : t('whatsapp.api_key', 'API Key (Optional)')}{' '}
                  {config.wa_api_key_set && !clearApiKey && (
                    <span style={{ color: 'var(--ok)', fontWeight: 600 }}>• {t('whatsapp.key_configured', 'Configured')}</span>
                  )}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="password"
                    style={textInputStyle}
                    placeholder={
                      config.wa_api_key_set && !clearApiKey
                        ? '•••••••• (leave blank to keep current)'
                        : 'Optional X-API-Key / Bearer token'
                    }
                    value={apiKeyInput}
                    onChange={(e) => {
                      setApiKeyInput(e.target.value);
                      if (e.target.value) setClearApiKey(false);
                    }}
                  />
                  {config.wa_api_key_set && !clearApiKey && (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => {
                        setClearApiKey(true);
                        setApiKeyInput('');
                      }}
                      title={t('whatsapp.clear_key', 'Clear saved API key')}
                    >
                      ✕
                    </button>
                  )}
                </div>
                {clearApiKey && (
                  <small style={{ color: 'var(--warn)', fontSize: 11 }}>
                    {t('whatsapp.key_will_clear', 'Saved API key will be cleared when you save.')}
                  </small>
                )}
              </div>

              <div>
                <label style={fieldLabelStyle}>{t('whatsapp.public_base_url', 'Lab Public URL for Report Links (Optional)')}</label>
                <input
                  type="url"
                  style={textInputStyle}
                  placeholder="https://lab.example.com"
                  value={config.wa_public_base_url}
                  onChange={(e) => setField('wa_public_base_url', e.target.value)}
                />
                <small style={{ color: 'var(--muted)', fontSize: 11 }}>
                  {t(
                    'whatsapp.public_base_url_hint',
                    'Use a domain name (e.g. https://lab.example.com or http://143.47.244.219.nip.io:9050) — WhatsApp does not auto-link raw IP addresses.'
                  )}
                </small>
              </div>
            </div>

            {canManage && (
              <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <button type="button" className="btn ghost" onClick={handleTestConnection} disabled={testingConn}>
                  🔌 {testingConn ? t('whatsapp.testing', 'Testing...') : t('whatsapp.test_connection', 'Test Connection')}
                </button>
                {connResult && (
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: connResult.ok ? 'var(--ok)' : 'var(--danger)' }}>
                    {connResult.ok ? '✅ ' : '❌ '}
                    {connResult.text}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Messaging Preferences */}
          <div style={panelStyle}>
            <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 15 }}>
              {t('settings.messaging_settings', 'Messaging Settings')}
            </h3>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
              <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={config.msg_enabled}
                  onChange={(e) => setField('msg_enabled', e.target.checked)}
                  style={{ marginRight: 10, width: 16, height: 16 }}
                />
                {t('settings.enable_notifications', 'Enable Automatic Notifications')}
              </label>

              {config.msg_enabled && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <label style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                    {t('settings.method_label', 'Method:')}
                  </label>
                  <select
                    value={config.msg_method}
                    onChange={(e) => setField('msg_method', e.target.value)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 8,
                      background: 'var(--bg-2)',
                      color: 'var(--text)',
                      border: '1px solid var(--border-strong)',
                      width: 'auto',
                    }}
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">Direct SMS</option>
                  </select>
                </div>
              )}
            </div>

            {config.msg_method === 'sms' ? (
              <div>
                <label style={fieldLabelStyle}>{t('settings.lab_phone_sender', 'Lab Phone Number (SMS Sender)')}</label>
                <input
                  type="tel"
                  style={textInputStyle}
                  placeholder="e.g. +201000000000"
                  value={config.msg_phone}
                  onChange={(e) => setField('msg_phone', e.target.value)}
                />
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                ℹ️ {t('whatsapp.sender_paired_note', 'Messages are sent automatically from the WhatsApp account paired in your WhatsApp service — no separate sender phone number is needed.')}
              </p>
            )}
          </div>

          {/* Custom Client Notification Message */}
          <div style={panelStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
              <div>
                <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 4 }}>
                  ✉️ {t('whatsapp.custom_message_title', 'Custom Client Notification Message')}
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: 12, margin: 0 }}>
                  {t(
                    'whatsapp.custom_message_desc',
                    'Customize the message sent to clients when their lab results are ready. Leave blank or reset to use the default message.'
                  )}
                </p>
              </div>
              <button
                type="button"
                className="btn ghost"
                style={{ fontSize: 12, padding: '6px 12px' }}
                onClick={() => setField('wa_message_template', config.wa_default_message_template || DEFAULT_TEMPLATE)}
              >
                ↺ {t('whatsapp.reset_default_msg', 'Reset to Default')}
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 10 }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)', marginRight: 4 }}>
                {t('whatsapp.click_insert_var', 'Click to insert variable:')}
              </span>
              {MESSAGE_VARIABLES.map((token) => (
                <button
                  key={token}
                  type="button"
                  className="wa-var-chip"
                  onClick={() => insertVariable(token)}
                >
                  {token}
                </button>
              ))}
            </div>

            <textarea
              ref={templateTextareaRef}
              rows={6}
              dir="auto"
              style={{ ...textInputStyle, resize: 'vertical', lineHeight: 1.6, fontFamily: 'inherit' }}
              placeholder={config.wa_default_message_template || DEFAULT_TEMPLATE}
              value={config.wa_message_template}
              onChange={(e) => setField('wa_message_template', e.target.value)}
            />

            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                {t('whatsapp.message_preview', 'Live Message Preview')}
              </div>
              <div dir="auto" className="wa-preview-bubble">
                {previewMessage}
              </div>
            </div>

            {isMaster && (
              <div
                style={{
                  marginTop: 16,
                  paddingTop: 14,
                  borderTop: '1px solid var(--border)',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: 'var(--text)' }}>
                  <input
                    type="checkbox"
                    checked={config.wa_show_custom_msg_in_pairing}
                    onChange={(e) => setField('wa_show_custom_msg_in_pairing', e.target.checked)}
                    style={{ width: 16, height: 16, margin: 0 }}
                  />
                  <span>
                    <strong>{t('whatsapp.show_msg_in_pairing_toggle', 'Show custom client message in the Pairing window for authorized users')}</strong>
                    <span style={{ display: 'block', fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                      {t(
                        'whatsapp.show_msg_in_pairing_hint',
                        'Master control: when enabled, users who have WhatsApp Pairing permission can also view and edit this client message inside the topbar pairing window.'
                      )}
                    </span>
                  </span>
                </label>
              </div>
            )}
          </div>

          {canManage && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 24 }}>
              <button type="submit" className="btn" disabled={saving} style={{ fontWeight: 700, padding: '10px 22px' }}>
                💾 {saving ? t('whatsapp.saving', 'Saving...') : t('whatsapp.save_config', 'Save WhatsApp Configuration')}
              </button>
            </div>
          )}
        </fieldset>
      </form>

      {/* Send Test Message */}
      {canManage && (
        <div style={panelStyle}>
          <h3 style={{ color: 'var(--text)', marginTop: 0, marginBottom: 6 }}>
            {t('whatsapp.send_test_title', 'Send Test Message')}
          </h3>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0, marginBottom: 14 }}>
            {t('whatsapp.send_test_desc', 'Verify end-to-end delivery through the saved standalone WhatsApp / SMS service.')}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) 2fr auto', gap: 12, alignItems: 'end' }}>
            <div>
              <label style={fieldLabelStyle}>{t('whatsapp.test_phone', 'Recipient Phone')}</label>
              <input
                type="tel"
                style={textInputStyle}
                placeholder="01000000000"
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
              />
            </div>
            <div>
              <label style={fieldLabelStyle}>{t('whatsapp.test_message', 'Message')}</label>
              <input
                type="text"
                style={textInputStyle}
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
              />
            </div>
            <button type="button" className="btn ghost" onClick={handleSendTestMessage} disabled={sendingTest}>
              📨 {sendingTest ? t('whatsapp.sending', 'Sending...') : t('whatsapp.send_test', 'Send Test')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
