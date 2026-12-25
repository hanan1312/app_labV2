import re
import os
import json
import time
from functools import wraps
from flask import Blueprint, request, jsonify, session, current_app
from werkzeug.security import check_password_hash, generate_password_hash
from src.models.user import (
    User, Employee, db, PasswordResetRequest, AdminNotification, Role,
    Tier, Organization, DEFAULT_DASHBOARD_CARDS,
)
from src.models.junctions import UserPermission, sync_user_permissions, DEFAULT_PERMISSIONS
from src.models.attendance import Holiday, HolidayLoginRequest
from src.models.lab_config import LabConfig, is_login_blocked_for_regular_users
from src.utils.timezone import now_cairo
from src.utils.audit import log_activity
import secrets
from datetime import datetime, timedelta
from src.utils.email_sender import is_email_configured, send_email
from src.utils.access_control import (
    check_master_ip_allowed,
    get_client_ip,
    get_role_url_slug,
    is_session_master,
)

user_bp = Blueprint('user_bp', __name__)

# @user_bp.route('/register', methods=['POST'])

def login_required(f):
    """Decorator to require a user to be logged in."""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session:
            return jsonify({"message": "Authentication required. Please log in."}), 401
        return f(*args, **kwargs)
    return decorated_function

def _mark_online(username):
    """Resets this user's PRESENCE_STORE entry (main.py) to 'online' right when they log in —
    otherwise a stale 'offline'/timed-out flag left over from *any* prior logout (idle-triggered
    or manual) would immediately kill the brand-new session on the very next API call, via the
    offline-enforcement check in before_request_interceptor. Re-login should only ever be
    blocked by the scheduled force_logout_time/login_resume_time window (checked separately
    above), never by presence bookkeeping left over from before this login happened."""
    from src.main import PRESENCE_STORE  # deferred: main.py imports this blueprint at load time
    PRESENCE_STORE[username] = {'status': 'online', 'last_seen': time.time()}


def admin_required(f):
    """Decorator to require a user to be logged in AND be an admin."""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session:
            return jsonify({"message": "Authentication required. Please log in."}), 401
        # Roles in the DB are inconsistently cased ('admin' vs 'Admin' vs 'lab_master') —
        # compare case-insensitively so an account isn't locked out by capitalization alone.
        role = (session.get('role') or '').lower()
        if role != 'admin' and not is_session_master():
            return jsonify({"message": "Access denied. Admin privileges required."}), 403
        return f(*args, **kwargs)
    return decorated_function


def master_required(f):
    """Decorator to require a logged-in Master account."""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session:
            return jsonify({"message": "Authentication required. Please log in."}), 401
        if not is_session_master():
            return jsonify({"error": "Access denied. Master privileges required."}), 403
        return f(*args, **kwargs)
    return decorated_function


def _resolve_dashboard_cards_for_roles(roles_list):
    """Compute ordered visible dashboard cards from a user's assigned role(s)."""
    if not roles_list:
        return list(DEFAULT_DASHBOARD_CARDS)
    role_objs = Role.query.filter(Role.name.in_(roles_list)).all()
    if not role_objs:
        return list(DEFAULT_DASHBOARD_CARDS)
    by_name = {r.name: r for r in role_objs}
    ordered = []
    # Preserve the dragged order from the user's primary role first, then union any additional roles
    for rname in roles_list:
        robj = by_name.get(rname)
        if not robj:
            continue
        for c in robj.get_dashboard_cards():
            if c not in ordered:
                ordered.append(c)
    return ordered


def _resolve_role_features_for_roles(roles_list):
    """Merge per-role table action & clickable-record settings across a user's assigned role(s)."""
    full_access = {
        'can_new_order_action': True,
        'can_edit_patient_action': True,
        'clickable_patient_records': True,
        'clickable_dashboard_cards': list(DEFAULT_DASHBOARD_CARDS),
    }
    if not roles_list:
        return full_access
    if any((r or '').strip().lower() == 'admin' for r in roles_list):
        return full_access
    role_objs = Role.query.filter(Role.name.in_(roles_list)).all()
    if not role_objs:
        return full_access
    merged_cards = []
    can_new_order = False
    can_edit_patient = False
    clickable_records = False
    for robj in role_objs:
        rf = robj.get_role_features()
        if rf.get('can_new_order_action'):
            can_new_order = True
        if rf.get('can_edit_patient_action'):
            can_edit_patient = True
        if rf.get('clickable_patient_records'):
            clickable_records = True
        for cid in rf.get('clickable_dashboard_cards') or []:
            if cid not in merged_cards:
                merged_cards.append(cid)
    return {
        'can_new_order_action': can_new_order,
        'can_edit_patient_action': can_edit_patient,
        'clickable_patient_records': clickable_records,
        'clickable_dashboard_cards': merged_cards,
    }


def _sanitize_role_features_payload(raw):
    if not isinstance(raw, dict):
        return ''
    raw_cards = raw.get('clickable_dashboard_cards')
    clean_cards = [c for c in raw_cards if c in DEFAULT_DASHBOARD_CARDS] if isinstance(raw_cards, list) else []
    return json.dumps({
        'can_new_order_action': bool(raw.get('can_new_order_action', False)),
        'can_edit_patient_action': bool(raw.get('can_edit_patient_action', False)),
        'clickable_patient_records': bool(raw.get('clickable_patient_records', False)),
        'clickable_dashboard_cards': clean_cards,
    })


def _org_seat_stats(org_id):
    if not org_id:
        return {'total': 0, 'admins': 0, 'users': 0}
    org_users = [u for u in User.query.filter_by(organization_id=org_id).all() if not _is_master_user(u)]
    admins = sum(1 for u in org_users if u.is_admin())
    regulars = len(org_users) - admins
    return {'total': len(org_users), 'admins': admins, 'users': regulars}


def _get_acting_db_user():
    if is_session_master():
        return None
    uid = session.get('user_id')
    if not uid:
        return None
    try:
        return db.session.get(User, int(uid))
    except Exception:
        return None


def _parse_bool(val, default=False):
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        return val.strip().lower() in ('1', 'true', 'yes', 'on')
    return bool(val)


def _is_placeholder_email(email):
    val = (email or '').strip().lower()
    if not val or '@' not in val:
        return True
    return val.endswith('@medicio-lab.com') or val.endswith('@local.com') or val.endswith('@master.local')


def _real_recovery_email(user, emp=None):
    cand = (emp.email if emp and emp.email else '') or ''
    if not _is_placeholder_email(cand):
        return cand.strip()
    cand2 = (user.email if user and user.email else '') or ''
    return '' if _is_placeholder_email(cand2) else cand2.strip()


def _can_acting_admin_edit_target(acting, target):
    """Master can edit any non-master user; Org Admins can always edit/deactivate/delete non-admin staff in their org."""
    if is_session_master():
        return True, None
    if _is_master_user(target):
        return False, 'Forbidden'
    if acting and acting.organization_id and target.organization_id != acting.organization_id:
        return False, 'Forbidden: user belongs to another organisation.'
    if target.is_admin() and acting and target.id != acting.id:
        if not _can_acting_admin_manage_org_users(target.organization_id):
            return False, 'Master has disabled managing other Admins in this organisation.'
    return True, None


def _can_acting_admin_manage_org_users(target_org_id=None):
    """Master can always manage; non-master Admins respect their organisation's allow_admin_manage_users toggle."""
    if is_session_master():
        return True
    acting = _get_acting_db_user()
    org_id = target_org_id or (acting.organization_id if acting else None)
    if not org_id:
        return True
    org = db.session.get(Organization, org_id)
    if not org:
        return True
    return True if org.allow_admin_manage_users is None else bool(org.allow_admin_manage_users)


def _check_tier_limits(org_id, new_is_admin, exclude_user_id=None):
    """Enforce Tier max_total_users, max_admins, and max_users limits for an organisation."""
    if not org_id:
        return None
    org = db.session.get(Organization, int(org_id))
    if not org or not org.tier_id:
        return None
    tier = db.session.get(Tier, org.tier_id)
    if not tier:
        return None

    org_users = [
        u for u in User.query.filter_by(organization_id=org.id).all()
        if not _is_master_user(u) and (exclude_user_id is None or u.id != exclude_user_id)
    ]
    total_after = len(org_users) + 1
    admins_after = sum(1 for u in org_users if u.is_admin()) + (1 if new_is_admin else 0)
    regulars_after = sum(1 for u in org_users if not u.is_admin()) + (0 if new_is_admin else 1)

    if total_after > int(tier.max_total_users or 0):
        return f"Tier limit reached: '{org.name}' ({tier.name}) allows at most {tier.max_total_users} authorised user(s)."
    if new_is_admin and admins_after > int(tier.max_admins or 0):
        return f"Tier admin limit reached: '{org.name}' ({tier.name}) allows at most {tier.max_admins} admin(s)."
    if (not new_is_admin) and regulars_after > int(tier.max_users or 0):
        return f"Tier standard user limit reached: '{org.name}' ({tier.name}) allows at most {tier.max_users} non-admin user(s)."
    return None


def validate_password_against_policy(password, config=None):
    config = config or LabConfig.get_config()
    min_len = config.pw_min_length or 6
    if len(password) < min_len:
        return f'Password must be at least {min_len} characters.'
    if config.pw_require_letter_number and not (re.search(r'[A-Za-z]', password) and re.search(r'\d', password)):
        return 'Password must contain both letters and numbers.'
    if config.pw_require_mixed_case and not (re.search(r'[A-Z]', password) and re.search(r'[a-z]', password)):
        return 'Password must contain both uppercase and lowercase letters.'
    if config.pw_require_symbol and not re.search(r'[^A-Za-z0-9]', password):
        return 'Password must contain at least one symbol.'
    return None

# --- Login rate-limiting (in-memory, mirrors the existing PRESENCE_STORE pattern in
# main.py) --- after LOGIN_LOCKOUT_THRESHOLD failed attempts for a username within
# LOGIN_ATTEMPT_WINDOW_SECONDS, further attempts are rejected for LOGIN_LOCKOUT_SECONDS.
# Keyed by the attempted username, not IP — this is a small LAN desk app with a handful of
# accounts, so username-based throttling is the meaningful unit to protect.
LOGIN_ATTEMPTS = {}
LOGIN_LOCKOUT_THRESHOLD = 5
LOGIN_ATTEMPT_WINDOW_SECONDS = 15 * 60
LOGIN_LOCKOUT_SECONDS = 5 * 60



def _lockout_seconds_remaining(username):
    entry = LOGIN_ATTEMPTS.get(username)
    if not entry or not entry.get('locked_until'):
        return 0
    remaining = entry['locked_until'] - time.time()
    return max(0, int(remaining))


def _record_failed_login(username):
    now = time.time()
    entry = LOGIN_ATTEMPTS.get(username)
    if not entry or now - entry['first_fail_at'] > LOGIN_ATTEMPT_WINDOW_SECONDS:
        entry = {'fails': 0, 'first_fail_at': now, 'locked_until': None}
    entry['fails'] += 1
    if entry['fails'] >= LOGIN_LOCKOUT_THRESHOLD:
        entry['locked_until'] = now + LOGIN_LOCKOUT_SECONDS
    LOGIN_ATTEMPTS[username] = entry


def _clear_failed_login(username):
    LOGIN_ATTEMPTS.pop(username, None)
def register():
    """Register a new user."""
    data = request.get_json()
    if not data or not data.get('username') or not data.get('password') or not data.get('email'):
        return jsonify({"message": "Missing username, email, or password"}), 400

    if User.query.filter_by(username=data['username']).first():
        return jsonify({"message": "Username already exists"}), 409
    
    if User.query.filter_by(email=data['email']).first():
        return jsonify({"message": "Email already exists"}), 409

    role = data.get('role', 'user')
    new_user = User(username=data['username'], email=data['email'], role=role)
    new_user.set_password(data['password'])
    db.session.add(new_user)
    db.session.commit()

    return jsonify({"message": "User registered successfully"}), 201

@user_bp.route('/login', methods=['POST'])
def login():
    """Authenticate a user using prefix-based routing and JSON master accounts."""
    data = request.get_json()
    if not data or not data.get('username') or not data.get('password'):
        return jsonify({"message": "Missing username or password"}), 400

    username = data['username'].lower()
    password = data['password']

    # 0. Lockout check — before touching the DB or admins.json, so a locked-out username
    # can't be used to keep probing which check (prefix/master/DB) rejects it.
    locked_seconds = _lockout_seconds_remaining(username)
    if locked_seconds > 0:
        log_activity('login_failed', resource='auth', status='failed', username=username,
                     description=f"Login blocked — locked out for {locked_seconds}s after repeated failures")
        return jsonify({"message": f"Too many failed attempts. Try again in {locked_seconds} seconds."}), 429

    # 1. Workspace Detection
    if username.startswith('lab_'):
        workspace = 'lab'
    elif username.startswith('clnc_'):
        workspace = 'clinic'
    else:
        _record_failed_login(username)
        log_activity('login_failed', resource='auth', status='failed', username=username,
                     description="Invalid username prefix")
        return jsonify({"message": "Invalid prefix. Use clnc_ or lab_"}), 401

    # 2. Check the JSON Master Admins file FIRST
    json_path = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), 'admins.json')
    try:
        with open(json_path, 'r') as f:
            master_admins = json.load(f)

        stored = master_admins.get(username)
        if stored and check_password_hash(stored, password):
            # Bind lab engine to check Master IP Lock settings in LabConfig
            db.session.bind = current_app.lab_engine
            config = LabConfig.get_config()
            client_ip = get_client_ip()
            ip_ok, ip_err, did_bind = check_master_ip_allowed(config, client_ip, auto_bind=True)
            if not ip_ok:
                log_activity('login_failed', resource='auth', status='failed', username=username,
                             description=f"Master login blocked by IP lock (ip={client_ip})")
                return jsonify({"error": ip_err, "message": ip_err}), 403
            if did_bind:
                db.session.commit()

            # Login successful as a JSON Master Admin
            session['user_id'] = f"master_{username}" # Special ID for masters
            session['role'] = 'admin'
            session['is_master'] = True
            session['workspace'] = workspace
            session['username'] = username
            _clear_failed_login(username)
            _mark_online(username)
            log_activity('login', resource='auth', description=f"{username} logged in (master, ip={client_ip})")
            return jsonify({
                "message": "Master Login successful",
                "redirect_url": "/master",
                "role_slug": "master",
                "user": {
                    "username": username,
                    "role": "admin",
                    "workspace": workspace,
                    "is_master": True,
                    "role_slug": "master",
                }
            }), 200
        elif stored:
            # A master account exists with this username, but the password didn't match —
            # count it as a failed attempt and stop here rather than falling through to the
            # DB check (a master username is never also a DB row worth trying).
            _record_failed_login(username)
            log_activity('login_failed', resource='auth', status='failed', username=username,
                         description="Wrong password (master account)")
            return jsonify({"message": "Invalid credentials"}), 401
    except FileNotFoundError:
        print("Warning: admins.json not found. Skipping master auth.")

    # 3. If not a master admin, check the actual database
    # Securely point to the correct engine based on the prefix before querying!
    if workspace == 'lab':
        db.session.bind = current_app.lab_engine
    else:
        db.session.bind = current_app.clinic_engine

    # IMPORTANT: Use db.session.query to ensure the bind is respected
    user = db.session.query(User).filter_by(username=username).first()

    if not user:
        _record_failed_login(username)
        log_activity('login_failed', resource='auth', status='failed', username=username,
                     description="Unknown user")
        return jsonify({"error": "Invalid credentials"}), 401

    if not user.is_active:
        return jsonify({'error': 'This account is deactivated. Contact an administrator.'}), 403

    role_obj = Role.query.filter_by(name=user.role).first()
    if role_obj and not role_obj.can_sign_in:
        return jsonify({'error': f'Sign-in is currently disabled for the "{user.role}" role.'}), 403

    config = LabConfig.get_config()
    now = datetime.utcnow()
    if user.locked_until and user.locked_until > now:
        secs_left = int((user.locked_until - now).total_seconds())
        return jsonify({
            'error': f'Account locked. Try again in {secs_left}s.',
            'locked_seconds': secs_left
        }), 429

    # Check password
    if user.check_password(password):
        user_is_master = _is_master_user(user)
        if user_is_master:
            client_ip = get_client_ip()
            ip_ok, ip_err, did_bind = check_master_ip_allowed(config, client_ip, auto_bind=True)
            if not ip_ok:
                log_activity('login_failed', resource='auth', status='failed', username=username,
                             description=f"Master login blocked by IP lock (ip={client_ip})")
                return jsonify({"error": ip_err, "message": ip_err}), 403
            if did_bind:
                db.session.commit()

        # Assigned Holiday login restriction — applies to non-exempt users unless approved by Admin for today
        if not user_is_master and not bool(user.exempt_from_session_policy):
            today_cairo = now_cairo().date()
            today_holiday = Holiday.query.filter_by(date=today_cairo).first()
            if today_holiday:
                approved_req = HolidayLoginRequest.query.filter_by(
                    user_id=user.id,
                    holiday_date=today_cairo,
                    status='approved',
                ).first()
                if not approved_req:
                    pending_req = HolidayLoginRequest.query.filter_by(
                        user_id=user.id,
                        holiday_date=today_cairo,
                        status='pending',
                    ).first()
                    h_name = (today_holiday.name or '').strip()
                    h_label = f" ({h_name})" if h_name else ''
                    log_activity('login_failed', resource='auth', status='failed', username=username,
                                 description=f"{user.username} blocked — assigned holiday {today_cairo.isoformat()}{h_label}")
                    return jsonify({
                        "error": f"Today ({today_cairo.isoformat()}{h_label}) is an assigned holiday. You are not authorised to log in unless your administrator approves your request.",
                        "holiday_blocked": True,
                        "holiday_date": today_cairo.isoformat(),
                        "holiday_name": h_name,
                        "username": user.username,
                        "request_pending": bool(pending_req),
                    }), 423

        # Scheduled access lockout — applies to ALL users except master accounts and explicitly exempted users
        if not user_is_master and not bool(user.exempt_from_session_policy) and is_login_blocked_for_regular_users(config):
            log_activity('login_failed', resource='auth', status='failed', username=username,
                         description=f"{user.username} blocked — outside allowed login hours")
            return jsonify({"error": "System login is currently disabled outside allowed hours. Only the master account and exempted users may sign in."}), 423

        user.failed_login_attempts = 0
        user.locked_until = None

        # Check password expiry
        expiry_days = config.pw_expiry_days or 0
        password_expired = False
        if expiry_days > 0 and user.password_changed_at:
            if (now - user.password_changed_at).days >= expiry_days:
                password_expired = True

        session['user_id'] = user.id
        session['role'] = user.role
        session['is_master'] = user_is_master
        session['workspace'] = workspace
        session['username'] = user.username
        session['login_ts'] = time.time()
        session['must_change_password'] = bool(user.must_change_password or password_expired)
        _clear_failed_login(username)
        _mark_online(username)

        if user.recovery_pending:
            user.recovery_pending = False
            db.session.add(AdminNotification(
                message=f"User '{user.username}' successfully logged in after account recovery.",
                type='success',
                target_tab='security',
                permission='security',
                action='open-security-users',
            ))

        db.session.commit()

        role_slug = get_role_url_slug(role=user.role, is_master=user_is_master)
        user_data = user.to_dict()
        user_data['workspace'] = workspace
        user_data['is_master'] = user_is_master
        user_data['role_slug'] = role_slug
        user_data['must_change_password'] = bool(user.must_change_password or password_expired)
        user_data['password_expired'] = password_expired
        log_activity('login', resource='auth', description=f"{user.username} logged in")
        return jsonify({
            "message": "Login successful",
            "redirect_url": f"/{role_slug}",
            "role_slug": role_slug,
            "user": user_data,
        }), 200

    # Wrong password
    _record_failed_login(username)
    log_activity('login_failed', resource='auth', status='failed', username=username,
                 description="Wrong password")

    if user.recovery_pending:
        db.session.add(AdminNotification(
            message=f"User '{user.username}' FAILED to log in after account recovery.",
            type='danger',
            target_tab='security',
            permission='security',
            action='open-security-users',
        ))

    user.failed_login_attempts = (user.failed_login_attempts or 0) + 1
    max_attempts = config.lockout_max_attempts or 5
    remaining = max(0, max_attempts - user.failed_login_attempts)
    if remaining == 0:
        lock_mins = config.lockout_duration_minutes or 5
        user.locked_until = now + timedelta(minutes=lock_mins)
        user.failed_login_attempts = 0
        db.session.commit()
        return jsonify({
            'error': f'Too many failed attempts. Locked for {lock_mins} minutes.',
            'locked_seconds': lock_mins * 60
        }), 429

    db.session.commit()
    return jsonify({
        'error': f'Invalid credentials. {remaining} attempt(s) remaining.',
        'attempts_remaining': remaining
    }), 401

@user_bp.route('/logout', methods=['POST'])
def logout():
    """Log out the current user by clearing the session."""
    log_activity('logout', resource='auth', description=f"{session.get('username')} logged out")
    session.clear()
    return jsonify({"message": "Logout successful"}), 200

@user_bp.route('/update_workspace', methods=['POST'])
@login_required
def update_workspace():
    """Update the workspace in the session."""
    data = request.get_json()
    workspace = data.get('workspace')
    
    if workspace not in ['clinic', 'lab']:
        return jsonify({"message": "Invalid workspace"}), 400
        
    session['workspace'] = workspace
    return jsonify({"message": f"Workspace updated to {workspace}"}), 200

@user_bp.route('/current_user', methods=['GET'])
def get_current_user():
    """Get details of the currently logged-in user, supporting master accounts."""
    if 'user_id' in session:
        user_id = str(session['user_id'])
        workspace = session.get('workspace', 'clinic')
        
        # 1. Handle JSON Master Accounts
        if user_id.startswith('master_'):
            username = user_id.replace('master_', '')
            return jsonify({
                'id': user_id,
                'username': username,
                'email': f"{username}@master.local",
                'role': 'admin',
                'roles': ['admin'],
                'role_slug': 'master',
                'redirect_url': '/master',
                'workspace': workspace,
                'is_active': True,
                'is_master': True,
                'exempt_from_session_policy': True,
                'organization_id': None,
                'organization': None,
                'avatar_url': '',
                'dashboard_cards': list(DEFAULT_DASHBOARD_CARDS),
                'role_features': {
                    'can_new_order_action': True,
                    'can_edit_patient_action': True,
                    'clickable_patient_records': True,
                    'clickable_dashboard_cards': list(DEFAULT_DASHBOARD_CARDS),
                },
                # 🚨 CRITICAL FIX 1: Give the master account full permissions explicitly
                'permissions': 'dashboard,patients,tests,samples,reports,financial,warehouse,settings,transactions,whatsapp,whatsapp_pairing,approve_results,cameras,security,activity-log,system-logs,tiers'
            }), 200
            
        # 2. Handle Regular Database Users
        # Bind the correct database engine based on their workspace!
        if workspace == 'lab':
            db.session.bind = current_app.lab_engine
        else:
            db.session.bind = current_app.clinic_engine
            
        user = User.query.get(session['user_id'])
        if user:
            # Safely get the dictionary
            user_data = user.to_dict() if hasattr(user, 'to_dict') else {
                'id': user.id,
                'username': user.username,
                'role': user.role
            }
            
            user_is_master = _is_master_user(user)
            role_slug = get_role_url_slug(role=user.role, is_master=user_is_master)
            user_data['workspace'] = workspace
            user_data['is_master'] = user_is_master
            user_data['role_slug'] = role_slug
            user_data['redirect_url'] = f'/{role_slug}'
            user_data['must_change_password'] = (bool(user.must_change_password) or bool(session.get('must_change_password'))) and not user_is_master
            user_data['exempt_from_session_policy'] = bool(user.exempt_from_session_policy) or user_is_master
            user_data['dashboard_cards'] = (
                list(DEFAULT_DASHBOARD_CARDS)
                if user_is_master
                else _resolve_dashboard_cards_for_roles(user.get_roles_list())
            )
            user_data['role_features'] = (
                {
                    'can_new_order_action': True,
                    'can_edit_patient_action': True,
                    'clickable_patient_records': True,
                    'clickable_dashboard_cards': list(DEFAULT_DASHBOARD_CARDS),
                }
                if user_is_master
                else _resolve_role_features_for_roles(user.get_roles_list())
            )
            org_dict = None
            if user.organization_id:
                org_obj = db.session.get(Organization, user.organization_id)
                if org_obj:
                    tier_obj = db.session.get(Tier, org_obj.tier_id) if org_obj.tier_id else None
                    org_dict = org_obj.to_dict(tier=tier_obj, stats=_org_seat_stats(org_obj.id))
            user_data['organization'] = org_dict

            # Reads from user_permissions now (Phase 2 cutover) instead of the users.permissions
            # column; to_dict() doesn't include permissions at all, so this always sets it.
            user_data['permissions'] = ','.join(
                p.permission for p in UserPermission.query.filter_by(user_id=user.id).all()
            )

            return jsonify(user_data), 200
            
    return jsonify({"message": "Not authenticated"}), 401

@user_bp.route('/master/create-account', methods=['POST'])
def master_create_account():
    """Create a client/user with an enforced prefix in the target database."""
    if not str(session.get('user_id', '')).startswith('master_'):
        return jsonify({"error": "Unauthorized. Master access required."}), 403
        
    data = request.get_json()
    target_workspace = data.get('target_workspace') # 'clinic' or 'lab'
    raw_username = data.get('username')
    password = data.get('password')
    role = data.get('role', 'user')
    
    # 1. Enforce the prefix
    if target_workspace == 'clinic':
        prefix = 'clnc_'
    else:
        prefix = 'lab_'
        
    final_username = f"{prefix}{raw_username}"
    
    # 2. Bind to the target database
    if target_workspace == 'lab':
        db.session.bind = current_app.lab_engine
    else:
        db.session.bind = current_app.clinic_engine    
    # 3. Check and Create
    try:
        if User.query.filter_by(username=final_username).first():
            return jsonify({"error": f"Username '{final_username}' already exists!"}), 400
            
        new_user = User(username=final_username, email=f"{final_username}@local.com", role=role)
        new_user.set_password(password)
        db.session.add(new_user)
        db.session.commit()

        sync_user_permissions(new_user, DEFAULT_PERMISSIONS)
        db.session.commit()

        return jsonify({"message": f"Successfully created user: {final_username}"}), 201
    except Exception as e:
        db.session.rollback()
        return jsonify({"error": f"Database error: {str(e)}"}), 500

@user_bp.route('/master/update-features', methods=['POST'])
def master_update_features():
    """Update which UI features are enabled for a specific workspace."""
    if not str(session.get('user_id', '')).startswith('master_'):
        return jsonify({"error": "Unauthorized. Master access required."}), 403
        
    data = request.get_json()
    target_workspace = data.get('target_workspace')
    active_features = data.get('features', []) # List of strings
    
    # Bind to target database
    from src.models.clinic_config import ClinicConfig
    db.session.bind = current_app.lab_engine if target_workspace == 'lab' else current_app.clinic_engine
    
    config = ClinicConfig.get_config()
    config.active_features = json.dumps(active_features)
    db.session.commit()
    
    return jsonify({"message": f"Successfully updated features for {target_workspace.upper()}"}), 200

# ==========================================
# USER MANAGEMENT (SETTINGS TAB)
# ==========================================

def _is_current_user_master():
    return str(session.get('user_id', '')).startswith('master_')

def _is_master_user(user):
    uname = (user.username or '').lower()
    role = (user.role or '').lower()
    return uname.endswith('_master') or role.endswith('_master') or uname in ('lab_master', 'clnc_master')

@user_bp.route('/users', methods=['GET'])
@admin_required
def get_settings_users():
    """Fetch users with status, email, roles, org/admin hierarchy, employee link, and live presence."""
    from src.main import PRESENCE_STORE, PRESENCE_TIMEOUT_SECONDS
    db.session.bind = current_app.lab_engine

    org_id_param = request.args.get('organization_id', type=int)
    acting = _get_acting_db_user()

    q = User.query
    if is_session_master():
        if org_id_param is not None:
            q = q.filter(User.organization_id == org_id_param)
    elif acting and acting.organization_id:
        q = q.filter(User.organization_id == acting.organization_id)

    users = [u for u in q.all() if not _is_master_user(u)]

    user_ids = [u.id for u in users]
    perms_by_user = {}
    if user_ids:
        for p in UserPermission.query.filter(UserPermission.user_id.in_(user_ids)).all():
            perms_by_user.setdefault(p.user_id, []).append(p.permission)

    emps_by_id = {e.id: e for e in Employee.query.all()}
    emps_by_username = {e.username: e for e in emps_by_id.values() if e.username}
    now_ts = time.time()
    if acting and acting.username:
        PRESENCE_STORE[acting.username] = {'status': 'online', 'last_seen': now_ts}

    result = []
    for u in users:
        emp = emps_by_id.get(u.employee_id) or emps_by_username.get(u.username)
        pres = PRESENCE_STORE.get(u.username)
        is_online = bool(
            pres and pres.get('status') != 'offline'
            and (now_ts - pres.get('last_seen', 0)) <= PRESENCE_TIMEOUT_SECONDS
        )
        roles_list = u.get_roles_list()
        rec_email = _real_recovery_email(u, emp)
        result.append({
            'id': u.id,
            'username': u.username,
            'email': rec_email,
            'has_recovery_email': bool(rec_email),
            'role': u.role,
            'roles': roles_list,
            'organization_id': u.organization_id,
            'assigned_admin_id': u.assigned_admin_id,
            'avatar_url': u.avatar_url or '',
            'is_active': bool(u.is_active),
            'exempt_from_session_policy': bool(u.exempt_from_session_policy),
            'must_change_password': bool(u.must_change_password),
            'is_online': is_online,
            'employee_id': emp.id if emp else u.employee_id,
            'employee_name': emp.name if emp else None,
            'permissions': ','.join(perms_by_user.get(u.id, [])),
            'dashboard_cards': _resolve_dashboard_cards_for_roles(roles_list),
            'role_features': _resolve_role_features_for_roles(roles_list),
        })
    return jsonify(result)


@user_bp.route('/users', methods=['POST'])
@admin_required
def add_settings_user():
    """Create a user linked to an optional HR employee, supporting multi-roles & Tier seat enforcement."""
    data = request.get_json() or {}
    raw_username = (data.get('username') or '').strip().lower()
    if not raw_username:
        return jsonify({'error': 'Username is required'}), 400

    final_username = raw_username if raw_username.startswith('lab_') else f"lab_{raw_username}"
    db.session.bind = current_app.lab_engine

    if User.query.filter_by(username=final_username).first():
        return jsonify({'error': f"Username '{final_username}' already exists"}), 400

    # Parse multi-role checkboxes (roles array) or legacy single role string
    raw_roles = data.get('roles')
    if isinstance(raw_roles, list) and raw_roles:
        roles_list = []
        for r in raw_roles:
            rn = str(r or '').strip()
            if rn and rn not in roles_list:
                roles_list.append(rn)
    else:
        rn = (data.get('role') or 'user').strip()
        roles_list = [rn] if rn else ['user']
    if not roles_list:
        roles_list = ['user']

    primary_role = 'admin' if any(r.lower() == 'admin' for r in roles_list) else roles_list[0]
    new_is_admin = primary_role.lower() == 'admin'

    acting = _get_acting_db_user()
    if is_session_master():
        org_id = data.get('organization_id')
        org_id = int(org_id) if org_id not in (None, '', 0, '0') else None
    else:
        org_id = acting.organization_id if acting else None

    # Enforce organisation Tier limits (Admins can always add users up to their org's Tier quota by choosing roles)
    limit_err = _check_tier_limits(org_id, new_is_admin)
    if limit_err:
        return jsonify({'error': limit_err}), 400

    # Compute union of default_permissions across all selected roles
    role_objs = Role.query.filter(Role.name.in_(roles_list)).all()
    merged_perms = []
    for robj in role_objs:
        for p in (robj.default_permissions or '').split(','):
            pt = p.strip()
            if pt and pt not in merged_perms:
                merged_perms.append(pt)
    if not is_session_master():
        merged_perms = [p for p in merged_perms if p != 'whatsapp_pairing']
    initial_perms = ','.join(merged_perms) if merged_perms else DEFAULT_PERMISSIONS

    assigned_admin_id = data.get('assigned_admin_id')
    if new_is_admin:
        assigned_admin_id = None
    elif assigned_admin_id not in (None, '', 0, '0'):
        assigned_admin_id = int(assigned_admin_id)
    elif acting and acting.is_admin():
        assigned_admin_id = acting.id
    elif org_id:
        first_admin = User.query.filter_by(organization_id=org_id, role='admin').order_by(User.id.asc()).first()
        assigned_admin_id = first_admin.id if first_admin else None
    else:
        assigned_admin_id = None

    if 'use_temp_password' in data:
        use_temp_password = bool(data.get('use_temp_password'))
    else:
        use_temp_password = not bool((data.get('password') or '').strip())

    raw_pw = (data.get('password') or '').strip()
    if use_temp_password:
        chosen_pw = raw_pw or secrets.token_urlsafe(8)
        must_change = True
    else:
        if not raw_pw:
            return jsonify({'error': 'Password is required unless "Generate temporary password" is enabled.'}), 400
        pw_err = validate_password_against_policy(raw_pw)
        if pw_err:
            return jsonify({'error': pw_err}), 400
        chosen_pw = raw_pw
        # Every newly created user must create their own personal password on first login
        must_change = True

    recovery_email = (data.get('email') or '').strip()
    if recovery_email and User.query.filter(db.func.lower(User.email) == recovery_email.lower()).first():
        return jsonify({'error': f"Recovery email '{recovery_email}' is already assigned to another account."}), 400

    employee_id = data.get('employee_id')

    new_user = User(
        username=final_username,
        email=recovery_email or f"{final_username}@medicio-lab.com",
        role=primary_role,
        roles_csv=','.join(roles_list),
        organization_id=org_id,
        assigned_admin_id=assigned_admin_id,
        employee_id=int(employee_id) if employee_id else None,
        is_active=True,
        exempt_from_session_policy=_parse_bool(data.get('exempt_from_session_policy'), False),
        must_change_password=must_change,
    )
    new_user.set_password(chosen_pw)
    db.session.add(new_user)
    db.session.commit()

    # Link back to HR employee if selected
    if employee_id:
        emp = db.session.get(Employee, int(employee_id))
        if emp:
            emp.username = final_username
            if recovery_email and not emp.email:
                emp.email = recovery_email

    sync_user_permissions(new_user, initial_perms)
    db.session.commit()

    email_sent = False
    if recovery_email and is_email_configured():
        try:
            if use_temp_password:
                body = (
                    f"Hello,\n\nYour account has been created.\n"
                    f"Username: {final_username}\nTemporary Password: {chosen_pw}\n\n"
                    f"You will be asked to set a new password on first login."
                )
            else:
                body = (
                    f"Hello,\n\nYour lab account '{final_username}' has been created and this email address "
                    f"has been assigned as your account recovery email.\n"
                    f"Please obtain your password from your administrator to sign in."
                )
            send_email(recovery_email, "Your Lab Account Credentials", body)
            email_sent = True
        except Exception as e:
            print(f"Failed to email account notification to {recovery_email}: {e}")

    return jsonify({
        'success': True,
        'id': new_user.id,
        'username': final_username,
        'is_temp_password': use_temp_password,
        'temp_password': chosen_pw if use_temp_password else None,
        'recovery_email': recovery_email,
        'email_sent': email_sent,
        'message': f'User {final_username} created.',
    }), 201

@user_bp.route('/users/<int:user_id>', methods=['PUT'])
@admin_required
def update_settings_user(user_id):
    """Update a user's username, roles, assigned admin, recovery email, active state, or password."""
    db.session.bind = current_app.lab_engine
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404
    if not _is_current_user_master() and _is_master_user(user):
        return jsonify({'error': 'Forbidden'}), 403

    acting = _get_acting_db_user()
    can_edit, edit_err = _can_acting_admin_edit_target(acting, user)
    if not can_edit:
        return jsonify({'error': edit_err}), 403

    data = request.get_json() or {}
    target_org_id = user.organization_id
    if is_session_master() and 'organization_id' in data:
        oid = data.get('organization_id')
        target_org_id = int(oid) if oid not in (None, '', 0, '0') else None

    if 'username' in data and not _is_master_user(user):
        raw_u = (data.get('username') or '').strip().lower()
        if raw_u:
            new_uname = raw_u if raw_u.startswith('lab_') else f"lab_{raw_u}"
            if new_uname != user.username:
                if User.query.filter(db.func.lower(User.username) == new_uname.lower(), User.id != user.id).first():
                    return jsonify({'error': f"Username '{new_uname}' already exists."}), 400
                old_uname = user.username
                user.username = new_uname
                if _is_placeholder_email(user.email):
                    user.email = f"{new_uname}@medicio-lab.com"
                if user.employee_id:
                    emp = db.session.get(Employee, user.employee_id)
                    if emp and emp.username == old_uname:
                        emp.username = new_uname

    new_roles_list = None
    if 'roles' in data and isinstance(data['roles'], list) and data['roles']:
        new_roles_list = []
        for r in data['roles']:
            rn = str(r or '').strip()
            if rn and rn not in new_roles_list:
                new_roles_list.append(rn)
    elif 'role' in data and data['role']:
        new_roles_list = [str(data['role']).strip()]

    if new_roles_list:
        new_primary = 'admin' if any(r.lower() == 'admin' for r in new_roles_list) else new_roles_list[0]
        new_is_admin = new_primary.lower() == 'admin'
        if new_is_admin != user.is_admin() or target_org_id != user.organization_id:
            limit_err = _check_tier_limits(target_org_id, new_is_admin, exclude_user_id=user.id)
            if limit_err:
                return jsonify({'error': limit_err}), 400
        user.role = new_primary
        user.roles_csv = ','.join(new_roles_list)
        if new_is_admin:
            user.assigned_admin_id = None
        should_sync_role_perms = bool(data.get('apply_role_permissions')) or (
            not is_session_master() and not _can_acting_admin_manage_org_users(target_org_id)
        )
        if should_sync_role_perms:
            role_objs = Role.query.filter(Role.name.in_(new_roles_list)).all()
            merged = []
            for robj in role_objs:
                for p in (robj.default_permissions or '').split(','):
                    pt = p.strip()
                    if pt and pt not in merged:
                        merged.append(pt)
            if not is_session_master():
                merged = [p for p in merged if p != 'whatsapp_pairing']
            if merged:
                sync_user_permissions(user, ','.join(merged))

    if is_session_master() and 'organization_id' in data:
        limit_err = _check_tier_limits(target_org_id, user.is_admin(), exclude_user_id=user.id)
        if limit_err:
            return jsonify({'error': limit_err}), 400
        user.organization_id = target_org_id

    if 'assigned_admin_id' in data and not user.is_admin():
        aa = data.get('assigned_admin_id')
        user.assigned_admin_id = int(aa) if aa not in (None, '', 0, '0') else None

    if 'email' in data:
        new_email = (data['email'] or '').strip()
        if new_email:
            if User.query.filter(db.func.lower(User.email) == new_email.lower(), User.id != user.id).first():
                return jsonify({'error': f"Recovery email '{new_email}' is already assigned to another account."}), 400
            user.email = new_email
            if user.employee_id:
                emp = db.session.get(Employee, user.employee_id)
                if emp:
                    emp.email = new_email
        else:
            user.email = f"{user.username}@medicio-lab.com"

    if 'is_active' in data and not _is_master_user(user):
        new_active = _parse_bool(data['is_active'], True)
        if not new_active and acting and acting.id == user.id:
            return jsonify({'error': 'You cannot deactivate your own account.'}), 400
        user.is_active = new_active
        if new_active:
            user.failed_login_attempts = 0
            user.locked_until = None
            _clear_failed_login(user.username)

    if 'exempt_from_session_policy' in data and not _is_master_user(user):
        prev_exempt = bool(user.exempt_from_session_policy)
        next_exempt = _parse_bool(data['exempt_from_session_policy'], False)
        user.exempt_from_session_policy = next_exempt
        if prev_exempt and not next_exempt:
            # Immediately force-logout this user's active session so they obey daily login rules right away
            from src.main import FORCED_LOGOUT_TIMESTAMPS, PRESENCE_STORE
            FORCED_LOGOUT_TIMESTAMPS[(user.username or '').lower()] = time.time()
            PRESENCE_STORE.pop(user.username, None)
        elif next_exempt:
            from src.main import FORCED_LOGOUT_TIMESTAMPS
            FORCED_LOGOUT_TIMESTAMPS.pop((user.username or '').lower(), None)

    issued_temp_pw = None
    password_updated = False
    if data.get('issue_temp_password'):
        issued_temp_pw = secrets.token_urlsafe(8)
        user.set_password(issued_temp_pw)
        user.must_change_password = True
        user.failed_login_attempts = 0
        user.locked_until = None
        _clear_failed_login(user.username)
        password_updated = True
    elif (data.get('new_password') or '').strip():
        new_pw = (data.get('new_password') or '').strip()
        pw_err = validate_password_against_policy(new_pw)
        if pw_err:
            return jsonify({'error': pw_err}), 400
        user.set_password(new_pw)
        user.must_change_password = bool(data.get('must_change_password', False))
        user.failed_login_attempts = 0
        user.locked_until = None
        _clear_failed_login(user.username)
        password_updated = True

    db.session.commit()
    return jsonify({
        'success': True,
        'temp_password': issued_temp_pw,
        'password_updated': password_updated,
        'exempt_from_session_policy': bool(user.exempt_from_session_policy),
    })


@user_bp.route('/users/<int:user_id>', methods=['DELETE'])
@admin_required
def delete_settings_user(user_id):
    """Delete a user from Security & Users."""
    db.session.bind = current_app.lab_engine

    user = db.session.get(User, user_id)
    if not user or _is_master_user(user):
        return jsonify({'error': 'Cannot delete this user'}), 403

    acting = _get_acting_db_user()
    if acting and acting.id == user.id:
        return jsonify({'error': 'You cannot delete your own account.'}), 400

    can_edit, edit_err = _can_acting_admin_edit_target(acting, user)
    if not can_edit:
        return jsonify({'error': edit_err}), 403

    if not is_session_master() and user.is_admin():
        return jsonify({'error': 'Only Master can delete another Admin account.'}), 403

    UserPermission.query.filter_by(user_id=user.id).delete(synchronize_session=False)
    PasswordResetRequest.query.filter_by(user_id=user.id).delete(synchronize_session=False)
    HolidayLoginRequest.query.filter_by(user_id=user.id).delete(synchronize_session=False)
    for emp in Employee.query.filter_by(username=user.username).all():
        emp.username = None
    db.session.delete(user)
    db.session.commit()
    return jsonify({'success': True})

# 1. User clicks "Can't log in / Account Recovery" on login.html
@user_bp.route('/forgot-password', methods=['POST'])
def forgot_password():
    data = request.get_json() or {}
    raw_username = (data.get('username') or '').strip().lower()
    method = (data.get('method') or 'admin').strip().lower()
    reason = (data.get('reason') or '').strip()[:200]
    if not raw_username:
        return jsonify({'error': 'Username is required'}), 400

    is_clinic = raw_username.startswith('clnc_')
    db.session.bind = current_app.clinic_engine if is_clinic else current_app.lab_engine
    user = db.session.query(User).filter_by(username=raw_username).first()
    if not user and not is_clinic and not raw_username.startswith('lab_'):
        user = db.session.query(User).filter_by(username=f"lab_{raw_username}").first()

    if method == 'email':
        emp = db.session.get(Employee, user.employee_id) if (user and user.employee_id) else None
        rec_email = _real_recovery_email(user, emp) if user else ''
        if not user or not rec_email:
            return jsonify({
                'error': 'No recovery email is assigned to this account. Please choose "Ask My Administrator" instead.',
                'no_recovery_email': True,
            }), 400

        if not is_email_configured():
            reason_txt = f" ({reason})" if reason else ""
            req = PasswordResetRequest(user_id=user.id, username=user.username, status='pending')
            notif = AdminNotification(
                message=f"User '{user.username}' requested email recovery{reason_txt}, forwarded to administrator (SMTP not configured).",
                type='info',
                target_tab='security',
                permission='security',
                action='open-security-users',
            )
            db.session.add_all([req, notif])
            db.session.commit()
            return jsonify({
                'success': True,
                'method': 'admin_fallback',
                'email_sent': False,
                'message': 'Email sending is not configured on this server yet, so your recovery request was forwarded to your administrator.',
            }), 200

        token = secrets.token_urlsafe(32)
        req = PasswordResetRequest(
            user_id=user.id,
            username=user.username,
            status='email_sent',
            reset_token=token,
            token_expires_at=datetime.utcnow() + timedelta(hours=1),
            handled_by='recovery_email',
        )
        user.recovery_pending = True
        notif = AdminNotification(
            message=f"User '{user.username}' initiated self-service recovery via assigned email ({rec_email}).",
            type='info',
            target_tab='security',
            permission='security',
            action='open-security-users',
        )
        db.session.add_all([req, notif])
        db.session.commit()

        reset_link = f"{request.host_url.rstrip('/')}/reset-password/{token}"
        try:
            send_email(
                rec_email,
                "Account Password Recovery",
                f"Hello {user.username},\n\nClick the link below to reset your password and recover access (valid for 1 hour):\n{reset_link}"
            )
        except Exception as e:
            print(f"Failed to send recovery email to {rec_email}: {e}")
            req.status = 'pending'
            db.session.commit()
            return jsonify({
                'success': True,
                'method': 'admin_fallback',
                'email_sent': False,
                'message': 'Could not deliver the recovery email right now. Your request has been forwarded to your administrator.',
            }), 200

        return jsonify({
            'success': True,
            'method': 'email',
            'email_sent': True,
            'message': 'A recovery link has been sent to your assigned recovery email.',
        }), 200

    # Default method == 'admin': notify the user's organisation administrator
    if user:
        reason_txt = f" — Reason: {reason}" if reason else ""
        req = PasswordResetRequest(user_id=user.id, username=user.username, status='pending')
        notif = AdminNotification(
            message=f"User '{user.username}' is requesting account recovery from administrator{reason_txt}.",
            type='info',
            target_tab='security',
            permission='security',
            action='open-security-users',
        )
        db.session.add_all([req, notif])
        db.session.commit()

    return jsonify({'success': True, 'method': 'admin', 'message': 'Recovery request sent to your administrator.'}), 200


# 2. Admin/Master views pending requests in SecurityRBACTab (org-scoped for Admins)
@user_bp.route('/reset-requests', methods=['GET'])
@admin_required
def get_reset_requests():
    db.session.bind = current_app.lab_engine
    org_id_param = request.args.get('organization_id', type=int)
    acting = _get_acting_db_user()

    reqs = PasswordResetRequest.query.order_by(PasswordResetRequest.id.desc()).limit(100).all()
    user_ids = list({r.user_id for r in reqs if r.user_id})
    users_by_id = {u.id: u for u in User.query.filter(User.id.in_(user_ids)).all()} if user_ids else {}
    emp_ids = [u.employee_id for u in users_by_id.values() if u.employee_id]
    emps_by_id = {e.id: e for e in Employee.query.filter(Employee.id.in_(emp_ids)).all()} if emp_ids else {}

    now = datetime.utcnow()
    out = []
    for r in reqs:
        u = users_by_id.get(r.user_id)
        if not u:
            continue
        if _is_master_user(u) and not is_session_master():
            continue
        if is_session_master():
            if org_id_param is not None and u.organization_id != org_id_param:
                continue
        elif acting and acting.organization_id and u.organization_id != acting.organization_id:
            continue

        emp = emps_by_id.get(u.employee_id) if u.employee_id else None
        rec_email = _real_recovery_email(u, emp)
        out.append({
            'id': r.id,
            'user_id': r.user_id,
            'username': r.username,
            'status': r.status,
            'handled_by': r.handled_by,
            'recovery_email': rec_email,
            'has_recovery_email': bool(rec_email),
            'is_active': bool(u.is_active),
            'is_locked': bool(u.locked_until and u.locked_until > now),
            'organization_id': u.organization_id,
            'created_at': r.created_at.strftime('%Y-%m-%d %H:%M') if r.created_at else '',
        })
        if len(out) >= 50:
            break
    return jsonify(out)


