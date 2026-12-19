import os
import smtplib
from email.message import EmailMessage
from flask import has_app_context


def _get_smtp_config():
    """Read SMTP settings from LabConfig first, falling back to environment variables."""
    cfg = {
        'host': os.environ.get('SMTP_HOST', '').strip(),
        'port': int(os.environ.get('SMTP_PORT', 587) or 587),
        'user': (os.environ.get('SMTP_USER') or os.environ.get('SMTP_USERNAME') or '').strip(),
        'password': os.environ.get('SMTP_PASSWORD', '').replace(' ', '').strip(),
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
                cfg['password'] = (db_cfg.smtp_password or '').replace(' ', '').strip()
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


def send_email(to_address, subject, body):
    cfg = _get_smtp_config()
    missing = [k for k in ('host', 'user', 'password') if not cfg[k]]
    if missing:
        raise RuntimeError(f"Missing SMTP field(s): {', '.join(missing)}")

    msg = EmailMessage()
    msg['Subject'] = subject
    msg['From'] = cfg['from_addr']
    msg['To'] = to_address
    msg.set_content(body)

    if cfg['port'] == 465 or (cfg['use_ssl'] and cfg['port'] != 587):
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