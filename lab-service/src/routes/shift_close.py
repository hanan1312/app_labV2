import json
from flask import Blueprint, current_app, jsonify, request, session
from sqlalchemy import or_

from src.models.shift_close import ShiftClose
from src.models.user import AdminNotification, Payment, TransactionList, db
from src.models.junctions import UserPermission
from src.utils.access_control import is_session_master
from src.utils.audit import log_activity
from src.utils.timezone import now_cairo, utc_to_cairo

shift_close_bp = Blueprint('shift_close', __name__, url_prefix='/api/day-close/shifts')


def _bind_lab():
    db.session.bind = current_app.lab_engine


def _is_admin_or_master():
    if is_session_master():
        return True
    return str(session.get('role') or '').strip().lower() == 'admin'


def _user_can_access_day_close():
    uid = session.get('user_id')
    if not uid:
        return False
    if is_session_master():
        return True
    try:
        return (
            UserPermission.query.filter(
                UserPermission.user_id == int(uid),
                UserPermission.permission.in_(['day-close', 'day_close']),
            ).first()
            is not None
        )
    except Exception:
        return False


def _classify_payment_method(raw_method):
    m = (raw_method or '').strip().lower()
    if not m or 'cash' in m and 'vodafone' not in m and 'orange' not in m and 'etisalat' not in m and 'we ' not in m:
        return 'cash'
    if any(k in m for k in ('visa', 'card', 'master', 'credit', 'debit', 'pos', 'meeza')):
        return 'visa'
    if any(k in m for k in ('wallet', 'instapay', 'insta', 'vodafone', 'orange', 'etisalat', 'fawry', 'we pay', 'wepay', 'mobile', 'transfer', 'محفظة')):
        return 'wallet'
    return 'other'


def _compute_shift_system_totals(shift_date, window_start_str, window_end_str, shift_username=None):
    """Calculate live system totals for a shift window on `shift_date` (Cairo local timestamps).
    `window_start_str` / `window_end_str` are 'YYYY-MM-DD HH:MM:SS' strings."""
    day_prefix = f'{shift_date}%'
    txns = TransactionList.query.filter(TransactionList.date.like(day_prefix)).all()

    sys_cash = 0.0
    sys_visa = 0.0
    sys_wallet = 0.0
    sys_other = 0.0
    sys_unpaid = 0.0
    sys_billed = 0.0
    txn_count = 0
    unpaid_count = 0

    for t in txns:
        t_date = (t.date or '').strip()
        # Normalize date-only strings to start of day so they fall into Shift #1
        t_cmp = t_date if len(t_date) >= 19 else f'{t_date[:10]} 00:00:00'
        if window_start_str and t_cmp < window_start_str:
            continue
        if window_end_str and t_cmp > window_end_str:
            continue

        txn_count += 1
        final_pay = float(t.final_payment or 0.0)
        paid = float(t.amount_paid) if t.amount_paid is not None else final_pay
        rem = float(t.remaining_fees or 0.0)
        if rem <= 0 and final_pay > paid:
            rem = round(final_pay - paid, 2)

        sys_billed += final_pay
        sys_unpaid += max(0.0, rem)
        if rem > 0.009:
            unpaid_count += 1

        bucket = _classify_payment_method(t.payment_method)
        if bucket == 'cash':
            sys_cash += paid
        elif bucket == 'visa':
            sys_visa += paid
        elif bucket == 'wallet':
            sys_wallet += paid
        else:
            sys_other += paid

    # Outgoing lab payments recorded on `shift_date` within the shift window
    pay_rows = Payment.query.filter(
        or_(Payment.payment_date == shift_date, Payment.payment_date.like(day_prefix))
    ).all()
    sys_payments = 0.0
    user_payments = 0.0
    pay_count = 0
    for p in pay_rows:
        p_dt = utc_to_cairo(p.created_at).strftime('%Y-%m-%d %H:%M:%S') if p.created_at else f'{shift_date} 00:00:00'
        if window_start_str and p_dt < window_start_str:
            continue
        if window_end_str and p_dt > window_end_str:
            continue
        amt = float(p.amount or 0.0)
        sys_payments += amt
        pay_count += 1
        if shift_username and (p.created_by or '').strip().lower() == shift_username.strip().lower():
            user_payments += amt

    sys_total_rev = round(sys_cash + sys_visa + sys_wallet + sys_other, 2)
    sys_total_rem = round(sys_total_rev - sys_payments, 2)

    return {
        'cash': round(sys_cash, 2),
        'visa': round(sys_visa, 2),
        'wallet': round(sys_wallet, 2),
        'other': round(sys_other, 2),
        'unpaid': round(sys_unpaid, 2),
        'total_billed': round(sys_billed, 2),
        'total_revenue': sys_total_rev,
        'shift_payments': round(sys_payments, 2),
        'user_shift_payments': round(user_payments, 2),
        'total_remaining': sys_total_rem,
        'transactions_count': txn_count,
        'unpaid_count': unpaid_count,
        'payments_count': pay_count,
    }


def _safe_float(val, default=0.0):
    try:
        if val is None or val == '':
            return float(default)
        return round(max(0.0, float(val)), 2)
    except (TypeError, ValueError):
        return float(default)


@shift_close_bp.route('', methods=['GET'])
def list_shift_closes():
    _bind_lab()
    if not _user_can_access_day_close():
        return jsonify({'error': 'Permission denied'}), 403

    today_str = now_cairo().strftime('%Y-%m-%d')
    shift_date = (request.args.get('date') or today_str).strip()[:10]
    current_user = session.get('username') or ''
    is_admin = _is_admin_or_master()

    shifts = (
        ShiftClose.query.filter_by(shift_date=shift_date)
        .order_by(ShiftClose.shift_number.asc(), ShiftClose.id.asc())
        .all()
    )

    # Determine start time for the next open shift on this date
    last_closed_at = shifts[-1].closed_at if shifts else f'{shift_date} 00:00:00'
    now_str = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
    live_end = now_str if shift_date == today_str else f'{shift_date} 23:59:59'
    live_totals = _compute_shift_system_totals(shift_date, last_closed_at, live_end, shift_username=current_user)

    return jsonify({
        'date': shift_date,
        'today': today_str,
        'is_admin': is_admin,
        'is_master': is_session_master(),
        'current_username': current_user,
        'next_shift_number': (shifts[-1].shift_number + 1) if shifts else 1,
        'next_shift_started_at': last_closed_at,
        'live_preview': live_totals,
        'shifts': [s.to_dict() for s in shifts],
    })


