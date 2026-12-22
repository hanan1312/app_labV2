import base64
import ipaddress
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urlsplit

from flask import Blueprint, Response, current_app, jsonify, request, session, stream_with_context

from src.models.camera import CAMERA_BRAND_PRESETS, LabCamera
from src.models.lab_config import LabConfig
from src.models.user import db
from src.utils.access_control import (
    get_role_url_slug,
    is_session_master,
    user_can_manage_cameras,
    user_can_view_cameras,
)
from src.utils.audit import log_activity
from src.utils.timezone import now_cairo

cameras_bp = Blueprint('cameras', __name__, url_prefix='/api/cameras')

VALID_STREAM_TYPES = {'rtsp', 'mjpeg', 'snapshot', 'hls', 'iframe'}
VALID_LAYOUTS = {'auto', '1x1', '2x1', '2x2', '3x2', '3x3'}
ALLOWED_SCHEMES = {'rtsp', 'http', 'https'}

SCAN_PORTS = [
    (554, 'rtsp', 'RTSP'),
    (8554, 'rtsp', 'RTSP Alt'),
    (8080, 'mjpeg', 'HTTP/MJPEG'),
    (8081, 'mjpeg', 'MJPEG'),
    (81, 'mjpeg', 'ESP32-CAM'),
    (8000, 'rtsp', 'Hikvision'),
    (37777, 'rtsp', 'Dahua'),
]


def _bind_lab():
    db.session.bind = current_app.lab_engine


def _ffmpeg_path():
    return shutil.which('ffmpeg')


def _detect_local_network():
    """Detect the server's primary LAN / Wi-Fi IPv4 address and /24 subnet."""
    local_ip = ''
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        try:
            sock.connect(('8.8.8.8', 80))
            local_ip = sock.getsockname()[0]
        finally:
            sock.close()
    except Exception:
        pass

    if not local_ip or local_ip.startswith('127.'):
        try:
            hostname_ip = socket.gethostbyname(socket.gethostname())
            if hostname_ip and not hostname_ip.startswith('127.'):
                local_ip = hostname_ip
        except Exception:
            pass

    if not local_ip:
        local_ip = '192.168.1.1'

    try:
        net = ipaddress.ip_network(f'{local_ip}/24', strict=False)
        subnet = str(net)
    except Exception:
        subnet = '192.168.1.0/24'
    return local_ip, subnet


def _validate_url_scheme(url_str):
    raw = (url_str or '').strip()
    if not raw:
        return True
    try:
        parsed = urlsplit(raw)
        return (parsed.scheme or '').lower() in ALLOWED_SCHEMES and bool(parsed.hostname)
    except Exception:
        return False


def _extract_host_port(cam_obj):
    url = cam_obj.build_effective_url(include_credentials=False)
    if url:
        try:
            p = urlsplit(url)
            host = p.hostname or (cam_obj.ip_address or '').strip()
            default_port = 554 if (p.scheme or '').lower() == 'rtsp' else (443 if (p.scheme or '').lower() == 'https' else 80)
            port = p.port or int(cam_obj.port or default_port)
            return host, port
        except Exception:
            pass
    return (cam_obj.ip_address or '').strip(), int(cam_obj.port or 554)


def _http_request_with_auth(url, username='', password='', timeout=5):
    req = urllib.request.Request(url, headers={'User-Agent': 'HelixLab-CameraMonitor/1.0'})
    if username:
        token = base64.b64encode(f'{username}:{password or ""}'.encode('utf-8')).decode('ascii')
        req.add_header('Authorization', f'Basic {token}')
    return urllib.request.urlopen(req, timeout=timeout)


def _probe_tcp(host, port, timeout=1.5):
    start = time.monotonic()
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            latency = int((time.monotonic() - start) * 1000)
            return True, latency, ''
    except Exception as exc:
        return False, 0, str(exc)