# 3A. Option 1: Admin/Master sends a password-reset email
@user_bp.route('/reset-requests/<int:req_id>/send-email', methods=['POST'])
@admin_required
def send_reset_email(req_id):
    db.session.bind = current_app.lab_engine
    req = db.session.get(PasswordResetRequest, req_id)
    if not req:
        return jsonify({'error': 'Request not found'}), 404

    user = db.session.get(User, req.user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404

    acting = _get_acting_db_user()
    can_edit, edit_err = _can_acting_admin_edit_target(acting, user)
    if not can_edit:
        return jsonify({'error': edit_err}), 403

    emp = db.session.get(Employee, user.employee_id) if user.employee_id else None
    rec_email = _real_recovery_email(user, emp)
    if not rec_email:
        return jsonify({'error': 'No recovery email is assigned to this user.'}), 400
    if not is_email_configured():
        return jsonify({'error': 'SMTP email is not configured on the server'}), 501

    token = secrets.token_urlsafe(32)
    req.reset_token = token
    req.token_expires_at = datetime.utcnow() + timedelta(hours=1)
    req.status = 'email_sent'
    req.handled_by = session.get('username')
    user.recovery_pending = True
    user.failed_login_attempts = 0
    user.locked_until = None
    _clear_failed_login(user.username)
    db.session.commit()

    reset_link = f"{request.host_url.rstrip('/')}/reset-password/{token}"
    send_email(
        rec_email,
        "Account Password Reset",
        f"Hello {user.username},\n\nClick the link below to create a new password (valid for 1 hour):\n{reset_link}"
    )
    return jsonify({'success': True, 'message': f'Reset link sent to {rec_email}'})


# 3B. Option 2: Admin/Master sets a password (direct or optional temporary password)
@user_bp.route('/reset-requests/<int:req_id>/temp-password', methods=['POST'])
@admin_required
def set_temp_password(req_id):
    db.session.bind = current_app.lab_engine
    req = db.session.get(PasswordResetRequest, req_id)
    if not req:
        return jsonify({'error': 'Request not found'}), 404

    user = db.session.get(User, req.user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404

    acting = _get_acting_db_user()
    can_edit, edit_err = _can_acting_admin_edit_target(acting, user)
    if not can_edit:
        return jsonify({'error': edit_err}), 403

    data = request.get_json() or {}
    is_temp = bool(data.get('is_temp', True))
    raw_pw = (data.get('temp_password') or data.get('password') or '').strip()

    if is_temp:
        chosen_pw = raw_pw or secrets.token_urlsafe(8)
        user.must_change_password = True
        req.status = 'temp_password_set'
    else:
        if not raw_pw:
            return jsonify({'error': 'Please enter a password.'}), 400
        pw_err = validate_password_against_policy(raw_pw)
        if pw_err:
            return jsonify({'error': pw_err}), 400
        chosen_pw = raw_pw
        user.must_change_password = False
        req.status = 'password_reset'

    user.set_password(chosen_pw)
    user.is_active = True
    user.failed_login_attempts = 0
    user.locked_until = None
    user.recovery_pending = True
    _clear_failed_login(user.username)
    req.handled_by = session.get('username')
    db.session.commit()

    return jsonify({'success': True, 'temp_password': chosen_pw, 'is_temp': is_temp})


# 4. User submits new password via the email link
@user_bp.route('/reset-password', methods=['POST'])
def complete_password_reset():
    data = request.get_json() or {}
    token = (data.get('token') or '').strip()
    new_password = data.get('new_password') or ''
    if not token or len(new_password) < 6:
        return jsonify({'error': 'Valid token and password (min 6 chars) required'}), 400

    db.session.bind = current_app.lab_engine
    req = PasswordResetRequest.query.filter_by(reset_token=token).first()
    if not req or not req.token_expires_at or req.token_expires_at < datetime.utcnow():
        return jsonify({'error': 'Reset link is invalid or expired'}), 400

    user = db.session.get(User, req.user_id)
    if not user:
        return jsonify({'error': 'User account no longer exists'}), 404
    pw_error = validate_password_against_policy(new_password)
    if pw_error:
        return jsonify({'error': pw_error}), 400
    user.set_password(new_password)
    user.must_change_password = False
    user.failed_login_attempts = 0
    user.locked_until = None
    user.recovery_pending = True  # Next login will notify admin/master
    _clear_failed_login(user.username)
    req.status = 'completed'
    req.reset_token = None
    db.session.commit()

    return jsonify({'success': True, 'message': 'Password updated. You can now log in.'})


# 5. Forced password change right after logging in with a temp password
@user_bp.route('/change-password', methods=['POST'])
@login_required
def force_change_password():
    data = request.get_json() or {}
    new_password = data.get('new_password') or ''

    pw_error = validate_password_against_policy(new_password)
    if pw_error:
        return jsonify({'error': pw_error}), 400

    user = User.query.get(session['user_id'])
    if not user:
        return jsonify({'error': 'User not found'}), 404
    if user.check_password(new_password):
        return jsonify({'error': 'Please choose a new password different from your initial or temporary password.'}), 400

    user.set_password(new_password)
    user.must_change_password = False
    session['must_change_password'] = False
    db.session.commit()
    role_slug = get_role_url_slug(role=user.role, is_master=_is_master_user(user))
    return jsonify({'success': True, 'redirect_url': f'/{role_slug}', 'role_slug': role_slug})


@user_bp.route('/change-own-password', methods=['POST'])
@login_required
def change_own_password():
    """Allow any logged-in user (including Master) to change their own password from the gear menu."""
    data = request.get_json() or {}
    current_password = data.get('current_password') or ''
    new_password = data.get('new_password') or ''

    if not current_password or not new_password:
        return jsonify({'error': 'Current password and new password are required.'}), 400
    if current_password == new_password:
        return jsonify({'error': 'New password must be different from your current password.'}), 400

    db.session.bind = current_app.lab_engine
    pw_error = validate_password_against_policy(new_password)
    if pw_error:
        return jsonify({'error': pw_error}), 400

    uid = str(session.get('user_id', ''))
    if uid.startswith('master_'):
        username = uid.replace('master_', '', 1)
        json_path = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), 'admins.json')
        try:
            with open(json_path, 'r') as f:
                master_admins = json.load(f)
        except Exception:
            return jsonify({'error': 'Could not read master credentials file.'}), 500

        stored = master_admins.get(username)
        if not stored or not check_password_hash(stored, current_password):
            return jsonify({'error': 'Current password is incorrect.'}), 400

        master_admins[username] = generate_password_hash(new_password)
        tmp_path = json_path + '.tmp'
        with open(tmp_path, 'w') as f:
            json.dump(master_admins, f, indent=2)
        os.replace(tmp_path, json_path)
        log_activity('password_changed', resource='auth', description=f"{username} changed their password")
        return jsonify({'success': True, 'message': 'Password updated successfully.'}), 200

    workspace = session.get('workspace', 'lab')
    db.session.bind = current_app.lab_engine if workspace == 'lab' else current_app.clinic_engine
    user = db.session.get(User, int(session['user_id']))
    if not user:
        return jsonify({'error': 'User not found.'}), 404
    if not user.check_password(current_password):
        return jsonify({'error': 'Current password is incorrect.'}), 400

    user.set_password(new_password)
    user.must_change_password = False
    session['must_change_password'] = False
    db.session.commit()
    log_activity('password_changed', resource='auth', description=f"{user.username} changed their password")
    return jsonify({'success': True, 'message': 'Password updated successfully.'}), 200


# 6. Admin/Master notification feed (polled by script_lab.js)
@user_bp.route('/admin-notifications', methods=['GET'])
@admin_required
def get_admin_notifications():
    db.session.bind = current_app.lab_engine
    q = AdminNotification.query.filter_by(is_read=False).filter(AdminNotification.permission.notin_(['warehouse', 'test-results']))
    if not is_session_master():
        q = q.filter(AdminNotification.permission != 'master_only')
    items = q.order_by(AdminNotification.id.desc()).all()
    return jsonify([{
        'id': n.id,
        'message': n.message,
        'type': n.type,
        'target_tab': n.target_tab or 'security',
        'permission': n.permission or 'security',
        'action': n.action or '',
        'created_at': n.created_at.isoformat()
    } for n in items])

@user_bp.route('/admin-notifications/mark-read', methods=['POST'])
@admin_required
def mark_admin_notifications_read():
    db.session.bind = current_app.lab_engine
    q = AdminNotification.query.filter_by(is_read=False).filter(AdminNotification.permission.notin_(['warehouse', 'test-results']))
    if not is_session_master():
        q = q.filter(AdminNotification.permission != 'master_only')
    q.update({'is_read': True}, synchronize_session=False)
    db.session.commit()
    return jsonify({'success': True})


# ==========================================
# HOLIDAY LOGIN ACCESS REQUESTS
# ==========================================

def _can_manage_holiday_requests():
    if 'user_id' not in session:
        return False
    if is_session_master() or (session.get('role') or '').lower() == 'admin':
        return True
    try:
        uid = int(session['user_id'])
        return UserPermission.query.filter(
            UserPermission.user_id == uid,
            UserPermission.permission.in_(['hr-management', 'hr_management', 'security']),
        ).first() is not None
    except Exception:
        return False


@user_bp.route('/holiday-login-request', methods=['POST'])
def submit_holiday_login_request():
    """Public endpoint on /login allowing a non-exempt user blocked by an assigned HR Holiday
    to request one-day login permission from their Admin."""
    data = request.get_json() or {}
    raw_username = (data.get('username') or '').strip()
    reason = (data.get('reason') or '').strip()[:380]
    if not raw_username:
        return jsonify({'error': 'Please enter your username first.'}), 400

    db.session.bind = current_app.lab_engine
    today_cairo = now_cairo().date()
    today_holiday = Holiday.query.filter_by(date=today_cairo).first()
    if not today_holiday:
        return jsonify({'error': 'Today is not an assigned holiday. You can sign in normally.'}), 400

    user = User.query.filter(db.func.lower(User.username) == raw_username.lower()).first()
    if not user and not raw_username.lower().startswith('lab_'):
        user = User.query.filter(db.func.lower(User.username) == f"lab_{raw_username.lower()}").first()
    if not user:
        return jsonify({'error': 'User account not found. Please check your username.'}), 404
    if not user.is_active:
        return jsonify({'error': 'Your account is deactivated. Please contact your administrator.'}), 403

    existing_approved = HolidayLoginRequest.query.filter_by(
        user_id=user.id,
        holiday_date=today_cairo,
        status='approved',
    ).first()
    if existing_approved:
        return jsonify({
            'success': True,
            'already_approved': True,
            'message': 'Your holiday login request for today is already approved! You can sign in now.',
        }), 200

    h_name = (today_holiday.name or '').strip()
    h_label = f" ({h_name})" if h_name else ''
    reason_txt = f" — Reason: {reason}" if reason else ''

    existing_pending = HolidayLoginRequest.query.filter_by(
        user_id=user.id,
        holiday_date=today_cairo,
        status='pending',
    ).first()
    if existing_pending:
        if reason:
            existing_pending.reason = reason
            db.session.commit()
        return jsonify({
            'success': True,
            'already_pending': True,
            'message': 'Your holiday login request for today is already pending administrator approval.',
        }), 200

    req = HolidayLoginRequest(
        user_id=user.id,
        username=user.username,
        holiday_date=today_cairo,
        holiday_name=h_name,
        reason=reason,
        status='pending',
        created_at=now_cairo(),
    )
    notif = AdminNotification(
        message=f"🏖️ User '{user.username}' is requesting login access on holiday {today_cairo.isoformat()}{h_label}{reason_txt}.",
        type='warn',
        target_tab='security',
        permission='security',
        action='open-security-users',
    )
    db.session.add_all([req, notif])
    db.session.commit()
    log_activity(
        'holiday_login_requested',
        resource='auth',
        username=user.username,
        description=f"{user.username} requested login approval for holiday {today_cairo.isoformat()}{h_label}",
    )
    return jsonify({
        'success': True,
        'message': f"Holiday login request sent to your administrator for {today_cairo.isoformat()}{h_label}. Once approved, you can sign in.",
    }), 200


@user_bp.route('/holiday-login-requests', methods=['GET'])
@login_required
def list_holiday_login_requests():
    db.session.bind = current_app.lab_engine
    if not _can_manage_holiday_requests():
        return jsonify({'error': 'Permission denied'}), 403

    org_id_param = request.args.get('organization_id', type=int)
    acting = _get_acting_db_user()
    reqs = HolidayLoginRequest.query.order_by(HolidayLoginRequest.id.desc()).limit(100).all()

    user_ids = list({r.user_id for r in reqs if r.user_id})
    users_by_id = {u.id: u for u in User.query.filter(User.id.in_(user_ids)).all()} if user_ids else {}

    out = []
    for r in reqs:
        u = users_by_id.get(r.user_id)
        if not is_session_master():
            if acting and acting.organization_id and u and u.organization_id != acting.organization_id:
                continue
        elif org_id_param is not None and u and u.organization_id != org_id_param:
            continue
        item = r.to_dict()
        item['role'] = u.role if u else ''
        item['organization_id'] = u.organization_id if u else None
        out.append(item)

    # Sort pending requests first, then newest first
    out.sort(key=lambda x: (0 if x['status'] == 'pending' else 1, -x['id']))
    return jsonify(out)


@user_bp.route('/holiday-login-requests/<int:req_id>/approve', methods=['POST'])
@login_required
def approve_holiday_login_request(req_id):
    db.session.bind = current_app.lab_engine
    if not _can_manage_holiday_requests():
        return jsonify({'error': 'Permission denied'}), 403

    req = db.session.get(HolidayLoginRequest, req_id)
    if not req:
        return jsonify({'error': 'Holiday login request not found'}), 404

    target_user = db.session.get(User, req.user_id)
    acting = _get_acting_db_user()
    if not is_session_master() and acting and acting.organization_id and target_user and target_user.organization_id != acting.organization_id:
        return jsonify({'error': 'Access denied: user belongs to another organisation.'}), 403

    req.status = 'approved'
    req.reviewed_by = session.get('username') or 'admin'
    req.reviewed_at = now_cairo()
    if target_user:
        from src.main import FORCED_LOGOUT_TIMESTAMPS
        FORCED_LOGOUT_TIMESTAMPS.pop((target_user.username or '').lower(), None)
    db.session.commit()
    log_activity(
        'holiday_login_approved',
        resource='auth',
        description=f"Approved holiday login for {req.username} on {req.holiday_date.isoformat()}",
    )
    return jsonify({'success': True, 'request': req.to_dict()})


@user_bp.route('/holiday-login-requests/<int:req_id>/reject', methods=['POST'])
@login_required
def reject_holiday_login_request(req_id):
    db.session.bind = current_app.lab_engine
    if not _can_manage_holiday_requests():
        return jsonify({'error': 'Permission denied'}), 403

    req = db.session.get(HolidayLoginRequest, req_id)
    if not req:
        return jsonify({'error': 'Holiday login request not found'}), 404

    target_user = db.session.get(User, req.user_id)
    acting = _get_acting_db_user()
    if not is_session_master() and acting and acting.organization_id and target_user and target_user.organization_id != acting.organization_id:
        return jsonify({'error': 'Access denied: user belongs to another organisation.'}), 403

    prev_status = req.status
    req.status = 'rejected'
    req.reviewed_by = session.get('username') or 'admin'
    req.reviewed_at = now_cairo()
    # If revoking a previously approved holiday login for today, log them out immediately
    if prev_status == 'approved' and target_user and req.holiday_date == now_cairo().date():
        from src.main import FORCED_LOGOUT_TIMESTAMPS, PRESENCE_STORE
        FORCED_LOGOUT_TIMESTAMPS[(target_user.username or '').lower()] = time.time()
        PRESENCE_STORE.pop(target_user.username, None)
    db.session.commit()
    log_activity(
        'holiday_login_rejected',
        resource='auth',
        description=f"Rejected/revoked holiday login for {req.username} on {req.holiday_date.isoformat()}",
    )
    return jsonify({'success': True, 'request': req.to_dict()})


# --- ROLES CRUD ---
@user_bp.route('/roles', methods=['GET'])
@admin_required
def list_roles():
    db.session.bind = current_app.lab_engine
    roles = Role.query.order_by(Role.is_builtin.desc(), Role.name.asc()).all()
    all_users = [u for u in User.query.all() if not _is_master_user(u)]
    counts = {}
    for u in all_users:
        for rname in u.get_roles_list():
            counts[rname] = counts.get(rname, 0) + 1
    return jsonify([r.to_dict(user_count=counts.get(r.name, 0)) for r in roles])


@user_bp.route('/roles', methods=['POST'])
@master_required
def create_role():
    db.session.bind = current_app.lab_engine
    data = request.get_json() or {}
    name = (data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Role name is required.'}), 400
    if Role.query.filter(db.func.lower(Role.name) == name.lower()).first():
        return jsonify({'error': 'A role with this name already exists.'}), 409

    raw_default_perms = [p.strip() for p in (data.get('default_permissions') or '').split(',') if p.strip()]
    raw_cards = data.get('dashboard_cards')
    if isinstance(raw_cards, list):
        clean_cards = [c for c in raw_cards if c in DEFAULT_DASHBOARD_CARDS]
    else:
        clean_cards = list(DEFAULT_DASHBOARD_CARDS)

    role_features_json = _sanitize_role_features_payload(data.get('role_features')) if 'role_features' in data else ''

    role = Role(
        name=name,
        color=(data.get('color') or '#5cbdb9').strip(),
        default_permissions=','.join(raw_default_perms),
        dashboard_cards_json=json.dumps(clean_cards),
        role_features_json=role_features_json,
        can_sign_in=bool(data.get('can_sign_in', True)),
        is_builtin=False,
    )
    db.session.add(role)
    db.session.commit()
    return jsonify({'success': True, 'role': role.to_dict(user_count=0)}), 201


@user_bp.route('/roles/<int:role_id>', methods=['PUT'])
@master_required
def update_role(role_id):
    db.session.bind = current_app.lab_engine
    role = db.session.get(Role, role_id)
    if not role:
        return jsonify({'error': 'Role not found.'}), 404
    data = request.get_json() or {}

    if data.get('name'):
        new_name = data['name'].strip()
        if new_name and new_name != role.name:
            if Role.query.filter(db.func.lower(Role.name) == new_name.lower(), Role.id != role.id).first():
                return jsonify({'error': 'Role name already taken.'}), 409
            old_name = role.name
            for u in User.query.all():
                rl = u.get_roles_list()
                if old_name in rl:
                    updated = [new_name if x == old_name else x for x in rl]
                    u.roles_csv = ','.join(updated)
                    if u.role == old_name:
                        u.role = new_name
            role.name = new_name

    if 'color' in data:
        role.color = data['color']
    if 'can_sign_in' in data:
        role.can_sign_in = bool(data['can_sign_in'])
    if 'dashboard_cards' in data and isinstance(data['dashboard_cards'], list):
        clean_cards = [c for c in data['dashboard_cards'] if c in DEFAULT_DASHBOARD_CARDS]
        role.dashboard_cards_json = json.dumps(clean_cards)
    if 'role_features' in data and isinstance(data['role_features'], dict):
        role.role_features_json = _sanitize_role_features_payload(data['role_features'])
    if 'default_permissions' in data:
        new_perms_list = [p.strip() for p in (data['default_permissions'] or '').split(',') if p.strip()]
        role.default_permissions = ','.join(new_perms_list)
        if data.get('reapply_to_users', True):
            for u in User.query.all():
                if role.name in u.get_roles_list():
                    # Recompute union across all roles assigned to this user
                    role_objs = Role.query.filter(Role.name.in_(u.get_roles_list())).all()
                    merged = []
                    for robj in role_objs:
                        src_perms = new_perms_list if robj.id == role.id else [p.strip() for p in (robj.default_permissions or '').split(',') if p.strip()]
                        for p in src_perms:
                            if p and p not in merged:
                                merged.append(p)
                    sync_user_permissions(u, ','.join(merged))

    db.session.commit()
    u_count = sum(1 for u in User.query.all() if not _is_master_user(u) and role.name in u.get_roles_list())
    return jsonify({'success': True, 'role': role.to_dict(user_count=u_count)})


@user_bp.route('/roles/<int:role_id>', methods=['DELETE'])
@master_required
def delete_role(role_id):
    db.session.bind = current_app.lab_engine
    role = db.session.get(Role, role_id)
    if not role:
        return jsonify({'error': 'Role not found.'}), 404
    if Role.query.count() <= 1:
        return jsonify({'error': 'Cannot delete the last remaining role in the system.'}), 400

    affected_users = [
        u for u in User.query.all()
        if not _is_master_user(u) and role.name in u.get_roles_list()
    ]

    if affected_users:
        data = request.get_json(silent=True) or {}
        reassign_to = (data.get('reassign_to') or '').strip()
        if reassign_to and reassign_to.lower() == role.name.lower():
            reassign_to = ''

        target_role = (
            Role.query.filter(db.func.lower(Role.name) == reassign_to.lower(), Role.id != role.id).first()
            if reassign_to
            else Role.query.filter(Role.id != role.id).order_by(Role.id.asc()).first()
        )
        if not target_role:
            valid_names = ', '.join(r.name for r in Role.query.filter(Role.id != role.id).order_by(Role.name.asc()).all())
            return jsonify({'error': f'Please choose a valid target role for existing users ({valid_names}).'}), 400

        for u in affected_users:
            rl = u.get_roles_list()
            remaining = [x for x in rl if x != role.name]
            updated = remaining if remaining else [target_role.name]
            dedup = []
            for x in updated:
                if x not in dedup:
                    dedup.append(x)
            u.roles_csv = ','.join(dedup)
            u.role = 'admin' if any(x.lower() == 'admin' for x in dedup) else dedup[0]
            role_objs = Role.query.filter(Role.name.in_(dedup)).all()
            merged_perms = []
            for robj in role_objs:
                for p in (robj.default_permissions or '').split(','):
                    pt = p.strip()
                    if pt and pt not in merged_perms:
                        merged_perms.append(pt)
            sync_user_permissions(u, ','.join(merged_perms))

    db.session.delete(role)
    db.session.commit()
    return jsonify({'success': True})


# --- SECURITY POLICY ---
@user_bp.route('/policy', methods=['GET'])
def get_security_policy():
    db.session.bind = current_app.lab_engine
    return jsonify(LabConfig.get_config().to_public_policy_dict())


@user_bp.route('/policy', methods=['PUT'])
@master_required
def update_security_policy():
    db.session.bind = current_app.lab_engine
    data = request.get_json() or {}
    config = LabConfig.get_config()

    for int_field in ('pw_min_length', 'pw_expiry_days', 'lockout_max_attempts', 'lockout_duration_minutes', 'idle_logout_timeout'):
        if int_field in data:
            setattr(config, int_field, max(0, int(data[int_field] or 0)))
    for bool_field in ('pw_require_letter_number', 'pw_require_mixed_case', 'pw_require_symbol', 'show_demo_accounts'):
        if bool_field in data:
            setattr(config, bool_field, bool(data[bool_field]))
    if 'login_notice' in data:
        config.login_notice = (data['login_notice'] or '').strip()
    if 'standard_work_hours_per_day' in data:
        config.standard_work_hours_per_day = float(data['standard_work_hours_per_day'] or 8.0)

    db.session.commit()
    return jsonify({'success': True, 'policy': config.to_public_policy_dict()})


# --- TIERS CRUD (Master-managed) ---
@user_bp.route('/tiers', methods=['GET'])
@admin_required
def list_tiers():
    db.session.bind = current_app.lab_engine
    tiers = Tier.query.order_by(Tier.id.asc()).all()
    org_counts = dict(db.session.query(Organization.tier_id, db.func.count(Organization.id)).group_by(Organization.tier_id).all())
    return jsonify([t.to_dict(org_count=org_counts.get(t.id, 0)) for t in tiers])


@user_bp.route('/tiers', methods=['POST'])
@master_required
def create_tier():
    db.session.bind = current_app.lab_engine
    data = request.get_json() or {}
    name = (data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Tier name is required.'}), 400
    if Tier.query.filter(db.func.lower(Tier.name) == name.lower()).first():
        return jsonify({'error': 'A tier with this name already exists.'}), 409

    max_total = max(1, int(data.get('max_total_users') or 1))
    max_admins = max(0, int(data.get('max_admins') if data.get('max_admins') is not None else 1))
    max_users = max(0, int(data.get('max_users') if data.get('max_users') is not None else max(0, max_total - max_admins)))
    if max_admins + max_users > max_total:
        return jsonify({'error': f'Admins ({max_admins}) + Users ({max_users}) cannot exceed total authorised users ({max_total}).'}), 400

    tier = Tier(name=name, max_total_users=max_total, max_admins=max_admins, max_users=max_users)
    db.session.add(tier)
    db.session.commit()
    return jsonify({'success': True, 'tier': tier.to_dict(org_count=0)}), 201


@user_bp.route('/tiers/<int:tier_id>', methods=['PUT'])
@master_required
def update_tier(tier_id):
    db.session.bind = current_app.lab_engine
    tier = db.session.get(Tier, tier_id)
    if not tier:
        return jsonify({'error': 'Tier not found.'}), 404
    data = request.get_json() or {}

    if 'name' in data:
        new_name = (data.get('name') or '').strip()
        if not new_name:
            return jsonify({'error': 'Tier name cannot be empty.'}), 400
        if Tier.query.filter(db.func.lower(Tier.name) == new_name.lower(), Tier.id != tier.id).first():
            return jsonify({'error': 'Tier name already taken.'}), 409
        tier.name = new_name

    max_total = max(1, int(data.get('max_total_users') if data.get('max_total_users') is not None else tier.max_total_users))
    max_admins = max(0, int(data.get('max_admins') if data.get('max_admins') is not None else tier.max_admins))
    max_users = max(0, int(data.get('max_users') if data.get('max_users') is not None else tier.max_users))
    if max_admins + max_users > max_total:
        return jsonify({'error': f'Admins ({max_admins}) + Users ({max_users}) cannot exceed total authorised users ({max_total}).'}), 400

    tier.max_total_users = max_total
    tier.max_admins = max_admins
    tier.max_users = max_users
    db.session.commit()
    org_count = Organization.query.filter_by(tier_id=tier.id).count()
    return jsonify({'success': True, 'tier': tier.to_dict(org_count=org_count)})


@user_bp.route('/tiers/<int:tier_id>', methods=['DELETE'])
@master_required
def delete_tier(tier_id):
    db.session.bind = current_app.lab_engine
    tier = db.session.get(Tier, tier_id)
    if not tier:
        return jsonify({'error': 'Tier not found.'}), 404
    in_use = Organization.query.filter_by(tier_id=tier.id).count()
    if in_use > 0:
        return jsonify({'error': f'Cannot delete tier: currently assigned to {in_use} organisation(s). Reassign them first.'}), 409
    db.session.delete(tier)
    db.session.commit()
    return jsonify({'success': True})


# --- ORGANISATIONS CRUD (Master sees all; Admin sees own org) ---
@user_bp.route('/organizations', methods=['GET'])
@admin_required
def list_organizations():
    db.session.bind = current_app.lab_engine
    tiers_by_id = {t.id: t for t in Tier.query.all()}
    if is_session_master():
        orgs = Organization.query.order_by(Organization.id.asc()).all()
    else:
        acting = _get_acting_db_user()
        orgs = [db.session.get(Organization, acting.organization_id)] if (acting and acting.organization_id) else []
        orgs = [o for o in orgs if o]
    return jsonify([o.to_dict(tier=tiers_by_id.get(o.tier_id), stats=_org_seat_stats(o.id)) for o in orgs])


@user_bp.route('/organizations', methods=['POST'])
@master_required
def create_organization():
    db.session.bind = current_app.lab_engine
    data = request.get_json() or {}
    name = (data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Organisation name is required.'}), 400
    if Organization.query.filter(db.func.lower(Organization.name) == name.lower()).first():
        return jsonify({'error': 'An organisation with this name already exists.'}), 409

    tier_id = data.get('tier_id')
    tier = db.session.get(Tier, int(tier_id)) if tier_id not in (None, '', 0, '0') else None
    if not tier:
        return jsonify({'error': 'Please select a valid Tier for this organisation.'}), 400

    org = Organization(
        name=name,
        tier_id=tier.id,
        allow_admin_manage_users=bool(data.get('allow_admin_manage_users', True)),
        created_by=session.get('username') or 'lab_master',
    )
    db.session.add(org)
    db.session.commit()

    # Optional initial organisation admin created right when the organisation is set up
    created_admin_info = None
    init_admin = data.get('initial_admin')
    if isinstance(init_admin, dict) and (init_admin.get('username') or '').strip():
        if int(tier.max_admins or 0) >= 1 and int(tier.max_total_users or 0) >= 1:
            raw_u = init_admin['username'].strip().lower()
            uname = raw_u if raw_u.startswith('lab_') else f"lab_{raw_u}"
            if not User.query.filter_by(username=uname).first():
                temp_pw = (init_admin.get('password') or '').strip() or secrets.token_urlsafe(8)
                email = (init_admin.get('email') or '').strip() or f"{uname}@medicio-lab.com"
                admin_role = Role.query.filter_by(name='admin').first()
                admin_user = User(
                    username=uname,
                    email=email,
                    role='admin',
                    roles_csv='admin',
                    organization_id=org.id,
                    is_active=True,
                    must_change_password=True,
                )
                admin_user.set_password(temp_pw)
                db.session.add(admin_user)
                db.session.commit()
                sync_user_permissions(admin_user, admin_role.default_permissions if admin_role else DEFAULT_PERMISSIONS)
                db.session.commit()
                created_admin_info = {'username': uname, 'temp_password': temp_pw}

    return jsonify({
        'success': True,
        'organization': org.to_dict(tier=tier, stats=_org_seat_stats(org.id)),
        'initial_admin': created_admin_info,
    }), 201


@user_bp.route('/organizations/<int:org_id>', methods=['PUT'])
@master_required
def update_organization(org_id):
    db.session.bind = current_app.lab_engine
    org = db.session.get(Organization, org_id)
    if not org:
        return jsonify({'error': 'Organisation not found.'}), 404
    data = request.get_json() or {}

    if 'name' in data:
        new_name = (data.get('name') or '').strip()
        if not new_name:
            return jsonify({'error': 'Organisation name cannot be empty.'}), 400
        if Organization.query.filter(db.func.lower(Organization.name) == new_name.lower(), Organization.id != org.id).first():
            return jsonify({'error': 'Organisation name already taken.'}), 409
        org.name = new_name

    if 'tier_id' in data:
        tid = data.get('tier_id')
        tier = db.session.get(Tier, int(tid)) if tid not in (None, '', 0, '0') else None
        if not tier:
            return jsonify({'error': 'Please select a valid Tier.'}), 400
        stats = _org_seat_stats(org.id)
        if stats['total'] > int(tier.max_total_users or 0):
            return jsonify({'error': f"Cannot switch to '{tier.name}': organisation already has {stats['total']} users (limit {tier.max_total_users})."}), 400
        if stats['admins'] > int(tier.max_admins or 0):
            return jsonify({'error': f"Cannot switch to '{tier.name}': organisation already has {stats['admins']} admins (limit {tier.max_admins})."}), 400
        if stats['users'] > int(tier.max_users or 0):
            return jsonify({'error': f"Cannot switch to '{tier.name}': organisation already has {stats['users']} standard users (limit {tier.max_users})."}), 400
        org.tier_id = tier.id

    if 'allow_admin_manage_users' in data:
        org.allow_admin_manage_users = bool(data['allow_admin_manage_users'])

    db.session.commit()
    tier = db.session.get(Tier, org.tier_id) if org.tier_id else None
    return jsonify({'success': True, 'organization': org.to_dict(tier=tier, stats=_org_seat_stats(org.id))})


@user_bp.route('/organizations/<int:org_id>', methods=['DELETE'])
@master_required
def delete_organization(org_id):
    db.session.bind = current_app.lab_engine
    org = db.session.get(Organization, org_id)
    if not org:
        return jsonify({'error': 'Organisation not found.'}), 404
    # Detach users cleanly before deleting org
    User.query.filter_by(organization_id=org.id).update({'organization_id': None})
    db.session.delete(org)
    db.session.commit()
    return jsonify({'success': True})


@user_bp.route('/profile/avatar', methods=['POST'])
@login_required
def update_user_avatar():
    """Update the current user's profile avatar URL/data-URI."""
    if is_session_master():
        return jsonify({'success': True, 'avatar_url': (request.get_json() or {}).get('avatar_url', '')})
    db.session.bind = current_app.lab_engine
    user = db.session.get(User, session.get('user_id'))
    if not user:
        return jsonify({'error': 'User not found'}), 404
    data = request.get_json() or {}
    avatar = str(data.get('avatar_url') or '').strip()
    if len(avatar) > 250000:
        return jsonify({'error': 'Avatar image too large (max ~180KB).'}), 400
    user.avatar_url = avatar
    db.session.commit()
    return jsonify({'success': True, 'avatar_url': user.avatar_url})
