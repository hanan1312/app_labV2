import logging
import threading
import traceback
from datetime import datetime

from flask import current_app, has_app_context, has_request_context, request, session
from sqlalchemy import text

_APP_REF = None
_WRITE_LOCK = threading.Lock()
_IN_LOGGER = threading.local()

VALID_LEVELS = {'CRITICAL', 'ERROR', 'WARNING', 'INFO', 'DEBUG'}


def init_system_logger(app):
    """Attach the global Flask app reference and Python logging bridge."""
    global _APP_REF
    _APP_REF = app

    root_logger = logging.getLogger()
    if not any(getattr(h, '_helix_system_log_handler', False) for h in root_logger.handlers):
        handler = _SystemLogPythonHandler()
        handler.setLevel(logging.WARNING)
        root_logger.addHandler(handler)


def _derive_source_from_path(path):
    p = (path or '').lower()
    if '/api/whatsapp' in p:
        return 'whatsapp'
    if '/api/biometric' in p or '/iclock' in p:
        return 'biometric'
    if '/api/cameras' in p:
        return 'cameras'
    if '/gdrive' in p or '/backup' in p:
        return 'backup'
    if '/api/' in p:
        return 'http'
    return 'backend'


def record_system_log(
    message,
    level='INFO',
    source='system',
    category='general',
    details='',
    method='',
    path='',
    status_code=None,
    duration_ms=None,
    username='',
    ip_address='',
    app=None,
):
    """Persist a SystemLog row using a dedicated short engine connection so logging
    never commits or rolls back the caller's active SQLAlchemy request transaction."""
    if getattr(_IN_LOGGER, 'active', False):
        return
    _IN_LOGGER.active = True
    try:
        target_app = app or (_APP_REF if _APP_REF is not None else (current_app._get_current_object() if has_app_context() else None))
        if target_app is None:
            return
        engine = getattr(target_app, 'lab_engine', None)
        if engine is None:
            return

        if has_request_context():
            if not method:
                method = request.method or ''
            if not path:
                path = request.path or ''
            if not username:
                try:
                    username = session.get('username') or ''
                except Exception:
                    username = ''
            if not ip_address:
                try:
                    fwd = (request.headers.get('X-Forwarded-For') or '').split(',')[0].strip()
                    ip_address = fwd or (request.remote_addr or '')
                except Exception:
                    ip_address = ''

        norm_level = str(level or 'INFO').upper()
        if norm_level not in VALID_LEVELS:
            norm_level = 'INFO'
        norm_source = str(source or _derive_source_from_path(path) or 'system')[:40]
        norm_cat = str(category or 'general')[:60]
        msg_str = str(message or '')[:2000]
        details_str = str(details or '')[:12000]

        with _WRITE_LOCK:
            with engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        INSERT INTO system_logs
                            (timestamp, level, source, category, message, details, method, path, status_code, duration_ms, username, ip_address)
                        VALUES
                            (:ts, :level, :source, :category, :message, :details, :method, :path, :status_code, :duration_ms, :username, :ip_address)
                        """
                    ),
                    {
                        'ts': datetime.utcnow(),
                        'level': norm_level,
                        'source': norm_source,
                        'category': norm_cat,
                        'message': msg_str,
                        'details': details_str,
                        'method': str(method or '')[:12],
                        'path': str(path or '')[:300],
                        'status_code': int(status_code) if status_code is not None else None,
                        'duration_ms': int(duration_ms) if duration_ms is not None else None,
                        'username': str(username or '')[:80],
                        'ip_address': str(ip_address or '')[:64],
                    },
                )
    except Exception:
        # Never break request execution because of a log write failure
        pass
    finally:
        _IN_LOGGER.active = False


class _SystemLogPythonHandler(logging.Handler):
    _helix_system_log_handler = True

    def emit(self, record):
        if getattr(_IN_LOGGER, 'active', False):
            return
        # Skip noisy werkzeug/sqlalchemy internal warnings unless ERROR+
        lname = (record.name or '').lower()
        if lname.startswith(('werkzeug', 'urllib3', 'sqlalchemy')) and record.levelno < logging.ERROR:
            return
        try:
            msg = record.getMessage()
            details = ''
            if record.exc_info:
                details = ''.join(traceback.format_exception(*record.exc_info))
            src = 'backend'
            if 'whatsapp' in lname:
                src = 'whatsapp'
            elif 'biometric' in lname:
                src = 'biometric'
            elif 'camera' in lname:
                src = 'cameras'
            elif 'gdrive' in lname or 'backup' in lname:
                src = 'backup'
            record_system_log(
                message=msg,
                level=record.levelname,
                source=src,
                category=record.name[:60],
                details=details,
            )
        except Exception:
            pass
