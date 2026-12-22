from datetime import datetime
from src.models.user import db
from src.utils.timezone import utc_to_cairo


class SystemLog(db.Model):
    """Application runtime, HTTP, exception, integration, and frontend error logs.
    Powers the left-panel System Logs tab and period-filtered log downloads
    (hours / day / month / year)."""
    __tablename__ = 'system_logs'

    id = db.Column(db.Integer, primary_key=True)
    timestamp = db.Column(db.DateTime, default=datetime.utcnow, nullable=False, index=True)
    level = db.Column(db.String(16), default='INFO', nullable=False, index=True)  # CRITICAL | ERROR | WARNING | INFO | DEBUG
    source = db.Column(db.String(40), default='system', nullable=False, index=True)  # backend | frontend | http | whatsapp | biometric | cameras | backup | system
    category = db.Column(db.String(60), default='general', index=True)
    message = db.Column(db.Text, nullable=False)
    details = db.Column(db.Text, default='')
    method = db.Column(db.String(12), default='')
    path = db.Column(db.String(300), default='')
    status_code = db.Column(db.Integer, nullable=True)
    duration_ms = db.Column(db.Integer, nullable=True)
    username = db.Column(db.String(80), default='')
    ip_address = db.Column(db.String(64), default='')

    def to_dict(self):
        cairo_dt = utc_to_cairo(self.timestamp) if self.timestamp else None
        return {
            'id': self.id,
            'timestamp': cairo_dt.isoformat() if cairo_dt else None,
            'timestamp_display': cairo_dt.strftime('%Y-%m-%d %H:%M:%S') if cairo_dt else '',
            'level': (self.level or 'INFO').upper(),
            'source': self.source or 'system',
            'category': self.category or 'general',
            'message': self.message or '',
            'details': self.details or '',
            'method': self.method or '',
            'path': self.path or '',
            'status_code': self.status_code,
            'duration_ms': self.duration_ms,
            'username': self.username or '',
            'ip_address': self.ip_address or '',
        }
