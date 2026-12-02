import os
import json
import time
from functools import wraps
from flask import Blueprint, request, jsonify, session, current_app
from werkzeug.security import check_password_hash
from src.models.user import User, Employee, db, PasswordResetRequest, AdminNotification
from src.models.junctions import UserPermission, sync_user_permissions, DEFAULT_PERMISSIONS
from src.models.lab_config import LabConfig, is_login_blocked_for_regular_users
from src.utils.audit import log_activity
import secrets
from datetime import datetime, timedelta
from src.utils.email_sender import is_email_configured, send_email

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
        user_id = str(session.get('user_id', ''))
        if role != 'admin' and not user_id.startswith('master_'):
            return jsonify({"message": "Access denied. Admin privileges required."}), 403
        return f(*args, **kwargs)
    return decorated_function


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
            # Login successful as a JSON Master Admin
            session['user_id'] = f"master_{username}" # Special ID for masters
            session['role'] = 'admin'
            session['workspace'] = workspace
            session['username'] = username
            _clear_failed_login(username)
            _mark_online(username)
            log_activity('login', resource='auth', description=f"{username} logged in (master)")
            return jsonify({
                "message": "Master Login successful",
                "user": {"username": username, "role": "admin", "workspace": workspace}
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
    # Bind to the correct database engine based on the prefix before querying!
    from flask import current_app

    # Securely point to the correct engine
    if workspace == 'lab':
        db.session.bind = current_app.lab_engine
    else:
        db.session.bind = current_app.clinic_engine

    # IMPORTANT: Use db.session.query to ensure the bind is respected
    user = db.session.query(User).filter_by(username=username).first()

    if user and user.check_password(password):
        # Scheduled access lockout — admins are exempt (see is_login_blocked_for_regular_users
        # docstring); only non-admin accounts are turned away during the configured window.
        if (user.role or '').lower() != 'admin' and is_login_blocked_for_regular_users(LabConfig.get_config()):
            log_activity('login_failed', resource='auth', status='failed', username=username,
                         description=f"{user.username} blocked — outside allowed login hours")
            return jsonify({"message": "System login is disabled for non-admin accounts right now. Try again later."}), 423

        session['user_id'] = user.id
        session['role'] = user.role
        session['workspace'] = workspace
        session['username'] = user.username
        _clear_failed_login(username)
        _mark_online(username)

        user_data = user.to_dict()
        user_data['workspace'] = workspace
        log_activity('login', resource='auth', description=f"{user.username} logged in")
        if user.recovery_pending:
                user.recovery_pending = False
                db.session.add(AdminNotification(
                    message=f"User '{user.username}' successfully logged in after account recovery.",
                    type='success'
                ))
                db.session.commit()
        
        user_data['must_change_password'] = bool(user.must_change_password)
        return jsonify({"message": "Login successful", "user": user_data}), 200

    _record_failed_login(username)
    log_activity('login_failed', resource='auth', status='failed', username=username,
                 description="Wrong password or unknown user")

    
    if user and user.recovery_pending:
        db.session.add(AdminNotification(
            message=f"User '{user.username}' FAILED to log in after account recovery.",
            type='danger'
        ))
        db.session.commit()
    return jsonify({"message": "Invalid credentials"}), 401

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
                'workspace': workspace,
                'is_active': True,
                # 🚨 CRITICAL FIX 1: Give the master account full permissions explicitly
                'permissions': 'dashboard,patients,tests,samples,reports,financial,warehouse,settings,transactions'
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
            
            user_data['workspace'] = workspace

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
    from flask import current_app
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
    return (user.role or '').lower() == 'lab_master' or (user.username or '').lower() == 'lab_master'

@user_bp.route('/users', methods=['GET'])
@admin_required
def get_settings_users():
    """Fetch all users for the Lab Settings table. Hides master accounts from non-masters."""
    from flask import current_app
    db.session.bind = current_app.lab_engine

    users = User.query.all()
    if not _is_current_user_master():
        users = [u for u in users if not _is_master_user(u)]

    user_ids = [u.id for u in users]
    perms_by_user = {}
    if user_ids:
        for p in UserPermission.query.filter(UserPermission.user_id.in_(user_ids)).all():
            perms_by_user.setdefault(p.user_id, []).append(p.permission)

    return jsonify([
        {'id': u.id, 'username': u.username, 'role': u.role, 'permissions': ','.join(perms_by_user.get(u.id, []))}
        for u in users
    ])

@user_bp.route('/users', methods=['POST'])
@admin_required
def add_settings_user():
    """Create a new user from the Settings tab."""
    from flask import current_app
    data = request.get_json()
    
    raw_username = data.get('username', '').lower()
    
    # 1. ENFORCE THE PREFIX! (So they can actually log in)
    if not raw_username.startswith('lab_'):
        final_username = f"lab_{raw_username}"
    else:
        final_username = raw_username
        
    db.session.bind = current_app.lab_engine
    
    # 2. Check if user already exists
    if User.query.filter_by(username=final_username).first():
        return jsonify({'error': f"Username {final_username} already exists"}), 400
        
    # 3. Create user securely
    new_user = User(
        username=final_username,
        email=f"{final_username}@medicio-lab.com", 
        role=data.get('role', 'Secretary')
    )
    new_user.set_password(data.get('password'))

    db.session.add(new_user)
    db.session.commit()

    sync_user_permissions(new_user, DEFAULT_PERMISSIONS)
    db.session.commit()

    return jsonify({'success': True, 'message': f'User {final_username} added successfully'})

@user_bp.route('/users/<int:user_id>', methods=['DELETE'])
@admin_required
def delete_settings_user(user_id):
    """Delete a user from the Settings tab."""
    from flask import current_app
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
            type='info'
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
    if len(new_password) < 6:
        return jsonify({'error': 'Password must be at least 6 characters'}), 400

    user = User.query.get(session['user_id'])
    if not user:
        return jsonify({'error': 'User not found'}), 404

    user.set_password(new_password)
    user.must_change_password = False
    db.session.commit()
    return jsonify({'success': True})


# 6. Admin/Master notification feed (polled by script_lab.js)
@user_bp.route('/admin-notifications', methods=['GET'])
@admin_required
def get_admin_notifications():
    db.session.bind = current_app.lab_engine
    items = AdminNotification.query.filter_by(is_read=False).order_by(AdminNotification.id.desc()).all()
    return jsonify([{
        'id': n.id, 'message': n.message, 'type': n.type,
        'created_at': n.created_at.isoformat()
    } for n in items])

@user_bp.route('/admin-notifications/mark-read', methods=['POST'])
@admin_required
def mark_admin_notifications_read():
    db.session.bind = current_app.lab_engine
    AdminNotification.query.filter_by(is_read=False).update({'is_read': True})
    db.session.commit()
    return jsonify({'success': True})
