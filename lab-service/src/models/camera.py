from datetime import datetime
from urllib.parse import quote, urlsplit, urlunsplit
from src.models.user import db
from src.utils.timezone import utc_to_cairo


CAMERA_BRAND_PRESETS = {
    'hikvision': {
        'label': 'Hikvision / HiLook',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/Streaming/Channels/102',
        'snapshot_path': '/ISAPI/Streaming/channels/101/picture',
        'hint': 'Sub-stream (/102) is smooth for multi-camera split view; use /101 for full HD.',
    },
    'dahua': {
        'label': 'Dahua / Amcrest',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/cam/realmonitor?channel=1&subtype=1',
        'snapshot_path': '/cgi-bin/snapshot.cgi',
        'hint': 'subtype=1 is sub-stream (fast multi-view); subtype=0 is main HD stream.',
    },
    'tapo': {
        'label': 'TP-Link Tapo / Vigi',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/stream2',
        'snapshot_path': '',
        'hint': 'Enable Camera Account in the Tapo app → Device Settings → Advanced Settings.',
    },
    'ezviz': {
        'label': 'EZVIZ Wi-Fi Camera',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/h264_stream',
        'snapshot_path': '',
        'hint': 'Username is usually "admin" and password is the 6-letter verification code on the camera label.',
    },
    'reolink': {
        'label': 'Reolink Wi-Fi / PoE',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/h264Preview_01_sub',
        'snapshot_path': '/cgi-bin/api.cgi?cmd=Snap&channel=0',
        'hint': 'Enable RTSP under Network → Advanced → Port Settings in Reolink app.',
    },
    'ip_webcam': {
        'label': 'Android IP Webcam / Phone Cam',
        'stream_type': 'mjpeg',
        'port': 8080,
        'stream_path': '/video',
        'snapshot_path': '/shot.jpg',
        'hint': 'Works instantly with any phone on the same Wi-Fi running "IP Webcam" app.',
    },
    'esp32_cam': {
        'label': 'ESP32-CAM / DIY Wi-Fi Cam',
        'stream_type': 'mjpeg',
        'port': 81,
        'stream_path': '/stream',
        'snapshot_path': '/capture',
        'hint': 'Standard ESP32-CAM CameraWebServer MJPEG stream on port 81.',
    },
    'generic_rtsp': {
        'label': 'Generic ONVIF / RTSP Camera',
        'stream_type': 'rtsp',
        'port': 554,
        'stream_path': '/stream1',
        'snapshot_path': '',
        'hint': 'Standard RTSP over TCP camera connected to your Wi-Fi router.',
    },
    'generic_mjpeg': {
        'label': 'Generic HTTP MJPEG Stream',
        'stream_type': 'mjpeg',
        'port': 8080,
        'stream_path': '/video.mjpg',
        'snapshot_path': '',
        'hint': 'Direct multipart/x-mixed-replace MJPEG URL over HTTP.',
    },
    'generic_snapshot': {
        'label': 'HTTP JPEG Snapshot Camera',
        'stream_type': 'snapshot',
        'port': 80,
        'stream_path': '/snapshot.jpg',
        'snapshot_path': '/snapshot.jpg',
        'hint': 'Polls a still JPEG image endpoint automatically at the configured refresh rate.',
    },
}


class LabCamera(db.Model):
    """Wi-Fi / LAN IP camera configured in Settings -> Cameras and displayed
    in the authorized split-screen Live Cameras Monitor window."""
    __tablename__ = 'lab_cameras'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    location = db.Column(db.String(120), default='')
    brand = db.Column(db.String(40), default='hikvision')
    stream_type = db.Column(db.String(30), default='rtsp')  # rtsp | mjpeg | snapshot | hls | iframe
    ip_address = db.Column(db.String(120), default='')
    port = db.Column(db.Integer, default=554)
    stream_path = db.Column(db.String(300), default='/Streaming/Channels/102')
    stream_url = db.Column(db.String(500), default='')
    username = db.Column(db.String(120), default='')
    password = db.Column(db.String(200), default='')
    is_enabled = db.Column(db.Boolean, default=True)
    display_order = db.Column(db.Integer, default=0)
    last_status = db.Column(db.String(30), default='untested')  # online | offline | untested
    last_checked_at = db.Column(db.String(40), default='')
    last_message = db.Column(db.Text, default='')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def build_effective_url(self, include_credentials=False):
        """Construct the full stream URL from either stream_url override or host/port/path."""
        raw = (self.stream_url or '').strip()
        if raw:
            try:
                parts = urlsplit(raw)
                scheme = parts.scheme or ('rtsp' if self.stream_type == 'rtsp' else 'http')
                host = parts.hostname or (self.ip_address or '').strip()
                port = parts.port
                netloc_host = f'{host}:{port}' if port else host
                if include_credentials:
                    user = parts.username if parts.username is not None else (self.username or '').strip()
                    pwd = parts.password if parts.password is not None else (self.password or '')
                    if user:
                        auth = f'{quote(user, safe="")}:{quote(pwd, safe="")}' if pwd else quote(user, safe='')
                        netloc = f'{auth}@{netloc_host}'
                    else:
                        netloc = netloc_host
                else:
                    netloc = netloc_host
                return urlunsplit((scheme, netloc, parts.path, parts.query, ''))
            except Exception:
                return raw

        host = (self.ip_address or '').strip()
        if not host:
            return ''

        scheme = 'rtsp' if (self.stream_type or 'rtsp').lower() == 'rtsp' else 'http'
        default_port = 554 if scheme == 'rtsp' else 80
        port = int(self.port or default_port)
        path = (self.stream_path or '').strip()
        if path and not path.startswith('/'):
            path = '/' + path

        host_port = f'{host}:{port}' if port else host
        if include_credentials and (self.username or '').strip():
            u = quote((self.username or '').strip(), safe='')
            p = quote(self.password or '', safe='')
            netloc = f'{u}:{p}@{host_port}' if p else f'{u}@{host_port}'
        else:
            netloc = host_port
        return f'{scheme}://{netloc}{path}'

    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name or '',
            'location': self.location or '',
            'brand': self.brand or 'generic_rtsp',
            'stream_type': self.stream_type or 'rtsp',
            'ip_address': self.ip_address or '',
            'port': int(self.port or 554),
            'stream_path': self.stream_path or '',
            'stream_url': self.stream_url or '',
            'effective_url_preview': self.build_effective_url(include_credentials=False),
            'username': self.username or '',
            'password_set': bool(self.password),
            'is_enabled': True if self.is_enabled is None else bool(self.is_enabled),
            'display_order': int(self.display_order or 0),
            'last_status': self.last_status or 'untested',
            'last_checked_at': self.last_checked_at or '',
            'last_message': self.last_message or '',
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }
