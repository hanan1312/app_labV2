import os
import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
import logging
import traceback
from flask import has_app_context, jsonify, request
from werkzeug.exceptions import HTTPException
from src.utils.system_logger import record_system_log


def _get_smtp_config():
    """Read SMTP settings from LabConfig first, falling back to environment variables."""
    cfg = {
        'host': os.environ.get('SMTP_HOST', '').strip(),
        'port': int(os.environ.get('SMTP_PORT', 587) or 587),
        'user': (os.environ.get('SMTP_USER') or os.environ.get('SMTP_USERNAME') or '').strip(),
        'password': os.environ.get('SMTP_PASSWORD', ''),
        'from_addr': os.environ.get('SMTP_FROM', '').strip(),
        'use_ssl': os.environ.get('SMTP_SSL', '0') in ('1', 'true', 'True'),
    }

    if has_app_context():
        try:
            from src.models.lab_config import LabConfig
            db_cfg = LabConfig.get_config()
            if db_cfg and db_cfg.smtp_host:
                cfg['host'] = db_cfg.smtp_host.strip()
                cfg['port'] = int(db_cfg.smtp_port or 587)
                cfg['user'] = (db_cfg.smtp_user or '').strip()
                cfg['password'] = db_cfg.smtp_password or ''
                cfg['from_addr'] = (db_cfg.smtp_from or cfg['user']).strip()
                cfg['use_ssl'] = bool(db_cfg.smtp_ssl)
        except Exception:
            pass

    if not cfg['from_addr']:
        cfg['from_addr'] = cfg['user']
    return cfg


def is_email_configured():
    cfg = _get_smtp_config()
    return bool(cfg['host'] and cfg['user'] and cfg['password'])


def send_email(to_email, subject, body):
    cfg = _get_smtp_config()
    if not (cfg['host'] and cfg['user'] and cfg['password']):
        raise RuntimeError('SMTP email is not configured.')

    msg = MIMEMultipart()
    msg['From'] = cfg['from_addr']
    msg['To'] = to_email
    msg['Subject'] = subject
    msg.attach(MIMEText(body, 'plain', 'utf-8'))

    if cfg['use_ssl'] or cfg['port'] == 465:
        with smtplib.SMTP_SSL(cfg['host'], cfg['port'], timeout=15) as server:
            server.login(cfg['user'], cfg['password'])
            server.send_message(msg)
    else:
        with smtplib.SMTP(cfg['host'], cfg['port'], timeout=15) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(cfg['user'], cfg['password'])
            server.send_message(msg)
# Configure logging
log = logging.getLogger(__name__)

def register_error_handlers(app):
    """Register centralized error handlers for the Flask app."""

    @app.errorhandler(HTTPException)
    def handle_http_exception(e):
        """Return JSON instead of HTML for HTTP errors."""
        response = e.get_response()
        response.data = jsonify({
            "code": e.code,
            "name": e.name,
            "description": e.description,
        }).data
        response.content_type = "application/json"
        log.warning(f"{e.name}: {e.description}")
        record_system_log(
            message=f"{e.code} {e.name}: {e.description}",
            level='ERROR' if (e.code or 0) >= 500 else 'WARNING',
            source='http',
            category=f'http_{e.code or "err"}',
            details=f"Path: {getattr(request, 'full_path', '')}",
            status_code=e.code,
        )
        return response

    @app.errorhandler(Exception)
    def handle_generic_exception(e):
        """Handle any other unhandled exceptions."""
        # Log the full exception for debugging
        log.exception("An unhandled exception occurred")
        record_system_log(
            message=f"Unhandled {type(e).__name__}: {str(e)}",
            level='CRITICAL',
            source='backend',
            category='unhandled_exception',
            details=traceback.format_exc(),
            status_code=500,
        )
        
        # Return a generic 500 error to the client
        return jsonify({
            "code": 500,
            "name": "Internal Server Error",
            "description": "An unexpected error occurred on the server.",
        }), 500
