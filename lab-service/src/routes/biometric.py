"""Biometric Fingerprint Device Integration & Smart Alternating Clock-In / Clock-Out Engine.

Supports:
- Manual mode (traditional HR clock-in/out buttons)
- Fingerprint mode (biometric terminal drives clock-in/out; optional admin fallback)
- Hybrid mode (fingerprint terminal + HR manual clock-in/out)

Device integration protocols:
1. Real-Time HTTP JSON Webhook: POST /api/biometric/punch (auth via X-Biometric-Token / Bearer / ?token=)
2. Native ZKTeco / iClock ADMS Push Protocol: GET/POST /iclock/cdata?SN=...&table=ATTLOG
3. Direct LAN TCP Device Polling (ZKTeco port 4370 via optional `pyzk` library + TCP reachability test)

Alternating punch rule:
- 1st fingerprint scan -> Clock In (opens AttendanceSession)
- 2nd fingerprint scan -> Clock Out (closes open AttendanceSession)
- 3rd scan (split shift) -> Clock In, 4th -> Clock Out, etc.
- Configurable anti-double-tap debounce prevents accidental immediate clock-out on twin taps.
"""

from datetime import datetime
from functools import wraps
import json
import secrets
import socket
import time

from flask import Blueprint, current_app, jsonify, request, session

from src.models.user import db, Employee
from src.models.attendance import AttendanceSession, FingerprintPunchLog
from src.models.lab_config import LabConfig
from src.models.junctions import UserPermission
from src.utils.access_control import is_session_master
from src.utils.audit import log_activity
from src.utils.timezone import now_cairo

biometric_bp = Blueprint('biometric', __name__)

VALID_ATTENDANCE_MODES = ('manual', 'fingerprint', 'hybrid')
VALID_DEVICE_BRANDS = ('zkteco', 'hikvision', 'suprema', 'generic_webhook')
VALID_CONNECTION_MODES = ('push_webhook', 'direct_tcp')


def _require_any_permission(*perm_names):
    def decorator(f):
        @wraps(f)
        def decorated(*args, **kwargs):
            user_id = session.get('user_id')
            if not user_id:
                return jsonify({'error': 'Authentication required'}), 401
            if is_session_master() or (session.get('role') or '').lower() == 'admin':
                return f(*args, **kwargs)
            allowed = UserPermission.query.filter(
                UserPermission.user_id == user_id,
                UserPermission.permission.in_(perm_names),
            ).first() is not None
            if not allowed:
                return jsonify({'error': 'Permission denied'}), 403
            return f(*args, **kwargs)
        return decorated
    return decorator


def _ensure_api_token(config):
    if not (config.fp_api_token or '').strip():
        config.fp_api_token = 'fp_live_' + secrets.token_hex(18)
        db.session.commit()
    return config.fp_api_token


def _parse_punch_datetime(raw_ts):
    if not raw_ts:
        return now_cairo()
    if isinstance(raw_ts, datetime):
        return raw_ts.replace(tzinfo=None)
    s = str(raw_ts).strip()
    if not s:
        return now_cairo()
    # Try ISO and common ZKTeco / Hikvision timestamp formats
    s_norm = s.replace('T', ' ').split('.')[0].rstrip('Z').strip()
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d %H:%M', '%Y/%m/%d %H:%M:%S', '%d/%m/%Y %H:%M:%S'):
        try:
            return datetime.strptime(s_norm, fmt)
        except ValueError:
            continue
    return now_cairo()


def process_fingerprint_punch(
    device_user_id,
    punch_dt=None,
    device_name='',
    device_sn='',
    source='webhook',
    raw_payload='',
    bypass_debounce=False,
):
    """Core alternating biometric punch processor:
    1st scan = Clock In, 2nd scan = Clock Out, 3rd = Clock In, etc.
    """
    config = LabConfig.get_config()
    clean_uid = str(device_user_id or '').strip()
    punch_time = _parse_punch_datetime(punch_dt)
    dev_label = (device_name or config.fp_device_name or 'Fingerprint Terminal').strip()
    sn_label = (device_sn or config.fp_device_sn or '').strip()

    if not clean_uid:
        return {'ok': False, 'action': 'invalid', 'error': 'Missing device_user_id'}, 400

    # Match employee by exact fingerprint_device_id (case-insensitive fallback)
    emp = Employee.query.filter(
        db.func.lower(Employee.fingerprint_device_id) == clean_uid.lower()
    ).first()

    if not emp:
        log_row = FingerprintPunchLog(
            employee_id=None,
            employee_name='',
            device_user_id=clean_uid,
            device_name=dev_label,
            device_sn=sn_label,
            action='unmapped_user',
            punch_time=punch_time,
            source=source,
            note=f'Unmapped fingerprint ID "{clean_uid}" — assign it to an employee in Settings → Clock In/Out.',
            raw_payload=str(raw_payload or '')[:500],
        )
        db.session.add(log_row)
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_status = 'online'
        config.fp_last_message = f'Received scan for unmapped Fingerprint ID #{clean_uid}'
        db.session.commit()
        return {
            'ok': False,
            'action': 'unmapped_user',
            'device_user_id': clean_uid,
            'message': f'No employee is linked to Fingerprint Device ID "{clean_uid}".',
            'log': log_row.to_dict(),
        }, 404

    # Anti-double-tap debounce check (prevents accidental instant clock-out on duplicate tap)
    debounce_sec = max(0, int(config.fp_debounce_seconds if config.fp_debounce_seconds is not None else 60))
    if not bypass_debounce and debounce_sec > 0:
        last_real_punch = (
            FingerprintPunchLog.query
            .filter(
                FingerprintPunchLog.employee_id == emp.id,
                FingerprintPunchLog.action.in_(['clock_in', 'clock_out']),
            )
            .order_by(FingerprintPunchLog.punch_time.desc(), FingerprintPunchLog.id.desc())
            .first()
        )
        if last_real_punch and last_real_punch.punch_time:
            delta = abs((punch_time - last_real_punch.punch_time).total_seconds())
            if delta < debounce_sec:
                log_row = FingerprintPunchLog(
                    employee_id=emp.id,
                    employee_name=emp.name,
                    device_user_id=clean_uid,
                    device_name=dev_label,
                    device_sn=sn_label,
                    action='ignored_debounce',
                    punch_time=punch_time,
                    source=source,
                    note=f'Ignored duplicate tap ({int(delta)}s < {debounce_sec}s anti-double-tap window)',
                    raw_payload=str(raw_payload or '')[:500],
                )
                db.session.add(log_row)
                config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
                config.fp_last_status = 'online'
                db.session.commit()
                return {
                    'ok': True,
                    'action': 'ignored_debounce',
                    'employee_id': emp.id,
                    'employee_name': emp.name,
                    'device_user_id': clean_uid,
                    'message': f'Duplicate tap ignored for {emp.name} ({int(delta)}s within {debounce_sec}s debounce window).',
                    'log': log_row.to_dict(),
                }, 200

    # Alternating toggle: check if employee currently has an open AttendanceSession
    open_session = (
        AttendanceSession.query
        .filter_by(employee_id=emp.id, clock_out=None)
        .order_by(AttendanceSession.clock_in.desc())
        .first()
    )

    if open_session is None:
        # 1st / 3rd / ... fingerprint -> CLOCK IN
        new_sess = AttendanceSession(
            employee_id=emp.id,
            clock_in=punch_time,
            created_by=f'fingerprint:{dev_label[:50]}',
            note=f'👆 Biometric Clock-In ({dev_label}, ID #{clean_uid})',
        )
        db.session.add(new_sess)
        db.session.flush()
        log_row = FingerprintPunchLog(
            employee_id=emp.id,
            employee_name=emp.name,
            device_user_id=clean_uid,
            device_name=dev_label,
            device_sn=sn_label,
            action='clock_in',
            punch_time=punch_time,
            source=source,
            session_id=new_sess.id,
            note=f'Clocked IN via {dev_label}',
            raw_payload=str(raw_payload or '')[:500],
        )
        db.session.add(log_row)
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_status = 'online'
        config.fp_last_message = f'{emp.name} clocked IN at {punch_time.strftime("%H:%M:%S")}'
        db.session.commit()

        log_activity(
            'create',
            'biometric_attendance',
            resource_id=str(new_sess.id),
            description=f'Biometric Clock-In for {emp.name} (FP ID #{clean_uid}) via {dev_label}',
            username=f'fp:{dev_label[:40]}',
            role='biometric',
            workspace='lab',
        )
        return {
            'ok': True,
            'action': 'clock_in',
            'employee_id': emp.id,
            'employee_name': emp.name,
            'device_user_id': clean_uid,
            'punch_time': punch_time.strftime('%Y-%m-%d %H:%M:%S'),
            'session': new_sess.to_dict(),
            'log': log_row.to_dict(),
            'message': f'🟢 {emp.name} clocked IN at {punch_time.strftime("%H:%M:%S")}',
        }, 200

    # 2nd / 4th / ... fingerprint -> CLOCK OUT
    if punch_time < open_session.clock_in:
        punch_time = open_session.clock_in
    open_session.clock_out = punch_time
    open_session.edited_by = f'fingerprint:{dev_label[:50]}'
    dur_mins = max(0, int((punch_time - open_session.clock_in).total_seconds() // 60))
    hrs, mins = divmod(dur_mins, 60)
    dur_str = f'{hrs}h {mins}m' if hrs else f'{mins}m'
    prev_note = (open_session.note or '').strip()
    out_note = f'👆 Biometric Clock-Out ({dev_label}, ID #{clean_uid}, {dur_str})'
    open_session.note = f'{prev_note} | {out_note}' if prev_note else out_note

    log_row = FingerprintPunchLog(
        employee_id=emp.id,
        employee_name=emp.name,
        device_user_id=clean_uid,
        device_name=dev_label,
        device_sn=sn_label,
        action='clock_out',
        punch_time=punch_time,
        source=source,
        session_id=open_session.id,
        duration_minutes=dur_mins,
        note=f'Clocked OUT via {dev_label} (shift: {dur_str})',
        raw_payload=str(raw_payload or '')[:500],
    )
    db.session.add(log_row)
    config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
    config.fp_last_status = 'online'
    config.fp_last_message = f'{emp.name} clocked OUT at {punch_time.strftime("%H:%M:%S")} ({dur_str})'
    db.session.commit()

    log_activity(
        'update',
        'biometric_attendance',
        resource_id=str(open_session.id),
        description=f'Biometric Clock-Out for {emp.name} (FP ID #{clean_uid}, {dur_str}) via {dev_label}',
        username=f'fp:{dev_label[:40]}',
        role='biometric',
        workspace='lab',
    )
    return {
        'ok': True,
        'action': 'clock_out',
        'employee_id': emp.id,
        'employee_name': emp.name,
        'device_user_id': clean_uid,
        'punch_time': punch_time.strftime('%Y-%m-%d %H:%M:%S'),
        'duration_minutes': dur_mins,
        'duration_label': dur_str,
        'session': open_session.to_dict(),
        'log': log_row.to_dict(),
        'message': f'🔴 {emp.name} clocked OUT at {punch_time.strftime("%H:%M:%S")} ({dur_str})',
    }, 200


def _serialize_biometric_state(config):
    token = _ensure_api_token(config)
    base_url = (config.wa_public_base_url or '').strip().rstrip('/') or request.host_url.rstrip('/')

    employees = Employee.query.order_by(Employee.name.asc()).all()
    open_sessions = {
        s.employee_id: s
        for s in AttendanceSession.query.filter_by(clock_out=None).all()
    }
    emp_rows = []
    mapped_count = 0
    for e in employees:
        if (e.fingerprint_device_id or '').strip():
            mapped_count += 1
        open_s = open_sessions.get(e.id)
        emp_rows.append({
            'id': e.id,
            'name': e.name,
            'role': e.role or '',
            'status': e.status or 'Active',
            'photo_path': e.photo_path or '',
            'fingerprint_device_id': e.fingerprint_device_id or '',
            'clocked_in': open_s is not None,
            'clock_in_since': open_s.clock_in.strftime('%Y-%m-%d %H:%M') if open_s and open_s.clock_in else None,
        })

    recent_logs = [
        r.to_dict()
        for r in FingerprintPunchLog.query.order_by(FingerprintPunchLog.id.desc()).limit(25).all()
    ]

    return {
        'config': {
            'attendance_mode': config.attendance_mode or 'manual',
            'fp_device_brand': config.fp_device_brand or 'zkteco',
            'fp_connection_mode': config.fp_connection_mode or 'push_webhook',
            'fp_device_name': config.fp_device_name or 'Main Entrance Biometric Terminal',
            'fp_device_ip': config.fp_device_ip or '',
            'fp_device_port': int(config.fp_device_port or 4370),
            'fp_device_sn': config.fp_device_sn or '',
            'fp_comm_key_set': bool(config.fp_comm_key),
            'fp_api_token': token,
            'fp_debounce_seconds': int(config.fp_debounce_seconds if config.fp_debounce_seconds is not None else 60),
            'fp_auto_sync_interval': int(config.fp_auto_sync_interval or 60),
            'fp_allow_manual_override': True if config.fp_allow_manual_override is None else bool(config.fp_allow_manual_override),
            'fp_last_sync_at': config.fp_last_sync_at or '',
            'fp_last_status': config.fp_last_status or '',
            'fp_last_message': config.fp_last_message or '',
        },
        'endpoints': {
            'webhook_url': f'{base_url}/api/biometric/punch',
            'adms_server_url': f'{base_url}/iclock/cdata',
            'adms_host': request.host,
        },
        'summary': {
            'total_employees': len(emp_rows),
            'mapped_employees': mapped_count,
            'clocked_in_now': len(open_sessions),
            'recent_punches_count': len(recent_logs),
        },
        'employees': emp_rows,
        'recent_logs': recent_logs,
    }


@biometric_bp.route('/api/biometric/config', methods=['GET'])
@_require_any_permission('settings', 'hr-management')
def get_biometric_config():
    config = LabConfig.get_config()
    return jsonify(_serialize_biometric_state(config))


@biometric_bp.route('/api/biometric/config', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def save_biometric_config():
    data = request.get_json(silent=True) or {}
    config = LabConfig.get_config()

    if 'attendance_mode' in data:
        mode = str(data.get('attendance_mode') or 'manual').strip().lower()
        if mode not in VALID_ATTENDANCE_MODES:
            return jsonify({'error': f'attendance_mode must be one of: {", ".join(VALID_ATTENDANCE_MODES)}'}), 400
        config.attendance_mode = mode

    if 'fp_device_brand' in data:
        brand = str(data.get('fp_device_brand') or 'zkteco').strip().lower()
        if brand in VALID_DEVICE_BRANDS:
            config.fp_device_brand = brand

    if 'fp_connection_mode' in data:
        cm = str(data.get('fp_connection_mode') or 'push_webhook').strip().lower()
        if cm in VALID_CONNECTION_MODES:
            config.fp_connection_mode = cm

    if 'fp_device_name' in data:
        config.fp_device_name = str(data.get('fp_device_name') or '').strip() or 'Main Entrance Biometric Terminal'
    if 'fp_device_ip' in data:
        config.fp_device_ip = str(data.get('fp_device_ip') or '').strip()
    if 'fp_device_port' in data:
        try:
            port = int(data.get('fp_device_port') or 4370)
            if not (1 <= port <= 65535):
                return jsonify({'error': 'Device port must be between 1 and 65535.'}), 400
            config.fp_device_port = port
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid device port number.'}), 400
    if 'fp_device_sn' in data:
        config.fp_device_sn = str(data.get('fp_device_sn') or '').strip()
    if data.get('fp_comm_key_clear'):
        config.fp_comm_key = ''
    elif data.get('fp_comm_key'):
        config.fp_comm_key = str(data.get('fp_comm_key')).strip()

    if 'fp_debounce_seconds' in data:
        try:
            config.fp_debounce_seconds = max(0, min(3600, int(data.get('fp_debounce_seconds') or 0)))
        except (TypeError, ValueError):
            pass
    if 'fp_auto_sync_interval' in data:
        try:
            config.fp_auto_sync_interval = max(10, min(3600, int(data.get('fp_auto_sync_interval') or 60)))
        except (TypeError, ValueError):
            pass
    if 'fp_allow_manual_override' in data:
        config.fp_allow_manual_override = bool(data.get('fp_allow_manual_override'))

    _ensure_api_token(config)
    db.session.commit()
    log_activity(
        'update',
        'biometric_config',
        description=f'Updated Clock In/Out configuration (mode={config.attendance_mode}, brand={config.fp_device_brand}, conn={config.fp_connection_mode})',
    )
    return jsonify({'success': True, **_serialize_biometric_state(config)})


@biometric_bp.route('/api/biometric/regenerate-token', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def regenerate_biometric_token():
    config = LabConfig.get_config()
    config.fp_api_token = 'fp_live_' + secrets.token_hex(18)
    db.session.commit()
    log_activity('update', 'biometric_config', description='Regenerated Biometric Webhook API Token')
    return jsonify({'success': True, 'fp_api_token': config.fp_api_token})


@biometric_bp.route('/api/biometric/employees/mapping', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def save_employee_biometric_mappings():
    data = request.get_json(silent=True) or {}
    mappings = data.get('mappings')
    if not isinstance(mappings, list):
        return jsonify({'error': 'Expected "mappings" list of { employee_id, fingerprint_device_id }'}), 400

    # Validate duplicate non-empty device IDs across the target employee set
    all_emps = {e.id: e for e in Employee.query.all()}
    proposed = {eid: (e.fingerprint_device_id or '').strip() for eid, e in all_emps.items()}
    for item in mappings:
        eid = item.get('employee_id')
        if eid not in all_emps:
            continue
        proposed[eid] = str(item.get('fingerprint_device_id') or '').strip()

    seen_ids = {}
    for eid, fp_id in proposed.items():
        if not fp_id:
            continue
        low = fp_id.lower()
        if low in seen_ids:
            other = all_emps[seen_ids[low]]
            curr = all_emps[eid]
            return jsonify({
                'error': f'Duplicate Fingerprint ID "{fp_id}" assigned to both {other.name} and {curr.name}. Each employee must have a unique Device ID.'
            }), 409
        seen_ids[low] = eid

    updated = 0
    for item in mappings:
        eid = item.get('employee_id')
        emp = all_emps.get(eid)
        if not emp:
            continue
        new_id = str(item.get('fingerprint_device_id') or '').strip() or None
        if (emp.fingerprint_device_id or None) != new_id:
            emp.fingerprint_device_id = new_id
            updated += 1

    db.session.commit()
    if updated:
        log_activity('update', 'biometric_mapping', description=f'Updated fingerprint device ID mapping for {updated} employee(s)')
    config = LabConfig.get_config()
    return jsonify({'success': True, 'updated': updated, **_serialize_biometric_state(config)})


@biometric_bp.route('/api/biometric/test-connection', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def test_biometric_connection():
    data = request.get_json(silent=True) or {}
    config = LabConfig.get_config()
    conn_mode = str(data.get('fp_connection_mode') or config.fp_connection_mode or 'push_webhook').strip().lower()

    if conn_mode == 'push_webhook':
        token = _ensure_api_token(config)
        mapped = Employee.query.filter(
            Employee.fingerprint_device_id.isnot(None),
            Employee.fingerprint_device_id != '',
        ).count()
        config.fp_last_status = 'online'
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_message = f'Webhook & ZKTeco ADMS receiver ready ({mapped} mapped employee(s))'
        db.session.commit()
        return jsonify({
            'success': True,
            'status': 'online',
            'message': f'Push Webhook & ZKTeco ADMS receiver are active and ready! Token set ({token[:14]}…), {mapped} employee(s) mapped.',
        })

    # Direct LAN TCP reachability test
    host = str(data.get('fp_device_ip') or config.fp_device_ip or '').strip()
    try:
        port = int(data.get('fp_device_port') or config.fp_device_port or 4370)
    except (TypeError, ValueError):
        return jsonify({'success': False, 'error': 'Invalid device port number.'}), 400
    if not host:
        return jsonify({'success': False, 'error': 'Enter the Fingerprint Device IP address first (e.g. 192.168.1.201).'}), 400

    started = time.monotonic()
    sock = None
    try:
        sock = socket.create_connection((host, port), timeout=3.0)
        latency_ms = int((time.monotonic() - started) * 1000)
        config.fp_last_status = 'online'
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_message = f'Reachable at {host}:{port} ({latency_ms} ms)'
        db.session.commit()
        return jsonify({
            'success': True,
            'status': 'online',
            'latency_ms': latency_ms,
            'message': f'Fingerprint terminal reachable at {host}:{port} ({latency_ms} ms)!',
        })
    except OSError as exc:
        config.fp_last_status = 'offline'
        config.fp_last_message = f'Cannot reach {host}:{port}: {exc}'
        db.session.commit()
        return jsonify({
            'success': False,
            'status': 'offline',
            'error': f'Cannot reach fingerprint device at {host}:{port}: {exc}. Verify device power, LAN IP, port, and firewall (or use Push Webhook / ADMS mode).',
        }), 503
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass


@biometric_bp.route('/api/biometric/sync-now', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def sync_biometric_device_now():
    """Pull attendance logs from a Direct LAN ZKTeco terminal (requires optional `pyzk` package)."""
    config = LabConfig.get_config()
    host = (config.fp_device_ip or '').strip()
    port = int(config.fp_device_port or 4370)
    if not host:
        return jsonify({'success': False, 'error': 'Configure the Fingerprint Device IP address first.'}), 400

    try:
        from zk import ZK  # optional dependency: pip install pyzk
    except ImportError:
        return jsonify({
            'success': False,
            'error': 'Optional `pyzk` driver is not installed for Direct LAN pulling. Install with `pip install pyzk`, OR switch Connection Mode to Real-Time Push Webhook / ZKTeco ADMS (works with zero extra packages!).',
        }), 501

    comm_key = int(config.fp_comm_key) if (config.fp_comm_key or '').isdigit() else 0
    zk = ZK(host, port=port, timeout=5, password=comm_key)
    conn = None
    processed = 0
    try:
        conn = zk.connect()
        records = conn.get_attendance() or []
        for rec in records:
            uid = str(getattr(rec, 'user_id', '') or '').strip()
            ts = getattr(rec, 'timestamp', None)
            if not uid or not ts:
                continue
            # Skip already imported identical punch
            exists = FingerprintPunchLog.query.filter_by(
                device_user_id=uid,
                punch_time=ts.replace(tzinfo=None),
            ).first()
            if exists:
                continue
            process_fingerprint_punch(
                uid,
                punch_dt=ts,
                device_name=config.fp_device_name,
                device_sn=config.fp_device_sn,
                source='tcp_poll',
            )
            processed += 1
        config.fp_last_status = 'synced'
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_message = f'Synced {processed} new punch(es) from {host}:{port}'
        db.session.commit()
        return jsonify({'success': True, 'processed': processed, **_serialize_biometric_state(config)})
    except Exception as exc:
        config.fp_last_status = 'error'
        config.fp_last_message = f'LAN sync failed: {exc}'
        db.session.commit()
        return jsonify({'success': False, 'error': f'Failed to sync with device at {host}:{port}: {exc}'}), 502
    finally:
        if conn is not None:
            try:
                conn.disconnect()
            except Exception:
                pass


@biometric_bp.route('/api/biometric/simulate-punch', methods=['POST'])
@_require_any_permission('settings', 'hr-management')
def simulate_biometric_punch():
    """Interactive test endpoint allowing Admins/HR to simulate an employee scanning their finger
    on the office terminal (1st tap = Clock In, 2nd tap = Clock Out) right from Settings."""
    data = request.get_json(silent=True) or {}
    device_user_id = str(data.get('device_user_id') or '').strip()
    emp_id = data.get('employee_id')
    bypass_debounce = bool(data.get('bypass_debounce', True))

    if not device_user_id and emp_id:
        emp = db.session.get(Employee, int(emp_id))
        if emp and (emp.fingerprint_device_id or '').strip():
            device_user_id = emp.fingerprint_device_id.strip()
        else:
            return jsonify({'error': 'Assign a Fingerprint Device ID to this employee first.'}), 400

    config = LabConfig.get_config()
    result, status_code = process_fingerprint_punch(
        device_user_id=device_user_id,
        punch_dt=data.get('timestamp'),
        device_name=config.fp_device_name or 'Main Entrance Biometric Terminal',
        device_sn=config.fp_device_sn or 'SIMULATOR',
        source='simulator',
        raw_payload=json.dumps({'simulated': True, 'device_user_id': device_user_id}),
        bypass_debounce=bypass_debounce,
    )
    if status_code < 400:
        result['state'] = _serialize_biometric_state(LabConfig.get_config())
    return jsonify(result), status_code


def _extract_webhook_token():
    hdr = (request.headers.get('X-Biometric-Token') or request.headers.get('X-API-Key') or '').strip()
    if hdr:
        return hdr
    auth = (request.headers.get('Authorization') or '').strip()
    if auth.lower().startswith('bearer '):
        return auth[7:].strip()
    return (request.args.get('token') or '').strip()


@biometric_bp.route('/api/biometric/punch', methods=['POST'])
def receive_biometric_webhook_punch():
    """Real-time device/bridge webhook endpoint (token-authenticated, no browser session required).
    Accepts single punch JSON or batch `{ "punches": [...] }`.
    """
    db.session.bind = current_app.lab_engine
    config = LabConfig.get_config()

    expected = (config.fp_api_token or '').strip()
    provided = _extract_webhook_token()
    if not expected or not provided or not secrets.compare_digest(expected, provided):
        return jsonify({'error': 'Invalid or missing X-Biometric-Token'}), 401

    if (config.attendance_mode or 'manual') == 'manual':
        return jsonify({
            'error': 'Fingerprint attendance integration is currently disabled (Clock In/Out mode is set to Manual).'
        }), 409

    payload = request.get_json(silent=True) or {}
    items = payload.get('punches') if isinstance(payload.get('punches'), list) else [payload]

    results = []
    last_code = 200
    for item in items:
        if not isinstance(item, dict):
            continue
        uid = (
            item.get('device_user_id')
            or item.get('user_id')
            or item.get('pin')
            or item.get('employee_code')
            or item.get('badge_number')
            or item.get('biometric_id')
            or ''
        )
        res, code = process_fingerprint_punch(
            device_user_id=uid,
            punch_dt=item.get('timestamp') or item.get('punch_time') or item.get('time'),
            device_name=item.get('device_name') or payload.get('device_name') or config.fp_device_name,
            device_sn=item.get('device_sn') or payload.get('device_sn') or config.fp_device_sn,
            source='webhook',
            raw_payload=json.dumps(item, ensure_ascii=False),
        )
        results.append(res)
        last_code = code

    if len(results) == 1:
        return jsonify(results[0]), last_code
    return jsonify({'ok': True, 'processed': len(results), 'results': results}), 200


@biometric_bp.route('/iclock/cdata', methods=['GET', 'POST'])
def zkteco_adms_push_receiver():
    """Native ZKTeco / iClock ADMS Push Protocol receiver.
    Point your ZKTeco terminal's Cloud/ADMS Server IP & Port directly to this Lab server.
    """
    db.session.bind = current_app.lab_engine
    config = LabConfig.get_config()
    sn = (request.args.get('SN') or '').strip()
    table = (request.args.get('table') or '').strip().upper()

    # Optional serial-number lock if configured
    configured_sn = (config.fp_device_sn or '').strip()
    if configured_sn and sn and configured_sn.lower() != sn.lower():
        return 'ERROR: Unauthorized device SN', 403

    if request.method == 'GET':
        # Handshake / device registration ping
        config.fp_last_sync_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        config.fp_last_status = 'online'
        config.fp_last_message = f'ZKTeco ADMS handshake OK (SN={sn or "unknown"})'
        db.session.commit()
        return f'GET OPTION FROM: {sn}\nStamp=9999\nOpStamp=9999\nErrorDelay=30\nDelay=10\nTransTimes=00:00;14:05\nTransInterval=1\nTransFlag=1111000000\nRealtime=1\nEncrypt=0\n', 200

    if (config.attendance_mode or 'manual') == 'manual':
        return 'OK', 200

    if table == 'ATTLOG' or not table:
        raw_text = request.get_data(as_text=True) or ''
        count = 0
        for line in raw_text.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split('\t')
            if len(parts) < 2:
                parts = line.split()
            if len(parts) >= 2:
                uid = parts[0].strip()
                ts_str = parts[1].strip() if '\t' in line else ' '.join(parts[1:3]).strip()
                process_fingerprint_punch(
                    device_user_id=uid,
                    punch_dt=ts_str,
                    device_name=config.fp_device_name or f'ZKTeco {sn}',
                    device_sn=sn,
                    source='adms',
                    raw_payload=line,
                )
                count += 1
        return f'OK: {count}', 200

    return 'OK', 200
