from flask_sqlalchemy import SQLAlchemy
from werkzeug.security import generate_password_hash, check_password_hash
from datetime import datetime
import json
from src.utils.timezone import utc_to_cairo

db = SQLAlchemy()

DEFAULT_DASHBOARD_CARDS = [
    'all_patients',
    'samples_waiting',
    'collected',
    'finished_results',
    'delivered_results',
]


class Tier(db.Model):
    """Subscription / access tier governing authorised user & admin seat limits per organisation."""
    __tablename__ = 'tiers'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), unique=True, nullable=False)
    max_total_users = db.Column(db.Integer, nullable=False, default=5)
    max_admins = db.Column(db.Integer, nullable=False, default=1)
    max_users = db.Column(db.Integer, nullable=False, default=4)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self, org_count=0):
        return {
            'id': self.id,
            'name': self.name,
            'max_total_users': int(self.max_total_users or 0),
            'max_admins': int(self.max_admins or 0),
            'max_users': int(self.max_users or 0),
            'org_count': int(org_count or 0),
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }


class Organization(db.Model):
    """Organisation scoped under a Tier; contains Admins and staff users up to Tier seat limits."""
    __tablename__ = 'organizations'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(160), unique=True, nullable=False)
    tier_id = db.Column(db.Integer, db.ForeignKey('tiers.id', ondelete='SET NULL'), nullable=True)
    allow_admin_manage_users = db.Column(db.Boolean, default=True)
    created_by = db.Column(db.String(80), default='')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self, tier=None, stats=None):
        t_dict = tier.to_dict() if tier else None
        st = stats or {}
        return {
            'id': self.id,
            'name': self.name,
            'tier_id': self.tier_id,
            'tier_name': t_dict['name'] if t_dict else 'No Tier',
            'max_total_users': t_dict['max_total_users'] if t_dict else 0,
            'max_admins': t_dict['max_admins'] if t_dict else 0,
            'max_users': t_dict['max_users'] if t_dict else 0,
            'allow_admin_manage_users': True if self.allow_admin_manage_users is None else bool(self.allow_admin_manage_users),
            'created_by': self.created_by or '',
            'user_count': int(st.get('total', 0)),
            'admin_count': int(st.get('admins', 0)),
            'regular_user_count': int(st.get('users', 0)),
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
        }


class User(db.Model):
    __tablename__ = 'users'
    
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False)
    email = db.Column(db.String(120), unique=True, nullable=False)
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), nullable=False, default='user')  # primary role ('admin' or role name)
    roles_csv = db.Column(db.Text, default='')                        # multi-role support (comma-separated role names)
    organization_id = db.Column(db.Integer, db.ForeignKey('organizations.id', ondelete='SET NULL'), nullable=True)
    assigned_admin_id = db.Column(db.Integer, db.ForeignKey('users.id', ondelete='SET NULL'), nullable=True)
    avatar_url = db.Column(db.Text, default='')
    theme_preference = db.Column(db.String(40), default='')
    is_active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    last_login = db.Column(db.DateTime)
    must_change_password = db.Column(db.Boolean, default=False)
    recovery_pending = db.Column(db.Boolean, default=False)
    password_changed_at = db.Column(db.DateTime, default=datetime.utcnow)
    employee_id = db.Column(db.Integer, db.ForeignKey('employees.id', ondelete='SET NULL'), nullable=True)
    failed_login_attempts = db.Column(db.Integer, default=0)
    locked_until = db.Column(db.DateTime, nullable=True)
    exempt_from_session_policy = db.Column(db.Boolean, default=False)
    # permissions used to live here as a comma-separated string; now in user_permissions
    # (see src/models/junctions.py) — DEFAULT_PERMISSIONS there replaces this column's default=.

    def get_roles_list(self):
        raw = (self.roles_csv or '').strip()
        if raw:
            seen = []
            for r in raw.split(','):
                name = r.strip()
                if name and name not in seen:
                    seen.append(name)
            if seen:
                return seen
        return [self.role] if self.role else ['user']

    def set_password(self, password):
        """Set password hash"""
        self.password_hash = generate_password_hash(password)
        self.password_changed_at = datetime.utcnow()
    
    def check_password(self, password):
        """Check if provided password matches hash"""
        return check_password_hash(self.password_hash, password)
    
    def is_admin(self):
        """Check if user is admin"""
        return self.role == 'admin' or 'admin' in [r.lower() for r in self.get_roles_list()]

    def __repr__(self):
        return f'<User {self.username}>'

    def to_dict(self):
        roles = self.get_roles_list()
        return {
            'id': self.id,
            'username': self.username,
            'email': self.email,
            'role': self.role,
            'roles': roles,
            'organization_id': self.organization_id,
            'assigned_admin_id': self.assigned_admin_id,
            'avatar_url': self.avatar_url or '',
            'is_active': self.is_active,
            'exempt_from_session_policy': bool(self.exempt_from_session_policy),
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
            'last_login': utc_to_cairo(self.last_login).isoformat() if self.last_login else None
        }

class PasswordResetRequest(db.Model):
    __tablename__ = 'password_reset_requests'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id', ondelete='CASCADE'), nullable=False)
    username = db.Column(db.String(80), nullable=False)
    status = db.Column(db.String(30), default='pending')  # pending | email_sent | temp_password_set | completed
    reset_token = db.Column(db.String(120), unique=True, nullable=True)
    token_expires_at = db.Column(db.DateTime, nullable=True)
    handled_by = db.Column(db.String(80), nullable=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

class FinancialABTest(db.Model):
    __tablename__ = 'financial_ab_tests'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(200), nullable=False)
    target_type = db.Column(db.String(30), default='test')  # test | bundle | physician
    target_name = db.Column(db.String(200), nullable=False)
    control_discount_pct = db.Column(db.Float, default=0.0)
    control_fraction_discount = db.Column(db.Float, default=0.0)
    variant_discount_pct = db.Column(db.Float, default=15.0)
    variant_fraction_discount = db.Column(db.Float, default=0.0)
    start_date = db.Column(db.String(20), nullable=False)
    end_date = db.Column(db.String(20), nullable=True)
    status = db.Column(db.String(20), default='running')  # draft | running | completed
    notes = db.Column(db.Text, default='')
    created_by = db.Column(db.String(100), default='')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)


class SuspendedReportDelivery(db.Model):
    """Queue of patient report deliveries suspended due to internet/gateway interruption.
    Automatically flushed once connectivity returns, notifying Admins and authorized users."""
    __tablename__ = 'suspended_report_deliveries'
    id = db.Column(db.Integer, primary_key=True)
    visit_id = db.Column(db.Integer, db.ForeignKey('patient_visits.id'), nullable=False, index=True)
    visit_code = db.Column(db.String(100), default='')
    patient_id = db.Column(db.Integer, nullable=True)
    patient_name = db.Column(db.String(255), default='')
    phone = db.Column(db.String(80), nullable=False)
    method = db.Column(db.String(20), default='whatsapp')
    message = db.Column(db.Text, nullable=False)
    pdf_url = db.Column(db.Text, nullable=True)
    pdf_urls_json = db.Column(db.Text, nullable=True)
    status = db.Column(db.String(20), default='suspended')  # suspended | sent
    attempts = db.Column(db.Integer, default=1)
    last_error = db.Column(db.Text, default='')
    created_by = db.Column(db.String(100), default='')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    sent_at = db.Column(db.DateTime, nullable=True)


class Physician(db.Model):
    """Referring physician directory synced across test booking, dashboard, transactions,
    statistics, reports, day close, and financial recommendations."""
    __tablename__ = 'physicians'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(150), unique=True, nullable=False)
    specialty = db.Column(db.String(120), default='')
    phone = db.Column(db.String(40), default='')
    email = db.Column(db.String(150), default='')
    clinic_hospital = db.Column(db.String(200), default='')
    discount_rate = db.Column(db.Float, default=0.0)
    potential_tests = db.Column(db.Text, default='')
    notes = db.Column(db.Text, default='')
    is_active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        raw_pt = (self.potential_tests or '').strip()
        pt_list = [x.strip() for x in raw_pt.split(',') if x.strip()] if raw_pt else []
        return {
            'id': self.id,
            'name': self.name,
            'specialty': self.specialty or '',
            'phone': self.phone or '',
            'email': self.email or '',
            'clinic_hospital': self.clinic_hospital or '',
            'discount_rate': float(self.discount_rate or 0.0),
            'potential_tests': pt_list,
            'notes': self.notes or '',
            'is_active': bool(self.is_active),
            'created_at': utc_to_cairo(self.created_at).isoformat() if self.created_at else None,
            'updated_at': utc_to_cairo(self.updated_at).isoformat() if self.updated_at else None,
        }


class AdminNotification(db.Model):
    __tablename__ = 'admin_notifications'
    id = db.Column(db.Integer, primary_key=True)
    message = db.Column(db.String(300), nullable=False)
    type = db.Column(db.String(20), default='info')  # info | success | danger
    target_tab = db.Column(db.String(60), default='security')
    permission = db.Column(db.String(60), default='security')
    action = db.Column(db.String(300), default='')
    is_read = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

class LabTest(db.Model):
    __tablename__ = 'lab_tests'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(255), nullable=False)
    sample_type = db.Column(db.String(100), default="Unspecified")
    price = db.Column(db.Float, nullable=False)
    # Price & parameters freeze after initial save — non-admins must request Admin approval to edit
    is_locked = db.Column(db.Boolean, default=True)
    edit_requested = db.Column(db.Boolean, default=False)
    edit_requested_by = db.Column(db.String(80), default='')
    edit_request_reason = db.Column(db.Text, default='')
    edit_approved = db.Column(db.Boolean, default=False)
    edit_approved_by = db.Column(db.String(80), default='')
    edit_approved_at = db.Column(db.String(32), default='')

    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'sample_type': self.sample_type or 'Unspecified',
            'price': float(self.price or 0.0),
            'is_locked': True if self.is_locked is None else bool(self.is_locked),
            'edit_requested': bool(self.edit_requested),
            'edit_requested_by': self.edit_requested_by or '',
            'edit_request_reason': self.edit_request_reason or '',
            'edit_approved': bool(self.edit_approved),
            'edit_approved_by': self.edit_approved_by or '',
            'edit_approved_at': self.edit_approved_at or '',
        }
    

class TransactionList(db.Model):
    __tablename__ = 'transactions_list'
    id = db.Column(db.Integer, primary_key=True)
    transaction_id = db.Column(db.String(100), unique=True, nullable=False)
    patient_id = db.Column(db.Integer, nullable=False)
    patient_name = db.Column(db.String(255))
    patient_phone = db.Column(db.String(50))
    date = db.Column(db.String(100))
    # tests/prices used to live here as JSON strings; now in transaction_line_items
    # (see src/models/junctions.py, get_transaction_test_names())
    total_price = db.Column(db.Float)
    discount_percentage = db.Column(db.Integer)
    # Flat money discount (EGP) subtracted in addition to percentage discount
    fraction_discount = db.Column(db.Float, default=0.0)
    payment_method = db.Column(db.String(50))
    final_payment = db.Column(db.Float)
    # Partial payment tracking — amount_paid defaults to final_payment (fully paid) when
    # omitted; remaining_fees is always server-computed, never trusted from the client.
    amount_paid = db.Column(db.Float)
    remaining_fees = db.Column(db.Float, default=0)


class PatientVisit(db.Model):
    __tablename__ = 'patient_visits'
    id = db.Column(db.Integer, primary_key=True)
    patient_id = db.Column(db.Integer, db.ForeignKey('clients.id'))
    patient_name = db.Column(db.String(255))
    visit_id = db.Column(db.String(100), unique=True) # Date+Time+PID
    date = db.Column(db.String(100))
    status = db.Column(db.String(50), default='pending') # pending, collected, delivered_link, delivered_hard
    referred_by = db.Column(db.String(200), default='Self')  # shown on the generated report
    # Results-approval workflow (independent of `status` above, which already carries
    # delivery-state values other code branches on) — NULL for every visit predating this
    # feature, or one not yet complete; 'not_required'/'pending_approval' set once complete,
    # depending on LabConfig.require_results_approval at that moment; 'approved' once a
    # permitted user clears it via Test Results > Check (see /api/visits/approve).
    approval_status = db.Column(db.String(20))
    approved_by = db.Column(db.String(100))  # session username/master id — no real User row to FK for master_* sessions
    approved_at = db.Column(db.DateTime)
    # Latest process timestamp in Cairo wall-clock 'YYYY-MM-DD HH:MM:SS' (updated whenever a
    # sample is collected, results entered, PDF uploaded, approved, or resent) so an older
    # record rises to the front of Dashboard tables with the exact time the latest process occurred.
    last_activity_at = db.Column(db.String(100))
    # test_names/report_url used to live here (JSON string / comma-separated paths); now in
    # visit_tests/visit_reports (see src/models/junctions.py, get_visit_test_names()/get_visit_report_url())

    def touch_activity(self, timestamp=None):
        """Record the latest Cairo date+time a process occurred on this visit."""
        from src.utils.timezone import now_cairo
        self.last_activity_at = timestamp or now_cairo().strftime('%Y-%m-%d %H:%M:%S')


