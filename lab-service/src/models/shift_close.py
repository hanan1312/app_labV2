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
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }
