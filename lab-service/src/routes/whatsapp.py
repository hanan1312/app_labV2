"""Blueprint exposing WhatsApp & SMS configuration and proxy endpoints for the Lab GUI.

All communication with the standalone `whatsapp-service` (or any compatible external
WhatsApp service configured in the GUI) passes through these endpoints so:
- API keys never leave the backend,
- remote/HTTPS/cross-origin standalone services work without browser CORS or mixed-content errors,
- admins can switch the target WhatsApp service live from the dedicated WhatsApp GUI tab.
"""

from functools import wraps
from flask import Blueprint, jsonify, request, session
from urllib.parse import quote

from src.models.user import db, PatientVisit, AdminNotification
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
    """Mark the finished visit as `finished_send_failed` (when messaging is enabled),
    write an ActivityLog failure record, and send a Master-only notification with the error log."""
    config = LabConfig.get_config()
    visit = _find_visit(visit_id)
    updated_status = None

    if visit is not None and bool(config.msg_enabled):
        visit.status = 'finished_send_failed'
        updated_status = 'finished_send_failed'
        patient = db.session.get(Client, visit.patient_id)
        if patient:
            patient.sample_status = 'finished_send_failed'

    visit_label = visit.visit_id if visit else (str(visit_id) if visit_id else 'N/A')
    patient_label = (patient_name or (visit.patient_name if visit else '') or 'Unknown Patient').strip()
    endpoint_info = target_url or get_whatsapp_config(config).get('service_url', '')
    mode_info = api_mode or get_whatsapp_config(config).get('api_mode', 'builtin')
    err_clean = str(error_msg or 'Unknown messaging error').strip()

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

    db.session.add(AdminNotification(
        message=(
            f'🚨 Failed to send {(method or "whatsapp").upper()} report to {patient_label} '
            f'(Visit {visit_label}, Phone: {phone or "N/A"}) — '
            f'HTTP {http_code} [{mode_info} @ {endpoint_info}]: {err_clean}'
        ),
        type='danger',
        target_tab='test-results',
        permission='master_only',
        action='open-failed-sends',
    ))
    db.session.commit()
    return updated_status, log_desc


def _mark_visit_delivered_on_success(visit_id):
    visit = _find_visit(visit_id)
    if visit is not None and visit.status == 'finished_send_failed':
        visit.status = 'results_delivered_by_link'
        patient = db.session.get(Client, visit.patient_id)
        if patient:
            patient.sample_status = 'delivered'
        db.session.commit()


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

    if not phone or not message:
        err = 'Patient has no phone number on file.' if not phone else 'Missing message body.'
        visit_status, detail = _record_messaging_failure(
            visit_id, patient_name, phone, 'whatsapp', 400, err
        ) if visit_id else (None, err)
        return jsonify({'error': err, 'detail': detail, 'visit_status': visit_status}), 400

    ok, code, resp = send_whatsapp_message(phone, message, pdf_url=pdf_url, center_id=center_id, pdf_urls=pdf_urls)
    if ok:
        _mark_visit_delivered_on_success(visit_id)
        return jsonify(resp), 200

    err = resp.get('error') or resp.get('message') or f'WhatsApp send failed (HTTP {code})'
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

    if not phone or not message:
        err = 'Patient has no phone number on file.' if not phone else 'Missing message body.'
        visit_status, detail = _record_messaging_failure(
            visit_id, patient_name, phone, 'sms', 400, err
        ) if visit_id else (None, err)
        return jsonify({'error': err, 'detail': detail, 'visit_status': visit_status}), 400

    ok, code, resp = send_sms_message(phone, message, center_id=center_id)
    if ok:
        _mark_visit_delivered_on_success(visit_id)
        return jsonify(resp), 200

    err = resp.get('error') or resp.get('message') or f'SMS send failed (HTTP {code})'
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

    if visit.status not in ('results_delivered_by_link', 'finished_send_failed', 'partially_delivered'):
        return jsonify({'error': 'Only finished/delivered visits can be resent to the patient.'}), 400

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

    if method == 'sms':
        ok, code, resp = send_sms_message(phone, message)
    else:
        ok, code, resp = send_whatsapp_message(phone, message, pdf_url=first_pdf_url, pdf_urls=all_pdf_urls)

    if ok:
        visit.status = 'results_delivered_by_link'
        if patient:
            patient.sample_status = 'delivered'
        db.session.commit()
        return jsonify({'success': True, 'visit_status': 'results_delivered_by_link', 'message': 'Notification sent successfully!'}), 200

    err = resp.get('error') or resp.get('message') or f'Notification send failed (HTTP {code})'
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