def _onvif_ws_discover(timeout=1.2):
    """Send an ONVIF WS-Discovery multicast probe on the local Wi-Fi/LAN."""
    probe_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
        'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
        'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        '<e:Header>'
        '<w:MessageID>uuid:helix-lab-cam-discover-001</w:MessageID>'
        '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>'
        '<w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">'
        'http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>'
        '</e:Header>'
        '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body>'
        '</e:Envelope>'
    ).encode('utf-8')

    found = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(timeout)
        sock.sendto(probe_xml, ('239.255.255.250', 3702))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            remaining = max(0.05, deadline - time.monotonic())
            sock.settimeout(remaining)
            try:
                data, addr = sock.recvfrom(8192)
            except socket.timeout:
                break
            except Exception:
                break
            ip = addr[0]
            text_payload = data.decode('utf-8', errors='ignore')
            xaddrs = re.findall(r'http://[^\s<"]+', text_payload)
            lower = text_payload.lower()
            brand = 'generic_rtsp'
            if 'hikvision' in lower or 'hilook' in lower:
                brand = 'hikvision'
            elif 'dahua' in lower or 'amcrest' in lower:
                brand = 'dahua'
            elif 'tapo' in lower or 'tp-link' in lower or 'vigi' in lower:
                brand = 'tapo'
            elif 'ezviz' in lower:
                brand = 'ezviz'
            elif 'reolink' in lower:
                brand = 'reolink'
            found[ip] = {
                'ip': ip,
                'onvif': True,
                'brand': brand,
                'xaddrs': xaddrs[:2],
            }
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass
    return found


def _scan_single_host(ip_str, timeout=0.32):
    open_ports = []
    for port, proto, label in SCAN_PORTS:
        try:
            with socket.create_connection((ip_str, port), timeout=timeout):
                open_ports.append({'port': port, 'protocol': proto, 'label': label})
        except Exception:
            pass
    return ip_str, open_ports


def _guess_camera_defaults(open_ports, onvif_info=None):
    port_nums = {p['port'] for p in open_ports}
    brand = (onvif_info or {}).get('brand') or 'generic_rtsp'
    if brand == 'generic_rtsp':
        if 8000 in port_nums:
            brand = 'hikvision'
        elif 37777 in port_nums:
            brand = 'dahua'
        elif 81 in port_nums and 554 not in port_nums:
            brand = 'esp32_cam'
        elif (8080 in port_nums or 8081 in port_nums) and 554 not in port_nums:
            brand = 'ip_webcam'

    preset = CAMERA_BRAND_PRESETS.get(brand, CAMERA_BRAND_PRESETS['generic_rtsp'])
    chosen_port = preset['port']
    chosen_type = preset['stream_type']
    chosen_path = preset['stream_path']

    if chosen_port not in port_nums and open_ports:
        if 554 in port_nums:
            chosen_port = 554
            chosen_type = 'rtsp'
        elif 8554 in port_nums:
            chosen_port = 8554
            chosen_type = 'rtsp'
        elif 8080 in port_nums:
            chosen_port = 8080
            chosen_type = 'mjpeg'
            chosen_path = '/video'
        elif 8081 in port_nums:
            chosen_port = 8081
            chosen_type = 'mjpeg'
            chosen_path = '/video.mjpg'
        elif 81 in port_nums:
            chosen_port = 81
            chosen_type = 'mjpeg'
            chosen_path = '/stream'
    return brand, chosen_type, chosen_port, chosen_path


def _capture_rtsp_jpeg(rtsp_url, timeout=7):
    ffmpeg = _ffmpeg_path()
    if not ffmpeg:
        return None, 'ffmpeg is not installed on the server (required for RTSP streams).'
    cmd = [
        ffmpeg,
        '-nostdin',
        '-loglevel', 'error',
        '-rtsp_transport', 'tcp',
        '-i', rtsp_url,
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-q:v', '5',
        'pipe:1',
    ]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        if proc.returncode == 0 and proc.stdout and len(proc.stdout) > 100:
            return proc.stdout, ''
        err = (proc.stderr or b'').decode('utf-8', errors='ignore').strip()
        return None, err or 'Camera did not return a video frame (check credentials & RTSP path).'
    except subprocess.TimeoutExpired:
        return None, 'Timed out waiting for RTSP frame from camera.'
    except Exception as exc:
        return None, str(exc)


def _read_first_mjpeg_frame(http_resp, max_bytes=2 * 1024 * 1024):
    buf = bytearray()
    while len(buf) < max_bytes:
        chunk = http_resp.read(4096)
        if not chunk:
            break
        buf.extend(chunk)
        soi = buf.find(b'\xff\xd8')
        if soi != -1:
            eoi = buf.find(b'\xff\xd9', soi + 2)
            if eoi != -1:
                return bytes(buf[soi:eoi + 2])
    return None


