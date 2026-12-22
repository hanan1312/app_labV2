import re
import os
import json
import time
from functools import wraps
from flask import Blueprint, request, jsonify, session, current_app
from werkzeug.security import check_password_hash
from src.models.user import User, Employee, db, PasswordResetRequest, AdminNotification, Role
from src.models.junctions import UserPermission, sync_user_permissions, DEFAULT_PERMISSIONS
from src.models.lab_config import LabConfig, is_login_blocked_for_regular_users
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
                'role_slug': 'master',
                'redirect_url': '/master',
                'workspace': workspace,
                'is_active': True,
                'is_master': True,
                'exempt_from_session_policy': True,
                # 🚨 CRITICAL FIX 1: Give the master account full permissions explicitly
                'permissions': 'dashboard,patients,tests,samples,reports,financial,warehouse,settings,transactions,whatsapp,whatsapp_pairing,approve_results,security,activity-log'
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
            user_data['exempt_from_session_policy'] = bool(user.exempt_from_session_policy) or user_is_master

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
    """Fetch all users with status, email, employee link, and live presence."""
    from src.main import PRESENCE_STORE, PRESENCE_TIMEOUT_SECONDS
    db.session.bind = current_app.lab_engine

    users = User.query.all()
    users = [u for u in User.query.all() if not _is_master_user(u)]

    user_ids = [u.id for u in users]
    perms_by_user = {}
    if user_ids:
        for p in UserPermission.query.filter(UserPermission.user_id.in_(user_ids)).all():
            perms_by_user.setdefault(p.user_id, []).append(p.permission)

    emps_by_id = {e.id: e for e in Employee.query.all()}
    emps_by_username = {e.username: e for e in emps_by_id.values() if e.username}
    now_ts = time.time()

    result = []
    for u in users:
        emp = emps_by_id.get(u.employee_id) or emps_by_username.get(u.username)
        pres = PRESENCE_STORE.get(u.username)
        is_online = bool(
            pres and pres.get('status') != 'offline'
            and (now_ts - pres.get('last_seen', 0)) <= PRESENCE_TIMEOUT_SECONDS
        )
        result.append({
            'id': u.id,
            'username': u.username,
            'email': (emp.email if emp and emp.email else u.email) or '',
            'role': u.role,
            'is_active': bool(u.is_active),
            'exempt_from_session_policy': bool(u.exempt_from_session_policy),
            'must_change_password': bool(u.must_change_password),
            'is_online': is_online,
            'employee_id': emp.id if emp else u.employee_id,
            'employee_name': emp.name if emp else None,
            'permissions': ','.join(perms_by_user.get(u.id, [])),
        })
    return jsonify(result)


@user_bp.route('/users', methods=['POST'])
@admin_required
def add_settings_user():
    """Create a user linked to an optional HR employee, with a one-time temp password."""
    data = request.get_json() or {}
    raw_username = (data.get('username') or '').strip().lower()
    if not raw_username:
        return jsonify({'error': 'Username is required'}), 400

    final_username = raw_username if raw_username.startswith('lab_') else f"lab_{raw_username}"
    db.session.bind = current_app.lab_engine

    if User.query.filter_by(username=final_username).first():
        return jsonify({'error': f"Username '{final_username}' already exists"}), 400

    role_name = (data.get('role') or 'user').strip()
    role_obj = Role.query.filter_by(name=role_name).first()
    initial_perms = role_obj.default_permissions if role_obj else DEFAULT_PERMISSIONS

    temp_pw = (data.get('password') or '').strip() or secrets.token_urlsafe(8)
    recovery_email = (data.get('email') or '').strip()
    employee_id = data.get('employee_id')

    new_user = User(
        username=final_username,
        email=recovery_email or f"{final_username}@medicio-lab.com",
        role=role_name,
        employee_id=int(employee_id) if employee_id else None,
        is_active=True,
        exempt_from_session_policy=bool(data.get('exempt_from_session_policy', False)),
        must_change_password=True,
    )
    new_user.set_password(temp_pw)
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
            send_email(
                recovery_email,
                "Your Lab Account Credentials",
                f"Hello,\n\nYour account has been created.\nUsername: {final_username}\nTemporary Password: {temp_pw}\n\nYou will be asked to set a new password on first login."
            )
            email_sent = True
        except Exception as e:
            print(f"Failed to email temp password to {recovery_email}: {e}")

    return jsonify({
        'success': True,
        'username': final_username,
        'temp_password': temp_pw,
        'email_sent': email_sent,
        'message': f'User {final_username} created.',
    }), 201

@user_bp.route('/users/<int:user_id>', methods=['PUT'])
@admin_required
def update_settings_user(user_id):
    """Update a user's role, recovery email, active state, or issue a new temp password."""
    db.session.bind = current_app.lab_engine
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404
    if not _is_current_user_master() and _is_master_user(user):
        return jsonify({'error': 'Forbidden'}), 403

    data = request.get_json() or {}
    if 'role' in data and data['role']:
        user.role = data['role'].strip()
        if data.get('apply_role_permissions'):
            role_obj = Role.query.filter_by(name=user.role).first()
            if role_obj:
                sync_user_permissions(user, role_obj.default_permissions)

    if 'email' in data:
        new_email = (data['email'] or '').strip()
        if new_email:
            user.email = new_email
            if user.employee_id:
                emp = db.session.get(Employee, user.employee_id)
                if emp:
                    emp.email = new_email

    if 'is_active' in data and not _is_master_user(user):
        user.is_active = bool(data['is_active'])

    if 'exempt_from_session_policy' in data and not _is_master_user(user):
        user.exempt_from_session_policy = bool(data['exempt_from_session_policy'])

    issued_temp_pw = None
    if data.get('issue_temp_password'):
        issued_temp_pw = secrets.token_urlsafe(8)
        user.set_password(issued_temp_pw)
        user.must_change_password = True
        user.failed_login_attempts = 0
        user.locked_until = None

    db.session.commit()
    return jsonify({'success': True, 'temp_password': issued_temp_pw})


@user_bp.route('/users/<int:user_id>', methods=['DELETE'])
@admin_required
def delete_settings_user(user_id):
    """Delete a user from the Settings tab."""
    db.session.bind = current_app.lab_engine

    user = User.query.get(user_id)
    if not user or _is_master_user(user):
        return jsonify({'error': 'Cannot delete this user'}), 403

    db.session.delete(user)
    db.session.commit()
    return jsonify({'success': True})

# 1. User clicks "Forgot Password" on login.html
@user_bp.route('/forgot-password', methods=['POST'])
def forgot_password():
    data = request.get_json() or {}
    username = (data.get('username') or '').strip().lower()
    if not username:
        return jsonify({'error': 'Username is required'}), 400

    db.session.bind = current_app.lab_engine if username.startswith('lab_') else current_app.clinic_engine
    user = db.session.query(User).filter_by(username=username).first()

    # Always return a generic success message so attackers can't enumerate usernames
    if user:
        req = PasswordResetRequest(user_id=user.id, username=user.username, status='pending')
        notif = AdminNotification(
            message=f"User '{user.username}' is requesting account retrieval (forgot password).",
            type='info',
            target_tab='security',
            permission='security',
            action='open-security-users',
        )
        db.session.add_all([req, notif])
        db.session.commit()

    return jsonify({'success': True, 'message': 'Recovery request sent to the administrator.'}), 200


# 2. Admin/Master views pending requests in SecurityRBACTab
@user_bp.route('/reset-requests', methods=['GET'])
@admin_required
def get_reset_requests():
    db.session.bind = current_app.lab_engine
    reqs = PasswordResetRequest.query.order_by(PasswordResetRequest.id.desc()).limit(50).all()
    return jsonify([{
        'id': r.id,
        'user_id': r.user_id,
        'username': r.username,
        'status': r.status,
        'handled_by': r.handled_by,
        'created_at': r.created_at.strftime('%Y-%m-%d %H:%M') if r.created_at else '',
    } for r in reqs])


# 3A. Option 1: Admin/Master sends a password-reset email
@user_bp.route('/reset-requests/<int:req_id>/send-email', methods=['POST'])
@admin_required
def send_reset_email(req_id):
    db.session.bind = current_app.lab_engine
    req = PasswordResetRequest.query.get(req_id)
    if not req:
        return jsonify({'error': 'Request not found'}), 404

    user = User.query.get(req.user_id)
    if not user or not user.email:
        return jsonify({'error': 'User has no email address on file'}), 400
    if not is_email_configured():
        return jsonify({'error': 'SMTP email is not configured on the server'}), 501

    token = secrets.token_urlsafe(32)
    req.reset_token = token
    req.token_expires_at = datetime.utcnow() + timedelta(hours=1)
    req.status = 'email_sent'
    req.handled_by = session.get('username')
    user.recovery_pending = True
    db.session.commit()

    reset_link = f"{request.host_url.rstrip('/')}/reset-password/{token}"
    send_email(
        user.email,
        "Account Password Reset",
        f"Hello {user.username},\n\nClick the link below to create a new password (valid for 1 hour):\n{reset_link}"
    )
    return jsonify({'success': True, 'message': f'Reset link sent to {user.email}'})


# 3B. Option 2 (Optional): Admin/Master sets a temporary password
@user_bp.route('/reset-requests/<int:req_id>/temp-password', methods=['POST'])
@admin_required
def set_temp_password(req_id):
    db.session.bind = current_app.lab_engine
    req = PasswordResetRequest.query.get(req_id)
    if not req:
        return jsonify({'error': 'Request not found'}), 404

    user = User.query.get(req.user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404

    data = request.get_json() or {}
    temp_pw = (data.get('temp_password') or '').strip() or secrets.token_urlsafe(8)

    user.set_password(temp_pw)
    user.must_change_password = True
    user.recovery_pending = True
    req.status = 'temp_password_set'
    req.handled_by = session.get('username')
    db.session.commit()

    return jsonify({'success': True, 'temp_password': temp_pw})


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

    user = User.query.get(req.user_id)
    pw_error = validate_password_against_policy(new_password)
    if pw_error:
        return jsonify({'error': pw_error}), 400
    user.set_password(new_password)
    user.must_change_password = False
    user.recovery_pending = True  # Next login will notify admin/master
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

    user.set_password(new_password)
    user.must_change_password = False
    db.session.commit()
    role_slug = get_role_url_slug(role=user.role, is_master=_is_master_user(user))
    return jsonify({'success': True, 'redirect_url': f'/{role_slug}', 'role_slug': role_slug})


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


# --- ROLES CRUD ---
@user_bp.route('/roles', methods=['GET'])
@admin_required
def list_roles():
    roles = Role.query.order_by(Role.is_builtin.desc(), Role.name.asc()).all()
    counts = dict(db.session.query(User.role, db.func.count(User.id)).group_by(User.role).all())
    return jsonify([r.to_dict(user_count=counts.get(r.name, 0)) for r in roles])


@user_bp.route('/roles', methods=['POST'])
@admin_required
def create_role():
    data = request.get_json() or {}
    name = (data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Role name is required.'}), 400
    if Role.query.filter(db.func.lower(Role.name) == name.lower()).first():
        return jsonify({'error': 'A role with this name already exists.'}), 409

    raw_default_perms = [p.strip() for p in (data.get('default_permissions') or '').split(',') if p.strip()]
    if not is_session_master():
        raw_default_perms = [p for p in raw_default_perms if p != 'whatsapp_pairing']

    role = Role(
        name=name,
        color=(data.get('color') or '#5cbdb9').strip(),
        default_permissions=','.join(raw_default_perms),
        can_sign_in=bool(data.get('can_sign_in', True)),
        is_builtin=False,
    )
    db.session.add(role)
    db.session.commit()
    return jsonify({'success': True, 'role': role.to_dict(user_count=0)}), 201


@user_bp.route('/roles/<int:role_id>', methods=['PUT'])
@admin_required
def update_role(role_id):
    role = db.session.get(Role, role_id)
    if not role:
        return jsonify({'error': 'Role not found.'}), 404
    data = request.get_json() or {}

    if not role.is_builtin and data.get('name'):
        new_name = data['name'].strip()
        if new_name != role.name:
            if Role.query.filter(db.func.lower(Role.name) == new_name.lower(), Role.id != role.id).first():
                return jsonify({'error': 'Role name already taken.'}), 409
            User.query.filter_by(role=role.name).update({'role': new_name})
            role.name = new_name

    if 'color' in data:
        role.color = data['color']
    if 'can_sign_in' in data:
        role.can_sign_in = bool(data['can_sign_in'])
    if 'default_permissions' in data:
        new_perms_list = [p.strip() for p in (data['default_permissions'] or '').split(',') if p.strip()]
        if not is_session_master():
            # Non-master admins cannot add or remove master-only whatsapp_pairing on roles
            existing_role_perms = {p.strip() for p in (role.default_permissions or '').split(',') if p.strip()}
            new_perms_list = [p for p in new_perms_list if p != 'whatsapp_pairing']
            if 'whatsapp_pairing' in existing_role_perms:
                new_perms_list.append('whatsapp_pairing')
        role.default_permissions = ','.join(new_perms_list)
        # Re-apply updated role permissions to everyone with this role
        if data.get('reapply_to_users', True):
            for u in User.query.filter_by(role=role.name).all():
                if not is_session_master():
                    had_pairing = UserPermission.query.filter_by(user_id=u.id, permission='whatsapp_pairing').first() is not None
                    u_perms = [p for p in new_perms_list if p != 'whatsapp_pairing']
                    if had_pairing:
                        u_perms.append('whatsapp_pairing')
                    sync_user_permissions(u, ','.join(u_perms))
                else:
                    sync_user_permissions(u, role.default_permissions)

    db.session.commit()
    return jsonify({'success': True, 'role': role.to_dict(user_count=User.query.filter_by(role=role.name).count())})


@user_bp.route('/roles/<int:role_id>', methods=['DELETE'])
@admin_required
def delete_role(role_id):
    role = db.session.get(Role, role_id)
    if not role:
        return jsonify({'error': 'Role not found.'}), 404
    if role.is_builtin:
        return jsonify({'error': 'Built-in roles cannot be deleted.'}), 403

    data = request.get_json(silent=True) or {}
    reassign_to = (data.get('reassign_to') or 'user').strip()
    target_role = Role.query.filter_by(name=reassign_to).first()
    if not target_role or target_role.id == role.id:
        return jsonify({'error': 'Please choose a valid target role for existing users.'}), 400

    for u in User.query.filter_by(role=role.name).all():
        u.role = target_role.name
        sync_user_permissions(u, target_role.default_permissions)

    db.session.delete(role)
    db.session.commit()
    return jsonify({'success': True})


# --- SECURITY POLICY ---
@user_bp.route('/policy', methods=['GET'])
def get_security_policy():
    db.session.bind = current_app.lab_engine
    return jsonify(LabConfig.get_config().to_public_policy_dict())


@user_bp.route('/policy', methods=['PUT'])
@admin_required
def update_security_policy():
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
