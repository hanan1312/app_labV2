import json
from datetime import datetime
from src.models.user import db
from src.utils.timezone import utc_to_cairo


class ShiftClose(db.Model):
    """Per-shift handover reconciliation submitted by an employee ending their shift
    inside the Day Close tab. Compares user-entered drawer/payment totals against
    system-recorded totals, highlights +ve / -ve variances, supports timestamped
    explanation comments, and locks user edits until an Admin/Master approves."""
    __tablename__ = 'shift_closes'

    id = db.Column(db.Integer, primary_key=True)
    shift_date = db.Column(db.String(20), nullable=False, index=True)  # YYYY-MM-DD (Cairo)
    shift_number = db.Column(db.Integer, default=1, nullable=False)
    shift_started_at = db.Column(db.String(32), default='')            # YYYY-MM-DD HH:MM:SS (Cairo)
    closed_at = db.Column(db.String(32), default='')                   # YYYY-MM-DD HH:MM:SS (Cairo)

    username = db.Column(db.String(80), nullable=False, index=True)
    user_role = db.Column(db.String(40), default='user')
    handover_to = db.Column(db.String(120), default='')

    # User-entered figures
    entered_cash = db.Column(db.Float, default=0.0)
    entered_visa = db.Column(db.Float, default=0.0)
    entered_wallet = db.Column(db.Float, default=0.0)
    entered_unpaid = db.Column(db.Float, default=0.0)
    entered_shift_payments = db.Column(db.Float, default=0.0)
    entered_total_revenue = db.Column(db.Float, default=0.0)
    entered_total_remaining = db.Column(db.Float, default=0.0)

    # System-calculated figures for the shift window
    system_cash = db.Column(db.Float, default=0.0)
    system_visa = db.Column(db.Float, default=0.0)
    system_wallet = db.Column(db.Float, default=0.0)
    system_other = db.Column(db.Float, default=0.0)
    system_unpaid = db.Column(db.Float, default=0.0)
    system_total_billed = db.Column(db.Float, default=0.0)
    system_total_revenue = db.Column(db.Float, default=0.0)
    system_shift_payments = db.Column(db.Float, default=0.0)
    system_total_remaining = db.Column(db.Float, default=0.0)

    # Lock & Admin edit-approval workflow
    is_locked = db.Column(db.Boolean, default=True)
    edit_requested = db.Column(db.Boolean, default=False)
    edit_request_reason = db.Column(db.Text, default='')
    edit_approved = db.Column(db.Boolean, default=False)
    edit_approved_by = db.Column(db.String(80), default='')
    edit_approved_at = db.Column(db.String(32), default='')
    revision_count = db.Column(db.Integer, default=0)

    # Feedback & variance explanation thread: JSON array of {author, role, text, created_at}
    comments_json = db.Column(db.Text, default='[]')
    # Link to finalized DayCloseRecord once Admin/System closes the day (NULL = active shift)
    day_close_id = db.Column(db.Integer, db.ForeignKey('day_closes.id', ondelete='SET NULL'), nullable=True, index=True)

    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def get_comments(self):
        try:
            parsed = json.loads(self.comments_json or '[]')
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []

    def to_dict(self):
        ec = round(float(self.entered_cash or 0.0), 2)
        ev = round(float(self.entered_visa or 0.0), 2)
        ew = round(float(self.entered_wallet or 0.0), 2)
        eu = round(float(self.entered_unpaid or 0.0), 2)
        ep = round(float(self.entered_shift_payments or 0.0), 2)
        et_rev = round(float(self.entered_total_revenue or (ec + ev + ew)), 2)
        et_rem = round(float(self.entered_total_remaining if self.entered_total_remaining is not None else (et_rev - ep)), 2)

        sc = round(float(self.system_cash or 0.0), 2)
        sv = round(float(self.system_visa or 0.0), 2)
        sw = round(float(self.system_wallet or 0.0), 2)
        so = round(float(self.system_other or 0.0), 2)
        su = round(float(self.system_unpaid or 0.0), 2)
        sp = round(float(self.system_shift_payments or 0.0), 2)
        st_billed = round(float(self.system_total_billed or 0.0), 2)
        st_rev = round(float(self.system_total_revenue or (sc + sv + sw + so)), 2)
        st_rem = round(float(self.system_total_remaining if self.system_total_remaining is not None else (st_rev - sp)), 2)

        diffs = {
            'cash': round(ec - sc, 2),
            'visa': round(ev - sv, 2),
            'wallet': round(ew - sw, 2),
            'unpaid': round(eu - su, 2),
            'shift_payments': round(ep - sp, 2),
            'total_revenue': round(et_rev - st_rev, 2),
            'total_remaining': round(et_rem - st_rem, 2),
        }

        return {
            'id': self.id,
            'shift_date': self.shift_date,
            'shift_number': int(self.shift_number or 1),
            'shift_started_at': self.shift_started_at or '',
            'closed_at': self.closed_at or '',
            'username': self.username or '',
            'user_role': self.user_role or 'user',
            'handover_to': self.handover_to or '',
            'user_entered': {
                'cash': ec,
                'visa': ev,
                'wallet': ew,
                'unpaid': eu,
                'shift_payments': ep,
                'total_revenue': et_rev,
                'total_remaining': et_rem,
            },
            'system_summary': {
                'cash': sc,
                'visa': sv,
                'wallet': sw,
                'other': so,
                'unpaid': su,
                'shift_payments': sp,
                'total_billed': st_billed,
                'total_revenue': st_rev,
                'total_remaining': st_rem,
            },
            'differences': diffs,
            'has_difference': any(abs(v) >= 0.01 for k, v in diffs.items() if k in ('cash', 'visa', 'wallet', 'total_remaining')),
            'is_locked': True if self.is_locked is None else bool(self.is_locked),
            'edit_requested': bool(self.edit_requested),
            'edit_request_reason': self.edit_request_reason or '',
            'edit_approved': bool(self.edit_approved),
            'edit_approved_by': self.edit_approved_by or '',
            'edit_approved_at': self.edit_approved_at or '',
            'revision_count': int(self.revision_count or 0),
            'comments': self.get_comments(),
            'day_close_id': self.day_close_id,
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }


class DayCloseRecord(db.Model):
    """End-of-day consolidated reconciliation created either manually by Admin ('Close Day')
    or automatically at the Admin-configured end-of-day time. Rolls up all open ShiftClose
    entries, compares total shift-entered figures vs system figures, captures tests done,
    referrals, and delivered lab-to-lab records, and resets the upper active-shifts table."""
    __tablename__ = 'day_closes'

    id = db.Column(db.Integer, primary_key=True)
    close_date = db.Column(db.String(20), nullable=False, index=True)  # YYYY-MM-DD (Cairo)
    closed_at = db.Column(db.String(32), nullable=False)               # YYYY-MM-DD HH:MM:SS (Cairo)
    closed_by = db.Column(db.String(80), default='admin')
    is_auto = db.Column(db.Boolean, default=False)
    window_start = db.Column(db.String(32), default='')
    window_end = db.Column(db.String(32), default='')
    shifts_count = db.Column(db.Integer, default=0)

    # Summed from shifts included in this Day Close
    shifts_cash = db.Column(db.Float, default=0.0)
    shifts_visa = db.Column(db.Float, default=0.0)
    shifts_wallet = db.Column(db.Float, default=0.0)
    shifts_unpaid = db.Column(db.Float, default=0.0)
    shifts_payments = db.Column(db.Float, default=0.0)
    shifts_total_revenue = db.Column(db.Float, default=0.0)
    shifts_total_remaining = db.Column(db.Float, default=0.0)

    # Summed from system transactions & payments for the same window
    system_cash = db.Column(db.Float, default=0.0)
    system_visa = db.Column(db.Float, default=0.0)
    system_wallet = db.Column(db.Float, default=0.0)
    system_other = db.Column(db.Float, default=0.0)
    system_unpaid = db.Column(db.Float, default=0.0)
    system_payments = db.Column(db.Float, default=0.0)
    system_total_billed = db.Column(db.Float, default=0.0)
    system_total_revenue = db.Column(db.Float, default=0.0)
    system_total_remaining = db.Column(db.Float, default=0.0)

    # Operational stats
    tests_done_count = db.Column(db.Integer, default=0)
    visits_count = db.Column(db.Integer, default=0)
    referrals_count = db.Column(db.Integer, default=0)
    delivered_lab_to_lab_count = db.Column(db.Integer, default=0)

    # Immutable snapshots stored for expandable cards & printing
    referrals_json = db.Column(db.Text, default='[]')
    delivered_lab_to_lab_json = db.Column(db.Text, default='[]')
    shifts_snapshot_json = db.Column(db.Text, default='[]')

    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    @staticmethod
    def _parse_json_list(raw):
        try:
            v = json.loads(raw or '[]')
            return v if isinstance(v, list) else []
        except Exception:
            return []

    def to_dict(self):
        sh_cash = round(float(self.shifts_cash or 0.0), 2)
        sh_visa = round(float(self.shifts_visa or 0.0), 2)
        sh_wallet = round(float(self.shifts_wallet or 0.0), 2)
        sh_unpaid = round(float(self.shifts_unpaid or 0.0), 2)
        sh_pay = round(float(self.shifts_payments or 0.0), 2)
        sh_rev = round(float(self.shifts_total_revenue or (sh_cash + sh_visa + sh_wallet)), 2)
        sh_rem = round(float(self.shifts_total_remaining if self.shifts_total_remaining is not None else (sh_rev - sh_pay)), 2)

        sy_cash = round(float(self.system_cash or 0.0), 2)
        sy_visa = round(float(self.system_visa or 0.0), 2)
        sy_wallet = round(float(self.system_wallet or 0.0), 2)
        sy_other = round(float(self.system_other or 0.0), 2)
        sy_unpaid = round(float(self.system_unpaid or 0.0), 2)
        sy_pay = round(float(self.system_payments or 0.0), 2)
        sy_billed = round(float(self.system_total_billed or 0.0), 2)
        sy_rev = round(float(self.system_total_revenue or (sy_cash + sy_visa + sy_wallet + sy_other)), 2)
        sy_rem = round(float(self.system_total_remaining if self.system_total_remaining is not None else (sy_rev - sy_pay)), 2)

        diffs = {
            'cash': round(sh_cash - sy_cash, 2),
            'visa': round(sh_visa - sy_visa, 2),
            'wallet': round(sh_wallet - sy_wallet, 2),
            'unpaid': round(sh_unpaid - sy_unpaid, 2),
            'shift_payments': round(sh_pay - sy_pay, 2),
            'total_revenue': round(sh_rev - sy_rev, 2),
            'total_remaining': round(sh_rem - sy_rem, 2),
        }

        return {
            'id': self.id,
            'close_date': self.close_date,
            'closed_at': self.closed_at,
            'closed_by': self.closed_by or '',
            'is_auto': bool(self.is_auto),
            'window_start': self.window_start or '',
            'window_end': self.window_end or '',
            'shifts_count': int(self.shifts_count or 0),
            'shifts_summary': {
                'cash': sh_cash,
                'visa': sh_visa,
                'wallet': sh_wallet,
                'unpaid': sh_unpaid,
                'shift_payments': sh_pay,
                'total_revenue': sh_rev,
                'total_remaining': sh_rem,
            },
            'system_summary': {
                'cash': sy_cash,
                'visa': sy_visa,
                'wallet': sy_wallet,
                'other': sy_other,
                'unpaid': sy_unpaid,
                'shift_payments': sy_pay,
                'total_billed': sy_billed,
                'total_revenue': sy_rev,
                'total_remaining': sy_rem,
            },
            'differences': diffs,
            'has_difference': any(abs(v) >= 0.01 for k, v in diffs.items() if k in ('cash', 'visa', 'wallet', 'total_remaining')),
            'tests_done_count': int(self.tests_done_count or 0),
            'visits_count': int(self.visits_count or 0),
            'referrals_count': int(self.referrals_count or 0),
            'delivered_lab_to_lab_count': int(self.delivered_lab_to_lab_count or 0),
            'referrals': self._parse_json_list(self.referrals_json),
            'delivered_lab_to_lab': self._parse_json_list(self.delivered_lab_to_lab_json),
            'shifts': self._parse_json_list(self.shifts_snapshot_json),
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }
