"""Shared access-control helpers for role-based URL routing, Master IP locking,
and WhatsApp pairing/management permissions.
"""

import ipaddress
import os
import re
from flask import request, session

from src.models.junctions import UserPermission

DEFAULT_WA_MESSAGE_TEMPLATE = (
    "مرحباً {patient_name}،\n\n"
    "نتائج التحاليل الخاصة بك جاهزة الآن:\n\n"
    "{report_links}\n\n"
    "📋 لعرض السجل الطبي الكامل:\n"
    "{history_link}"
)


def normalize_ip(raw_ip):
    """Normalize an IP string (strips whitespace, ports, and IPv4-mapped IPv6 prefix)."""
    ip = (raw_ip or '').strip()
    if not ip:
        return ''
    if ip.startswith('::ffff:'):
        ip = ip[7:]
    # Strip bracketed IPv6 or IPv4:port if present
    if ip.startswith('[') and ']' in ip:
        ip = ip[1:ip.index(']')]
    elif ip.count(':') == 1 and '.' in ip:
        ip = ip.split(':', 1)[0]
    return ip.strip()


def get_client_ip(req=None):
    """Extract the best client IP address for the active Flask request."""
    r = req or request
    xff = (r.headers.get('X-Forwarded-For') or '').strip()
    if xff:
        first = xff.split(',')[0].strip()
        if first:
            return normalize_ip(first)
    xri = (r.headers.get('X-Real-IP') or '').strip()
    if xri:
        return normalize_ip(xri)
    return normalize_ip(r.remote_addr or '')


def parse_ip_entries(raw_text):
    """Parse comma/newline/semicolon/whitespace separated IP or CIDR strings."""
    if not raw_text:
        return []
    parts = re.split(r'[\s,;]+', str(raw_text).strip())
    return [normalize_ip(p) for p in parts if p and normalize_ip(p)]


def validate_ip_entries(raw_text):
    """Validate that every entry is a valid IPv4/IPv6 address or CIDR network."""
    entries = parse_ip_entries(raw_text)
    cleaned = []
    for entry in entries:
        try:
            if '/' in entry:
                net = ipaddress.ip_network(entry, strict=False)
                cleaned.append(str(net))
            else:
                addr = ipaddress.ip_address(entry)
                cleaned.append(str(addr))
        except ValueError:
            return False, f"Invalid IP address or subnet: '{entry}'"
    return True, ', '.join(cleaned)


def _ip_matches_entry(client_ip, entry):
    if not client_ip or not entry:
        return False
    if client_ip == entry:
        return True
    try:
        client_addr = ipaddress.ip_address(client_ip)
        if '/' in entry:
            net = ipaddress.ip_network(entry, strict=False)
            return client_addr in net
        return client_addr == ipaddress.ip_address(entry)
    except ValueError:
        return False


def is_master_account_attrs(username='', role='', user_id=''):
    uid = str(user_id or '')
    if uid.startswith('master_'):
        return True
    uname = (username or '').lower()
    urole = (role or '').lower()
    return uname.endswith('_master') or urole.endswith('_master') or uname in ('lab_master', 'clnc_master')


def is_session_master():
    """True if the currently logged-in session belongs to a master account."""
    if 'user_id' not in session:
        return False
    if session.get('is_master'):
        return True
    return is_master_account_attrs(
        username=session.get('username', ''),
        role=session.get('role', ''),
        user_id=session.get('user_id', ''),
    )


RESERVED_URL_PREFIXES = {
    'api', 'static', 'css', 'js', 'react', 'img', 'images', 'fonts',
    'login', 'logout', 'report', 'patient-history', 'results-entry',
    'reset-password', 'shtk.png', 'manifest.json', 'sw.js', 'favicon.ico',
}


def slugify_role_name(role_name):
    """Turn any role name (e.g. 'Receptionist', 'Lab Tech') into a safe URL slug."""
    raw = (role_name or '').strip().lower()
    slug = re.sub(r'[^a-z0-9_-]+', '-', raw).strip('-_')
    if not slug or slug in RESERVED_URL_PREFIXES:
        return 'user'
    return slug


def get_role_url_slug(role=None, is_master=None):
    """Map a user's role to the canonical URL prefix: 'master', 'admin', 'user', or custom role slug."""
    if is_master is None:
        is_master = is_session_master()
    if is_master:
        return 'master'
    r = (role if role is not None else session.get('role') or '').strip().lower()
    if r == 'admin':
        return 'admin'
    if not r or r == 'user':
        return 'user'
    return slugify_role_name(r)


def check_master_ip_allowed(config, client_ip, auto_bind=False):
    """Check whether `client_ip` is allowed to access `/master` (and master login/API).

    Supports emergency env overrides (`MASTER_IP_LOCK_BYPASS=1` and
    `MASTER_EXTRA_ALLOWED_IPS=ip1,cidr2`) so a router IP change never causes permanent lockout.

    Returns `(allowed: bool, reason: str, did_bind: bool)`.
    """
    if str(os.environ.get('MASTER_IP_LOCK_BYPASS', '')).strip().lower() in ('1', 'true', 'yes', 'on'):
        return True, '', False

    if not config or not bool(getattr(config, 'master_ip_lock_enabled', False)):
        return True, '', False

    extra_entries = parse_ip_entries(os.environ.get('MASTER_EXTRA_ALLOWED_IPS', '') or '')
    for entry in extra_entries:
        if _ip_matches_entry(client_ip, entry):
            return True, '', False

    mode = (getattr(config, 'master_ip_lock_mode', 'first_ip') or 'first_ip').strip().lower()
    bound_ip = normalize_ip(getattr(config, 'master_bound_ip', '') or '')
    allowed_entries = parse_ip_entries(getattr(config, 'master_allowed_ips', '') or '')

    if mode == 'first_ip':
        if not bound_ip:
            if auto_bind and client_ip:
                config.master_bound_ip = client_ip
                return True, '', True
            # No IP captured yet: allow until first master login captures it
            return True, '', False
        if _ip_matches_entry(client_ip, bound_ip):
            return True, '', False
        return (
            False,
            f"Access to /master is locked to the authorized device IP ({bound_ip}). Your IP ({client_ip or 'unknown'}) is not permitted.",
            False,
        )

    # mode == 'allowed_list'
    if not allowed_entries:
        # Fail-open safety if enabled with an empty list to avoid permanent lockout
        return True, '', False
    for entry in allowed_entries:
        if _ip_matches_entry(client_ip, entry):
            return True, '', False
    return (
        False,
        f"Access to /master is restricted to assigned IP address(es). Your IP ({client_ip or 'unknown'}) is not in the allowed list.",
        False,
    )


def user_can_pair_whatsapp():
    """True if current user is Master or was granted `whatsapp_pairing` permission by Master."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter_by(user_id=int(uid), permission='whatsapp_pairing').first()
            is not None
        )
    except Exception:
        return False


def user_can_manage_whatsapp():
    """True if current user is Master or has `whatsapp` / `settings` permission."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter(
                UserPermission.user_id == int(uid),
                UserPermission.permission.in_(['whatsapp', 'settings']),
            ).first()
            is not None
        )
    except Exception:
        return False


def user_can_view_cameras():
    """True if current user is Master or has the `cameras` permission."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter_by(user_id=int(uid), permission='cameras').first()
            is not None
        )
    except Exception:
        return False


def user_can_manage_cameras():
    """True if current user is Master or has `settings` permission (can edit Settings -> Cameras)."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter_by(user_id=int(uid), permission='settings').first()
            is not None
        )
    except Exception:
        return False


def user_can_view_system_logs():
    """True if current user is Master or has `system-logs` permission."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter_by(user_id=int(uid), permission='system-logs').first()
            is not None
        )
    except Exception:
        return False


def user_can_confirm_warehouse_bills():
    """True if current user is Master, Admin, or has `confirm_warehouse_bills` permission."""
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master() or (session.get('role') or '').lower() == 'admin':
        return True
    try:
        return (
            UserPermission.query.filter_by(user_id=int(uid), permission='confirm_warehouse_bills').first()
            is not None
        )
    except Exception:
        return False
