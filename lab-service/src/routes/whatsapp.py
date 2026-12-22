"""Blueprint exposing WhatsApp & SMS configuration and proxy endpoints for the Lab GUI.

All communication with the standalone `whatsapp-service` (or any compatible external
WhatsApp service configured in the GUI) passes through these endpoints so:
- API keys never leave the backend,
- remote/HTTPS/cross-origin standalone services work without browser CORS or mixed-content errors,
- admins can switch the target WhatsApp service live from the dedicated WhatsApp GUI tab.
"""

from functools import wraps
from datetime import datetime
import json
import socket
import threading
import time
from urllib.parse import quote, urlparse
from flask import Blueprint, has_request_context, jsonify, request, session

from src.models.user import db, PatientVisit, AdminNotification, SuspendedReportDelivery
from src.models.client import Client
from src.models.junctions import VisitReport
from src.models.lab_config import LabConfig
from src.utils.audit import log_activity
from src.utils.access_control import (
    DEFAULT_WA_MESSAGE_TEMPLATE,
    get_role_url_slug,
    is_session_master,
    user_can_manage_whatsapp,
    user_can_pair_whatsapp,
)
from src.utils.whatsapp_client import (
    DEFAULT_WA_CENTER_ID,
    VALID_WA_API_MODES,
    derive_gateway_api_base,
    get_whatsapp_config,
    get_whatsapp_status,
    logout_whatsapp_session,
    normalize_base_url,
    restart_whatsapp_session,
    send_sms_message,
    send_whatsapp_message,
    test_whatsapp_connection,
    validate_service_url,
)

whatsapp_bp = Blueprint('whatsapp', __name__)