def _test_camera_connectivity(cam_obj):
    host, port = _extract_host_port(cam_obj)
    if not host:
        return False, 0, 'Camera IP address or stream URL is required.'

    ok_tcp, latency_ms, tcp_err = _probe_tcp(host, port, timeout=2.5)
    if not ok_tcp:
        return False, 0, f'Cannot reach {host}:{port} on Wi-Fi/LAN ({tcp_err}).'

    stype = (cam_obj.stream_type or 'rtsp').lower()
    full_url = cam_obj.build_effective_url(include_credentials=True)

    if stype in ('snapshot', 'mjpeg', 'hls', 'iframe'):
        try:
            with _http_request_with_auth(full_url, cam_obj.username, cam_obj.password, timeout=4) as resp:
                status = getattr(resp, 'status', 200)
                ctype = resp.headers.get('Content-Type', '')
                if status and int(status) >= 400:
                    return False, latency_ms, f'HTTP {status} returned by camera.'
                return True, latency_ms, f'Connected ({ctype or "HTTP OK"}, {latency_ms}ms).'
        except urllib.error.HTTPError as he:
            if he.code == 401:
                return False, latency_ms, 'Authentication failed (HTTP 401 — check camera username & password).'
            return False, latency_ms, f'Camera reachable on TCP, but HTTP returned {he.code}.'
        except Exception as exc:
            return False, latency_ms, f'TCP open ({latency_ms}ms), HTTP probe failed: {exc}'

    # RTSP camera: verify via single frame probe if ffmpeg is installed
    if _ffmpeg_path():
        frame, err = _capture_rtsp_jpeg(full_url, timeout=6)
        if frame:
            return True, latency_ms, f'RTSP stream verified (live video frame received, {latency_ms}ms).'
        return False, latency_ms, f'Port {port} open ({latency_ms}ms), but RTSP failed: {err}'

    return True, latency_ms, f'Camera port {host}:{port} reachable ({latency_ms}ms). Install ffmpeg for live RTSP playback.'


# ─────────────────────────────────────────────────────────────────────────────
# CONFIG & CRUD ENDPOINTS
# ─────────────────────────────────────────────────────────────────────────────

@cameras_bp.route('/config', methods=['GET'])
def get_cameras_config():
    _bind_lab()
    can_manage = user_can_manage_cameras()
    can_view = user_can_view_cameras()
    if not (can_manage or can_view):
        return jsonify({'error': 'Forbidden'}), 403

    cfg = LabConfig.get_config()
    local_ip, detected_subnet = _detect_local_network()
    cams = LabCamera.query.order_by(LabCamera.display_order.asc(), LabCamera.id.asc()).all()

    return jsonify({
        'cameras_enabled': True if cfg.cameras_enabled is None else bool(cfg.cameras_enabled),
        'cameras_subnet': cfg.cameras_subnet or detected_subnet,
        'detected_subnet': detected_subnet,
        'local_ip': local_ip,
        'cameras_default_layout': cfg.cameras_default_layout or 'auto',
        'cameras_refresh_ms': int(cfg.cameras_refresh_ms or 1500),
        'cameras_show_timestamps': True if cfg.cameras_show_timestamps is None else bool(cfg.cameras_show_timestamps),
        'ffmpeg_available': bool(_ffmpeg_path()),
        'brand_presets': CAMERA_BRAND_PRESETS,
        'can_manage': can_manage,
        'can_view': can_view,
        'is_master': is_session_master(),
        'role_slug': get_role_url_slug(),
        'lab_name': cfg.lab_name or 'Helix Lab',
        'lab_subtitle': cfg.lab_subtitle or '',
        'logo_path': cfg.logo_path or '',
        'theme': cfg.theme or 'dark',
        'cameras': [c.to_dict() for c in cams],
    })


@cameras_bp.route('/config', methods=['POST'])
def save_cameras_config():
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied: Settings access required.'}), 403

    data = request.get_json(silent=True) or {}
    cfg = LabConfig.get_config()

    if 'cameras_enabled' in data:
        cfg.cameras_enabled = bool(data['cameras_enabled'])
    if 'cameras_subnet' in data:
        subnet_val = str(data.get('cameras_subnet') or '').strip()
        if subnet_val:
            try:
                net = ipaddress.ip_network(subnet_val, strict=False)
                cfg.cameras_subnet = str(net)
            except Exception:
                return jsonify({'error': 'Invalid Wi-Fi subnet format (expected e.g. 192.168.1.0/24).'}), 400
        else:
            cfg.cameras_subnet = ''
    if 'cameras_default_layout' in data:
        layout = str(data.get('cameras_default_layout') or 'auto').strip().lower()
        if layout not in VALID_LAYOUTS:
            layout = 'auto'
        cfg.cameras_default_layout = layout
    if 'cameras_refresh_ms' in data:
        try:
            ms = int(data['cameras_refresh_ms'])
            cfg.cameras_refresh_ms = max(400, min(ms, 30000))
        except (TypeError, ValueError):
            pass
    if 'cameras_show_timestamps' in data:
        cfg.cameras_show_timestamps = bool(data['cameras_show_timestamps'])

    db.session.commit()
    try:
        log_activity(
            'settings_update', 'cameras', 'config',
            details=f"Updated camera settings (enabled={cfg.cameras_enabled}, layout={cfg.cameras_default_layout})",
        )
    except Exception:
        pass

    return jsonify({
        'success': True,
        'cameras_enabled': bool(cfg.cameras_enabled),
        'cameras_subnet': cfg.cameras_subnet or '',
        'cameras_default_layout': cfg.cameras_default_layout or 'auto',
        'cameras_refresh_ms': int(cfg.cameras_refresh_ms or 1500),
        'cameras_show_timestamps': bool(cfg.cameras_show_timestamps),
    })


@cameras_bp.route('', methods=['GET'])
def list_cameras():
    _bind_lab()
    if not (user_can_view_cameras() or user_can_manage_cameras()):
        return jsonify({'error': 'Forbidden'}), 403

    q = LabCamera.query.order_by(LabCamera.display_order.asc(), LabCamera.id.asc())
    if str(request.args.get('enabled_only', '')).lower() in ('1', 'true', 'yes'):
        q = q.filter_by(is_enabled=True)
    return jsonify([c.to_dict() for c in q.all()])


