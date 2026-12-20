"""HTTP client helper for talking to the standalone WhatsApp / SMS service
or an external v1 WhatsApp Gateway (`POST /api/v1/messages/send`).

Reads connection settings from `LabConfig` first, falling back to environment variables
(`WA_SERVICE_URL`, `WA_API_MODE`, `WA_PAIRING_URL`, `WA_API_KEY`, `WA_CENTER_ID`,
`WA_PUBLIC_BASE_URL`). Uses Python's standard library (`urllib.request`) so `lab-service`
requires no extra runtime packages.
"""

import base64
import json
import mimetypes
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import current_app, has_app_context


DEFAULT_WA_SERVICE_URL = 'http://localhost:5050'
DEFAULT_WA_CENTER_ID = 'lab'
VALID_WA_API_MODES = ('builtin', 'v1_gateway')


def normalize_base_url(url):
    """Strip whitespace and trailing slash; return '' if empty."""
    cleaned = (url or '').strip().rstrip('/')
    return cleaned


def derive_gateway_api_base(url):
    """Strip common UI/endpoint suffixes (e.g. /admin, /api/v1/messages/send) to get the API origin."""
    cleaned = normalize_base_url(url)
    if not cleaned:
        return ''
    parsed = urllib.parse.urlparse(cleaned)
    path = (parsed.path or '').rstrip('/')
    for suffix in ('/api/v1/messages/send', '/api/v1/messages', '/api/v1', '/admin'):
        if path.lower().endswith(suffix):
            path = path[: -len(suffix)].rstrip('/')
            break
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, path, '', '', '')).rstrip('/')


def normalize_whatsapp_recipient(phone):
    """Normalize a phone number to international digits-only format (e.g. 201212345678)."""
    digits = re.sub(r'\D+', '', str(phone or ''))
    if digits.startswith('00') and len(digits) > 4:
        digits = digits[2:]
    # Egyptian local mobile format: 01XXXXXXXXX (11 digits) -> 201XXXXXXXXX
    if len(digits) == 11 and digits.startswith('01'):
        digits = '2' + digits
    return digits


def _clean_error_text(raw, fallback):
    """Turn an HTML error page (e.g. Express 404) into a concise plain-text error."""
    text = (raw or '').strip()
    if not text:
        return fallback
    pre_match = re.search(r'<pre[^>]*>(.*?)</pre>', text, flags=re.IGNORECASE | re.DOTALL)
    if pre_match:
        return re.sub(r'\s+', ' ', pre_match.group(1)).strip()
    if '<html' in text.lower() or '<!doctype' in text.lower():
        stripped = re.sub(r'<[^>]+>', ' ', text)
        stripped = re.sub(r'\s+', ' ', stripped).strip()
        return stripped[:240] or fallback
    return text[:300]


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
    env_mode = (os.environ.get('WA_API_MODE') or 'builtin').strip().lower()
    if env_mode not in VALID_WA_API_MODES:
        env_mode = 'builtin'

    cfg = {
        'service_url': fallback_url,
        'configured_service_url': '',
        'api_mode': env_mode,
        'pairing_url': (os.environ.get('WA_PAIRING_URL') or '').strip(),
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
        db_mode = (getattr(db_cfg, 'wa_api_mode', '') or '').strip().lower()
        if db_mode in VALID_WA_API_MODES:
            cfg['api_mode'] = db_mode
        db_pairing = (getattr(db_cfg, 'wa_pairing_url', '') or '').strip()
        if db_pairing:
            cfg['pairing_url'] = db_pairing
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
    strip_ui_suffix=False,
    send_bearer=True,
):
    """Issue an HTTP request to the configured standalone WhatsApp service.

    Returns a tuple: `(ok: bool, http_status: int, data: dict)`.
    """
    cfg = get_whatsapp_config()
    raw_base = override_url if (override_url is not None and override_url.strip()) else cfg['service_url']
    base_url = derive_gateway_api_base(raw_base) if strip_ui_suffix else normalize_base_url(raw_base)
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
        if send_bearer:
            headers['Authorization'] = f'Bearer {api_key}'

    body_bytes = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        body_bytes = json.dumps(payload, ensure_ascii=False).encode('utf-8')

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
            parsed = {'error': _clean_error_text(raw, f'WhatsApp service returned HTTP {e.code}')}
        if not isinstance(parsed, dict):
            parsed = {'error': str(parsed)}
        parsed.setdefault('error', f'WhatsApp service returned HTTP {e.code}')
        parsed.setdefault('target_url', url)
        parsed.setdefault('api_mode', cfg.get('api_mode', 'builtin'))
        return False, e.code, parsed
    except urllib.error.URLError as e:
        reason = getattr(e, 'reason', e)
        return False, 503, {
            'status': 'unreachable',
            'target_url': url,
            'api_mode': cfg.get('api_mode', 'builtin'),
            'error': f'Cannot reach WhatsApp service at {normalized_or_err}: {reason}',
        }
    except Exception as e:
        return False, 502, {
            'status': 'error',
            'target_url': url,
            'api_mode': cfg.get('api_mode', 'builtin'),
            'error': f'WhatsApp service request failed: {e}',
        }