def _require_whatsapp_manage(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not session.get('user_id'):
            return jsonify({'error': 'Authentication required'}), 401
        if not user_can_manage_whatsapp():
            return jsonify({'error': 'Permission denied: whatsapp or settings access required'}), 403
        return f(*args, **kwargs)
    return decorated


def _require_whatsapp_pair(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not session.get('user_id'):
            return jsonify({'error': 'Authentication required'}), 401
        if not user_can_pair_whatsapp():
            return jsonify({'error': 'Permission denied: WhatsApp pairing permission from Master is required'}), 403
        return f(*args, **kwargs)
    return decorated


def _serialize_whatsapp_config(config):
    effective = get_whatsapp_config(config)
    is_master = is_session_master()
    can_manage = user_can_manage_whatsapp()
    can_pair = user_can_pair_whatsapp()
    show_msg_in_pairing = bool(config.wa_show_custom_msg_in_pairing)
    effective_url = effective['service_url']
    if effective.get('api_mode') == 'v1_gateway':
        effective_url = derive_gateway_api_base(effective_url) or effective_url
    return {
        'msg_enabled': bool(config.msg_enabled),
        'msg_method': config.msg_method or 'whatsapp',
        'msg_phone': config.msg_phone or '',
        'wa_service_url': config.wa_service_url or '',
        'wa_api_mode': effective.get('api_mode', 'builtin'),
        'wa_pairing_url': effective.get('pairing_url', ''),
        'effective_service_url': effective_url,
        'wa_api_key_set': bool(config.wa_api_key),
        'wa_center_id': config.wa_center_id or DEFAULT_WA_CENTER_ID,
        'wa_public_base_url': config.wa_public_base_url or '',
        'wa_message_template': config.wa_message_template or '',
        'wa_default_message_template': DEFAULT_WA_MESSAGE_TEMPLATE,
        'wa_show_custom_msg_in_pairing': show_msg_in_pairing,
        'lab_name': config.lab_name or '',
        'lab_phone': config.lab_phone or '',
        'can_manage': can_manage,
        'can_pair': can_pair,
        'can_edit_message_in_pairing': is_master or (can_pair and show_msg_in_pairing),
        'is_master': is_master,
        'role_slug': get_role_url_slug(),
    }


@whatsapp_bp.route('/config', methods=['GET'])
def get_config():
    config = LabConfig.get_config()
    return jsonify(_serialize_whatsapp_config(config))


@whatsapp_bp.route('/config', methods=['POST'])
@_require_whatsapp_manage
def save_config():
    data = request.get_json(silent=True) or {}
    config = LabConfig.get_config()

    if 'wa_api_mode' in data:
        mode = str(data.get('wa_api_mode') or 'builtin').strip().lower()
        if mode not in VALID_WA_API_MODES:
            return jsonify({'error': f'API mode must be one of: {", ".join(VALID_WA_API_MODES)}.'}), 400
        config.wa_api_mode = mode

    if 'wa_service_url' in data:
        raw_url = str(data.get('wa_service_url') or '').strip()
        ok, res = validate_service_url(raw_url)
        if not ok:
            return jsonify({'error': res}), 400
        # If using v1_gateway and someone pasted .../admin/, auto-clean API base and keep pairing URL if blank
        if (config.wa_api_mode or 'builtin') == 'v1_gateway' and res:
            cleaned_base = derive_gateway_api_base(res)
            if cleaned_base and cleaned_base != res and not str(data.get('wa_pairing_url') or config.wa_pairing_url or '').strip():
                config.wa_pairing_url = raw_url
            config.wa_service_url = cleaned_base or res
        else:
            config.wa_service_url = res

    if 'wa_pairing_url' in data:
        raw_pair = str(data.get('wa_pairing_url') or '').strip()
        if raw_pair:
            ok, err_or_clean = validate_service_url(raw_pair)
            if not ok:
                return jsonify({'error': err_or_clean.replace('WhatsApp Service URL', 'External QR Pairing URL')}), 400
            # Preserve trailing slash if user explicitly provided one (e.g. /admin/)
            config.wa_pairing_url = raw_pair
        else:
            config.wa_pairing_url = ''

    if 'wa_public_base_url' in data:
        ok, res = validate_service_url(data.get('wa_public_base_url'))
        if not ok:
            return jsonify({'error': res.replace('WhatsApp Service URL', 'Lab Public Base URL')}), 400
        config.wa_public_base_url = res

    if data.get('wa_api_key_clear'):
        config.wa_api_key = ''
    elif data.get('wa_api_key'):
        config.wa_api_key = str(data['wa_api_key']).strip()

    if 'wa_center_id' in data:
        center_id = str(data.get('wa_center_id') or '').strip()
        config.wa_center_id = center_id or DEFAULT_WA_CENTER_ID

    if 'msg_enabled' in data:
        config.msg_enabled = bool(data['msg_enabled'])
    if 'msg_method' in data:
        method = str(data.get('msg_method') or 'whatsapp').strip().lower()
        if method not in ('whatsapp', 'sms'):
            return jsonify({'error': 'Messaging method must be "whatsapp" or "sms".'}), 400
        config.msg_method = method
    if 'msg_phone' in data:
        config.msg_phone = str(data.get('msg_phone') or '').strip()

    if 'wa_message_template' in data:
        config.wa_message_template = str(data.get('wa_message_template') or '').strip()

    if 'wa_show_custom_msg_in_pairing' in data:
        if is_session_master():
            config.wa_show_custom_msg_in_pairing = bool(data['wa_show_custom_msg_in_pairing'])
        else:
            return jsonify({'error': 'Only the Master account can change pairing window visibility settings.'}), 403

    db.session.commit()
    log_activity(
        event_type='update',
        resource='whatsapp_config',
        description=f'Updated WhatsApp service settings (enabled={config.msg_enabled}, url={config.wa_service_url or "default"})',
    )

    return jsonify({
        'success': True,
        'config': _serialize_whatsapp_config(config),
    })


@whatsapp_bp.route('/message-template', methods=['POST'])
def save_message_template():
    """Save the custom client notification message template from the Pairing window or WhatsApp tab."""
    if not session.get('user_id'):
        return jsonify({'error': 'Authentication required'}), 401

    config = LabConfig.get_config()
    allowed = (
        is_session_master()
        or user_can_manage_whatsapp()
        or (user_can_pair_whatsapp() and bool(config.wa_show_custom_msg_in_pairing))
    )
    if not allowed:
        return jsonify({'error': 'Permission denied: Master has not enabled editing the client message from this window.'}), 403

    data = request.get_json(silent=True) or {}
    config.wa_message_template = str(data.get('wa_message_template') or '').strip()
    db.session.commit()
    log_activity(
        event_type='update',
        resource='whatsapp_message_template',
        description='Updated custom WhatsApp client message template',
    )
    return jsonify({
        'success': True,
        'wa_message_template': config.wa_message_template or '',
        'wa_default_message_template': DEFAULT_WA_MESSAGE_TEMPLATE,
    })


@whatsapp_bp.route('/status', methods=['GET'])
def status_proxy():
    if not (user_can_pair_whatsapp() or user_can_manage_whatsapp()):
        return jsonify({'error': 'Permission denied: WhatsApp pairing access required'}), 403
    center_id = request.args.get('centerId') or None
    ok, code, data = get_whatsapp_status(override_center_id=center_id)
    if ok:
        return jsonify(data), 200
    # Return structured status payload so the UI can distinguish unreachable vs auth error
    payload = dict(data) if isinstance(data, dict) else {'error': str(data)}
    payload.setdefault('status', 'unreachable' if code == 503 else 'error')
    payload.setdefault('message', payload.get('error', 'Unable to reach WhatsApp service'))
    return jsonify(payload), code


@whatsapp_bp.route('/test-connection', methods=['POST'])
@_require_whatsapp_manage
def test_connection():
    data = request.get_json(silent=True) or {}
    override_url = data.get('wa_service_url')
    if override_url is not None and str(override_url).strip():
        ok_url, err_or_clean = validate_service_url(override_url)
        if not ok_url:
            return jsonify({'success': False, 'error': err_or_clean}), 400
        override_url = err_or_clean
    else:
        override_url = None

    override_key = (data.get('wa_api_key') or '').strip() or None
    override_center = (data.get('wa_center_id') or '').strip() or None
    override_mode = (data.get('wa_api_mode') or '').strip().lower() or None
    override_pairing = data.get('wa_pairing_url')
    if override_pairing is not None:
        override_pairing = str(override_pairing).strip()

    ok, code, resp = test_whatsapp_connection(
        override_url=override_url,
        override_api_key=override_key,
        override_center_id=override_center,
        override_api_mode=override_mode,
        override_pairing_url=override_pairing,
    )
    if ok:
        return jsonify({
            'success': True,
            'status': resp.get('status', 'ok'),
            'message': resp.get('message', 'Connected to standalone WhatsApp service'),
            'latency_ms': resp.get('latency_ms'),
            'qrCode': resp.get('qrCode'),
        }), 200
    return jsonify({
        'success': False,
        'error': resp.get('error') or resp.get('message') or f'Connection failed (HTTP {code})',
        'status': resp.get('status', 'error'),
    }), (code if code in (400, 401, 403, 502, 503) else 502)


@whatsapp_bp.route('/test-message', methods=['POST'])
@_require_whatsapp_manage
def send_test_message():
    data = request.get_json(silent=True) or {}
    phone = (data.get('phone') or '').strip()
    message = (data.get('message') or '').strip() or 'Test message from Helix Lab standalone WhatsApp integration.'
    method = (data.get('method') or '').strip().lower()

    if not phone:
        return jsonify({'error': 'Recipient phone number is required.'}), 400

    config = LabConfig.get_config()
    if method not in ('whatsapp', 'sms'):
        method = config.msg_method or 'whatsapp'

    if method == 'sms':
        ok, code, resp = send_sms_message(phone, message)
    else:
        ok, code, resp = send_whatsapp_message(phone, message)

    if ok:
        return jsonify({'success': True, 'message': resp.get('message', 'Test message sent!')}), 200
    return jsonify({'error': resp.get('error', 'Failed to send test message')}), (code if 400 <= code < 600 else 502)


@whatsapp_bp.route('/logout', methods=['POST'])
@_require_whatsapp_pair
def logout_proxy():
    data = request.get_json(silent=True) or {}
    center_id = (data.get('centerId') or '').strip() or None
    ok, code, resp = logout_whatsapp_session(center_id=center_id)
    if ok:
        log_activity(event_type='action', resource='whatsapp_session', description='Disconnected WhatsApp device session')
        return jsonify(resp), 200
    return jsonify({'error': resp.get('error', 'Failed to disconnect WhatsApp session')}), (code if 400 <= code < 600 else 502)


@whatsapp_bp.route('/restart', methods=['POST'])
@_require_whatsapp_pair
def restart_proxy():
    data = request.get_json(silent=True) or {}
    center_id = (data.get('centerId') or '').strip() or None
    ok, code, resp = restart_whatsapp_session(center_id=center_id)
    if ok:
        log_activity(event_type='action', resource='whatsapp_session', description='Restarted WhatsApp browser session')
        return jsonify(resp), 200
    return jsonify({'error': resp.get('error', 'Failed to restart WhatsApp session')}), (code if 400 <= code < 600 else 502)


def _find_visit(visit_id):
    if visit_id is None or str(visit_id).strip() == '':
        return None
    raw = str(visit_id).strip()
    visit = None
    if raw.isdigit():
        visit = db.session.get(PatientVisit, int(raw))
    if visit is None:
        visit = PatientVisit.query.filter_by(visit_id=raw).first()
    return visit


def _record_messaging_failure(visit_id, patient_name, phone, method, http_code, error_msg, target_url='', api_mode=''):
    """Mark the finished visit as `finished_send_failed`, close any stale suspended queue row,
    write an ActivityLog failure record, and send a clickable failure notification."""
    config = LabConfig.get_config()
    visit = _find_visit(visit_id)
    updated_status = None
    err_clean = str(error_msg or 'Unknown messaging error').strip()

    if visit is not None and (bool(config.msg_enabled) or visit.status == 'suspended_delivery'):
        visit.status = 'finished_send_failed'
        visit.touch_activity()
        updated_status = 'finished_send_failed'
        patient = db.session.get(Client, visit.patient_id)
        if patient:
            patient.sample_status = 'finished_send_failed'
            patient.updated_at = datetime.utcnow()
        # Close any open suspended delivery row so this visit never stays stuck in suspended
        SuspendedReportDelivery.query.filter_by(visit_id=visit.id, status='suspended').update(
            {'status': 'failed', 'last_error': err_clean[:500]},
            synchronize_session=False,
        )

    visit_label = visit.visit_id if visit else (str(visit_id) if visit_id else 'N/A')
    patient_label = (patient_name or (visit.patient_name if visit else '') or 'Unknown Patient').strip()
    endpoint_info = target_url or get_whatsapp_config(config).get('service_url', '')
    mode_info = api_mode or get_whatsapp_config(config).get('api_mode', 'builtin')

    log_desc = (
        f'Messaging delivery failed ({(method or "whatsapp").upper()}, mode={mode_info}, HTTP {http_code}) '
        f'for {patient_label} (visit={visit_label}, phone={phone or "none"}) '
        f'at {endpoint_info}: {err_clean}'
    )
    log_activity(
        event_type='messaging_error',
        resource='messaging',
        resource_id=str(visit.id) if visit else None,
        status='failed',
        description=log_desc,
    )

    action_str = f'highlight-failed-visits:{visit.id}' if visit else 'open-failed-sends'
    db.session.add(AdminNotification(
        message=(
            f'🚨 Failed to send {(method or "whatsapp").upper()} report to {patient_label} '
            f'(Visit {visit_label}, Phone: {phone or "N/A"}) — '
            f'HTTP {http_code} [{mode_info} @ {endpoint_info}]: {err_clean}'
        )[:300],
        type='danger',
        target_tab='test-results',
        permission='master_only',
        action=action_str[:290],
    ))
    db.session.commit()
    return updated_status, log_desc


_net_check_lock = threading.Lock()
_net_check_cache = {'ts': 0.0, 'ok': True}


def _is_internet_available(timeout=1.5, bypass_cache=False):
    """Fast TCP probe to public internet resolvers to tell an actual internet outage
    apart from a local/configured WhatsApp service error."""
    now = time.monotonic()
    with _net_check_lock:
        if not bypass_cache and (now - _net_check_cache['ts']) < 2.0:
            return _net_check_cache['ok']

    reachable = False
    for host, port in (('1.1.1.1', 443), ('8.8.8.8', 53), ('8.8.8.8', 443)):
        sock = None
        try:
            sock = socket.create_connection((host, port), timeout=timeout)
            reachable = True
            break
        except OSError:
            continue
        finally:
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass

    with _net_check_lock:
        _net_check_cache['ts'] = time.monotonic()
        _net_check_cache['ok'] = reachable
    return reachable


def _is_connectivity_interruption(http_code, error_msg, target_url='', client_offline=False, bypass_cache=True):
    """Return True ONLY when the failure is caused by an actual internet interruption
    (checked live via TCP probe or explicit browser offline state).
    When internet IS working and the WhatsApp service itself fails (Connection refused,
    unpaired, invalid key, HTTP 500/502/503/504, etc.), return False so the visit is
    marked `finished_send_failed` and a WhatsApp failure notification is sent."""
    # Missing patient phone / missing message body is always a local validation failure
    low = str(error_msg or '').lower()
    if http_code == 400 and ('no phone' in low or 'missing message' in low or 'invalid recipient' in low):
        return False

    # 1. Check actual internet connectivity FIRST (browser offline OR live server TCP probe).
    #    If the internet is genuinely down, suspend the report for auto-retry regardless of
    #    whether the local WhatsApp port also returned Connection Refused or 503.
    if client_offline or not _is_internet_available(bypass_cache=bypass_cache):
        return True

    # 2. Internet IS UP — therefore this failure came from the WhatsApp service itself
    #    (service stopped/refused, gateway 503/500, unpaired/QR, locked API key, etc.).
    return False


def _queue_suspended_delivery(
    visit_id, patient_name, phone, method, message,
    pdf_url=None, pdf_urls=None, http_code=503, error_msg='',
    target_url='', api_mode=''
):
    """Flag the visit as `suspended_delivery` and store its payload in `suspended_report_deliveries`
    so the background recovery worker auto-sends it as soon as internet/WhatsApp returns."""
    config = LabConfig.get_config()
    visit = _find_visit(visit_id)
    updated_status = None

    if visit is not None and bool(config.msg_enabled):
        visit.status = 'suspended_delivery'
        visit.touch_activity()
        updated_status = 'suspended_delivery'
        patient = db.session.get(Client, visit.patient_id)
        if patient:
            patient.sample_status = 'suspended_delivery'
            patient.updated_at = datetime.utcnow()

        existing = SuspendedReportDelivery.query.filter_by(visit_id=visit.id, status='suspended').first()
        urls_json = json.dumps(pdf_urls) if pdf_urls else None
        if existing:
            existing.phone = phone or existing.phone
            existing.message = message or existing.message
            existing.method = method or existing.method
            existing.pdf_url = pdf_url or existing.pdf_url
            existing.pdf_urls_json = urls_json or existing.pdf_urls_json
            existing.attempts = (existing.attempts or 0) + 1
            existing.last_error = str(error_msg or '')[:500]
        else:
            db.session.add(SuspendedReportDelivery(
                visit_id=visit.id,
                visit_code=visit.visit_id or '',
                patient_id=visit.patient_id,
                patient_name=(patient_name or visit.patient_name or '').strip(),
                phone=phone or '',
                method=method or 'whatsapp',
                message=message or '',
                pdf_url=pdf_url,
                pdf_urls_json=urls_json,
                status='suspended',
                attempts=1,
                last_error=str(error_msg or '')[:500],
                created_by=(session.get('username') if has_request_context() else 'system') or '',
            ))

    visit_label = visit.visit_id if visit else (str(visit_id) if visit_id else 'N/A')
    patient_label = (patient_name or (visit.patient_name if visit else '') or 'Unknown Patient').strip()
    endpoint_info = target_url or get_whatsapp_config(config).get('service_url', '')
    mode_info = api_mode or get_whatsapp_config(config).get('api_mode', 'builtin')
    err_clean = str(error_msg or 'Connection interrupted').strip()
    log_desc = (
        f'Report delivery SUSPENDED due to connection interruption ({(method or "whatsapp").upper()}, '
        f'mode={mode_info}, HTTP {http_code}) for {patient_label} (visit={visit_label}) '
        f'at {endpoint_info}: {err_clean} — queued for automatic retry when internet returns.'
    )
    log_activity(
        event_type='messaging_suspended',
        resource='messaging',
        resource_id=str(visit.id) if visit else None,
        status='pending',
        description=log_desc,
    )
    db.session.commit()
    return updated_status, log_desc


def _mark_visit_delivered_on_success(visit_id):
    visit = _find_visit(visit_id)
    if visit is not None:
        if visit.status in ('finished_send_failed', 'suspended_delivery'):
            visit.status = 'results_delivered_by_link'
            visit.touch_activity()
            patient = db.session.get(Client, visit.patient_id)
            if patient:
                patient.sample_status = 'delivered'
                patient.updated_at = datetime.utcnow()
        # Clear any suspended queue item for this visit if it was delivered
        SuspendedReportDelivery.query.filter_by(visit_id=visit.id, status='suspended').update(
            {'status': 'sent', 'sent_at': datetime.utcnow(), 'last_error': ''},
            synchronize_session=False,
        )
        db.session.commit()


_flush_lock = threading.Lock()
_retrying_ids_lock = threading.Lock()
_currently_retrying_visit_ids = set()


def _mark_retrying(visit_ids):
    with _retrying_ids_lock:
        for vid in visit_ids:
            if vid:
                _currently_retrying_visit_ids.add(int(vid))


def _unmark_retrying(visit_ids):
    with _retrying_ids_lock:
        for vid in visit_ids:
            _currently_retrying_visit_ids.discard(int(vid))


def get_retrying_visit_ids():
    with _retrying_ids_lock:
        return sorted(_currently_retrying_visit_ids)


def _build_visit_delivery_payload(visit, config, base_url=''):
    """Reconstruct phone, message, and PDF attachment URLs for a visit (used as fallback
    when a visit is in `suspended_delivery` without a queued row)."""
    patient = db.session.get(Client, visit.patient_id)
    patient_name = f'{patient.first_name} {patient.last_name}' if patient else (visit.patient_name or 'عميلنا العزيز')
    phone = (patient.phone or '').strip() if patient else ''
    method = (config.msg_method or 'whatsapp').strip().lower()
    if method not in ('whatsapp', 'sms'):
        method = 'whatsapp'

    report_rows = VisitReport.query.filter_by(visit_id=visit.id).order_by(VisitReport.id).all()
    report_urls = [r.file_path for r in report_rows if r.file_path]
    resolved_base = (config.wa_public_base_url or '').strip().rstrip('/') or (base_url or '').rstrip('/')

    link_lines = []
    all_pdf_urls = []
    for idx, url in enumerate(report_urls):
        clean_path = quote(url.strip(), safe='/:?=&%@#')
        if not clean_path.startswith('/'):
            clean_path = '/' + clean_path
        full = f'{resolved_base}{clean_path}' if resolved_base else clean_path
        link_lines.append(f'📄 التقرير {idx + 1}:\n{full}')
        all_pdf_urls.append(full)
    pdf_links_text = '\n\n'.join(link_lines)
    history_link = f'{resolved_base}/patient-history/{visit.patient_id}' if resolved_base else f'/patient-history/{visit.patient_id}'

    tpl = (config.wa_message_template or '').strip() or DEFAULT_WA_MESSAGE_TEMPLATE
    message = (
        tpl.replace('{patient_name}', patient_name)
        .replace('{report_links}', pdf_links_text)
        .replace('{history_link}', history_link)
        .replace('{lab_name}', config.lab_name or '')
        .replace('{lab_phone}', config.lab_phone or '')
    )
    return {
        'patient_name': patient_name,
        'phone': phone,
        'method': method,
        'message': message,
        'pdf_url': all_pdf_urls[0] if all_pdf_urls else None,
        'pdf_urls': all_pdf_urls,
    }


def flush_suspended_deliveries(force_send=False):
    """Attempt to deliver all suspended reports automatically. Thread-safe via _flush_lock so
    the background worker and manual/online triggers never double-send the same visit."""
    if not _flush_lock.acquire(blocking=force_send):
        return {'checked': 0, 'sent': 0, 'remaining': 0, 'sent_visit_ids': [], 'reason': 'already_flushing'}
    try:
        config = LabConfig.get_config()
        if not bool(config.msg_enabled):
            cnt = SuspendedReportDelivery.query.filter_by(status='suspended').count()
            return {'checked': cnt, 'sent': 0, 'remaining': cnt, 'sent_visit_ids': []}

        # Ensure any PatientVisit marked `suspended_delivery` has a matching queue row
        queued_visit_ids = {
            r.visit_id for r in SuspendedReportDelivery.query.filter_by(status='suspended').all()
        }
        orphan_visits = PatientVisit.query.filter_by(status='suspended_delivery').all()
        for ov in orphan_visits:
            if ov.id not in queued_visit_ids:
                built = _build_visit_delivery_payload(ov, config)
                if built['phone']:
                    db.session.add(SuspendedReportDelivery(
                        visit_id=ov.id,
                        visit_code=ov.visit_id or '',
                        patient_id=ov.patient_id,
                        patient_name=built['patient_name'],
                        phone=built['phone'],
                        method=built['method'],
                        message=built['message'],
                        pdf_url=built['pdf_url'],
                        pdf_urls_json=json.dumps(built['pdf_urls']) if built['pdf_urls'] else None,
                        status='suspended',
                        attempts=1,
                        last_error='Recovered orphan suspended visit for auto-delivery',
                    ))
                    queued_visit_ids.add(ov.id)
        if orphan_visits:
            db.session.commit()

        pending = (
            SuspendedReportDelivery.query
            .filter_by(status='suspended')
            .order_by(SuspendedReportDelivery.id.asc())
            .all()
        )
        if not pending:
            return {'checked': 0, 'sent': 0, 'remaining': 0, 'sent_visit_ids': []}

        # Wait while internet is genuinely offline (for background cycles).
        # Once internet IS restored, proceed so each suspended visit either delivers or
        # transitions to `finished_send_failed` with a WhatsApp error notification!
        if not force_send and not _is_internet_available(bypass_cache=True):
            return {'checked': len(pending), 'sent': 0, 'failed': 0, 'remaining': len(pending), 'sent_visit_ids': [], 'failed_visit_ids': [], 'reason': 'internet_offline'}

        sent_records = []
        failed_records = []
        still_suspended = 0

        for item in pending:
            pdf_urls = None
            if item.pdf_urls_json:
                try:
                    parsed = json.loads(item.pdf_urls_json)
                    if isinstance(parsed, list):
                        pdf_urls = parsed
                except Exception:
                    pdf_urls = None

            _mark_retrying([item.visit_id])
            try:
                if (item.method or 'whatsapp').lower() == 'sms':
                    ok, code, resp = send_sms_message(item.phone, item.message)
                else:
                    ok, code, resp = send_whatsapp_message(
                        item.phone,
                        item.message,
                        pdf_url=item.pdf_url,
                        pdf_urls=pdf_urls,
                    )
            finally:
                _unmark_retrying([item.visit_id])

            item.attempts = (item.attempts or 0) + 1
            if ok:
                item.status = 'sent'
                item.sent_at = datetime.utcnow()
                item.last_error = ''
                visit = db.session.get(PatientVisit, item.visit_id)
                if visit:
                    visit.status = 'results_delivered_by_link'
                    visit.touch_activity()
                    patient = db.session.get(Client, visit.patient_id)
                    if patient:
                        patient.sample_status = 'delivered'
                        patient.updated_at = datetime.utcnow()
                sent_records.append({
                    'visit_id': item.visit_id,
                    'visit_code': item.visit_code,
                    'patient_name': item.patient_name or 'Patient',
                })
            else:
                err = resp.get('error') or resp.get('message') or f'HTTP {code}'
                item.last_error = str(err)[:500]
                if _is_connectivity_interruption(code, err):
                    still_suspended += 1
                    if not force_send:
                        still_suspended += max(0, len(pending) - (len(sent_records) + len(failed_records) + still_suspended))
                        break
                else:
                    item.status = 'failed'
                    visit = db.session.get(PatientVisit, item.visit_id)
                    if visit:
                        visit.status = 'finished_send_failed'
                        visit.touch_activity()
                        patient = db.session.get(Client, visit.patient_id)
                        if patient:
                            patient.sample_status = 'finished_send_failed'
                            patient.updated_at = datetime.utcnow()
                    failed_records.append({
                        'visit_id': item.visit_id,
                        'visit_code': item.visit_code,
                        'patient_name': item.patient_name or 'Patient',
                        'error': str(err)[:180],
                        'code': code,
                    })

        if sent_records:
            visit_ids = [r['visit_id'] for r in sent_records]
            names = [r['patient_name'] for r in sent_records[:3]]
            preview = ', '.join(names) + (f' +{len(sent_records) - 3} more' if len(sent_records) > 3 else '')
            action_str = 'highlight-recovered-visits:' + ','.join(str(vid) for vid in visit_ids)
            notif_msg = (
                f'✅ Internet restored — {len(sent_records)} suspended report(s) sent successfully via WhatsApp '
                f'({preview}). Click to view highlighted records.'
            )
            db.session.add(AdminNotification(
                message=notif_msg[:300],
                type='success',
                target_tab='test-results',
                permission='test-results',
                action=action_str[:290],
            ))

        if failed_records:
            f_ids = [r['visit_id'] for r in failed_records]
            f_names = [r['patient_name'] for r in failed_records[:3]]
            f_preview = ', '.join(f_names) + (f' +{len(failed_records) - 3} more' if len(failed_records) > 3 else '')
            f_action = 'highlight-failed-visits:' + ','.join(str(vid) for vid in f_ids)
            f_msg = (
                f'🚨 WhatsApp service error — {len(failed_records)} report(s) failed to send ({f_preview}): '
                f'{failed_records[0]["error"]}. Click to highlight & resend manually.'
            )
            db.session.add(AdminNotification(
                message=f_msg[:300],
                type='danger',
                target_tab='test-results',
                permission='test-results',
                action=f_action[:290],
            ))

        db.session.commit()

        if sent_records:
            log_activity(
                event_type='messaging_recovered',
                resource='messaging',
                description=notif_msg,
                username=(session.get('username') if has_request_context() else 'auto_recovery'),
                role=(session.get('role') if has_request_context() else 'system'),
                workspace='lab',
            )
        if failed_records:
            log_activity(
                event_type='messaging_error',
                resource='messaging',
                status='failed',
                description=f_msg,
                username=(session.get('username') if has_request_context() else 'auto_recovery'),
                role=(session.get('role') if has_request_context() else 'system'),
                workspace='lab',
            )
        return {
            'checked': len(pending),
            'sent': len(sent_records),
            'failed': len(failed_records),
            'remaining': SuspendedReportDelivery.query.filter_by(status='suspended').count(),
            'sent_visit_ids': [r['visit_id'] for r in sent_records],
            'failed_visit_ids': [r['visit_id'] for r in failed_records],
        }
    finally:
        _flush_lock.release()


_recovery_worker_started = False
_recovery_worker_lock = threading.Lock()


def start_suspended_delivery_worker(flask_app, interval_seconds=8):
    """Start a lightweight background thread that auto-flushes suspended report deliveries
    every 8 seconds once internet & WhatsApp connectivity are restored."""
    global _recovery_worker_started
    with _recovery_worker_lock:
        if _recovery_worker_started:
            return
        _recovery_worker_started = True

    def _loop():
        while True:
            time.sleep(interval_seconds)
            try:
                if flask_app.config.get('TESTING'):
                    continue
                with flask_app.app_context():
                    db.session.bind = flask_app.lab_engine
                    has_pending = (
                        SuspendedReportDelivery.query.filter_by(status='suspended').first() is not None
                        or PatientVisit.query.filter_by(status='suspended_delivery').first() is not None
                    )
                    if has_pending:
                        flush_suspended_deliveries(force_send=False)
            except Exception as exc:
                print(f'[suspended-wa-recovery] worker error: {exc}', flush=True)
                try:
                    db.session.rollback()
                except Exception:
                    pass
            finally:
                try:
                    db.session.remove()
                except Exception:
                    pass

    t = threading.Thread(target=_loop, name='suspended-wa-recovery', daemon=True)
    t.start()


@whatsapp_bp.route('/send', methods=['POST'])
def send_proxy():
    data = request.get_json(silent=True) or {}
    phone = (data.get('phone') or '').strip()
    message = (data.get('message') or '').strip()
    pdf_url = (data.get('pdfUrl') or '').strip() or None
    pdf_urls = data.get('pdfUrls') if isinstance(data.get('pdfUrls'), list) else None
    center_id = (data.get('centerId') or '').strip() or None
    visit_id = data.get('visit_id') or data.get('visitId')
    patient_name = (data.get('patient_name') or data.get('patientName') or '').strip()
    client_offline = bool(data.get('client_offline'))

    if not phone or not message:
        err = 'Patient has no phone number on file.' if not phone else 'Missing message body.'
        visit_status, detail = _record_messaging_failure(
            visit_id, patient_name, phone, 'whatsapp', 400, err
        ) if visit_id else (None, err)
        return jsonify({'error': err, 'detail': detail, 'visit_status': visit_status}), 400

    # If browser/server is genuinely offline before sending, suspend immediately without waiting
    if visit_id and (client_offline or not _is_internet_available(bypass_cache=True)):
        err = 'Internet connection interrupted — report suspended and queued to auto-send when connection returns.'
        visit_status, detail = _queue_suspended_delivery(
            visit_id,
            patient_name,
            phone,
            'whatsapp',
            message,
            pdf_url=pdf_url,
            pdf_urls=pdf_urls,
            http_code=503,
            error_msg=err,
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': 503,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    ok, code, resp = send_whatsapp_message(phone, message, pdf_url=pdf_url, center_id=center_id, pdf_urls=pdf_urls)
    if ok:
        _mark_visit_delivered_on_success(visit_id)
        return jsonify(resp), 200

    err = resp.get('error') or resp.get('message') or f'WhatsApp send failed (HTTP {code})'
    if visit_id and _is_connectivity_interruption(code, err, client_offline=client_offline):
        visit_status, detail = _queue_suspended_delivery(
            visit_id,
            patient_name,
            phone,
            'whatsapp',
            message,
            pdf_url=pdf_url,
            pdf_urls=pdf_urls,
            http_code=code,
            error_msg=err,
            target_url=resp.get('target_url', ''),
            api_mode=resp.get('api_mode', ''),
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': code,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    visit_status, detail = _record_messaging_failure(
        visit_id,
        patient_name,
        phone,
        'whatsapp',
        code,
        err,
        target_url=resp.get('target_url', ''),
        api_mode=resp.get('api_mode', ''),
    )
    return jsonify({
        'error': err,
        'detail': detail,
        'http_status': code,
        'target_url': resp.get('target_url', ''),
        'api_mode': resp.get('api_mode', ''),
        'visit_status': visit_status,
    }), (code if 400 <= code < 600 else 502)


@whatsapp_bp.route('/sms', methods=['POST'])
def sms_proxy():
    data = request.get_json(silent=True) or {}
    phone = (data.get('phone') or '').strip()
    message = (data.get('message') or '').strip()
    center_id = (data.get('centerId') or '').strip() or None
    visit_id = data.get('visit_id') or data.get('visitId')
    patient_name = (data.get('patient_name') or data.get('patientName') or '').strip()
    client_offline = bool(data.get('client_offline'))

    if not phone or not message:
        err = 'Patient has no phone number on file.' if not phone else 'Missing message body.'
        visit_status, detail = _record_messaging_failure(
            visit_id, patient_name, phone, 'sms', 400, err
        ) if visit_id else (None, err)
        return jsonify({'error': err, 'detail': detail, 'visit_status': visit_status}), 400

    if visit_id and (client_offline or not _is_internet_available(bypass_cache=True)):
        err = 'Internet connection interrupted — report suspended and queued to auto-send when connection returns.'
        visit_status, detail = _queue_suspended_delivery(
            visit_id, patient_name, phone, 'sms', message,
            http_code=503, error_msg=err,
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': 503,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    ok, code, resp = send_sms_message(phone, message, center_id=center_id)
    if ok:
        _mark_visit_delivered_on_success(visit_id)
        return jsonify(resp), 200

    err = resp.get('error') or resp.get('message') or f'SMS send failed (HTTP {code})'
    if visit_id and _is_connectivity_interruption(code, err, client_offline=client_offline):
        visit_status, detail = _queue_suspended_delivery(
            visit_id, patient_name, phone, 'sms', message,
            http_code=code, error_msg=err,
            target_url=resp.get('target_url', ''), api_mode=resp.get('api_mode', ''),
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': code,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    visit_status, detail = _record_messaging_failure(
        visit_id,
        patient_name,
        phone,
        'sms',
        code,
        err,
        target_url=resp.get('target_url', ''),
        api_mode=resp.get('api_mode', ''),
    )
    return jsonify({
        'error': err,
        'detail': detail,
        'http_status': code,
        'visit_status': visit_status,
    }), (code if 400 <= code < 600 else 502)


@whatsapp_bp.route('/retry-visit/<int:visit_id>', methods=['POST'])
def retry_visit_notification(visit_id):
    """Send or resend the results-ready WhatsApp/SMS notification for a delivered or failed-to-send visit."""
    if not session.get('user_id'):
        return jsonify({'error': 'Authentication required'}), 401

    visit = db.session.get(PatientVisit, visit_id)
    if not visit:
        return jsonify({'error': 'Visit not found'}), 404

    if visit.status not in ('results_delivered_by_link', 'finished_send_failed', 'suspended_delivery', 'partially_delivered'):
        return jsonify({'error': 'Only finished/delivered/suspended visits can be resent to the patient.'}), 400

    data = request.get_json(silent=True) or {}
    config = LabConfig.get_config()
    patient = db.session.get(Client, visit.patient_id)
    patient_name = f'{patient.first_name} {patient.last_name}' if patient else (visit.patient_name or 'عميلنا العزيز')
    phone = (patient.phone or '').strip() if patient else ''
    requested_method = (data.get('method') or '').strip().lower()
    method = requested_method if requested_method in ('whatsapp', 'sms') else (config.msg_method or 'whatsapp').strip().lower()

    if not phone:
        visit_status, detail = _record_messaging_failure(
            visit.id, patient_name, phone, method, 400, 'Patient has no phone number on file.'
        )
        return jsonify({'error': 'Patient has no phone number on file.', 'detail': detail, 'visit_status': visit_status}), 400

    report_rows = VisitReport.query.filter_by(visit_id=visit.id).order_by(VisitReport.id).all()
    report_urls = [r.file_path for r in report_rows if r.file_path]
    base_url = (config.wa_public_base_url or '').strip().rstrip('/') or request.host_url.rstrip('/')

    link_lines = []
    for idx, url in enumerate(report_urls):
        clean_path = quote(url.strip(), safe='/:?=&%@#')
        if not clean_path.startswith('/'):
            clean_path = '/' + clean_path
        link_lines.append(f'📄 التقرير {idx + 1}:\n{base_url}{clean_path}')
    pdf_links_text = '\n\n'.join(link_lines)
    history_link = f'{base_url}/patient-history/{visit.patient_id}'

    tpl = (config.wa_message_template or '').strip() or DEFAULT_WA_MESSAGE_TEMPLATE
    message = (
        tpl.replace('{patient_name}', patient_name)
        .replace('{report_links}', pdf_links_text)
        .replace('{history_link}', history_link)
        .replace('{lab_name}', config.lab_name or '')
        .replace('{lab_phone}', config.lab_phone or '')
    )

    all_pdf_urls = []
    for raw_r in report_urls:
        fp = quote(raw_r.strip(), safe='/:?=&%@#')
        all_pdf_urls.append(f'{base_url}{fp if fp.startswith("/") else "/" + fp}')
    first_pdf_url = all_pdf_urls[0] if all_pdf_urls else None

    client_offline = bool(data.get('client_offline'))
    if client_offline or not _is_internet_available(bypass_cache=True):
        err = 'Internet connection interrupted — report suspended and queued to auto-send when connection returns.'
        visit_status, detail = _queue_suspended_delivery(
            visit.id, patient_name, phone, method, message,
            pdf_url=first_pdf_url, pdf_urls=all_pdf_urls,
            http_code=503, error_msg=err,
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': 503,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    if method == 'sms':
        ok, code, resp = send_sms_message(phone, message)
    else:
        ok, code, resp = send_whatsapp_message(phone, message, pdf_url=first_pdf_url, pdf_urls=all_pdf_urls)

    if ok:
        visit.status = 'results_delivered_by_link'
        visit.touch_activity()
        if patient:
            patient.sample_status = 'delivered'
            patient.updated_at = datetime.utcnow()
        SuspendedReportDelivery.query.filter_by(visit_id=visit.id, status='suspended').update(
            {'status': 'sent', 'sent_at': datetime.utcnow(), 'last_error': ''},
            synchronize_session=False,
        )
        db.session.commit()
        return jsonify({'success': True, 'visit_status': 'results_delivered_by_link', 'message': 'Notification sent successfully!'}), 200

    err = resp.get('error') or resp.get('message') or f'Notification send failed (HTTP {code})'
    if _is_connectivity_interruption(code, err, client_offline=client_offline):
        visit_status, detail = _queue_suspended_delivery(
            visit.id, patient_name, phone, method, message,
            pdf_url=first_pdf_url, pdf_urls=all_pdf_urls,
            http_code=code, error_msg=err,
            target_url=resp.get('target_url', ''), api_mode=resp.get('api_mode', ''),
        )
        return jsonify({
            'error': err,
            'detail': detail,
            'http_status': code,
            'suspended': True,
            'visit_status': visit_status,
        }), 503

    visit_status, detail = _record_messaging_failure(
        visit.id,
        patient_name,
        phone,
        method,
        code,
        err,
        target_url=resp.get('target_url', ''),
        api_mode=resp.get('api_mode', ''),
    )
    return jsonify({
        'error': err,
        'detail': detail,
        'http_status': code,
        'visit_status': visit_status,
    }), (code if 400 <= code < 600 else 502)


@whatsapp_bp.route('/suspended', methods=['GET'])
def get_suspended_deliveries():
    if not session.get('user_id'):
        return jsonify({'error': 'Authentication required'}), 401
    rows = (
        SuspendedReportDelivery.query
        .filter_by(status='suspended')
        .order_by(SuspendedReportDelivery.id.desc())
        .all()
    )
    return jsonify({
        'count': len(rows),
        'retrying_visit_ids': get_retrying_visit_ids(),
        'items': [{
            'id': r.id,
            'visit_id': r.visit_id,
            'visit_code': r.visit_code,
            'patient_id': r.patient_id,
            'patient_name': r.patient_name,
            'phone': r.phone,
            'method': r.method,
            'attempts': r.attempts,
            'last_error': r.last_error,
            'created_at': r.created_at.isoformat() if r.created_at else '',
        } for r in rows],
    })


@whatsapp_bp.route('/suspended/flush', methods=['POST'])
def trigger_suspended_flush():
    if not session.get('user_id'):
        return jsonify({'error': 'Authentication required'}), 401
    result = flush_suspended_deliveries(force_send=True)
    return jsonify({'success': True, **result})


@whatsapp_bp.route('/retry-batch', methods=['POST'])
def retry_batch_notifications():
    """Manually resend selected failed/suspended/delivered visits (or all failed visits)."""
    if not session.get('user_id'):
        return jsonify({'error': 'Authentication required'}), 401

    data = request.get_json(silent=True) or {}
    resend_all_failed = bool(data.get('resend_all_failed'))
    client_offline = bool(data.get('client_offline'))
    raw_ids = data.get('visit_ids') if isinstance(data.get('visit_ids'), list) else []

    if resend_all_failed:
        visits = PatientVisit.query.filter_by(status='finished_send_failed').order_by(PatientVisit.id.desc()).all()
    else:
        clean_ids = [int(x) for x in raw_ids if str(x).isdigit()]
        if not clean_ids:
            return jsonify({'error': 'No visits selected for resend.'}), 400
        visits = PatientVisit.query.filter(PatientVisit.id.in_(clean_ids)).all()

    if not visits:
        return jsonify({'success': True, 'sent': 0, 'suspended': 0, 'failed': 0, 'results': []}), 200

    config = LabConfig.get_config()
    base_url = (config.wa_public_base_url or '').strip().rstrip('/') or request.host_url.rstrip('/')
    sent = 0
    suspended = 0
    failed = 0
    results = []

    for visit in visits:
        if visit.status not in ('results_delivered_by_link', 'finished_send_failed', 'suspended_delivery', 'partially_delivered'):
            continue
        built = _build_visit_delivery_payload(visit, config, base_url=base_url)
        patient = db.session.get(Client, visit.patient_id)
        if not built['phone']:
            _record_messaging_failure(visit.id, built['patient_name'], '', built['method'], 400, 'Patient has no phone number on file.')
            failed += 1
            results.append({'visit_id': visit.id, 'status': 'finished_send_failed', 'error': 'No phone number on file'})
            continue

        _mark_retrying([visit.id])
        try:
            if built['method'] == 'sms':
                ok, code, resp = send_sms_message(built['phone'], built['message'])
            else:
                ok, code, resp = send_whatsapp_message(
                    built['phone'], built['message'],
                    pdf_url=built['pdf_url'], pdf_urls=built['pdf_urls'],
                )
        finally:
            _unmark_retrying([visit.id])

        if ok:
            visit.status = 'results_delivered_by_link'
            visit.touch_activity()
            if patient:
                patient.sample_status = 'delivered'
                patient.updated_at = datetime.utcnow()
            SuspendedReportDelivery.query.filter_by(visit_id=visit.id, status='suspended').update(
                {'status': 'sent', 'sent_at': datetime.utcnow(), 'last_error': ''},
                synchronize_session=False,
            )
            db.session.commit()
            sent += 1
            results.append({'visit_id': visit.id, 'status': 'results_delivered_by_link'})
        else:
            err = resp.get('error') or resp.get('message') or f'Notification send failed (HTTP {code})'
            if _is_connectivity_interruption(code, err, client_offline=client_offline):
                _queue_suspended_delivery(
                    visit.id, built['patient_name'], built['phone'], built['method'], built['message'],
                    pdf_url=built['pdf_url'], pdf_urls=built['pdf_urls'],
                    http_code=code, error_msg=err,
                    target_url=resp.get('target_url', ''), api_mode=resp.get('api_mode', ''),
                )
                suspended += 1
                results.append({'visit_id': visit.id, 'status': 'suspended_delivery', 'error': err})
            else:
                _record_messaging_failure(
                    visit.id, built['patient_name'], built['phone'], built['method'], code, err,
                    target_url=resp.get('target_url', ''), api_mode=resp.get('api_mode', ''),
                )
                failed += 1
                results.append({'visit_id': visit.id, 'status': 'finished_send_failed', 'error': err})

    return jsonify({
        'success': True,
        'sent': sent,
        'suspended': suspended,
        'failed': failed,
        'results': results,
    }), 200