@shift_close_bp.route('', methods=['POST'])
def submit_shift_close():
    _bind_lab()
    if not _user_can_access_day_close():
        return jsonify({'error': 'Permission denied'}), 403

    data = request.get_json(silent=True) or {}
    now_c = now_cairo()
    today_str = now_c.strftime('%Y-%m-%d')
    shift_date = str(data.get('shift_date') or today_str).strip()[:10]
    closed_at = now_c.strftime('%Y-%m-%d %H:%M:%S') if shift_date == today_str else f'{shift_date} 23:59:59'

    existing = (
        ShiftClose.query.filter_by(shift_date=shift_date)
        .order_by(ShiftClose.shift_number.desc(), ShiftClose.id.desc())
        .first()
    )
    shift_number = (existing.shift_number + 1) if existing else 1
    shift_started_at = existing.closed_at if existing and existing.closed_at else f'{shift_date} 00:00:00'

    username = session.get('username') or 'user'
    user_role = 'master' if is_session_master() else (session.get('role') or 'user')

    sys_totals = _compute_shift_system_totals(shift_date, shift_started_at, closed_at, shift_username=username)

    entered_cash = _safe_float(data.get('entered_cash'), 0.0)
    entered_visa = _safe_float(data.get('entered_visa'), 0.0)
    entered_wallet = _safe_float(data.get('entered_wallet'), 0.0)
    entered_unpaid = _safe_float(data.get('entered_unpaid'), sys_totals['unpaid'])
    entered_shift_payments = _safe_float(data.get('entered_shift_payments'), sys_totals['shift_payments'])
    entered_total_revenue = round(entered_cash + entered_visa + entered_wallet, 2)
    entered_total_remaining = round(entered_total_revenue - entered_shift_payments, 2)

    comments = []
    initial_comment = str(data.get('comment') or '').strip()
    if initial_comment:
        comments.append({
            'author': username,
            'role': user_role,
            'text': initial_comment[:1000],
            'created_at': now_c.strftime('%Y-%m-%d %H:%M:%S'),
        })

    row = ShiftClose(
        shift_date=shift_date,
        shift_number=shift_number,
        shift_started_at=shift_started_at,
        closed_at=closed_at,
        username=username,
        user_role=user_role,
        handover_to=str(data.get('handover_to') or '').strip()[:120],
        entered_cash=entered_cash,
        entered_visa=entered_visa,
        entered_wallet=entered_wallet,
        entered_unpaid=entered_unpaid,
        entered_shift_payments=entered_shift_payments,
        entered_total_revenue=entered_total_revenue,
        entered_total_remaining=entered_total_remaining,
        system_cash=sys_totals['cash'],
        system_visa=sys_totals['visa'],
        system_wallet=sys_totals['wallet'],
        system_other=sys_totals['other'],
        system_unpaid=sys_totals['unpaid'],
        system_total_billed=sys_totals['total_billed'],
        system_total_revenue=sys_totals['total_revenue'],
        system_shift_payments=sys_totals['shift_payments'],
        system_total_remaining=sys_totals['total_remaining'],
        is_locked=True,
        edit_requested=False,
        edit_approved=False,
        revision_count=0,
        comments_json=json.dumps(comments, ensure_ascii=False),
    )
    db.session.add(row)

    diff_rem = round(entered_total_remaining - sys_totals['total_remaining'], 2)
    if abs(diff_rem) >= 0.01:
        sign = '+' if diff_rem > 0 else ''
        db.session.add(AdminNotification(
            message=f"Shift #{shift_number} closed by {username} ({shift_date}) with variance {sign}{diff_rem:.2f} EGP — review in Day Close.",
            type='danger' if diff_rem < 0 else 'info',
            target_tab='day-close',
            permission='day-close',
            action=f'shift-close:{shift_date}',
        ))
    db.session.commit()

    try:
        log_activity(
            'create', 'shift_close', str(row.id),
            details=f"Closed Shift #{shift_number} ({shift_date}): user_rem={entered_total_remaining}, sys_rem={sys_totals['total_remaining']}, diff={diff_rem:+.2f}",
        )
    except Exception:
        pass

    return jsonify({'success': True, 'shift': row.to_dict()}), 201


@shift_close_bp.route('/<int:shift_id>', methods=['PUT'])
def update_shift_close(shift_id):
    _bind_lab()
    if not _user_can_access_day_close():
        return jsonify({'error': 'Permission denied'}), 403

    row = ShiftClose.query.get(shift_id)
    if not row:
        return jsonify({'error': 'Shift close record not found.'}), 404

    is_admin = _is_admin_or_master()
    current_user = session.get('username') or ''
    is_owner = (row.username or '').lower() == current_user.lower()

    if not is_admin:
        if not is_owner:
            return jsonify({'error': 'You can only edit your own shift close.'}), 403
        if not row.edit_approved:
            return jsonify({'error': 'This shift close is locked. Ask an Admin to approve an edit first.'}), 403

    data = request.get_json(silent=True) or {}
    now_c = now_cairo()

    # Refresh system totals for the exact same shift window
    sys_totals = _compute_shift_system_totals(row.shift_date, row.shift_started_at, row.closed_at, shift_username=row.username)

    row.entered_cash = _safe_float(data.get('entered_cash'), row.entered_cash)
    row.entered_visa = _safe_float(data.get('entered_visa'), row.entered_visa)
    row.entered_wallet = _safe_float(data.get('entered_wallet'), row.entered_wallet)
    row.entered_unpaid = _safe_float(data.get('entered_unpaid'), row.entered_unpaid)
    row.entered_shift_payments = _safe_float(data.get('entered_shift_payments'), row.entered_shift_payments)
    row.entered_total_revenue = round(row.entered_cash + row.entered_visa + row.entered_wallet, 2)
    row.entered_total_remaining = round(row.entered_total_revenue - row.entered_shift_payments, 2)
    if 'handover_to' in data:
        row.handover_to = str(data.get('handover_to') or '').strip()[:120]

    row.system_cash = sys_totals['cash']
    row.system_visa = sys_totals['visa']
    row.system_wallet = sys_totals['wallet']
    row.system_other = sys_totals['other']
    row.system_unpaid = sys_totals['unpaid']
    row.system_total_billed = sys_totals['total_billed']
    row.system_total_revenue = sys_totals['total_revenue']
    row.system_shift_payments = sys_totals['shift_payments']
    row.system_total_remaining = sys_totals['total_remaining']

    # Re-lock after edit is submitted
    row.revision_count = int(row.revision_count or 0) + 1
    row.is_locked = True
    row.edit_approved = False
    row.edit_requested = False

    new_comment = str(data.get('comment') or '').strip()
    if new_comment:
        comments = row.get_comments()
        comments.append({
            'author': current_user,
            'role': 'master' if is_session_master() else (session.get('role') or 'user'),
            'text': new_comment[:1000],
            'created_at': now_c.strftime('%Y-%m-%d %H:%M:%S'),
        })
        row.comments_json = json.dumps(comments, ensure_ascii=False)

    db.session.commit()
    try:
        log_activity('update', 'shift_close', str(row.id), details=f'Updated Shift #{row.shift_number} (rev {row.revision_count})')
    except Exception:
        pass

    return jsonify({'success': True, 'shift': row.to_dict()})


@shift_close_bp.route('/<int:shift_id>/request-edit', methods=['POST'])
def request_shift_edit(shift_id):
    _bind_lab()
    if not _user_can_access_day_close():
        return jsonify({'error': 'Permission denied'}), 403

    row = ShiftClose.query.get(shift_id)
    if not row:
        return jsonify({'error': 'Shift close not found.'}), 404

    current_user = session.get('username') or ''
    if not _is_admin_or_master() and (row.username or '').lower() != current_user.lower():
        return jsonify({'error': 'Only the shift owner or an Admin can request an edit.'}), 403

    data = request.get_json(silent=True) or {}
    reason = str(data.get('reason') or '').strip()[:400]
    row.edit_requested = True
    row.edit_request_reason = reason

    db.session.add(AdminNotification(
        message=f"🔓 {current_user} requested Admin approval to edit Shift #{row.shift_number} ({row.shift_date})" + (f": {reason}" if reason else ''),
        type='info',
        target_tab='day-close',
        permission='day-close',
        action=f'shift-close:{row.shift_date}',
    ))
    db.session.commit()
    return jsonify({'success': True, 'shift': row.to_dict()})


@shift_close_bp.route('/<int:shift_id>/approve-edit', methods=['POST'])
def approve_shift_edit(shift_id):
    _bind_lab()
    if not _is_admin_or_master():
        return jsonify({'error': 'Admin authorization required to approve shift close edits.'}), 403

    row = ShiftClose.query.get(shift_id)
    if not row:
        return jsonify({'error': 'Shift close not found.'}), 404

    data = request.get_json(silent=True) or {}
    approve = True if data.get('approve') is None else bool(data.get('approve'))
    actor = session.get('username') or 'admin'
    now_str = now_cairo().strftime('%Y-%m-%d %H:%M:%S')

    row.edit_approved = approve
    row.is_locked = not approve
    if approve:
        row.edit_approved_by = actor
        row.edit_approved_at = now_str
        row.edit_requested = False
    db.session.commit()

    try:
        log_activity(
            'approve' if approve else 'update',
            'shift_close',
            str(row.id),
            details=f"{'Approved edit' if approve else 'Locked'} Shift #{row.shift_number} ({row.shift_date})",
        )
    except Exception:
        pass
    return jsonify({'success': True, 'shift': row.to_dict()})


@shift_close_bp.route('/<int:shift_id>/comment', methods=['POST'])
def add_shift_comment(shift_id):
    _bind_lab()
    if not _user_can_access_day_close():
        return jsonify({'error': 'Permission denied'}), 403

    row = ShiftClose.query.get(shift_id)
    if not row:
        return jsonify({'error': 'Shift close not found.'}), 404

    data = request.get_json(silent=True) or {}
    text_val = str(data.get('text') or '').strip()
    if not text_val:
        return jsonify({'error': 'Comment text is required.'}), 400

    username = session.get('username') or 'user'
    role = 'master' if is_session_master() else (session.get('role') or 'user')
    comments = row.get_comments()
    comments.append({
        'author': username,
        'role': role,
        'text': text_val[:1000],
        'created_at': now_cairo().strftime('%Y-%m-%d %H:%M:%S'),
    })
    row.comments_json = json.dumps(comments, ensure_ascii=False)
    db.session.commit()
    return jsonify({'success': True, 'shift': row.to_dict()})
