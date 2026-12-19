"""HTTP client helper for talking to the standalone WhatsApp / SMS service.

Reads connection settings from `LabConfig` first, falling back to environment variables
(`WA_SERVICE_URL`, `WA_API_KEY`, `WA_CENTER_ID`, `WA_PUBLIC_BASE_URL`). Uses Python's
standard library (`urllib.request`) so `lab-service` requires no extra runtime packages.
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import has_app_context


DEFAULT_WA_SERVICE_URL = 'http://localhost:5050'
DEFAULT_WA_CENTER_ID = 'lab'


def normalize_base_url(url):
    """Strip whitespace and trailing slash; return '' if empty."""
    cleaned = (url or '').strip().rstrip('/')
    return cleaned


def validate_service_url(url):
    """Validate that a non-empty URL uses http:// or https:// with a hostname."""
    cleaned = normalize_base_url(url)
    if not cleaned:
        return True, ''
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        return False, 'WhatsApp Service URL must start with http:// or https:// and include a host (e.g. http://localhost:5050).'
    return True, cleaned


def get_whatsapp_config(config=None):
    """Return effective standalone WhatsApp service settings (DB overrides env defaults)."""
    env_url = normalize_base_url(os.environ.get('WA_SERVICE_URL', ''))
    env_port = (os.environ.get('NODE_PORT') or '5050').strip()
    fallback_url = env_url or f'http://localhost:{env_port}'

    cfg = {
        'service_url': fallback_url,
        'configured_service_url': '',
        'api_key': (os.environ.get('WA_API_KEY') or '').strip(),
        'center_id': (os.environ.get('WA_CENTER_ID') or DEFAULT_WA_CENTER_ID).strip() or DEFAULT_WA_CENTER_ID,
        'public_base_url': normalize_base_url(os.environ.get('WA_PUBLIC_BASE_URL', '')),
        'msg_enabled': False,
        'msg_method': 'whatsapp',
        'msg_phone': '',
    }

    db_cfg = config
    if db_cfg is None and has_app_context():
        try:
            from src.models.lab_config import LabConfig
            db_cfg = LabConfig.get_config()
        except Exception:
            db_cfg = None

    if db_cfg is not None:
        db_url = normalize_base_url(getattr(db_cfg, 'wa_service_url', '') or '')
        cfg['configured_service_url'] = db_url
        if db_url:
            cfg['service_url'] = db_url
        db_key = (getattr(db_cfg, 'wa_api_key', '') or '').strip()
        if db_key:
            cfg['api_key'] = db_key
        db_center = (getattr(db_cfg, 'wa_center_id', '') or '').strip()
        if db_center:
            cfg['center_id'] = db_center
        db_pub = normalize_base_url(getattr(db_cfg, 'wa_public_base_url', '') or '')
        if db_pub:
            cfg['public_base_url'] = db_pub
        cfg['msg_enabled'] = bool(getattr(db_cfg, 'msg_enabled', False))
        cfg['msg_method'] = (getattr(db_cfg, 'msg_method', 'whatsapp') or 'whatsapp').strip()
        cfg['msg_phone'] = (getattr(db_cfg, 'msg_phone', '') or '').strip()

    return cfg


def request_whatsapp_service(
    method,
    path,
    payload=None,
    query=None,
    timeout=15,
    override_url=None,
    override_api_key=None,
):
    """Issue an HTTP request to the configured standalone WhatsApp service.

    Returns a tuple: `(ok: bool, http_status: int, data: dict)`.
    """
    cfg = get_whatsapp_config()
    base_url = normalize_base_url(override_url) if override_url is not None and override_url.strip() else cfg['service_url']
    api_key = override_api_key.strip() if override_api_key is not None and override_api_key.strip() else cfg['api_key']

    valid, normalized_or_err = validate_service_url(base_url)
    if not valid or not normalized_or_err:
        return False, 400, {'error': normalized_or_err or 'WhatsApp Service URL is not configured.'}

    url = f'{normalized_or_err}{path}'
    if query:
        qs = urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        if qs:
            url = f'{url}?{qs}'

    headers = {'Accept': 'application/json'}
    if api_key:
        headers['X-API-Key'] = api_key
        headers['Authorization'] = f'Bearer {api_key}'

    body_bytes = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        body_bytes = json.dumps(payload).encode('utf-8')

    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method.upper())
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode('utf-8', errors='replace')
            elapsed_ms = int((time.monotonic() - started) * 1000)
            try:
                parsed = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                parsed = {'raw': raw}
            if isinstance(parsed, dict):
                parsed.setdefault('latency_ms', elapsed_ms)
            return True, resp.status, parsed
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', errors='replace') if hasattr(e, 'read') else ''
        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {'error': raw or f'HTTP {e.code}'}
        if not isinstance(parsed, dict):
            parsed = {'error': str(parsed)}
        parsed.setdefault('error', f'WhatsApp service returned HTTP {e.code}')
        return False, e.code, parsed
    except urllib.error.URLError as e:
        reason = getattr(e, 'reason', e)
        return False, 503, {
            'status': 'unreachable',
            'error': f'Cannot reach WhatsApp service at {normalized_or_err}: {reason}',
        }
    except Exception as e:
        return False, 502, {
            'status': 'error',
            'error': f'WhatsApp service request failed: {e}',
        }


def get_whatsapp_status(override_url=None, override_api_key=None, override_center_id=None):
    cfg = get_whatsapp_config()
    center_id = (override_center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID
    return request_whatsapp_service(
        'GET',
        '/api/whatsapp/status',
        query={'centerId': center_id},
        timeout=10,
        override_url=override_url,
        override_api_key=override_api_key,
    )


def test_whatsapp_connection(override_url=None, override_api_key=None, override_center_id=None):
    """Check connectivity to the standalone WhatsApp service (checks /api/whatsapp/status)."""
    ok, code, data = get_whatsapp_status(
        override_url=override_url,
        override_api_key=override_api_key,
        override_center_id=override_center_id,
    )
    if ok:
        return True, code, data
    return False, code, data


def send_whatsapp_message(phone, message, pdf_url=None, center_id=None):
    cfg = get_whatsapp_config()
    payload = {
        'centerId': (center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID,
        'phone': str(phone).strip(),
        'message': str(message),
    }
    if pdf_url:
        payload['pdfUrl'] = str(pdf_url).strip()
    return request_whatsapp_service('POST', '/api/whatsapp/send', payload=payload, timeout=30)


def send_sms_message(phone, message, center_id=None):
    cfg = get_whatsapp_config()
    payload = {
        'centerId': (center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID,
        'phone': str(phone).strip(),
        'message': str(message),
    }
    return request_whatsapp_service('POST', '/api/sms/send', payload=payload, timeout=20)


def logout_whatsapp_session(center_id=None):
    cfg = get_whatsapp_config()
    payload = {'centerId': (center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID}
    return request_whatsapp_service('POST', '/api/whatsapp/logout', payload=payload, timeout=15)


def restart_whatsapp_session(center_id=None):
    cfg = get_whatsapp_config()
    payload = {'centerId': (center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID}
    return request_whatsapp_service('POST', '/api/whatsapp/restart', payload=payload, timeout=15)