def get_whatsapp_status(override_url=None, override_api_key=None, override_center_id=None, override_api_mode=None):
    cfg = get_whatsapp_config()
    mode = (override_api_mode or cfg['api_mode'] or 'builtin').strip().lower()
    if mode == 'v1_gateway':
        return _probe_v1_gateway(override_url=override_url or cfg['service_url'], pairing_url=cfg['pairing_url'])

    center_id = (override_center_id or cfg['center_id']).strip() or DEFAULT_WA_CENTER_ID
    return request_whatsapp_service(
        'GET',
        '/api/whatsapp/status',
        query={'centerId': center_id},
        timeout=10,
        override_url=override_url,
        override_api_key=override_api_key,
    )


def _probe_v1_gateway(override_url=None, pairing_url=None):
    """Verify network reachability to an external v1 WhatsApp Gateway."""
    cfg = get_whatsapp_config()
    raw_target = (pairing_url or '').strip() or (override_url or '').strip() or cfg['service_url']
    api_base = derive_gateway_api_base(override_url or cfg['service_url'] or raw_target)
    valid, clean_target = validate_service_url(raw_target)
    if not valid or not clean_target:
        return False, 400, {'error': clean_target or 'WhatsApp Gateway URL is not configured.'}

    req = urllib.request.Request(clean_target, method='GET')
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            elapsed_ms = int((time.monotonic() - started) * 1000)
            return True, resp.status, {
                'status': 'external_gateway',
                'message': f'External WhatsApp Gateway reachable at {api_base} (send endpoint: /api/v1/messages/send). Use "Send Test" below to verify your X-API-Key.',
                'latency_ms': elapsed_ms,
                'pairing_url': (pairing_url or '').strip() or clean_target,
            }
    except urllib.error.HTTPError as e:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        if e.code < 500:
            return True, 200, {
                'status': 'external_gateway',
                'message': f'External WhatsApp Gateway reachable at {api_base} (HTTP {e.code}, send endpoint: /api/v1/messages/send). Use "Send Test" below to verify your X-API-Key.',
                'latency_ms': elapsed_ms,
                'pairing_url': (pairing_url or '').strip() or clean_target,
            }
        return False, e.code, {'status': 'error', 'error': f'Gateway returned HTTP {e.code}'}
    except urllib.error.URLError as e:
        reason = getattr(e, 'reason', e)
        return False, 503, {
            'status': 'unreachable',
            'error': f'Cannot reach WhatsApp Gateway at {clean_target}: {reason}',
        }
    except Exception as e:
        return False, 502, {'status': 'error', 'error': f'Gateway check failed: {e}'}


def test_whatsapp_connection(
    override_url=None,
    override_api_key=None,
    override_center_id=None,
    override_api_mode=None,
    override_pairing_url=None,
):
    """Check connectivity to the configured standalone WhatsApp service or external v1 gateway."""
    cfg = get_whatsapp_config()
    mode = (override_api_mode or cfg['api_mode'] or 'builtin').strip().lower()
    if mode == 'v1_gateway':
        return _probe_v1_gateway(
            override_url=override_url or cfg['service_url'],
            pairing_url=override_pairing_url if override_pairing_url is not None else cfg['pairing_url'],
        )
    ok, code, data = get_whatsapp_status(
        override_url=override_url,
        override_api_key=override_api_key,
        override_center_id=override_center_id,
        override_api_mode='builtin',
    )
    return ok, code, data


def _load_media_attachment(pdf_ref):
    """Resolve a report path or URL into a v1 gateway media dict `{mimetype, data, filename}`.

    Reads directly from `current_app.static_folder` when the reference points to `/static/...`
    (fast, no loopback HTTP needed), falling back to an HTTP GET for external URLs.
    Returns `None` if the file cannot be read or exceeds 15 MB.
    """
    raw = (pdf_ref or '').strip()
    if not raw:
        return None

    parsed = urllib.parse.urlparse(raw)
    url_path = urllib.parse.unquote(parsed.path or raw)
    filename = os.path.basename(url_path) or 'report.pdf'
    raw_bytes = None

    # 1. Try reading directly from Flask's static folder (e.g. /static/reports/...)
    if has_app_context() and getattr(current_app, 'static_folder', None):
        static_root = os.path.abspath(current_app.static_folder)
        rel = url_path.lstrip('/')
        if rel.startswith('static/'):
            rel = rel[len('static/'):]
        candidate = os.path.abspath(os.path.join(static_root, rel))
        if candidate.startswith(static_root + os.sep) and os.path.isfile(candidate):
            try:
                if os.path.getsize(candidate) <= 15 * 1024 * 1024:
                    with open(candidate, 'rb') as f:
                        raw_bytes = f.read()
            except Exception:
                raw_bytes = None

    # 2. Fallback to HTTP download for remote URLs
    if raw_bytes is None and parsed.scheme in ('http', 'https'):
        try:
            with urllib.request.urlopen(raw, timeout=15) as resp:
                data = resp.read(15 * 1024 * 1024 + 1)
                if len(data) <= 15 * 1024 * 1024:
                    raw_bytes = data
        except Exception:
            raw_bytes = None

    if not raw_bytes:
        return None

    guessed_mime, _ = mimetypes.guess_type(filename)
    mimetype = guessed_mime or ('application/pdf' if filename.lower().endswith('.pdf') else 'application/octet-stream')
    return {
        'mimetype': mimetype,
        'data': base64.b64encode(raw_bytes).decode('ascii'),
        'filename': filename,
    }


def send_whatsapp_message(phone, message, pdf_url=None, center_id=None, pdf_urls=None):
    cfg = get_whatsapp_config()
    if cfg.get('api_mode') == 'v1_gateway':
        to_digits = normalize_whatsapp_recipient(phone)
        if not to_digits:
            return False, 400, {'error': 'Invalid recipient phone number.'}

        # Collect unique report URLs/paths (supports single pdf_url or multiple pdf_urls)
        refs = []
        for item in (pdf_urls or []):
            s = str(item or '').strip()
            if s and s not in refs:
                refs.append(s)
        if pdf_url:
            s = str(pdf_url).strip()
            if s and s not in refs:
                refs.insert(0, s)

        attachments = []
        for ref in refs:
            att = _load_media_attachment(ref)
            if att:
                attachments.append(att)

        # Primary message: text + first PDF/media attachment (if available)
        first_payload = {
            'to': to_digits,
            'text': str(message),
            'sync': True,
        }
        if attachments:
            first_payload['media'] = attachments[0]

        ok, code, resp = request_whatsapp_service(
            'POST',
            '/api/v1/messages/send',
            payload=first_payload,
            timeout=45,
            strip_ui_suffix=True,
            send_bearer=False,
        )
        if not ok:
            return False, code, resp

        # Send any additional PDF attachments for multi-report visits
        for idx, extra_att in enumerate(attachments[1:], start=2):
            extra_payload = {
                'to': to_digits,
                'text': f'📄 التقرير {idx}: {extra_att["filename"]}',
                'media': extra_att,
                'sync': True,
            }
            ex_ok, ex_code, ex_resp = request_whatsapp_service(
                'POST',
                '/api/v1/messages/send',
                payload=extra_payload,
                timeout=45,
                strip_ui_suffix=True,
                send_bearer=False,
            )
            if not ex_ok:
                return False, ex_code, ex_resp

        if isinstance(resp, dict):
            resp['attachments_sent'] = len(attachments)
        return True, code, resp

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