@cameras_bp.route('', methods=['POST'])
def create_camera():
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied: Settings access required.'}), 403

    data = request.get_json(silent=True) or {}
    name = str(data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Camera name is required.'}), 400

    stream_url = str(data.get('stream_url') or '').strip()
    ip_address = str(data.get('ip_address') or '').strip()
    if not ip_address and not stream_url:
        return jsonify({'error': 'Provide either the Camera IP Address or a full Stream URL.'}), 400
    if stream_url and not _validate_url_scheme(stream_url):
        return jsonify({'error': 'Stream URL must start with rtsp://, http://, or https://.'}), 400

    brand = str(data.get('brand') or 'generic_rtsp').strip().lower()
    if brand not in CAMERA_BRAND_PRESETS:
        brand = 'generic_rtsp'
    preset = CAMERA_BRAND_PRESETS[brand]

    stream_type = str(data.get('stream_type') or preset['stream_type']).strip().lower()
    if stream_type not in VALID_STREAM_TYPES:
        stream_type = preset['stream_type']

    try:
        port = int(data.get('port') or preset['port'])
    except (TypeError, ValueError):
        port = preset['port']

    max_order = db.session.query(db.func.max(LabCamera.display_order)).scalar()
    cam = LabCamera(
        name=name[:120],
        location=str(data.get('location') or '').strip()[:120],
        brand=brand,
        stream_type=stream_type,
        ip_address=ip_address[:120],
        port=max(1, min(port, 65535)),
        stream_path=str(data.get('stream_path') if data.get('stream_path') is not None else preset['stream_path']).strip()[:300],
        stream_url=stream_url[:500],
        username=str(data.get('username') or '').strip()[:120],
        password=str(data.get('password') or '')[:200],
        is_enabled=True if data.get('is_enabled') is None else bool(data.get('is_enabled')),
        display_order=(int(max_order) + 1) if max_order is not None else 0,
    )
    db.session.add(cam)
    db.session.commit()

    try:
        log_activity('create', 'camera', str(cam.id), details=f'Added camera "{cam.name}" ({cam.ip_address or cam.stream_url})')
    except Exception:
        pass

    return jsonify({'success': True, 'camera': cam.to_dict()}), 201


@cameras_bp.route('/<int:cam_id>', methods=['PUT'])
def update_camera(cam_id):
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied: Settings access required.'}), 403

    cam = LabCamera.query.get(cam_id)
    if not cam:
        return jsonify({'error': 'Camera not found.'}), 404

    data = request.get_json(silent=True) or {}
    if 'name' in data:
        name = str(data.get('name') or '').strip()
        if not name:
            return jsonify({'error': 'Camera name cannot be empty.'}), 400
        cam.name = name[:120]
    if 'location' in data:
        cam.location = str(data.get('location') or '').strip()[:120]
    if 'brand' in data:
        b = str(data.get('brand') or 'generic_rtsp').strip().lower()
        if b in CAMERA_BRAND_PRESETS:
            cam.brand = b
    if 'stream_type' in data:
        st = str(data.get('stream_type') or 'rtsp').strip().lower()
        if st in VALID_STREAM_TYPES:
            cam.stream_type = st
    if 'ip_address' in data:
        cam.ip_address = str(data.get('ip_address') or '').strip()[:120]
    if 'port' in data:
        try:
            cam.port = max(1, min(int(data['port']), 65535))
        except (TypeError, ValueError):
            pass
    if 'stream_path' in data:
        cam.stream_path = str(data.get('stream_path') or '').strip()[:300]
    if 'stream_url' in data:
        su = str(data.get('stream_url') or '').strip()
        if su and not _validate_url_scheme(su):
            return jsonify({'error': 'Stream URL must start with rtsp://, http://, or https://.'}), 400
        cam.stream_url = su[:500]
    if 'username' in data:
        cam.username = str(data.get('username') or '').strip()[:120]
    if data.get('clear_password'):
        cam.password = ''
    elif 'password' in data and str(data.get('password') or '') != '':
        cam.password = str(data['password'])[:200]
    if 'is_enabled' in data:
        cam.is_enabled = bool(data['is_enabled'])
    if 'display_order' in data:
        try:
            cam.display_order = int(data['display_order'])
        except (TypeError, ValueError):
            pass

    if not cam.ip_address and not cam.stream_url:
        return jsonify({'error': 'Camera must have an IP address or Stream URL.'}), 400

    db.session.commit()
    try:
        log_activity('update', 'camera', str(cam.id), details=f'Updated camera "{cam.name}"')
    except Exception:
        pass
    return jsonify({'success': True, 'camera': cam.to_dict()})


@cameras_bp.route('/<int:cam_id>', methods=['DELETE'])
def delete_camera(cam_id):
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied: Settings access required.'}), 403

    cam = LabCamera.query.get(cam_id)
    if not cam:
        return jsonify({'error': 'Camera not found.'}), 404

    cam_name = cam.name
    db.session.delete(cam)
    db.session.commit()
    try:
        log_activity('delete', 'camera', str(cam_id), details=f'Deleted camera "{cam_name}"')
    except Exception:
        pass
    return jsonify({'success': True})


@cameras_bp.route('/reorder', methods=['POST'])
def reorder_cameras():
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied'}), 403

    ids = (request.get_json(silent=True) or {}).get('ids') or []
    if not isinstance(ids, list):
        return jsonify({'error': 'ids list required'}), 400

    for idx, cid in enumerate(ids):
        try:
            cam = LabCamera.query.get(int(cid))
            if cam:
                cam.display_order = idx
        except (TypeError, ValueError):
            continue
    db.session.commit()
    return jsonify({'success': True})


# ─────────────────────────────────────────────────────────────────────────────
# WI-FI ROUTER AUTO-DISCOVERY & CONNECTION TEST
# ─────────────────────────────────────────────────────────────────────────────

@cameras_bp.route('/discover', methods=['POST'])
def discover_wifi_cameras():
    _bind_lab()
    if not user_can_manage_cameras():
        return jsonify({'error': 'Permission denied: Settings access required.'}), 403

    data = request.get_json(silent=True) or {}
    local_ip, detected_subnet = _detect_local_network()
    requested_subnet = str(data.get('subnet') or '').strip() or detected_subnet

    try:
        net = ipaddress.ip_network(requested_subnet, strict=False)
        if not isinstance(net, ipaddress.IPv4Network):
            return jsonify({'error': 'Only IPv4 Wi-Fi subnets are supported (e.g. 192.168.1.0/24).'}), 400
        if net.num_addresses > 512:
            # Cap scan cleanly to a /24 around the network address so it finishes within seconds
            net = ipaddress.ip_network(f'{net.network_address}/24', strict=False)
    except Exception:
        return jsonify({'error': 'Invalid subnet format. Example: 192.168.1.0/24'}), 400

    start = time.monotonic()
    hosts = [str(ip) for ip in net.hosts() if str(ip) != local_ip]

    # Run ONVIF WS-Discovery and concurrent TCP camera-port scan simultaneously
    with ThreadPoolExecutor(max_workers=64) as pool:
        onvif_future = pool.submit(_onvif_ws_discover, 1.3)
        scan_futures = [pool.submit(_scan_single_host, h, 0.28) for h in hosts]
        port_hits = {}
        for fut in as_completed(scan_futures):
            try:
                ip_str, ports = fut.result()
                if ports:
                    port_hits[ip_str] = ports
            except Exception:
                pass
        try:
            onvif_hits = onvif_future.result(timeout=2.0)
        except Exception:
            onvif_hits = {}

    existing_ips = {(c.ip_address or '').strip() for c in LabCamera.query.all() if (c.ip_address or '').strip()}
    all_ips = sorted(set(port_hits.keys()) | set(onvif_hits.keys()), key=lambda x: ipaddress.IPv4Address(x))

    devices = []
    for ip_str in all_ips:
        ports = port_hits.get(ip_str, [])
        onvif = onvif_hits.get(ip_str)
        brand, stype, port, path = _guess_camera_defaults(ports, onvif)
        devices.append({
            'ip_address': ip_str,
            'open_ports': ports,
            'onvif_detected': bool(onvif),
            'suggested_brand': brand,
            'suggested_stream_type': stype,
            'suggested_port': port,
            'suggested_stream_path': path,
            'already_added': ip_str in existing_ips,
        })

    duration_ms = int((time.monotonic() - start) * 1000)
    return jsonify({
        'success': True,
        'local_ip': local_ip,
        'subnet': str(net),
        'scanned_hosts': len(hosts),
        'duration_ms': duration_ms,
        'devices': devices,
    })


@cameras_bp.route('/<int:cam_id>/test', methods=['POST'])
def test_camera(cam_id):
    _bind_lab()
    if not (user_can_manage_cameras() or user_can_view_cameras()):
        return jsonify({'error': 'Forbidden'}), 403

    cam = LabCamera.query.get(cam_id)
    if not cam:
        return jsonify({'error': 'Camera not found.'}), 404

    ok, latency_ms, msg = _test_camera_connectivity(cam)
    cam.last_status = 'online' if ok else 'offline'
    cam.last_checked_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
    cam.last_message = msg[:400]
    db.session.commit()

    return jsonify({
        'success': ok,
        'latency_ms': latency_ms,
        'message': msg,
        'camera': cam.to_dict(),
    }), (200 if ok else 502)


# ─────────────────────────────────────────────────────────────────────────────
# LIVE STREAM PROXY & SNAPSHOT ENDPOINTS (SERVER-SIDE AUTH + RTSP→MJPEG)
# ─────────────────────────────────────────────────────────────────────────────

def _ensure_camera_stream_access(cam_id):
    _bind_lab()
    if not (user_can_view_cameras() or user_can_manage_cameras()):
        return None, (jsonify({'error': 'Forbidden: Camera view permission required.'}), 403)
    cfg = LabConfig.get_config()
    if cfg.cameras_enabled is False and not is_session_master():
        return None, (jsonify({'error': 'Camera monitoring is currently disabled in Settings.'}), 403)
    cam = LabCamera.query.get(cam_id)
    if not cam:
        return None, (jsonify({'error': 'Camera not found.'}), 404)
    return (cam, cfg), None


@cameras_bp.route('/<int:cam_id>/snapshot', methods=['GET'])
def camera_snapshot(cam_id):
    result, err_resp = _ensure_camera_stream_access(cam_id)
    if err_resp:
        return err_resp
    cam, _ = result

    stype = (cam.stream_type or 'rtsp').lower()
    full_url = cam.build_effective_url(include_credentials=True)
    if not full_url:
        return jsonify({'error': 'Camera URL not configured.'}), 400

    img_bytes = None
    err_msg = ''
    if stype == 'rtsp':
        img_bytes, err_msg = _capture_rtsp_jpeg(full_url, timeout=7)
    elif stype == 'snapshot':
        try:
            with _http_request_with_auth(full_url, cam.username, cam.password, timeout=5) as resp:
                img_bytes = resp.read(5 * 1024 * 1024)
        except Exception as exc:
            err_msg = str(exc)
    elif stype == 'mjpeg':
        try:
            with _http_request_with_auth(full_url, cam.username, cam.password, timeout=5) as resp:
                img_bytes = _read_first_mjpeg_frame(resp)
                if not img_bytes:
                    err_msg = 'Could not extract JPEG frame from MJPEG stream.'
        except Exception as exc:
            err_msg = str(exc)
    else:
        err_msg = f'Snapshot capture is not supported for stream type "{stype}".'

    if not img_bytes:
        return jsonify({'error': err_msg or 'Failed to capture camera snapshot.'}), 502

    headers = {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
    }
    if str(request.args.get('download', '')).lower() in ('1', 'true', 'yes'):
        safe_name = re.sub(r'[^a-zA-Z0-9_-]+', '_', cam.name or f'camera_{cam.id}').strip('_')
        ts = now_cairo().strftime('%Y%m%d_%H%M%S')
        headers['Content-Disposition'] = f'attachment; filename="{safe_name}_{ts}.jpg"'

    return Response(img_bytes, mimetype='image/jpeg', headers=headers)


@cameras_bp.route('/<int:cam_id>/stream', methods=['GET'])
def camera_stream(cam_id):
    result, err_resp = _ensure_camera_stream_access(cam_id)
    if err_resp:
        return err_resp
    cam, cfg = result

    stype = (cam.stream_type or 'rtsp').lower()
    full_url = cam.build_effective_url(include_credentials=True)
    if not full_url:
        return jsonify({'error': 'Camera URL not configured.'}), 400

    # 1. RTSP -> Server-side ffmpeg transcode to browser-native MJPEG stream
    if stype == 'rtsp':
        ffmpeg = _ffmpeg_path()
        if not ffmpeg:
            return jsonify({'error': 'ffmpeg is not installed on the server for RTSP streaming.'}), 501

        def generate_rtsp():
            cmd = [
                ffmpeg,
                '-nostdin',
                '-loglevel', 'error',
                '-rtsp_transport', 'tcp',
                '-i', full_url,
                '-an',
                '-f', 'mpjpeg',
                '-q:v', '6',
                '-r', '8',
                '-vf', 'scale=960:-1',
                'pipe:1',
            ]
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
            try:
                while True:
                    chunk = proc.stdout.read(8192)
                    if not chunk:
                        break
                    yield chunk
            finally:
                try:
                    proc.terminate()
                    proc.wait(timeout=2)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

        return Response(
            stream_with_context(generate_rtsp()),
            mimetype='multipart/x-mixed-replace; boundary=ffmpeg',
            headers={
                'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
                'X-Accel-Buffering': 'no',
            },
        )

    # 2. HTTP MJPEG -> Direct authenticated proxy stream
    if stype == 'mjpeg':
        try:
            upstream = _http_request_with_auth(full_url, cam.username, cam.password, timeout=6)
        except Exception as exc:
            return jsonify({'error': f'Failed to connect to MJPEG stream: {exc}'}), 502

        content_type = upstream.headers.get('Content-Type') or 'multipart/x-mixed-replace; boundary=frame'

        def generate_mjpeg():
            try:
                while True:
                    chunk = upstream.read(8192)
                    if not chunk:
                        break
                    yield chunk
            finally:
                try:
                    upstream.close()
                except Exception:
                    pass

        return Response(
            stream_with_context(generate_mjpeg()),
            content_type=content_type,
            headers={
                'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
                'X-Accel-Buffering': 'no',
            },
        )

    # 3. HTTP Snapshot -> Continuous server-side MJPEG loop at cameras_refresh_ms
    if stype == 'snapshot':
        interval_sec = max(0.4, min(int(cfg.cameras_refresh_ms or 1500) / 1000.0, 30.0))

        def generate_snapshot_stream():
            while True:
                try:
                    with _http_request_with_auth(full_url, cam.username, cam.password, timeout=4) as resp:
                        frame = resp.read(5 * 1024 * 1024)
                    if frame:
                        yield (
                            b'--frame\r\n'
                            b'Content-Type: image/jpeg\r\n'
                            b'Content-Length: ' + str(len(frame)).encode('ascii') + b'\r\n\r\n'
                            + frame + b'\r\n'
                        )
                except Exception:
                    break
                time.sleep(interval_sec)

        return Response(
            stream_with_context(generate_snapshot_stream()),
            mimetype='multipart/x-mixed-replace; boundary=frame',
            headers={
                'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
                'X-Accel-Buffering': 'no',
            },
        )

    return jsonify({'error': f'Direct proxy not used for stream type "{stype}".'}), 400