class WarehouseItem(db.Model):
    __tablename__ = 'warehouse_items'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(150), nullable=False)
    category = db.Column(db.String(50), nullable=False)
    quantity = db.Column(db.Integer, default=0)
    critical_level = db.Column(db.Integer, default=5) # <--- NEW FIELD
    unit = db.Column(db.String(50), nullable=True)
    # Packaging & per-bottle/sub-unit barcode consumption metadata (optional; defaults keep legacy items untouched)
    sub_unit_type = db.Column(db.String(50), default='')           # e.g. 'bottles', 'vials', 'tubes'
    sub_units_per_box = db.Column(db.Integer, default=1)           # e.g. 12 bottles per box
    package_unit = db.Column(db.String(50), default='')            # e.g. 'Litre', 'L', 'kg'
    sub_unit_total_amount = db.Column(db.Float, default=0.0)       # e.g. 1000.0 (ml per bottle)
    consumption_unit = db.Column(db.String(50), default='')        # e.g. 'ml', 'g', 'tests'
    amount_per_scan = db.Column(db.Float, default=0.0)             # e.g. 10.0 ml deducted per bottle scan (editable by Admin anytime)
    updated_at = db.Column(db.DateTime, default=db.func.current_timestamp(), onupdate=db.func.current_timestamp())

# NEW TABLE FOR BILLS
class WarehouseBill(db.Model):
    __tablename__ = 'warehouse_bills'
    id = db.Column(db.Integer, primary_key=True)
    order_id = db.Column(db.String(50), unique=True, nullable=False)
    item_id = db.Column(db.Integer, db.ForeignKey('warehouse_items.id'), nullable=False)
    item_name = db.Column(db.String(150))
    present_stock = db.Column(db.Integer)
    ordered_stock = db.Column(db.Integer)
    unit = db.Column(db.String(50))
    price_per_unit = db.Column(db.Float)
    total_price = db.Column(db.Float)
    category = db.Column(db.String(50))
    user = db.Column(db.String(100))
    date_time = db.Column(db.String(50))
    status = db.Column(db.String(20), default='demanded') # demanded, ordered, delivered
    # Groups multiple bills created together via the "New Bill" bulk-ordering flow so
    # they display/print as one record; NULL for the older single-item quick-order flow
    # (openNewBillModal), which still creates a single standalone bill.
    work_order_id = db.Column(db.String(50), nullable=True)


# Warehouse "Work Order": issuing/using up stock (as opposed to WarehouseBill, which is
# stock coming IN via purchase). One row per item, grouped by a shared work_order_id — same
# flat, no-separate-header-row shape as WarehouseBill's bulk-order grouping.
#
# Lifecycle (status): 'requested' (created, stock untouched) -> 'approved' (admin sign-off,
# still untouched) -> 'completed' (quantity_fulfilled reached quantity via barcode scans) or
# 'rejected' (admin declined, no stock effect ever). Stock is only ever decremented one unit
# at a time, via a successful scan against a WarehouseBatch (see /work-orders/<id>/scan in
# main.py) — never at creation/approval time.
class WarehouseWorkOrder(db.Model):
    __tablename__ = 'warehouse_work_orders'
    id = db.Column(db.Integer, primary_key=True)
    work_order_id = db.Column(db.String(50), nullable=False)
    item_id = db.Column(db.Integer, db.ForeignKey('warehouse_items.id'), nullable=False)
    item_name = db.Column(db.String(150))
    quantity = db.Column(db.Integer)
    unit = db.Column(db.String(50))
    category = db.Column(db.String(50))
    user = db.Column(db.String(100))
    date_time = db.Column(db.String(50))
    status = db.Column(db.String(20), default='requested')
    quantity_fulfilled = db.Column(db.Integer, default=0)
    approved_by = db.Column(db.String(100), nullable=True)
    approved_at = db.Column(db.DateTime, nullable=True)


# A physical delivery batch of a WarehouseItem, received via the "Receive into Warehouse"
# step (see /warehouse/bills/<id>/receive in main.py) once its bill is marked delivered.
# This is the unit expiry-dates and barcodes attach to — WarehouseItem.quantity is just the
# aggregate total across all of an item's active batches. "Expired" is deliberately NOT a
# stored status: it's derived as (status=='active' and expiry_date < today), computed at
# query time, so it can never go stale the way a stored flag would without a nightly job.
class WarehouseBatch(db.Model):
    __tablename__ = 'warehouse_batches'
    id = db.Column(db.Integer, primary_key=True)
    item_id = db.Column(db.Integer, db.ForeignKey('warehouse_items.id'), nullable=False)
    bill_id = db.Column(db.Integer, db.ForeignKey('warehouse_bills.id'), nullable=True)
    item_name = db.Column(db.String(150))
    unit = db.Column(db.String(50))
    category = db.Column(db.String(50))
    barcode = db.Column(db.String(64), unique=True, nullable=False)
    expiry_date = db.Column(db.Date, nullable=False)
    quantity_received = db.Column(db.Integer, nullable=False)
    quantity_remaining = db.Column(db.Integer, nullable=False)
    status = db.Column(db.String(20), nullable=False, default='active')  # active, exhausted, disposed
    received_by = db.Column(db.String(100))
    received_at = db.Column(db.DateTime, default=db.func.current_timestamp())
    disposed_by = db.Column(db.String(100), nullable=True)
    disposed_at = db.Column(db.DateTime, nullable=True)
    disposal_reason = db.Column(db.String(255), nullable=True)
    # Box & sub-unit (bottle) barcode tracking fields
    sub_unit_type = db.Column(db.String(50), default='')
    package_unit = db.Column(db.String(50), default='')
    sub_unit_total_amount = db.Column(db.Float, default=0.0)
    consumption_unit = db.Column(db.String(50), default='')
    sub_units_total = db.Column(db.Integer, default=0)             # e.g. 12 bottles in this box (0 = legacy simple batch)
    sub_units_remaining = db.Column(db.Integer, default=0)         # decrements 1 per box barcode scan until 0 -> box exhausted
    scans_count = db.Column(db.Integer, default=0)
    box_label = db.Column(db.String(50), default='')               # e.g. 'Box 1/2'
    finished_at = db.Column(db.DateTime, nullable=True)
    finished_memo = db.Column(db.String(350), nullable=True)


# Individual sub-unit (e.g. Bottle #1..#12) inside a received WarehouseBatch box.
# Each sub-unit gets its own unique barcode; every scan deducts the parent item's live
# `amount_per_scan` (e.g. 10 ml) until `remaining_amount` hits 0, expiring the barcode
# with a completion memo and notification to Admins & authorized Warehouse users.
class WarehouseSubUnit(db.Model):
    __tablename__ = 'warehouse_sub_units'
    id = db.Column(db.Integer, primary_key=True)
    batch_id = db.Column(db.Integer, db.ForeignKey('warehouse_batches.id'), nullable=False)
    item_id = db.Column(db.Integer, db.ForeignKey('warehouse_items.id'), nullable=False)
    unit_index = db.Column(db.Integer, nullable=False)             # 1..sub_units_total
    barcode = db.Column(db.String(80), unique=True, nullable=False)
    sub_unit_type = db.Column(db.String(50), default='')
    package_unit = db.Column(db.String(50), default='')
    total_amount = db.Column(db.Float, nullable=False, default=0.0)
    remaining_amount = db.Column(db.Float, nullable=False, default=0.0)
    consumption_unit = db.Column(db.String(50), default='')
    scans_count = db.Column(db.Integer, nullable=False, default=0)
    last_amount_per_scan = db.Column(db.Float, nullable=True)
    status = db.Column(db.String(20), nullable=False, default='active')  # active, exhausted, disposed
    expiry_date = db.Column(db.Date, nullable=False)
    last_scanned_by = db.Column(db.String(100), nullable=True)
    last_scanned_at = db.Column(db.DateTime, nullable=True)
    finished_at = db.Column(db.DateTime, nullable=True)
    finished_memo = db.Column(db.String(350), nullable=True)
    created_at = db.Column(db.DateTime, default=db.func.current_timestamp())


# Per-scan audit trail for work-order fulfillment — separate from
# WarehouseWorkOrder.quantity_fulfilled (the fast "how far along" counter updated in lockstep)
# so every individual scan (who, when, whether it broke FEFO order) stays inspectable.
class WarehouseWorkOrderScan(db.Model):
    __tablename__ = 'warehouse_work_order_scans'
    id = db.Column(db.Integer, primary_key=True)
    work_order_line_id = db.Column(db.Integer, db.ForeignKey('warehouse_work_orders.id'), nullable=False)
    batch_id = db.Column(db.Integer, db.ForeignKey('warehouse_batches.id'), nullable=False)
    scanned_by = db.Column(db.String(100))
    scanned_at = db.Column(db.DateTime, default=db.func.current_timestamp())
    fefo_violation = db.Column(db.Boolean, default=False)


class Employee(db.Model):
    __tablename__ = 'employees'
    
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(100), nullable=False)
    role = db.Column(db.String(50), nullable=False) # e.g., Pathologist, Phlebotomist, Secretary
    phone = db.Column(db.String(20))
    email = db.Column(db.String(100), nullable=True)
    salary = db.Column(db.Float, default=0.0)
    status = db.Column(db.String(20), default='Active') # Active, On Leave, Terminated
    join_date = db.Column(db.DateTime, nullable=True)
    username = db.Column(db.String(80), nullable=True)
    fingerprint_device_id = db.Column(db.String(60), nullable=True, index=True)
    photo_path = db.Column(db.Text, nullable=True)  # data: URI or /static path — same convention as LabConfig.logo_path

    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'role': self.role,
            'phone': self.phone,
            'email': self.email,
            'salary': self.salary,
            'status': self.status,
            'join_date': self.join_date.strftime("%Y-%m-%d") if self.join_date else "",
            'username': self.username,
            'fingerprint_device_id': self.fingerprint_device_id or '',
            'photo_path': self.photo_path,
        }


# Money going OUT (bills, rent, ordered services) — the "Payments" tab. Deliberately the
# mirror image of TransactionList (money coming in from patients): flat, no relationships,
# free-text category rather than an enum so the operator isn't blocked by a fixed list.
class Payment(db.Model):
    __tablename__ = 'payments'
    id = db.Column(db.Integer, primary_key=True)
    category = db.Column(db.String(50), nullable=False)  # e.g. "bill", "rent", "service", "supplier", "other"
    description = db.Column(db.String(255), nullable=False)
    amount = db.Column(db.Float, nullable=False)
    paid_to = db.Column(db.String(200))
    payment_method = db.Column(db.String(50))
    payment_date = db.Column(db.String(100))  # "YYYY-MM-DD", same style as TransactionList.date
    notes = db.Column(db.Text)
    created_by = db.Column(db.String(100))
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            'id': self.id,
            'category': self.category,
            'description': self.description,
            'amount': self.amount,
            'paid_to': self.paid_to,
            'payment_method': self.payment_method,
            'payment_date': self.payment_date,
            'notes': self.notes,
            'created_by': self.created_by,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S') if self.created_at else None,
        }


# A sample/test sent out to an external partner lab ("Lab-to-Lab") instead of being run
# in-house — the minimal record Day Close needs to show what's outstanding. Scoped to one
# specific booked test (visit_id + lab_test_id) rather than a whole visit, since only some
# tests on an order are typically the ones that get outsourced.
class LabReferral(db.Model):
    __tablename__ = 'lab_referrals'
    id = db.Column(db.Integer, primary_key=True)
    # Same ondelete convention as VisitTest: gone if the visit itself is deleted, but the
    # test itself can't be deleted while it's ever been referred out (real history).
    visit_id = db.Column(db.Integer, db.ForeignKey('patient_visits.id', ondelete='CASCADE'), nullable=False)
    lab_test_id = db.Column(db.Integer, db.ForeignKey('lab_tests.id', ondelete='RESTRICT'), nullable=False)
    external_lab_name = db.Column(db.String(200), nullable=False)
    sent_date = db.Column(db.String(100))  # "YYYY-MM-DD"
    status = db.Column(db.String(20), nullable=False, default='sent')  # sent, received
    received_date = db.Column(db.String(100))
    reference_no = db.Column(db.String(100))
    notes = db.Column(db.Text)
    created_by = db.Column(db.String(100))
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    # What the external lab charges for running this referred-out test — set at logging time,
    # since that's usually known/quoted up front even though the money doesn't actually leave
    # until fee_payment_status flips to 'paid' (see pay_lab_referral_fee() in main.py, which is
    # what actually creates the linked Payment row below — this column alone never puts
    # anything in the Payments ledger by itself).
    fee = db.Column(db.Float)
    fee_payment_status = db.Column(db.String(20), nullable=False, default='unpaid')  # unpaid, paid
    # Set only once fee_payment_status becomes 'paid' — the Payment row that was created for
    # this fee, kept so it can't accidentally be paid twice and so the two stay traceable to
    # each other. No ondelete: deleting that Payment later (or this referral) is deliberately
    # left as independent history, same as visits/transactions elsewhere in this app.
    payment_id = db.Column(db.Integer, db.ForeignKey('payments.id'), nullable=True)

    def to_dict(self):
        return {
            'id': self.id,
            'visit_id': self.visit_id,
            'lab_test_id': self.lab_test_id,
            'external_lab_name': self.external_lab_name,
            'sent_date': self.sent_date,
            'status': self.status,
            'received_date': self.received_date,
            'reference_no': self.reference_no,
            'notes': self.notes,
            'created_by': self.created_by,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S') if self.created_at else None,
            'fee': self.fee,
            'fee_payment_status': self.fee_payment_status,
            'payment_id': self.payment_id,
        }

class Role(db.Model):
    __tablename__ = 'roles'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(50), unique=True, nullable=False)
    color = db.Column(db.String(20), default='#5cbdb9')
    default_permissions = db.Column(db.Text, default='')  # comma-separated tab/permission keys
    dashboard_cards_json = db.Column(db.Text, default='') # JSON array of ordered visible dashboard card IDs
    role_features_json = db.Column(db.Text, default='')   # JSON object of optional per-role table actions & clickable records
    can_sign_in = db.Column(db.Boolean, default=True)
    is_builtin = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def get_dashboard_cards(self):
        raw = (self.dashboard_cards_json or '').strip()
        if not raw:
            return list(DEFAULT_DASHBOARD_CARDS)
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                valid = [c for c in parsed if c in DEFAULT_DASHBOARD_CARDS]
                # Preserve explicit empty list if master intentionally hid all cards
                return valid
        except Exception:
            pass
        return list(DEFAULT_DASHBOARD_CARDS)

    def get_role_features(self):
        cards = self.get_dashboard_cards()
        perms = {p.strip() for p in (self.default_permissions or '').split(',') if p.strip()}
        is_admin_role = (self.name or '').strip().lower() == 'admin'
        supports_patients = is_admin_role or ('all_patients' in cards) or ('clients' in perms)
        defaults = {
            'can_new_order_action': supports_patients,
            'can_edit_patient_action': supports_patients,
            'clickable_patient_records': supports_patients,
            'clickable_dashboard_cards': list(cards) if supports_patients else [],
        }
        raw = (self.role_features_json or '').strip()
        if not raw:
            return defaults
        try:
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return defaults
            raw_cards = parsed.get('clickable_dashboard_cards')
            if isinstance(raw_cards, list):
                clickable_cards = [c for c in raw_cards if c in DEFAULT_DASHBOARD_CARDS]
            else:
                clickable_cards = defaults['clickable_dashboard_cards']
            return {
                'can_new_order_action': bool(parsed.get('can_new_order_action', defaults['can_new_order_action'])),
                'can_edit_patient_action': bool(parsed.get('can_edit_patient_action', defaults['can_edit_patient_action'])),
                'clickable_patient_records': bool(parsed.get('clickable_patient_records', defaults['clickable_patient_records'])),
                'clickable_dashboard_cards': clickable_cards,
            }
        except Exception:
            return defaults

    def to_dict(self, user_count=0):
        return {
            'id': self.id,
            'name': self.name,
            'color': self.color or '#5cbdb9',
            'default_permissions': self.default_permissions or '',
            'dashboard_cards': self.get_dashboard_cards(),
            'role_features': self.get_role_features(),
            'can_sign_in': bool(self.can_sign_in),
            'is_builtin': bool(self.is_builtin),
            'user_count': user_count,
        }

