import os
import re
import sys
import math
from functools import wraps
from sqlalchemy import create_engine, text, event, or_, func
from sqlalchemy.engine import Engine
from datetime import datetime, date, timedelta
import time
import secrets
from dotenv import load_dotenv
from src.models.user import Role, Tier, Organization, DEFAULT_DASHBOARD_CARDS

# Loads .env into os.environ before anything reads config from it (SMTP_* for HR email —
# see src/utils/email_sender.py). A no-op if there's no .env file; never overrides a
# variable that's already set in the real environment (e.g. by PM2's ecosystem config).
load_dotenv()


@event.listens_for(Engine, "connect")
def _enable_sqlite_foreign_keys(dbapi_connection, connection_record):
    """SQLite ignores declared FKs unless enforcement is turned on per-connection."""
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from flask import Flask, send_from_directory, redirect, session, request, jsonify,render_template
from flask_cors import CORS

from config import DevelopmentConfig, ProductionConfig, DB_DIR 
from src.models.user import db, User, LabTest, TransactionList, PatientVisit, WarehouseItem, WarehouseBill,Employee, WarehouseWorkOrder, WarehouseBatch, WarehouseSubUnit, WarehouseWorkOrderScan, Payment, LabReferral, PasswordResetRequest, AdminNotification, FinancialABTest, SuspendedReportDelivery, Physician
from src.models.client import Client
from src.models.test_result import TestResult
from src.models.test_parameter import TestParameterTemplate
from src.models.lab_config import LabConfig, is_login_blocked_for_regular_users
from src.models.audit import ActivityLog
from src.models.attendance import AttendanceSession, AttendancePermission, EmployeeVacation, Holiday, HolidayLoginRequest, FingerprintPunchLog
from src.utils.attendance import compute_attendance_percentage, compute_daily_trend, get_weekly_days_off
# Junction tables (docs/schema_migration_plan.md) — imported so create_all() sees them;
# sync_*/add_* helpers keep them live from the write sites below (Phase 2)
from src.models.junctions import (
    UserPermission, ClientAllergy, VisitTest, VisitReport, VisitReportPage, TransactionLineItem,
    sync_user_permissions, sync_visit_tests, add_visit_reports, sync_transaction_line_items,
    get_visit_test_names, get_visit_report_url, get_transaction_test_names,
    get_completed_test_names,
    DEFAULT_PERMISSIONS,
)
from src.models.test_panel import TestPanel, TestPanelItem
from src.models.camera import LabCamera
from src.models.system_log import SystemLog
from src.models.shift_close import ShiftClose, DayCloseRecord
from src.routes.user import user_bp, admin_required
from src.routes.patient import patient_bp
from src.routes.clinic import clinic_bp
from src.routes.client import client_bp
from src.routes.test_result import test_result_bp
from src.routes.lab import lab_bp
from src.routes.financial import financial_bp
from src.routes.reports import reports_bp, build_report_context
from src.routes.whatsapp import whatsapp_bp, start_suspended_delivery_worker
from src.routes.biometric import biometric_bp
from src.routes.cameras import cameras_bp
from src.routes.system_logs import system_logs_bp
from src.routes.shift_close import shift_close_bp, start_auto_day_close_scheduler
from src.utils.system_logger import init_system_logger, record_system_log
from src.utils.error_handlers import register_error_handlers
from src.utils.audit import (
    log_activity, derive_resource, derive_resource_id, EVENT_TYPE_BY_METHOD,
    GENERIC_LOG_EXCLUDED_PATHS,
)
from src.utils.email_sender import is_email_configured, send_email
from src.utils.gdrive_backup import (
    VALID_FREQUENCIES,
    perform_gdrive_backup,
    start_backup_scheduler,
    test_gdrive_connection,
)
from src.utils.timezone import now_cairo, utc_to_cairo
from src.utils.access_control import (
    RESERVED_URL_PREFIXES,
    check_master_ip_allowed,
    get_client_ip,
    get_role_url_slug,
    is_session_master,
    normalize_ip,
    user_can_pair_whatsapp,
    user_can_view_cameras,
    user_can_confirm_warehouse_bills,
    validate_ip_entries,
)


app = Flask(__name__, static_folder=os.path.join(os.path.dirname(__file__), 'static'))

# --- CONFIGURATION UPGRADE ---
env = os.environ.get('FLASK_ENV', 'development')
if env == 'production':
    app.config.from_object(ProductionConfig)
else:
    app.config.from_object(DevelopmentConfig)

# SECRET_KEY comes from Config (env var SECRET_KEY, falling back to a dev-only default) —
# it used to be hardcoded here unconditionally, silently discarding any env-configured key.
# -----------------------------

CORS(app, supports_credentials=True)
register_error_handlers(app)

app.register_blueprint(user_bp, url_prefix='/api/auth')
app.register_blueprint(patient_bp, url_prefix='/api')
app.register_blueprint(clinic_bp, url_prefix='/api')
app.register_blueprint(client_bp, url_prefix='/api')
app.register_blueprint(test_result_bp, url_prefix='/api')
app.register_blueprint(lab_bp, url_prefix='/api')
app.register_blueprint(financial_bp, url_prefix='/api/financial')
app.register_blueprint(reports_bp, url_prefix='/api')
app.register_blueprint(whatsapp_bp, url_prefix='/api/whatsapp')
app.register_blueprint(biometric_bp)
app.register_blueprint(cameras_bp)
app.register_blueprint(system_logs_bp)
app.register_blueprint(shift_close_bp)

db.init_app(app)

# --- DYNAMIC DATABASE ENGINES ---
with app.app_context():
    # Fetch URIs
    clinic_uri = app.config.get('SQLALCHEMY_DATABASE_URI')
    lab_db_path = os.path.join(DB_DIR, 'app.db').replace('\\', '/')
    lab_uri = f"sqlite:///{lab_db_path}"
    
    # Store engines globally so our interceptor can access them
    app.clinic_engine = create_engine(clinic_uri)
    app.lab_engine = create_engine(lab_uri)
    for engine in [app.lab_engine, app.clinic_engine]:
        # One statement per try/except — bundling these in a single try meant the first
        # already-applied ALTER (almost always "employee.username" on any DB that had already
        # been migrated once) raised immediately and skipped every statement after it. In
        # practice this meant force_logout_time/idle_logout_timeout were NEVER added past the
        # very first run on a given database, silently: LabConfig has no db.Column for them
        # either (fixed separately in src/models/lab_config.py), so nothing ever surfaced the
        # missing columns until something tried to query them directly.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE employees ADD COLUMN username VARCHAR(80)",
            "ALTER TABLE lab_config ADD COLUMN force_logout_time VARCHAR(10)",
            "ALTER TABLE lab_config ADD COLUMN idle_logout_timeout INTEGER DEFAULT 0",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        for statement in [
            "ALTER TABLE users ADD COLUMN must_change_password BOOLEAN DEFAULT 0",
            "ALTER TABLE users ADD COLUMN recovery_pending BOOLEAN DEFAULT 0",
            "ALTER TABLE users ADD COLUMN theme_preference VARCHAR(40) DEFAULT ''",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Structured results-entry feature — one statement per try/except (unlike the block
        # above, where the first failure skips every later ALTER on an already-migrated db).
        db.session.bind = engine
        for statement in [
            "ALTER TABLE test_results ADD COLUMN visit_id INTEGER REFERENCES patient_visits(id)",
            "ALTER TABLE test_results ADD COLUMN lab_test_id INTEGER REFERENCES lab_tests(id)",
            "ALTER TABLE patient_visits ADD COLUMN referred_by VARCHAR(200) DEFAULT 'Self'",
            "ALTER TABLE lab_config ADD COLUMN lab_email VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN doctor_qualification VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN doctor_reg_no VARCHAR(100)",
            "ALTER TABLE lab_config ADD COLUMN tech_name VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN tech_qualification VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN tech_institute VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN social_facebook VARCHAR(300)",
            "ALTER TABLE lab_config ADD COLUMN social_instagram VARCHAR(300)",
            "ALTER TABLE lab_config ADD COLUMN social_twitter VARCHAR(300)",
            "ALTER TABLE lab_config ADD COLUMN report_footer_note TEXT",
            "ALTER TABLE lab_config ADD COLUMN login_resume_time VARCHAR(10)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # New table for the results-entry feature — restricted to just this table so it can
        # never touch any existing one.
        db.Model.metadata.create_all(bind=engine, tables=[TestParameterTemplate.__table__])
        # New table for the Warehouse "Work Order" (stock-issuing) feature — same
        # restricted-to-just-this-table approach.
        db.Model.metadata.create_all(bind=engine, tables=[WarehouseWorkOrder.__table__])
        # New table for the activity/audit log.
        db.Model.metadata.create_all(bind=engine, tables=[ActivityLog.__table__])
        # New tables for warehouse batch/expiry tracking and per-scan fulfillment audit.
        db.Model.metadata.create_all(bind=engine, tables=[WarehouseBatch.__table__])
        db.Model.metadata.create_all(bind=engine, tables=[WarehouseSubUnit.__table__])
        db.Model.metadata.create_all(bind=engine, tables=[WarehouseWorkOrderScan.__table__])

        # Box & per-bottle/sub-unit barcode consumption tracking columns on warehouse_items & warehouse_batches.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE warehouse_items ADD COLUMN sub_unit_type VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_items ADD COLUMN sub_units_per_box INTEGER DEFAULT 1",
            "ALTER TABLE warehouse_items ADD COLUMN package_unit VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_items ADD COLUMN sub_unit_total_amount FLOAT DEFAULT 0",
            "ALTER TABLE warehouse_items ADD COLUMN consumption_unit VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_items ADD COLUMN amount_per_scan FLOAT DEFAULT 0",
            "ALTER TABLE warehouse_batches ADD COLUMN sub_unit_type VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_batches ADD COLUMN package_unit VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_batches ADD COLUMN sub_unit_total_amount FLOAT DEFAULT 0",
            "ALTER TABLE warehouse_batches ADD COLUMN consumption_unit VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_batches ADD COLUMN sub_units_total INTEGER DEFAULT 0",
            "ALTER TABLE warehouse_batches ADD COLUMN sub_units_remaining INTEGER DEFAULT 0",
            "ALTER TABLE warehouse_batches ADD COLUMN scans_count INTEGER DEFAULT 0",
            "ALTER TABLE warehouse_batches ADD COLUMN box_label VARCHAR(50) DEFAULT ''",
            "ALTER TABLE warehouse_batches ADD COLUMN finished_at DATETIME",
            "ALTER TABLE warehouse_batches ADD COLUMN finished_memo VARCHAR(350)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Report enhancements — pathologist signature, gender-specific reference ranges,
        # per-test comments/page-layout, and test panels/physician-name filtering.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN signature_path TEXT",
            "ALTER TABLE test_parameter_templates ADD COLUMN gender_specific BOOLEAN DEFAULT 0",
            "ALTER TABLE test_parameter_templates ADD COLUMN ref_low_male FLOAT",
            "ALTER TABLE test_parameter_templates ADD COLUMN ref_high_male FLOAT",
            "ALTER TABLE test_parameter_templates ADD COLUMN ref_low_female FLOAT",
            "ALTER TABLE test_parameter_templates ADD COLUMN ref_high_female FLOAT",
            "ALTER TABLE visit_tests ADD COLUMN comment TEXT",
            "ALTER TABLE visit_tests ADD COLUMN page_number INTEGER",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()
        db.Model.metadata.create_all(bind=engine, tables=[VisitReportPage.__table__])
        db.Model.metadata.create_all(bind=engine, tables=[TestPanel.__table__])
        db.Model.metadata.create_all(bind=engine, tables=[TestPanelItem.__table__])

        # Report/payment refinements round 2 — signature caption, partial payments.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN signature_title VARCHAR(200)",
            "ALTER TABLE transactions_list ADD COLUMN amount_paid FLOAT",
            "ALTER TABLE transactions_list ADD COLUMN remaining_fees FLOAT DEFAULT 0",
            "ALTER TABLE transactions_list ADD COLUMN fraction_discount FLOAT DEFAULT 0",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()
        db.Model.metadata.create_all(bind=engine, tables=[FinancialABTest.__table__])
        # Parameter-to-parameter auto-calculation (e.g. MCV derived from WBC) — see
        # relation_formula in src/models/test_parameter.py.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE test_parameter_templates ADD COLUMN related_template_id INTEGER REFERENCES test_parameter_templates(id)",
            "ALTER TABLE test_parameter_templates ADD COLUMN relation_formula VARCHAR(300)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # One-time reformat: this feature originally supported only a single dependency, via
        # a related_template_id FK column plus a formula using a bare "X" placeholder for that
        # one parameter's value. It was replaced with a multi-parameter model where each
        # referenced parameter is embedded directly in the formula as a stable "{id}" token
        # (e.g. "{55} / {56} * 10", see relation_formula's docstring) — so any row saved under
        # the old single-relation model is rewritten in place here. Guarded by "'{' not in
        # formula" so it only ever touches an old-format row once; a formula already containing
        # a token (new-format, or already converted) is left untouched.
        db.session.bind = engine
        try:
            old_format_rows = db.session.execute(text(
                "SELECT id, related_template_id, relation_formula FROM test_parameter_templates "
                "WHERE related_template_id IS NOT NULL AND relation_formula IS NOT NULL")).fetchall()
            for row_id, related_id, formula in old_format_rows:
                if formula and '{' not in formula:
                    new_formula = re.sub(r'(?i)\bx\b', f'{{{related_id}}}', formula)
                    db.session.execute(
                        text("UPDATE test_parameter_templates SET relation_formula = :f WHERE id = :id"),
                        {'f': new_formula, 'id': row_id})
            db.session.commit()
        except Exception:
            db.session.rollback()

        # "Absolute Count" — a second, independently-tracked derived value per parameter (e.g.
        # Absolute Neutrophil Count alongside Neutrophils%) — see absolute_count_formula's
        # docstring in src/models/test_parameter.py.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE test_parameter_templates ADD COLUMN absolute_count_formula VARCHAR(300)",
            "ALTER TABLE test_parameter_templates ADD COLUMN absolute_count_unit VARCHAR(50)",
            "ALTER TABLE test_parameter_templates ADD COLUMN absolute_ref_low FLOAT",
            "ALTER TABLE test_parameter_templates ADD COLUMN absolute_ref_high FLOAT",
            "ALTER TABLE test_results ADD COLUMN absolute_count VARCHAR(100)",
            "ALTER TABLE test_results ADD COLUMN absolute_unit VARCHAR(50)",
            "ALTER TABLE test_results ADD COLUMN absolute_reference_range VARCHAR(100)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Guarded backfill: every transaction that existed before partial payments were
        # possible was, by definition, paid in full — a blind column DEFAULT would instead
        # read as "$0 paid" for every historical transaction. Runs once (amount_paid stays
        # NULL only for rows that predate the ALTER above); any genuinely new partial payment
        # always has amount_paid set explicitly by save_transaction(), so it can never be
        # confused with one of these.
        db.session.bind = engine
        try:
            db.session.execute(text(
                "UPDATE transactions_list SET amount_paid = final_payment WHERE amount_paid IS NULL"))
            db.session.commit()
        except Exception:
            db.session.rollback()

        # Guarded, one-time backfill for the new WarehouseWorkOrder lifecycle columns — NOT
        # folded into the blind per-statement ALTER loops above. Those loops backfill every
        # existing row with the DEFAULT (here, status='requested'), but every work-order row
        # that already existed before this feature was created under the OLD immediate-
        # deduction model — its stock is already gone. Coming back as 'requested' would let an
        # admin "approve" a year-old row and a tech scan against it, double-deducting stock
        # that was already removed at creation time. So: add the columns, then explicitly mark
        # every pre-existing row 'completed' in the same guarded block, before any genuinely
        # new 'requested' row can exist to be confused with one of these.
        db.session.bind = engine
        needs_backfill = False
        try:
            db.session.execute(text("SELECT status FROM warehouse_work_orders LIMIT 1"))
        except Exception:
            db.session.rollback()
            needs_backfill = True

        if needs_backfill:
            try:
                db.session.execute(text("ALTER TABLE warehouse_work_orders ADD COLUMN status VARCHAR(20) DEFAULT 'requested'"))
                db.session.execute(text("ALTER TABLE warehouse_work_orders ADD COLUMN quantity_fulfilled INTEGER DEFAULT 0"))
                db.session.execute(text("ALTER TABLE warehouse_work_orders ADD COLUMN approved_by VARCHAR(100)"))
                db.session.execute(text("ALTER TABLE warehouse_work_orders ADD COLUMN approved_at DATETIME"))
                db.session.execute(text(
                    "UPDATE warehouse_work_orders SET status='completed', quantity_fulfilled=quantity"
                ))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Attendance feature — new LabConfig columns (Pattern A) + brand-new tables
        # (Pattern B, no pre-existing rows to reconcile so no guarded backfill needed).
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN weekly_days_off TEXT DEFAULT '[4]'",
            "ALTER TABLE lab_config ADD COLUMN standard_work_hours_per_day FLOAT DEFAULT 8.0",
            "ALTER TABLE employees ADD COLUMN photo_path TEXT",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Attendance rebuild: the feature originally shipped keyed by username (self-service
        # clock-in), but real employees here mostly have no system login at all (see
        # Employee.username) — rebuilt around employee_id, managed by admin/HR instead of
        # self-service. Safe to drop/recreate outright rather than ALTER+backfill: this
        # shipped only minutes earlier and held no real data yet. Do NOT copy this
        # drop-and-recreate pattern once real attendance data exists — use the guarded
        # ALTER+backfill pattern (see the WarehouseWorkOrder migration above) instead.
        db.session.bind = engine
        for statement in ["DROP TABLE IF EXISTS attendance_sessions",
                           "DROP TABLE IF EXISTS attendance_permission_requests",
                           "DROP TABLE IF EXISTS attendance_permissions",
                           "DROP TABLE IF EXISTS employee_vacations"]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # All four tables MUST be created in a single create_all() call that also includes
        # Employee.__table__ (the FK target) — passing a bare-employee_id-FK table on its own
        # (or batched without Employee alongside it) causes SQLAlchemy's SQLite DDL compiler
        # to silently drop the ON DELETE CASCADE clause for every table after the first one in
        # a given call. Reproduced directly: identical column/FK definitions, only the
        # combination of "target table absent from this create_all()'s tables=[] list" made
        # the clause vanish. Confirmed fixed by including Employee.__table__ here.
        db.Model.metadata.create_all(bind=engine, tables=[
            Employee.__table__, AttendanceSession.__table__, AttendancePermission.__table__,
            EmployeeVacation.__table__, Holiday.__table__,
        ])

        # Report background toggle — DEFAULT 1 so existing labs keep today's actual behavior
        # (the cover image has always been drawn on generated reports whenever one was set)
        # instead of the setting silently switching off for them on upgrade.
        db.session.bind = engine
        try:
            db.session.execute(text("ALTER TABLE lab_config ADD COLUMN show_report_background BOOLEAN DEFAULT 1"))
            db.session.commit()
        except Exception:
            db.session.rollback()

        # Report logo toggle — same DEFAULT-1 reasoning as show_report_background above.
        db.session.bind = engine
        try:
            db.session.execute(text("ALTER TABLE lab_config ADD COLUMN show_logo_on_report BOOLEAN DEFAULT 1"))
            db.session.commit()
        except Exception:
            db.session.rollback()

        # Results-approval workflow — DEFAULT 0 so existing labs keep today's auto-send
        # behavior unchanged on upgrade. New patient_visits columns are brand-new nullable
        # concepts (NULL always meant, and still means, "not applicable/not yet decided"), not
        # a reinterpretation of an existing column, so no backfill is needed.
        db.session.bind = engine
        try:
            db.session.execute(text("ALTER TABLE lab_config ADD COLUMN require_results_approval BOOLEAN DEFAULT 0"))
            db.session.commit()
        except Exception:
            db.session.rollback()

        db.session.bind = engine
        for statement in [
            "ALTER TABLE patient_visits ADD COLUMN approval_status VARCHAR(20)",
            "ALTER TABLE patient_visits ADD COLUMN approved_by VARCHAR(100)",
            "ALTER TABLE patient_visits ADD COLUMN approved_at DATETIME",
            "ALTER TABLE patient_visits ADD COLUMN last_activity_at VARCHAR(100)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # CBC-style report grouping — brand-new nullable columns (see TestParameterTemplate
        # docstring in src/models/test_parameter.py); NULL means "ungrouped/top-level", exactly
        # today's only behavior for every pre-existing row, so no backfill is needed either.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE test_parameter_templates ADD COLUMN category VARCHAR(100)",
            "ALTER TABLE test_parameter_templates ADD COLUMN parent_parameter_id INTEGER REFERENCES test_parameter_templates(id) ON DELETE SET NULL",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Payments tab (money out: bills/rent/ordered services) — brand-new, no FKs, no
        # pre-existing rows to reconcile.
        db.Model.metadata.create_all(bind=engine, tables=[Payment.__table__])

        # Day Close's "Lab-to-Lab" referral log. LabReferral FKs into patient_visits/lab_tests
        # (both pre-existing tables) — per the AttendanceSession precedent above, the FK
        # target tables must be included in the SAME create_all() call or SQLite's DDL
        # compiler silently drops the ON DELETE CASCADE/RESTRICT clauses on the new table;
        # checkfirst (the create_all default) skips the two that already exist.
        db.Model.metadata.create_all(bind=engine, tables=[
            PatientVisit.__table__, LabTest.__table__, LabReferral.__table__,
        ])

        # Lab Referral fee tracking — new nullable columns, DEFAULT 'unpaid' is correct for
        # every pre-existing row too (none of them have ever been paid through this new
        # mechanism, since it didn't exist yet), so no backfill is needed.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_referrals ADD COLUMN fee FLOAT",
            "ALTER TABLE lab_referrals ADD COLUMN fee_payment_status VARCHAR(20) DEFAULT 'unpaid'",
            "ALTER TABLE lab_referrals ADD COLUMN payment_id INTEGER REFERENCES payments(id)",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # SMTP Email settings (Settings -> Email)
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN smtp_provider VARCHAR(30) DEFAULT 'gmail'",
            "ALTER TABLE lab_config ADD COLUMN smtp_host VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN smtp_port INTEGER DEFAULT 587",
            "ALTER TABLE lab_config ADD COLUMN smtp_user VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN smtp_password VARCHAR(300)",
            "ALTER TABLE lab_config ADD COLUMN smtp_from VARCHAR(200)",
            "ALTER TABLE lab_config ADD COLUMN smtp_ssl BOOLEAN DEFAULT 0",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Standalone WhatsApp service settings (WhatsApp tab)
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN wa_service_url VARCHAR(300) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN wa_api_mode VARCHAR(30) DEFAULT 'builtin'",
            "ALTER TABLE lab_config ADD COLUMN wa_pairing_url VARCHAR(400) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN wa_api_key VARCHAR(300) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN wa_center_id VARCHAR(60) DEFAULT 'lab'",
            "ALTER TABLE lab_config ADD COLUMN wa_public_base_url VARCHAR(300) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN wa_message_template TEXT DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN wa_show_custom_msg_in_pairing BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN master_ip_lock_enabled BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN master_ip_lock_mode VARCHAR(20) DEFAULT 'first_ip'",
            "ALTER TABLE lab_config ADD COLUMN master_bound_ip VARCHAR(100) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN master_allowed_ips TEXT DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN master_ip_recovery_applied BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN custom_financial_charts TEXT DEFAULT ''",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # One-time Master IP Lock recovery (clears stale bound IP after dynamic router IP change)
        try:
            db.session.execute(text(
                "UPDATE lab_config "
                "SET master_ip_lock_enabled = 0, master_bound_ip = '', master_ip_recovery_applied = 1 "
                "WHERE COALESCE(master_ip_recovery_applied, 0) = 0"
            ))
            db.session.commit()
        except Exception:
            db.session.rollback()

        # Google Drive Automatic Database Backup settings (Settings -> Database Backup)
        db.session.bind = engine
        for statement in [
            "ALTER TABLE lab_config ADD COLUMN gdrive_backup_enabled BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN gdrive_backup_frequency VARCHAR(20) DEFAULT '24h'",
            "ALTER TABLE lab_config ADD COLUMN gdrive_client_id VARCHAR(300) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_client_secret VARCHAR(300) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_refresh_token TEXT DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_folder_id VARCHAR(200) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_last_backup_at VARCHAR(40) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_last_backup_status VARCHAR(20) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN gdrive_last_backup_message TEXT DEFAULT ''",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        db.session.bind = engine
        for statement in [
            "ALTER TABLE users ADD COLUMN password_changed_at DATETIME",
            "ALTER TABLE users ADD COLUMN employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL",
            "ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER DEFAULT 0",
            "ALTER TABLE users ADD COLUMN locked_until DATETIME",
            "ALTER TABLE lab_config ADD COLUMN pw_min_length INTEGER DEFAULT 6",
            "ALTER TABLE lab_config ADD COLUMN pw_require_letter_number BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN pw_require_mixed_case BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN pw_require_symbol BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN pw_expiry_days INTEGER DEFAULT 0",
            "ALTER TABLE lab_config ADD COLUMN lockout_max_attempts INTEGER DEFAULT 5",
            "ALTER TABLE lab_config ADD COLUMN lockout_duration_minutes INTEGER DEFAULT 5",
            "ALTER TABLE lab_config ADD COLUMN login_notice TEXT DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN show_demo_accounts BOOLEAN DEFAULT 0",
            "ALTER TABLE test_panels ADD COLUMN color VARCHAR(20) DEFAULT '#5cbdb9'",
            "ALTER TABLE users ADD COLUMN exempt_from_session_policy BOOLEAN DEFAULT 0",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        db.Model.metadata.create_all(bind=engine, tables=[Role.__table__])
        for role_stmt in [
            "ALTER TABLE roles ADD COLUMN dashboard_cards_json TEXT DEFAULT ''",
            "ALTER TABLE roles ADD COLUMN role_features_json TEXT DEFAULT ''",
        ]:
            try:
                db.session.execute(text(role_stmt))
                db.session.commit()
            except Exception:
                db.session.rollback()

        # Seed built-in roles ONLY when the roles table is completely empty,
        # so deleting or renaming default roles (e.g. 'user' -> 'tech') persists across restarts.
        if Role.query.count() == 0:
            builtin_roles = [
                ('admin', '#e8c07a', 'dashboard,clients,add-client,physicians,pending-samples,test-results,reports,test-list,price-check,transaction-history,financial-overview,payments,day-close,warehouse,hr-management,statistics,settings,security,activity-log,approve_results,cameras', True),
                ('user', '#5cbdb9', DEFAULT_PERMISSIONS, True),
            ]
            for r_name, r_color, r_perms, r_builtin in builtin_roles:
                db.session.add(Role(
                    name=r_name, color=r_color,
                    default_permissions=r_perms, can_sign_in=True, is_builtin=r_builtin
                ))
            db.session.commit()
        # Requests to these /api/* paths are allowed without a logged-in session — login itself,
        # logout (a no-op if there's no session to clear anyway), and the feature-flag endpoint the
        # frontend needs before it knows whether anyone is logged in.
        db.session.bind = engine
        for statement in [
            "ALTER TABLE users ADD COLUMN must_change_password BOOLEAN DEFAULT 0",
            "ALTER TABLE users ADD COLUMN recovery_pending BOOLEAN DEFAULT 0",
            "ALTER TABLE users ADD COLUMN theme_preference VARCHAR(40) DEFAULT ''",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()

        db.Model.metadata.create_all(bind=engine, tables=[
            Tier.__table__, Organization.__table__,
            User.__table__, PasswordResetRequest.__table__, AdminNotification.__table__,
            SuspendedReportDelivery.__table__, Physician.__table__, FingerprintPunchLog.__table__,
            LabCamera.__table__, SystemLog.__table__, DayCloseRecord.__table__, ShiftClose.__table__,
            HolidayLoginRequest.__table__,
        ])

        # Clickable / permission-scoped notification metadata on admin_notifications + biometric, camera,
        # tiers/organisations, multi-roles, role dashboard cards, test freeze, and day-close migrations
        db.session.bind = engine
        for statement in [
            "ALTER TABLE admin_notifications ADD COLUMN target_tab VARCHAR(60) DEFAULT 'security'",
            "ALTER TABLE admin_notifications ADD COLUMN permission VARCHAR(60) DEFAULT 'security'",
            "ALTER TABLE admin_notifications ADD COLUMN action VARCHAR(60) DEFAULT ''",
            "ALTER TABLE physicians ADD COLUMN potential_tests TEXT DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN fingerprint_device_id VARCHAR(60)",
            "ALTER TABLE lab_config ADD COLUMN attendance_mode VARCHAR(20) DEFAULT 'manual'",
            "ALTER TABLE lab_config ADD COLUMN fp_device_brand VARCHAR(40) DEFAULT 'zkteco'",
            "ALTER TABLE lab_config ADD COLUMN fp_connection_mode VARCHAR(30) DEFAULT 'push_webhook'",
            "ALTER TABLE lab_config ADD COLUMN fp_device_name VARCHAR(120) DEFAULT 'Main Entrance Biometric Terminal'",
            "ALTER TABLE lab_config ADD COLUMN fp_device_ip VARCHAR(100) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_device_port INTEGER DEFAULT 4370",
            "ALTER TABLE lab_config ADD COLUMN fp_device_sn VARCHAR(100) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_comm_key VARCHAR(120) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_api_token VARCHAR(120) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_debounce_seconds INTEGER DEFAULT 60",
            "ALTER TABLE lab_config ADD COLUMN fp_auto_sync_interval INTEGER DEFAULT 60",
            "ALTER TABLE lab_config ADD COLUMN fp_allow_manual_override BOOLEAN DEFAULT 1",
            "ALTER TABLE lab_config ADD COLUMN fp_last_sync_at VARCHAR(40) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_last_status VARCHAR(30) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN fp_last_message TEXT DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN cameras_enabled BOOLEAN DEFAULT 1",
            "ALTER TABLE lab_config ADD COLUMN cameras_subnet VARCHAR(60) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN cameras_default_layout VARCHAR(20) DEFAULT 'auto'",
            "ALTER TABLE lab_config ADD COLUMN cameras_refresh_ms INTEGER DEFAULT 1500",
            "ALTER TABLE lab_config ADD COLUMN cameras_show_timestamps BOOLEAN DEFAULT 1",
            "ALTER TABLE lab_config ADD COLUMN auto_day_close_time VARCHAR(10) DEFAULT ''",
            "ALTER TABLE lab_config ADD COLUMN last_auto_day_close_date VARCHAR(20) DEFAULT ''",
            "ALTER TABLE users ADD COLUMN roles_csv TEXT DEFAULT ''",
            "ALTER TABLE users ADD COLUMN organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL",
            "ALTER TABLE users ADD COLUMN assigned_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL",
            "ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT ''",
            "ALTER TABLE roles ADD COLUMN dashboard_cards_json TEXT DEFAULT ''",
            "ALTER TABLE lab_tests ADD COLUMN is_locked BOOLEAN DEFAULT 1",
            "ALTER TABLE lab_tests ADD COLUMN edit_requested BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_tests ADD COLUMN edit_requested_by VARCHAR(80) DEFAULT ''",
            "ALTER TABLE lab_tests ADD COLUMN edit_request_reason TEXT DEFAULT ''",
            "ALTER TABLE lab_tests ADD COLUMN edit_approved BOOLEAN DEFAULT 0",
            "ALTER TABLE lab_tests ADD COLUMN edit_approved_by VARCHAR(80) DEFAULT ''",
            "ALTER TABLE lab_tests ADD COLUMN edit_approved_at VARCHAR(32) DEFAULT ''",
            "ALTER TABLE shift_closes ADD COLUMN day_close_id INTEGER REFERENCES day_closes(id) ON DELETE SET NULL",
        ]:
            try:
                db.session.execute(text(statement))
                db.session.commit()
            except Exception:
                db.session.rollback()
        # Start background worker that automatically delivers suspended WhatsApp reports once internet returns
        start_suspended_delivery_worker(app)
        start_auto_day_close_scheduler(app)
        init_system_logger(app)
        record_system_log(
            message='Helix Lab server initialized and ready.',
            level='INFO',
            source='system',
            category='startup',
            app=app,
        )
PUBLIC_API_PATHS = {'/api/auth/login', '/api/auth/logout', '/api/features','/api/auth/forgot-password',
    '/api/auth/reset-password','/api/auth/policy','/api/auth/holiday-login-request','/api/biometric/punch',}


def _session_has_permission(permission_name):
    user_id = session.get('user_id')
    if is_session_master():
        return True
    if not user_id:
        return False
    candidates = {permission_name, permission_name.replace('_', '-'), permission_name.replace('-', '_')}
    return UserPermission.query.filter(
        UserPermission.user_id == user_id,
        UserPermission.permission.in_(candidates),
    ).first() is not None


def require_permission(permission_name):
    """Gate a route by the same permission strings setupUIForRole() already uses client-side
    to show/hide sidebar tabs (data-tab="hr-management" <-> permission "hr-management", etc.)
    — admins/masters always pass, matching that same client-side rule. Use this instead of
    admin_required for feature areas the permission system already models as delegable to a
    non-admin (HR, lab settings); reserve admin_required itself for actions that are
    inherently admin-level regardless of any permission string (creating/deleting accounts,
    granting permissions)."""
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if not _session_has_permission(permission_name):
                return jsonify({'error': 'Permission denied'}), 403
            return f(*args, **kwargs)
        return decorated_function
    return decorator

# --- REQUEST INTERCEPTOR ---

@app.route('/reset-password/<token>')
def reset_password_page(token):
    return send_from_directory(app.static_folder, 'reset_password.html')
@app.before_request
def before_request_interceptor():
    """Intercept API requests to enforce auth, offline lockouts, and bind the DB."""

    # 0. BASELINE AUTHENTICATION. Previously almost no route here (or in any blueprint) had
    # a server-side check at all — permissions were only used to hide/show UI client-side,
    # so any of the ~39 routes in this file plus every blueprint route could be called
    # directly, by anyone, without ever logging in. This closes that gap in one place instead
    # of needing a decorator added to every existing and future route.
    if request.path.startswith('/api/') and request.path not in PUBLIC_API_PATHS:
        if 'user_id' not in session:
            return jsonify({'error': 'Authentication required. Please log in.'}), 401

    # 1. STRICT OFFLINE LOGOUT ENFORCEMENT — regular users only; admins/masters are exempt
    # (same exemption as the scheduled-lockout check below), since attendance-style presence
    # policies were never meant to apply to them. Ignore the login/logout routes to prevent
    # infinite loops.
    #
    # Enforcement is time-based ONLY (no heartbeat in the last PRESENCE_TIMEOUT_SECONDS) —
    # it deliberately does NOT treat an explicit status=='offline' report as an instant kill
    # anymore. That used to be possible: the beforeunload handler reports 'offline' via
    # navigator.sendBeacon, which the browser can deliver later than expected (e.g. queued
    # while the network is down, delivered only once it's back) — carrying whatever session
    # cookie is current *at delivery time*. If a user's connection drops, then comes back and
    # they log back in before that queued beacon finally lands, it would arrive tagged with
    # the brand-new session and immediately overwrite its fresh 'online' status back to
    # 'offline', killing the new session on its very next request. A stale report can't do
    # that under a purely time-based check, since a session that's actually being used keeps
    # its own last_seen fresh regardless of what any old queued signal claims.
    if request.path.startswith('/api/') and request.path not in ['/api/auth/login', '/api/auth/logout']:
        role = (session.get('role') or '').lower()
        user_id = str(session.get('user_id', ''))
        username = session.get('username')

        if (username and role != 'admin' and not user_id.startswith('master_')
                and username in PRESENCE_STORE):
            user_data = PRESENCE_STORE[username]
            time_offline = time.time() - user_data['last_seen']

            if time_offline > PRESENCE_TIMEOUT_SECONDS:
                # Destroy their backend session completely
                session.clear()
                return jsonify({'error': 'Session ended due to offline status'}), 401

    # 2. BIND DATABASE (Your existing logic)
    if (request.path.startswith('/api/') or request.path.startswith('/patient-history/')
            or request.path.startswith('/report/') or request.path.startswith('/results-entry/')) \
            and request.path != '/api/auth/login':
        workspace = request.headers.get('X-App-Mode') or session.get('workspace', 'clinic')

        if workspace == 'lab':
            db.session.bind = app.lab_engine
        else:
            db.session.bind = app.clinic_engine

    # 3. SCHEDULED ACCESS LOCKOUT & LIVE EXEMPTION REVOCATION — catches sessions that were
    # already logged in before the configured window started OR whose Admin just unchecked
    # "Exempt from Daily Logout / Login Hours Policy" while they were actively working.
    if request.path.startswith('/api/') and request.path not in ['/api/auth/login', '/api/auth/logout']:
        user_id = str(session.get('user_id', ''))
        if 'user_id' in session and not user_id.startswith('master_'):
            u_policy = db.session.get(User, session['user_id'])
            uname = (u_policy.username or '').lower() if u_policy else ''
            urole = (u_policy.role or '').lower() if u_policy else ''
            is_exempt = bool(
                u_policy and (
                    bool(u_policy.exempt_from_session_policy)
                    or uname.endswith('_master')
                    or urole.endswith('_master')
                    or uname in ('lab_master', 'clnc_master')
                )
            )
            forced_at = FORCED_LOGOUT_TIMESTAMPS.get(uname, 0)
            login_ts = float(session.get('login_ts') or 0)
            if forced_at > 0 and not is_exempt and login_ts < forced_at:
                session.clear()
                return jsonify({
                    'error': 'Your daily login policy exemption was removed by an administrator. You have been signed out and must follow daily login hours.',
                    'force_logout': True,
                    'reason': 'exempt_revoked',
                }), 401
            if not is_exempt and is_login_blocked_for_regular_users(LabConfig.get_config()):
                session.clear()
                return jsonify({
                    'error': 'System access is currently restricted outside allowed login hours.',
                    'force_logout': True,
                    'reason': 'outside_hours',
                }), 401
            if not is_exempt and u_policy:
                today_holiday = Holiday.query.filter_by(date=now_cairo().date()).first()
                if today_holiday:
                    has_holiday_approval = (
                        HolidayLoginRequest.query.filter_by(
                            user_id=u_policy.id,
                            holiday_date=today_holiday.date,
                            status='approved',
                        ).first() is not None
                    )
                    if not has_holiday_approval:
                        session.clear()
                        h_label = f" ({today_holiday.name})" if (today_holiday.name or '').strip() else ''
                        return jsonify({
                            'error': f'Today ({today_holiday.date.isoformat()}{h_label}) is an assigned holiday. Please request holiday login approval from your administrator.',
                            'force_logout': True,
                            'reason': 'holiday_blocked',
                        }), 401

    # 4. ROLE SIGN-IN SUSPENSION & ACCOUNT DEACTIVATION (master_* always exempt)
    if request.path.startswith('/api/') and request.path not in PUBLIC_API_PATHS:
        user_id = str(session.get('user_id', ''))
        if 'user_id' in session and is_session_master():
            db.session.bind = app.lab_engine
            ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
            if not ip_ok:
                session.clear()
                return jsonify({'error': ip_err}), 403
        elif 'user_id' in session and not user_id.startswith('master_'):
            u = db.session.get(User, session['user_id'])
            if not u or not u.is_active:
                session.clear()
                return jsonify({'error': 'Your account has been deactivated.'}), 401
            role_obj = Role.query.filter_by(name=u.role).first()
            if role_obj and not role_obj.can_sign_in:
                session.clear()
                return jsonify({'error': f'Sign-in is currently disabled for the "{u.role}" role.'}), 401
            if (bool(u.must_change_password) or bool(session.get('must_change_password'))) and request.path not in (
                '/api/auth/change-password',
                '/api/auth/logout',
                '/api/auth/policy',
                '/api/auth/login',
                '/api/auth/current_user',
            ):
                return jsonify({
                    'error': 'You must create a new password on first login before accessing the system.',
                    'must_change_password': True,
                }), 403

@app.after_request
def after_request_activity_logger(response):
    """Generic audit-trail capture for every mutating API call (POST/PUT/PATCH/DELETE),
    covering every blueprint and every route in this file automatically — instead of
    instrumenting each route by hand (high effort, easy to miss one as the app grows).
    Login/logout/presence/the view-tracking endpoint itself are excluded: the first two get
    their own richer explicit log_activity() calls, the latter two are heartbeat/
    self-referential noise. GET requests aren't logged here — meaningful "views" are
    captured separately via POST /api/activity/view, fired once per tab switch instead of
    on every background polling GET."""
    try:
        if (request.path.startswith('/api/')
                and request.method in EVENT_TYPE_BY_METHOD
                and request.path not in GENERIC_LOG_EXCLUDED_PATHS):
            log_activity(
                EVENT_TYPE_BY_METHOD[request.method],
                resource=derive_resource(request.path),
                resource_id=derive_resource_id(request.path),
                description=f"{request.method} {request.path} → {response.status_code}",
                status='success' if response.status_code < 400 else 'failed',
            )
    except Exception:
        pass
    return response

PRESENCE_STORE = {}
FORCED_LOGOUT_TIMESTAMPS = {}
PRESENCE_TIMEOUT_SECONDS = 16 * 60
@app.route('/api/auth/presence', methods=['POST'])
def update_presence():
    data = request.json or {}
    status = data.get('status', 'online')
    
    # Safely get the username from the JS payload, or fallback to the session
    username = data.get('username') or session.get('username')
    
    # If we still don't know who this is, reject it
    if not username:
        return jsonify({'error': 'Not logged in or missing username'}), 401
    
    # Store their live status
    PRESENCE_STORE[username] = {
        'status': status,
        'last_seen': time.time()
    }

    return jsonify({'success': True})

@app.route('/api/activity/online', methods=['GET'])
@admin_required
def get_online_users():
    """Reuses PRESENCE_STORE (already fed by the presence-ping above) instead of a separate
    tracking mechanism — "who's online" is just "whose last ping was recent and not
    explicitly offline", for every user, not just the per-employee view HR already has."""
    now = time.time()
    caller_is_master = is_session_master()
    online = []
    for username, data in PRESENCE_STORE.items():
        if not caller_is_master:
            uname_l = (username or '').strip().lower()
            if uname_l in ('lab_master', 'clnc_master') or uname_l.endswith('_master'):
                continue
        seconds_ago = now - data['last_seen']
        if seconds_ago <= PRESENCE_TIMEOUT_SECONDS and data.get('status') != 'offline':
            online.append({
                'username': username,
                'status': data['status'],
                'last_seen_seconds_ago': int(seconds_ago),
            })
    online.sort(key=lambda u: u['last_seen_seconds_ago'])
    return jsonify(online)

@app.route('/api/activity/view', methods=['POST'])
def log_view():
    """Fired once per tab switch (see showTab() in script_lab.js) rather than on every
    background polling GET — that would be noise, not a meaningful "what did they look at"."""
    data = request.json or {}
    tab = data.get('tab', 'unknown')
    log_activity('view', resource='tab', resource_id=tab, description=f"Viewed {tab}")
    return jsonify({'success': True})

@app.route('/api/activity', methods=['GET'])
@admin_required
def get_activity_log():
    query = ActivityLog.query

    # Master activity logs are strictly visible ONLY to the Master account
    if not is_session_master():
        query = query.filter(
            ~func.lower(func.coalesce(ActivityLog.username, '')).like('%_master'),
            func.lower(func.coalesce(ActivityLog.username, '')).notin_(['lab_master', 'clnc_master']),
            ~func.lower(func.coalesce(ActivityLog.role, '')).like('%master%'),
        )

    username = request.args.get('username')
    if username:
        query = query.filter(ActivityLog.username == username)

    event_type = request.args.get('event_type')
    if event_type:
        query = query.filter(ActivityLog.event_type == event_type)

    date_from = request.args.get('date_from')
    date_to = request.args.get('date_to')
    if date_from:
        query = query.filter(ActivityLog.timestamp >= date_from)
    if date_to:
        query = query.filter(ActivityLog.timestamp <= date_to + ' 23:59:59')

    search = request.args.get('search')
    if search:
        like = f'%{search}%'
        query = query.filter(or_(
            ActivityLog.description.ilike(like),
            ActivityLog.username.ilike(like),
            ActivityLog.resource.ilike(like),
        ))

    query = query.order_by(ActivityLog.id.desc())

    page = request.args.get('page', type=int)
    per_page = request.args.get('per_page', default=100, type=int)
    if page:
        total = query.count()
        items = query.offset((page - 1) * per_page).limit(per_page).all()
        return jsonify({
            'items': [i.to_dict() for i in items],
            'page': page,
            'per_page': per_page,
            'total_pages': max(1, -(-total // per_page)),
            'total': total,
        })

    return jsonify([i.to_dict() for i in query.all()])

# Add to main.py
@app.route('/api/lab/settings', methods=['GET'])
def get_lab_settings():
    config = LabConfig.get_config()
    payload = config.to_dict()
    payload['current_client_ip'] = get_client_ip()
    payload['is_master'] = is_session_master()
    # Apply logged-in user's personal saved Appearance theme when set
    uid = session.get('user_id')
    if uid and not str(uid).startswith('master_'):
        try:
            u = db.session.get(User, int(uid))
            if u and (u.theme_preference or '').strip() in VALID_THEMES:
                payload['theme'] = u.theme_preference.strip()
        except Exception:
            pass
    return jsonify(payload)

HR_SESSION_POLICY_FIELDS = {'force_logout_time', 'login_resume_time', 'idle_logout_timeout'}


@app.route('/api/lab/settings', methods=['POST'])
def save_lab_settings():
    data = request.json or {}
    has_settings_perm = _session_has_permission('settings')
    is_hr_policy_only = bool(data) and set(data.keys()).issubset(HR_SESSION_POLICY_FIELDS)
    if not has_settings_perm:
        if not (is_hr_policy_only and _session_has_permission('hr-management')):
            return jsonify({'error': 'Permission denied'}), 403
    config = LabConfig.get_config()
    config.lab_name = data.get('lab_name', config.lab_name)
    config.lab_subtitle = data.get('lab_subtitle', config.lab_subtitle)
    config.logo_path = data.get('logo_path', config.logo_path)
    config.cover_path = data.get('cover_path', config.cover_path)
    config.signature_path = data.get('signature_path', config.signature_path)
    config.signature_title = data.get('signature_title', config.signature_title)
    if 'show_report_background' in data:
        config.show_report_background = bool(data['show_report_background'])
    if 'show_logo_on_report' in data:
        config.show_logo_on_report = bool(data['show_logo_on_report'])
    # --- REPORT BRANDING (doctor/tech credentials, contact, social) ---
    for field in ('lab_director', 'lab_phone', 'lab_address', 'lab_email',
                  'doctor_qualification', 'doctor_reg_no', 'tech_name',
                  'tech_qualification', 'tech_institute', 'social_facebook',
                  'social_instagram', 'social_twitter', 'report_footer_note'):
        if field in data:
            setattr(config, field, data[field])
    if 'msg_enabled' in data:
        config.msg_enabled = bool(data['msg_enabled'])
    if 'msg_method' in data:
        config.msg_method = data['msg_method']
    if 'msg_phone' in data:
        config.msg_phone = data['msg_phone']
    if 'require_results_approval' in data:
        config.require_results_approval = bool(data['require_results_approval'])
    # --- NEW SECURITY POLICIES ---
    if 'force_logout_time' in data or 'login_resume_time' in data:
        logout_val = (data.get('force_logout_time', config.force_logout_time) or '').strip()
        resume_val = (data.get('login_resume_time', config.login_resume_time) or '').strip()

        if bool(logout_val) != bool(resume_val):
            return jsonify({
                'error': 'Both Daily Logout Time and Login Allowed Again From must be set together (or leave both empty to disable).'
            }), 400

        if logout_val and resume_val:
            def _parse_time_to_hhmm(val):
                import re
                s = val.strip().upper()
                m12 = re.match(r'^(\d{1,2}):(\d{2})\s*(AM|PM)$', s)
                if m12:
                    h, mins, mer = int(m12.group(1)), int(m12.group(2)), m12.group(3)
                    if not (1 <= h <= 12 and 0 <= mins <= 59):
                        return None
                    if mer == 'AM':
                        h = 0 if h == 12 else h
                    else:
                        h = 12 if h == 12 else h + 12
                    return h * 60 + mins, f'{h:02d}:{mins:02d}'
                m24 = re.match(r'^(\d{1,2}):(\d{2})$', s)
                if m24:
                    h, mins = int(m24.group(1)), int(m24.group(2))
                    if not (0 <= h <= 23 and 0 <= mins <= 59):
                        return None
                    return h * 60 + mins, f'{h:02d}:{mins:02d}'
                return None

            parsed_logout = _parse_time_to_hhmm(logout_val)
            parsed_resume = _parse_time_to_hhmm(resume_val)
            if parsed_logout is None or parsed_resume is None:
                return jsonify({'error': 'Times must use valid HH:MM or hh:mm AM/PM format (e.g. 22:00 / 10:00PM).'}), 400

            logout_mins, logout_norm = parsed_logout
            resume_mins, resume_norm = parsed_resume

            lockout_mins = (resume_mins - logout_mins) % (24 * 60)
            if lockout_mins == 0:
                return jsonify({'error': 'Daily Logout Time and Login Allowed Again From cannot be the same time.'}), 400
            if lockout_mins < 15:
                return jsonify({'error': 'Lockout window is too short (minimum 15 minutes). Please choose a reasonable login resume time.'}), 400
            if lockout_mins > 20 * 60:
                return jsonify({'error': 'Lockout window exceeds 20 hours (would block staff almost all day). Please choose a reasonable login resume time.'}), 400

            logout_val = logout_norm
            resume_val = resume_norm

        config.force_logout_time = logout_val or None
        config.login_resume_time = resume_val or None
    if 'idle_logout_timeout' in data:
        config.idle_logout_timeout = int(data['idle_logout_timeout'])
    if 'theme' in data and data['theme'] in VALID_THEMES:
        config.theme = data['theme']

    # --- SMTP EMAIL SETTINGS ---
    for field in ('smtp_provider', 'smtp_host', 'smtp_user', 'smtp_from'):
        if field in data:
            setattr(config, field, (data[field] or '').strip())
    if 'smtp_port' in data and str(data['smtp_port']).strip():
        config.smtp_port = int(data['smtp_port'])
    if 'smtp_ssl' in data:
        config.smtp_ssl = bool(data['smtp_ssl'])
    # Only overwrite password if a new non-empty value is sent
    if data.get('smtp_password'):
        config.smtp_password = data['smtp_password']

    # --- GOOGLE DRIVE AUTOMATIC DATABASE BACKUP ---
    if 'gdrive_backup_enabled' in data:
        config.gdrive_backup_enabled = bool(data['gdrive_backup_enabled'])
    if 'gdrive_backup_frequency' in data:
        freq = (data['gdrive_backup_frequency'] or '24h').strip()
        if freq in VALID_FREQUENCIES:
            config.gdrive_backup_frequency = freq
    for field in ('gdrive_client_id', 'gdrive_folder_id'):
        if field in data:
            setattr(config, field, (data[field] or '').strip())
    # Only overwrite secrets when a new non-empty value is sent
    if data.get('gdrive_client_secret'):
        config.gdrive_client_secret = data['gdrive_client_secret'].strip()
    if data.get('gdrive_refresh_token'):
        config.gdrive_refresh_token = data['gdrive_refresh_token'].strip()

    # --- MASTER URL (/master) IP RESTRICTION (Master-only) ---
    master_ip_fields = (
        'master_ip_lock_enabled',
        'master_ip_lock_mode',
        'master_bound_ip',
        'master_allowed_ips',
        'master_bound_ip_clear',
    )
    if any(k in data for k in master_ip_fields):
        if not is_session_master():
            return jsonify({'error': 'Only the Master account can change Master IP Lock settings.'}), 403

        if 'master_ip_lock_mode' in data:
            mode = (data.get('master_ip_lock_mode') or 'first_ip').strip().lower()
            if mode not in ('first_ip', 'allowed_list'):
                return jsonify({'error': 'Invalid IP lock mode. Must be "first_ip" or "allowed_list".'}), 400
            config.master_ip_lock_mode = mode

        if data.get('master_bound_ip_clear'):
            config.master_bound_ip = ''
        elif 'master_bound_ip' in data:
            raw_bound = (data.get('master_bound_ip') or '').strip()
            if raw_bound:
                ok_ip, cleaned_or_err = validate_ip_entries(raw_bound)
                if not ok_ip:
                    return jsonify({'error': cleaned_or_err}), 400
                config.master_bound_ip = cleaned_or_err.split(',')[0].strip()
            else:
                config.master_bound_ip = ''

        if 'master_allowed_ips' in data:
            raw_allowed = (data.get('master_allowed_ips') or '').strip()
            if raw_allowed:
                ok_ips, cleaned_or_err = validate_ip_entries(raw_allowed)
                if not ok_ips:
                    return jsonify({'error': cleaned_or_err}), 400
                config.master_allowed_ips = cleaned_or_err
            else:
                config.master_allowed_ips = ''

        if 'master_ip_lock_enabled' in data:
            enabled = bool(data['master_ip_lock_enabled'])
            config.master_ip_lock_enabled = enabled
            # If enabling allowed_list mode with an empty list, reject with a helpful message
            if enabled and (config.master_ip_lock_mode or 'first_ip') == 'allowed_list' and not (config.master_allowed_ips or '').strip():
                db.session.rollback()
                return jsonify({'error': 'Please enter at least one allowed IP address before enabling Assigned IP List mode.'}), 400

    db.session.commit()
    resp_settings = config.to_dict()
    resp_settings['current_client_ip'] = get_client_ip()
    resp_settings['is_master'] = is_session_master()
    return jsonify({'success': True, 'settings': resp_settings})


@app.route('/api/lab/settings/gdrive/test', methods=['POST'])
@require_permission('settings')
def test_gdrive_backup_connection():
    data = request.json or {}
    config = LabConfig.get_config()
    client_id = (data.get('gdrive_client_id') or config.gdrive_client_id or '').strip()
    client_secret = (data.get('gdrive_client_secret') or config.gdrive_client_secret or '').strip()
    refresh_token = (data.get('gdrive_refresh_token') or config.gdrive_refresh_token or '').strip()
    folder_id = (
        data['gdrive_folder_id'].strip()
        if 'gdrive_folder_id' in data and data['gdrive_folder_id'] is not None
        else (config.gdrive_folder_id or '').strip()
    )
    if not (client_id and client_secret and refresh_token):
        return jsonify({'error': 'Enter and save Client ID, Client Secret, and Refresh Token first.'}), 400
    try:
        info = test_gdrive_connection(client_id, client_secret, refresh_token, folder_id=folder_id)
        folder_part = f' (folder: {info["folder_name"]})' if info.get('folder_name') else ' (My Drive root)'
        return jsonify({
            'success': True,
            'message': f'Connected to Google Drive as {info["account"]}{folder_part}!',
            **info,
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@app.route('/api/lab/settings/gdrive/backup-now', methods=['POST'])
@require_permission('settings')
def trigger_gdrive_backup_now():
    username = session.get('username') or 'admin'
    try:
        result = perform_gdrive_backup(app, triggered_by=username)
        return jsonify(result)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        return jsonify({'error': f'Backup failed: {str(e)}'}), 500


@app.route('/api/lab/settings/test-email', methods=['POST'])
@require_permission('settings')
def send_test_email():
    data = request.json or {}
    to_email = (data.get('to_email') or '').strip()
    if not to_email:
        return jsonify({'error': 'Please enter a recipient email address.'}), 400
    if not is_email_configured():
        return jsonify({'error': 'SMTP is not configured yet. Save your SMTP settings first.'}), 400
    try:
        send_email(
            to_email,
            'Test Email — Laboratory Management System',
            'Your SMTP email configuration is working properly.'
        )
        return jsonify({'success': True, 'message': f'Test email sent to {to_email}!'})
    except Exception as e:
        return jsonify({'error': f'Failed to send test email: {str(e)}'}), 500
# Split out from save_lab_settings() above: that route is admin-only (lab branding, security
# policy, contact info), but light/dark theme is a personal preference every logged-in user
# toggles from the topbar, not an admin setting — it shouldn't require admin privileges.
VALID_THEMES = {'dark', 'light', 'midnight-teal', 'royal-obsidian', 'emerald-noir', 'arctic-pearl', 'warm-ivory'}


@app.route('/api/lab/settings/theme', methods=['POST'])
def save_theme_preference():
    if 'user_id' not in session:
        return jsonify({'error': 'Authentication required'}), 401
    data = request.json or {}
    theme = (data.get('theme') or '').strip()
    if theme not in VALID_THEMES:
        return jsonify({'error': 'Invalid theme'}), 400
    uid = session.get('user_id')
    if is_session_master() or str(uid).startswith('master_'):
        config = LabConfig.get_config()
        config.theme = theme
        db.session.commit()
    else:
        u = db.session.get(User, int(uid))
        if not u:
            return jsonify({'error': 'User not found'}), 404
        u.theme_preference = theme
        db.session.commit()
    return jsonify({'success': True, 'theme': theme})


@app.route('/api/notifications', methods=['GET'])
def get_user_notifications():
    """Return live operational & admin notifications filtered strictly to what the
    current logged-in user is authorized to access. Each item carries target_tab,
    permission, and optional action so clicking it redirects straight to the source."""
    user_id = session.get('user_id')
    if not user_id:
        return jsonify({'error': 'Authentication required'}), 401

    role = (session.get('role') or '').lower()
    is_master = is_session_master()
    is_admin = is_master or role == 'admin'

    perms = set()
    if not is_master:
        rows = UserPermission.query.filter_by(user_id=user_id).all()
        perms = {r.permission for r in rows}

    def has_perm(perm_name):
        return is_master or (perm_name in perms)

    items = []
    active_keys = []
    now_iso = now_cairo().isoformat()

    # 1. Master-only critical error alerts (e.g. messaging send failures with detailed logs)
    if is_master:
        unread_master = (
            AdminNotification.query
            .filter_by(is_read=False, permission='master_only')
            .order_by(AdminNotification.id.desc())
            .all()
        )
        for n in unread_master:
            key = f'admin-notif-{n.id}'
            items.append({
                'key': key,
                'admin_notif_id': n.id,
                'message': n.message,
                'type': n.type or 'danger',
                'target_tab': n.target_tab or 'test-results',
                'permission': 'master_only',
                'action': n.action or 'open-failed-sends',
                'admin_only': True,
                'master_only': True,
                'created_at': n.created_at.isoformat() if n.created_at else now_iso,
            })

        failed_send_visits = PatientVisit.query.filter_by(status='finished_send_failed').all()
        if failed_send_visits:
            key = 'failed-send-visits'
            active_keys.append(key)
            f_ids = ','.join(str(v.id) for v in failed_send_visits[:40])
            items.append({
                'key': key,
                'live': True,
                'toast_if_new': True,
                'message': f'🚨 {len(failed_send_visits)} finished visit(s) failed to send via WhatsApp. Click to highlight & resend.',
                'type': 'danger',
                'target_tab': 'test-results',
                'permission': 'master_only',
                'action': f'highlight-failed-visits:{f_ids}',
                'admin_only': True,
                'master_only': True,
                'created_at': now_iso,
            })

    # 1b. Admin / Security alerts (account recovery & non-master-only / non-warehouse / non-delivery unread AdminNotification rows)
    # Visible to ALL Admins (both Master and Organisation Admins — Admins access Security & Users via the gear menu).
    if is_admin:
        acting_org_id = None
        if not is_master:
            try:
                acting_u = db.session.get(User, int(user_id))
                acting_org_id = acting_u.organization_id if acting_u else None
            except Exception:
                acting_org_id = None

        org_usernames = None
        if not is_master and acting_org_id is not None:
            org_usernames = {
                (u.username or '').lower()
                for u in User.query.filter_by(organization_id=acting_org_id).all()
            }

        unread_admin = (
            AdminNotification.query
            .filter(
                AdminNotification.is_read == False,
                AdminNotification.permission.notin_(['master_only', 'warehouse', 'test-results']),
            )
            .order_by(AdminNotification.id.desc())
            .all()
        )
        for n in unread_admin:
            if org_usernames is not None:
                m_user = re.search(r"User '([^']+)'", n.message or '')
                if m_user and m_user.group(1).lower() not in org_usernames:
                    continue
            key = f'admin-notif-{n.id}'
            items.append({
                'key': key,
                'admin_notif_id': n.id,
                'toast_if_new': True,
                'message': n.message,
                'type': n.type or 'info',
                'target_tab': n.target_tab or 'security',
                'permission': n.permission or 'security',
                'action': n.action or 'open-security-users',
                'admin_only': True,
                'created_at': n.created_at.isoformat() if n.created_at else now_iso,
            })

        pending_req_rows = PasswordResetRequest.query.filter_by(status='pending').order_by(PasswordResetRequest.id.desc()).all()
        if org_usernames is not None:
            pending_req_rows = [r for r in pending_req_rows if (r.username or '').lower() in org_usernames]
        pending_resets = len(pending_req_rows)
        if pending_resets > 0:
            key = 'pending-password-resets'
            active_keys.append(key)
            names_preview = ', '.join(dict.fromkeys(r.username for r in pending_req_rows[:3]))
            more_txt = f' +{pending_resets - 3} more' if pending_resets > 3 else ''
            items.append({
                'key': key,
                'live': True,
                'toast_if_new': True,
                'message': f'🔑 Account recovery requested by {names_preview}{more_txt} ({pending_resets} pending). Click to open Security & Users.',
                'type': 'warn',
                'target_tab': 'security',
                'permission': 'security',
                'action': 'open-security-users',
                'admin_only': True,
                'created_at': now_iso,
            })

        pending_holiday_rows = (
            HolidayLoginRequest.query
            .filter(HolidayLoginRequest.status == 'pending', HolidayLoginRequest.holiday_date >= now_cairo().date())
            .order_by(HolidayLoginRequest.id.desc())
            .all()
        )
        if org_usernames is not None:
            pending_holiday_rows = [r for r in pending_holiday_rows if (r.username or '').lower() in org_usernames]
        pending_holiday_count = len(pending_holiday_rows)
        if pending_holiday_count > 0:
            key = 'pending-holiday-login-requests'
            active_keys.append(key)
            h_names = ', '.join(dict.fromkeys(r.username for r in pending_holiday_rows[:3]))
            h_more = f' +{pending_holiday_count - 3} more' if pending_holiday_count > 3 else ''
            items.append({
                'key': key,
                'live': True,
                'toast_if_new': True,
                'message': f'🏖️ Holiday login access requested by {h_names}{h_more} ({pending_holiday_count} pending). Click to review & approve.',
                'type': 'warn',
                'target_tab': 'security',
                'permission': 'security',
                'action': 'open-security-users',
                'admin_only': True,
                'created_at': now_iso,
            })

    # 2. Pending Results Approvals (approve_results permission or admin)
    if is_admin or has_perm('approve_results'):
        pending_approvals = PatientVisit.query.filter_by(approval_status='pending_approval').count()
        if pending_approvals > 0:
            key = 'pending-approvals'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'{pending_approvals} visit(s) waiting for results approval.',
                'type': 'warn',
                'target_tab': 'test-results',
                'permission': 'approve_results',
                'action': 'open-approvals',
                'created_at': now_iso,
            })

    # 2b. Suspended report deliveries (internet interrupted) & post-restoration / WhatsApp failure alerts
    if is_admin or has_perm('test-results') or has_perm('reports'):
        suspended_count = PatientVisit.query.filter_by(status='suspended_delivery').count()
        if suspended_count > 0:
            key = 'suspended-report-deliveries'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'🚩 {suspended_count} report(s) suspended for delivery (internet interrupted) — will auto-send once connection is restored.',
                'type': 'warn',
                'target_tab': 'test-results',
                'permission': 'test-results',
                'action': 'open-suspended-sends',
                'created_at': now_iso,
            })

        failed_visits_all = PatientVisit.query.filter_by(status='finished_send_failed').all()
        if failed_visits_all and not is_master:
            key = 'failed-send-visits-staff'
            active_keys.append(key)
            f_ids = ','.join(str(v.id) for v in failed_visits_all[:40])
            items.append({
                'key': key,
                'live': True,
                'toast_if_new': True,
                'message': f'🚨 {len(failed_visits_all)} report(s) failed to send via WhatsApp. Click to highlight & resend selected or all.',
                'type': 'danger',
                'target_tab': 'test-results',
                'permission': 'test-results',
                'action': f'highlight-failed-visits:{f_ids}',
                'created_at': now_iso,
            })

        cutoff_rec = datetime.utcnow() - timedelta(days=14)
        recovered_notifs = (
            AdminNotification.query
            .filter(
                AdminNotification.permission == 'test-results',
                AdminNotification.created_at >= cutoff_rec,
            )
            .order_by(AdminNotification.id.desc())
            .limit(25)
            .all()
        )
        for n in recovered_notifs:
            items.append({
                'key': f'recovered-delivery-{n.id}',
                'live': False,
                'toast_if_new': True,
                'message': n.message,
                'type': n.type or 'success',
                'target_tab': n.target_tab or 'test-results',
                'permission': 'test-results',
                'action': n.action or '',
                'created_at': n.created_at.isoformat() if n.created_at else now_iso,
            })

    # 3. Pending Samples waiting for collection
    if has_perm('pending-samples'):
        pending_samples = PatientVisit.query.filter_by(status='pending').count()
        if pending_samples > 0:
            key = 'pending-samples'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'{pending_samples} sample(s) waiting for collection.',
                'type': 'info',
                'target_tab': 'pending-samples',
                'permission': 'pending-samples',
                'action': '',
                'created_at': now_iso,
            })

    # 4. Warehouse alerts (expired batches + work orders awaiting approval + box/bottle completion memos)
    if is_admin or has_perm('warehouse'):
        today_str = now_cairo().strftime('%Y-%m-%d')
        expired_batches = WarehouseBatch.query.filter(
            WarehouseBatch.status == 'active',
            WarehouseBatch.quantity_remaining > 0,
            WarehouseBatch.expiry_date < today_str,
        ).count()
        if expired_batches > 0:
            key = 'warehouse-expired'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'{expired_batches} warehouse batch(es) have expired and need review.',
                'type': 'danger',
                'target_tab': 'warehouse',
                'permission': 'warehouse',
                'action': 'filter-expired-warehouse',
                'created_at': now_iso,
            })

        if is_admin:
            pending_wos = WarehouseWorkOrder.query.filter_by(status='requested').count()
            if pending_wos > 0:
                key = 'warehouse-wo-pending'
                active_keys.append(key)
                items.append({
                    'key': key,
                    'live': True,
                    'message': f'{pending_wos} warehouse work order(s) awaiting approval.',
                    'type': 'warn',
                    'target_tab': 'warehouse',
                    'permission': 'warehouse',
                    'action': 'open-work-orders',
                    'admin_only': True,
                    'created_at': now_iso,
                })

        # Box & individual bottle completion memos — visible to ALL admins, master, and authorized warehouse users
        # (deduplicated per-user in client storage by stable key so one user viewing doesn't hide it from others).
        cutoff = datetime.utcnow() - timedelta(days=14)
        wh_memos = (
            AdminNotification.query
            .filter(
                AdminNotification.permission == 'warehouse',
                AdminNotification.created_at >= cutoff,
            )
            .order_by(AdminNotification.id.desc())
            .limit(30)
            .all()
        )
        for n in wh_memos:
            items.append({
                'key': f'warehouse-memo-{n.id}',
                'live': False,
                'toast_if_new': True,
                'message': n.message,
                'type': n.type or 'warn',
                'target_tab': n.target_tab or 'warehouse',
                'permission': 'warehouse',
                'action': n.action or '',
                'created_at': n.created_at.isoformat() if n.created_at else now_iso,
            })

    # 5. Unpaid patient transactions
    if has_perm('transaction-history'):
        unpaid_txns = TransactionList.query.filter(TransactionList.remaining_fees > 0).count()
        if unpaid_txns > 0:
            key = 'unpaid-transactions'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'{unpaid_txns} transaction(s) have unpaid remaining balances.',
                'type': 'warn',
                'target_tab': 'transaction-history',
                'permission': 'transaction-history',
                'action': 'filter-unpaid-transactions',
                'created_at': now_iso,
            })

    # 6. External Lab-to-Lab referrals pending or awaiting fee payment
    if has_perm('day-close'):
        pending_refs = LabReferral.query.filter(
            db.or_(
                LabReferral.status == 'sent',
                db.and_(LabReferral.status == 'received', LabReferral.fee.isnot(None), LabReferral.fee > 0, LabReferral.fee_payment_status != 'paid'),
            )
        ).count()
        if pending_refs > 0:
            key = 'day-close-referrals'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': f'{pending_refs} lab-to-lab referral(s) pending or awaiting fee payment.',
                'type': 'info',
                'target_tab': 'day-close',
                'permission': 'day-close',
                'action': '',
                'created_at': now_iso,
            })

    # 7. Google Drive automatic backup error
    if has_perm('settings'):
        config = LabConfig.get_config()
        if config.gdrive_backup_enabled and config.gdrive_last_backup_status == 'error':
            key = 'gdrive-backup-error'
            active_keys.append(key)
            items.append({
                'key': key,
                'live': True,
                'message': 'Google Drive automatic backup failed — click to check Settings.',
                'type': 'danger',
                'target_tab': 'settings',
                'permission': 'settings',
                'action': '',
                'created_at': now_iso,
            })

    return jsonify({'items': items, 'active_live_keys': active_keys})

# --- REQUEST INTERCEPTOR ---
@app.before_request
def bind_database():
    """Intercept API requests and bind the correct database engine."""
    # UPDATE THIS LINE to include patient-history
    if (request.path.startswith('/api/') or request.path.startswith('/patient-history/')
            or request.path.startswith('/report/') or request.path.startswith('/results-entry/')) \
            and request.path != '/api/auth/login':
        workspace = request.headers.get('X-App-Mode') or session.get('workspace', 'clinic')
        
        if workspace == 'lab':
            db.session.bind = app.lab_engine
        else:
            db.session.bind = app.clinic_engine

# --- FEATURE FLAGS ---
def is_workspace_switcher_enabled():
    """
    Check if the workspace switcher should be enabled.
    It's enabled if the user is a master admin from admins.json.
    """
    user_id = str(session.get('user_id', ''))
    return user_id.startswith('master_')

@app.route('/api/features')
def get_features():
    """Endpoint to provide feature flags to the frontend."""
    return {"workspace_switcher": is_workspace_switcher_enabled()}

# --- ROUTES ---

@app.route('/login')
def login_page():
    # Smart session check to prevent infinite loops and handle master accounts!
    if 'user_id' in session:
        user_id = str(session['user_id'])
        
        # If it's a master account, verify IP lock before redirecting to /master
        if is_session_master():
            db.session.bind = app.lab_engine
            ip_ok, _, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
            if not ip_ok:
                session.clear()
                return send_from_directory(app.static_folder, 'login.html')
            return redirect('/master')
            
        # If it's a regular user, bind the correct database before checking
        workspace = session.get('workspace', 'clinic')
        if workspace == 'lab':
            db.session.bind = app.lab_engine
        else:
            db.session.bind = app.clinic_engine 
            
        # Verify the database user actually exists
        user = User.query.get(session['user_id'])
        if user:
            if bool(user.must_change_password) or bool(session.get('must_change_password')):
                session['must_change_password'] = True
                return send_from_directory(app.static_folder, 'login.html')
            role_slug = get_role_url_slug(role=user.role, is_master=_is_master_user(user))
            return redirect(f'/{role_slug}')
        else:
            session.pop('user_id', None) 

    return send_from_directory(app.static_folder, 'login.html')

def _is_current_user_master():
    return str(session.get('user_id', '')).startswith('master_')

def _is_master_user(user):
    uname = (user.username or '').lower()
    role = (user.role or '').lower()
    return uname.endswith('_master') or role.endswith('_master') or uname in ('lab_master', 'clnc_master')

# @app.route('/api/users', methods=['GET'])
# @admin_required
# def get_users():
#     users = User.query.all()
#     # Reads from user_permissions now (Phase 2 cutover) instead of the users.permissions column
#     return jsonify([{
#         'id': u.id,
#         'username': u.username,
#         'role': u.role,
#         'permissions': ','.join(p.permission for p in UserPermission.query.filter_by(user_id=u.id).all())
#     } for u in users])

@app.route('/api/users', methods=['GET'])
@admin_required
def get_users():
    users = User.query.all()
    users = [u for u in User.query.all() if not _is_master_user(u)]

    return jsonify([{
        'id': u.id,
        'username': u.username,
        'role': u.role,
        'permissions': ','.join(p.permission for p in UserPermission.query.filter_by(user_id=u.id).all())
    } for u in users])

# 2. Add User (Updated to fix hashing and email constraints)
@app.route('/api/users', methods=['POST'])
@admin_required
def add_user():
    data = request.json
    
    # Check if user already exists to prevent crashes
    if User.query.filter_by(username=data['username']).first():
        return jsonify({'error': 'Username already exists'}), 400
        
    # Create the user and auto-generate a dummy email to satisfy the database
    new_user = User(
        username=data['username'],
        email=f"{data['username'].lower().replace(' ', '')}@medicio-lab.com", 
        role=data['role']
    )
    
    # IMPORTANT: Hash the password using the function from your user.py model!
    new_user.set_password(data['password'])

    db.session.add(new_user)
    db.session.commit()

    sync_user_permissions(new_user, DEFAULT_PERMISSIONS)
    db.session.commit()

    return jsonify({'success': True, 'message': 'User added successfully'})

# @app.route('/api/users/<int:user_id>', methods=['DELETE'])
# @admin_required
# def delete_user(user_id):
#     user = User.query.get(user_id)
#     if user and user.role != 'lab_master': # Protect the master account!
#         db.session.delete(user)
#         db.session.commit()
#         return jsonify({'success': True})
#     return jsonify({'error': 'Cannot delete this user'}), 400

@app.route('/api/users/<int:user_id>', methods=['DELETE'])
@admin_required
def delete_user(user_id):
    user = User.query.get(user_id)
    if not user or _is_master_user(user):
        return jsonify({'error': 'Cannot delete this user'}), 403
    db.session.delete(user)
    db.session.commit()
    return jsonify({'success': True})


# @app.route('/api/auth/users/<int:user_id>/permissions', methods=['PUT'])
# @admin_required
# def update_permissions(user_id):
#     user = User.query.get(user_id)
#     if not user: return jsonify({'error': 'User not found'}), 404
    
#     # Expecting a comma-separated string like "dashboard,patients,reports"
#     sync_user_permissions(user, request.json.get('permissions', ''))
#     db.session.commit()
#     return jsonify({'success': True})

@app.route('/api/auth/users/<int:user_id>/permissions', methods=['PUT'])
@admin_required
def update_permissions(user_id):
    user = User.query.get(user_id)
    if not user:
        return jsonify({'error': 'User not found'}), 404

    # Non-masters cannot modify master accounts, and must respect org allow_admin_manage_users
    if not _is_current_user_master() and _is_master_user(user):
        return jsonify({'error': 'Forbidden'}), 403

    if not is_session_master():
        acting_user = db.session.get(User, session.get('user_id'))
        org_id = user.organization_id or (acting_user.organization_id if acting_user else None)
        if org_id:
            org = db.session.get(Organization, org_id)
            if org and org.allow_admin_manage_users is False:
                return jsonify({'error': 'Master has disabled the Manage Users feature for Admins in this organisation.'}), 403

    raw_perms = request.json.get('permissions', '')
    requested = [p.strip() for p in raw_perms.split(',') if p.strip()]

    # Non-master admins can only grant permissions they themselves have,
    # and can NEVER grant or revoke the master-only `whatsapp_pairing` permission.
    if not is_session_master():
        acting_perms = {
            p.permission for p in UserPermission.query.filter_by(user_id=session.get('user_id')).all()
        }
        existing_target_has_pairing = (
            UserPermission.query.filter_by(user_id=user.id, permission='whatsapp_pairing').first() is not None
        )
        requested = [p for p in requested if p in acting_perms and p != 'whatsapp_pairing']
        if existing_target_has_pairing:
            requested.append('whatsapp_pairing')

    sync_user_permissions(user, ','.join(requested))
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/check-admin', methods=['GET'])
def check_admin():
    # Assuming you have a way to identify the current user (e.g., session)
    current_user = session.get('username') 
    
    if os.path.exists('admins.json'):
        with open('admins.json', 'r') as f:
            admins = json.load(f)
            # Check if user is in the list
            is_admin = current_user in admins
            return jsonify({'is_admin': is_admin})
            
    return jsonify({'is_admin': False})

def _caller_is_admin_or_master():
    if is_session_master():
        return True
    return str(session.get('role') or '').strip().lower() == 'admin'


# Route 1: Get all tests (Used by the frontend to load the table)
@app.route('/api/tests', methods=['GET'])
def get_all_tests():
    tests = LabTest.query.all()
    return jsonify([t.to_dict() for t in tests])


# Route 2: Add or Edit a test (price & parameters freeze after initial save for non-admin users)
@app.route('/api/tests', methods=['POST'])
def save_test():
    data = request.json or {}
    test_id = data.get('id')
    is_admin = _caller_is_admin_or_master()
    pending_params = bool(data.get('pending_params_setup', False))

    if test_id:
        test = LabTest.query.get(test_id)
        if not test:
            return jsonify({'error': 'Test not found'}), 404

        new_price = float(data['price'])
        locked = (True if test.is_locked is None else bool(test.is_locked)) and not bool(test.edit_approved)
        if not is_admin and locked and abs(new_price - float(test.price or 0.0)) > 0.0001:
            return jsonify({
                'error': 'Price and parameters are frozen on this test. Request Admin approval before editing.',
                'locked': True,
            }), 403

        test.name = data['name']
        if is_admin or not locked:
            test.price = new_price
        if 'sample_type' in data:
            test.sample_type = data['sample_type']

        # Re-lock automatically after an approved non-admin edit (unless params save immediately follows)
        if not is_admin and bool(test.edit_approved) and not pending_params:
            test.is_locked = True
            test.edit_approved = False
            test.edit_requested = False
    else:
        # New test: stays unlocked briefly ONLY during initial parameter creation pass, then locked via /lock
        test = LabTest(
            name=data['name'],
            price=float(data['price']),
            sample_type=data.get('sample_type', 'Unspecified'),
            is_locked=(not pending_params),
            edit_requested=False,
            edit_approved=False,
        )
        db.session.add(test)

    db.session.commit()
    return jsonify({
        'success': True,
        'message': 'Test saved successfully!',
        'id': test.id,
        'test': test.to_dict(),
    })


@app.route('/api/tests/<int:test_id>/lock', methods=['POST'])
def finalize_test_lock(test_id):
    """Freeze a test's price & parameters after initial creation or after an approved edit finishes."""
    test = LabTest.query.get(test_id)
    if not test:
        return jsonify({'error': 'Test not found'}), 404
    test.is_locked = True
    test.edit_approved = False
    test.edit_requested = False
    db.session.commit()
    return jsonify({'success': True, 'test': test.to_dict()})


@app.route('/api/tests/<int:test_id>/request-edit', methods=['POST'])
def request_test_edit_approval(test_id):
    """Non-admin requests Admin approval to edit a frozen test's price/parameters."""
    test = LabTest.query.get(test_id)
    if not test:
        return jsonify({'error': 'Test not found'}), 404
    data = request.get_json(silent=True) or {}
    reason = str(data.get('reason') or '').strip()[:400]
    requester = session.get('username') or 'user'
    test.edit_requested = True
    test.edit_requested_by = requester
    test.edit_request_reason = reason
    db.session.add(AdminNotification(
        message=f"🔓 {requester} requested Admin approval to edit test '{test.name}' (price/parameters)" + (f": {reason}" if reason else ''),
        type='info',
        target_tab='test-list',
        permission='test-list',
        action=f'test-edit-request:{test.id}',
    ))
    db.session.commit()
    return jsonify({'success': True, 'test': test.to_dict()})


@app.route('/api/tests/<int:test_id>/approve-edit', methods=['POST'])
@admin_required
def approve_test_edit(test_id):
    """Admin/Master approves or re-locks editing of a test's price & parameters."""
    test = LabTest.query.get(test_id)
    if not test:
        return jsonify({'error': 'Test not found'}), 404
    data = request.get_json(silent=True) or {}
    approve = True if data.get('approve') is None else bool(data.get('approve'))
    actor = session.get('username') or 'admin'
    test.edit_approved = approve
    test.is_locked = not approve
    if approve:
        test.edit_approved_by = actor
        test.edit_approved_at = now_cairo().strftime('%Y-%m-%d %H:%M:%S')
        test.edit_requested = False
    db.session.commit()
    return jsonify({'success': True, 'test': test.to_dict()})


# Route 3: Delete a test
@app.route('/api/tests/<int:test_id>', methods=['DELETE'])
def delete_test(test_id):
    # Find the exact test in your LabTest database model
    test = LabTest.query.get(test_id)

    # If the test doesn't exist, return an error
    if not test:
        return jsonify({'error': 'Test not found'}), 404

    # VisitTest/TransactionLineItem/TestPanelItem.lab_test_id are all explicitly
    # ON DELETE RESTRICT (see junctions.py/test_panel.py) — a test that's ever been booked,
    # billed, or added to a panel can't be deleted, by design: those rows are real visit/
    # order/financial history that must not silently vanish just because the test itself
    # is removed. Checked here up front instead of just letting the resulting
    # IntegrityError bubble up as a generic 500, so the user sees exactly why (previously:
    # every one of these always failed silently, and the bulk-delete UI just reported
    # "0 tests deleted" with no explanation).
    visit_count = VisitTest.query.filter_by(lab_test_id=test_id).count()
    transaction_count = TransactionLineItem.query.filter_by(lab_test_id=test_id).count()
    panel_count = TestPanelItem.query.filter_by(lab_test_id=test_id).count()
    if visit_count or transaction_count or panel_count:
        reasons = []
        if visit_count:
            reasons.append(f'{visit_count} booked visit(s)')
        if transaction_count:
            reasons.append(f'{transaction_count} transaction(s)')
        if panel_count:
            reasons.append(f'{panel_count} panel(s)')
        return jsonify({'error': f'Cannot delete "{test.name}": still referenced by {", ".join(reasons)}.'}), 409

    try:
        # Delete it and save the changes to the database
        db.session.delete(test)
        db.session.commit()

        return jsonify({'success': True, 'message': f'Test {test_id} deleted successfully!'}), 200

    except Exception as e:
        # If something goes wrong with the database, roll back to prevent crashes
        db.session.rollback()
        print(f"Error deleting test: {e}")
        return jsonify({'error': 'Failed to delete test from database'}), 500


# --- TEST PANELS (e.g. "Lipid Profile") — quick-select bundles for the Book Tests modal.
# Purely a UI convenience: member tests are just regular VisitTest rows, same as if checked
# one at a time. Starts empty; admin creates/edits/deletes freely (no seeded defaults). ---

def _sanitize_panel_color(raw_color, default='#5cbdb9'):
    val = (raw_color or '').strip()
    if re.fullmatch(r'#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}', val):
        return val
    return default


@app.route('/api/panels', methods=['GET'])
def get_all_panels():
    panels = TestPanel.query.all()
    items = (TestPanelItem.query
             .filter(TestPanelItem.panel_id.in_([p.id for p in panels]))
             .order_by(TestPanelItem.position).all()) if panels else []
    tests_by_panel = {}
    for it in items:
        tests_by_panel.setdefault(it.panel_id, []).append(it.lab_test_id)
    lab_tests_by_id = {t.id: t for t in LabTest.query.all()}
    return jsonify([{
        'id': p.id,
        'name': p.name,
        'color': p.color or '#5cbdb9',
        'lab_test_ids': tests_by_panel.get(p.id, []),
        'tests': [{
            'id': tid,
            'name': lab_tests_by_id[tid].name if tid in lab_tests_by_id else None,
            'price': lab_tests_by_id[tid].price if tid in lab_tests_by_id else 0,
            'sample_type': lab_tests_by_id[tid].sample_type if tid in lab_tests_by_id else 'Unspecified',
        } for tid in tests_by_panel.get(p.id, [])],
    } for p in panels])


@app.route('/api/panels', methods=['POST'])
def create_panel():
    data = request.json or {}
    if not data.get('name'):
        return jsonify({'error': 'Missing required field: name'}), 400
    panel = TestPanel(name=data['name'], color=_sanitize_panel_color(data.get('color')))
    db.session.add(panel)
    db.session.commit()
    for i, test_id in enumerate(data.get('lab_test_ids', [])):
        db.session.add(TestPanelItem(panel_id=panel.id, lab_test_id=test_id, position=i))
    db.session.commit()
    return jsonify({'success': True, 'id': panel.id, 'color': panel.color}), 201


@app.route('/api/panels/<int:panel_id>', methods=['PUT'])
def update_panel(panel_id):
    panel = TestPanel.query.get(panel_id)
    if not panel:
        return jsonify({'error': 'Panel not found'}), 404
    data = request.json or {}
    panel.name = data.get('name', panel.name)
    if 'color' in data:
        panel.color = _sanitize_panel_color(data.get('color'), default=panel.color or '#5cbdb9')
    TestPanelItem.query.filter_by(panel_id=panel_id).delete()
    for i, test_id in enumerate(data.get('lab_test_ids', [])):
        db.session.add(TestPanelItem(panel_id=panel_id, lab_test_id=test_id, position=i))
    db.session.commit()
    return jsonify({'success': True, 'color': panel.color})


@app.route('/api/panels/<int:panel_id>', methods=['DELETE'])
def delete_panel(panel_id):
    panel = TestPanel.query.get(panel_id)
    if not panel:
        return jsonify({'error': 'Panel not found'}), 404
    db.session.delete(panel)
    db.session.commit()
    return jsonify({'success': True})


import json

_SPECIALTY_TEST_KEYWORDS = {
    'cardio': ('lipid', 'cholesterol', 'triglyceride', 'troponin', 'ck', 'crp', 'd-dimer', 'bnp', 'pt', 'inr', 'cbc'),
    'endocrin': ('hba1c', 'glucose', 'sugar', 'tsh', 't3', 't4', 'thyroid', 'insulin', 'vitamin d', 'cortisol', 'calcium'),
    'ob/gyn': ('hcg', 'cbc', 'ferritin', 'iron', 'prolactin', 'fsh', 'lh', 'estrogen', 'progesterone', 'tsh', 'rubella', 'urine'),
    'gyn': ('hcg', 'cbc', 'ferritin', 'iron', 'prolactin', 'fsh', 'lh', 'tsh', 'urine'),
    'pediatr': ('cbc', 'crp', 'vitamin d', 'ferritin', 'iron', 'stool', 'urine', 'calcium', 'aso'),
    'nephro': ('creatinine', 'urea', 'uric', 'kidney', 'kft', 'renal', 'electrolyte', 'sodium', 'potassium', 'urine', 'albumin'),
    'gastro': ('liver', 'lft', 'alt', 'ast', 'bilirubin', 'h. pylori', 'pylori', 'stool', 'amylase', 'lipase', 'hepatitis'),
    'hemato': ('cbc', 'ferritin', 'iron', 'b12', 'folate', 'pt', 'ptt', 'inr', 'esr', 'reticulocyte', 'coagulation'),
    'ortho': ('vitamin d', 'calcium', 'uric', 'rheumatoid', 'rf', 'crp', 'esr', 'alkaline'),
    'rheumat': ('rf', 'rheumatoid', 'ana', 'crp', 'esr', 'uric', 'anti-ccp', 'cbc', 'vitamin d'),
    'urolog': ('urine', 'psa', 'creatinine', 'urea', 'uric', 'semen', 'culture'),
    'dermat': ('ige', 'cbc', 'zinc', 'ferritin', 'vitamin d', 'tsh', 'liver'),
    'internal': ('cbc', 'hba1c', 'lipid', 'liver', 'kidney', 'creatinine', 'tsh', 'vitamin d', 'crp', 'urine'),
    'general': ('cbc', 'glucose', 'hba1c', 'lipid', 'liver', 'kidney', 'urine', 'tsh'),
    'family': ('cbc', 'glucose', 'hba1c', 'lipid', 'tsh', 'vitamin d', 'urine'),
}


def _normalize_potential_tests(raw):
    if raw is None:
        return ''
    if isinstance(raw, list):
        items = [str(x or '').strip() for x in raw]
    else:
        items = [x.strip() for x in str(raw).split(',')]
    seen = set()
    cleaned = []
    for item in items:
        if item and item.lower() not in seen:
            seen.add(item.lower())
            cleaned.append(item)
    return ', '.join(cleaned)


def _suggest_potential_tests(specialty, ordered_counts, catalog_ranked, max_items=4):
    """Suggest high-value catalog tests a physician has NOT ordered yet (prioritizing
    specialty-matched tests first, then top popular lab tests)."""
    ordered_lower = {k.lower() for k in ordered_counts.keys()}
    spec_low = (specialty or '').strip().lower()
    matched_keywords = []
    for prefix, kws in _SPECIALTY_TEST_KEYWORDS.items():
        if prefix in spec_low:
            matched_keywords.extend(kws)

    suggestions = []
    seen = set()

    if matched_keywords:
        for tname, _cnt in catalog_ranked:
            low = tname.lower()
            if low in ordered_lower or low in seen:
                continue
            if any(kw in low for kw in matched_keywords):
                suggestions.append(tname)
                seen.add(low)
                if len(suggestions) >= max_items:
                    return suggestions

    for tname, _cnt in catalog_ranked:
        low = tname.lower()
        if low in ordered_lower or low in seen:
            continue
        suggestions.append(tname)
        seen.add(low)
        if len(suggestions) >= max_items:
            break

    return suggestions


def _ensure_physician_in_directory(raw_name):
    """Auto-sync a referring physician typed during booking into the `physicians` table
    (case-insensitive check) so the Physicians tab always reflects newly used doctors."""
    clean = (raw_name or '').strip()
    if not clean or clean.lower() == 'self':
        return None
    existing = Physician.query.filter(db.func.lower(Physician.name) == clean.lower()).first()
    if existing:
        return existing
    phys = Physician(name=clean, is_active=True)
    db.session.add(phys)
    return phys


@app.route('/api/physicians', methods=['GET'])
def get_physicians():
    """Sorted list of active referring-physician names (union of the Physicians directory
    and previously-used `PatientVisit.referred_by` values, excluding 'Self'). Used by
    booking, dashboard, statistics, transaction history, and reports datalists."""
    seen = {}
    for p in Physician.query.filter_by(is_active=True).order_by(Physician.name.asc()).all():
        clean = (p.name or '').strip()
        if clean and clean.lower() != 'self':
            seen.setdefault(clean.lower(), clean)

    inactive_names = {
        (p.name or '').strip().lower()
        for p in Physician.query.filter_by(is_active=False).all()
        if (p.name or '').strip()
    }

    rows = (db.session.query(PatientVisit.referred_by)
            .filter(PatientVisit.referred_by.isnot(None), PatientVisit.referred_by != '',
                    PatientVisit.referred_by != 'Self')
            .distinct()
            .order_by(PatientVisit.referred_by)
            .all())
    for (ref,) in rows:
        clean = (ref or '').strip()
        low = clean.lower()
        if clean and low != 'self' and low not in inactive_names:
            seen.setdefault(low, clean)

    return jsonify(sorted(seen.values(), key=lambda s: s.lower()))


@app.route('/api/physicians/directory', methods=['GET'])
def get_physicians_directory():
    """Rich physician directory combining saved Physician records with any legacy physician
    names from PatientVisit.referred_by, enriched with synced referral visit/revenue/test stats."""
    search = (request.args.get('search') or '').strip().lower()
    specialty_filter = (request.args.get('specialty') or '').strip().lower()
    status_filter = (request.args.get('status') or 'all').strip().lower()

    # 1. Load saved Physician records
    saved_rows = Physician.query.order_by(Physician.name.asc()).all()
    by_lower = {}
    for p in saved_rows:
        key = (p.name or '').strip().lower()
        if not key:
            continue
        item = p.to_dict()
        item['in_directory'] = True
        item['total_visits'] = 0
        item['unique_patients'] = 0
        item['total_revenue'] = 0.0
        item['total_paid'] = 0.0
        item['last_visit_date'] = ''
        item['top_tests'] = []
        by_lower[key] = item

    # 2. Aggregate live referral metrics from PatientVisit + TransactionList + VisitTest
    txn_map = {}
    for tid, final_pay, amt_paid in db.session.query(
        TransactionList.transaction_id, TransactionList.final_payment, TransactionList.amount_paid
    ).all():
        txn_map[tid] = (float(final_pay or 0.0), float(amt_paid or 0.0))

    visit_tests_map = {}
    global_test_counts = {}
    for vid, tname in (
        db.session.query(VisitTest.visit_id, LabTest.name)
        .join(LabTest, VisitTest.lab_test_id == LabTest.id)
        .all()
    ):
        visit_tests_map.setdefault(vid, []).append(tname)
        global_test_counts[tname] = global_test_counts.get(tname, 0) + 1

    all_catalog_tests = [t.name for t in LabTest.query.order_by(LabTest.name.asc()).all() if t.name]
    catalog_ranked = sorted(
        [(name, global_test_counts.get(name, 0)) for name in all_catalog_tests],
        key=lambda kv: (-kv[1], kv[0].lower()),
    )

    patient_sets = {}
    test_counts = {}

    for v in PatientVisit.query.all():
        ref = (v.referred_by or '').strip()
        if not ref or ref.lower() == 'self':
            continue
        key = ref.lower()
        if key not in by_lower:
            by_lower[key] = {
                'id': None,
                'name': ref,
                'specialty': '',
                'phone': '',
                'email': '',
                'clinic_hospital': '',
                'discount_rate': 0.0,
                'potential_tests': [],
                'notes': '',
                'is_active': True,
                'created_at': None,
                'updated_at': None,
                'in_directory': False,
                'total_visits': 0,
                'unique_patients': 0,
                'total_revenue': 0.0,
                'total_paid': 0.0,
                'last_visit_date': '',
                'top_tests': [],
            }
        entry = by_lower[key]
        entry['total_visits'] += 1
        patient_sets.setdefault(key, set()).add(v.patient_id)
        final_pay, amt_paid = txn_map.get(v.visit_id, (0.0, 0.0))
        entry['total_revenue'] = round(entry['total_revenue'] + final_pay, 2)
        entry['total_paid'] = round(entry['total_paid'] + amt_paid, 2)
        if v.date and (not entry['last_visit_date'] or str(v.date) > entry['last_visit_date']):
            entry['last_visit_date'] = str(v.date)
        tc = test_counts.setdefault(key, {})
        for tname in visit_tests_map.get(v.id, []):
            tc[tname] = tc.get(tname, 0) + 1

    all_items = []
    specialties_set = set()
    for key, entry in by_lower.items():
        entry['unique_patients'] = len(patient_sets.get(key, set()))
        tc = test_counts.get(key, {})
        ranked_tests = sorted(tc.items(), key=lambda kv: (-kv[1], kv[0].lower()))
        total_v = max(1, entry['total_visits'])
        frequent_tests = [
            {
                'name': name,
                'count': cnt,
                'share_pct': round((cnt * 100.0) / total_v, 1),
            }
            for name, cnt in ranked_tests[:8]
        ]
        entry['frequent_tests'] = frequent_tests
        entry['top_tests'] = [ft['name'] for ft in frequent_tests[:4]]

        # Potential tests are estimated by default from the frequently demanded tests
        # in this physician's patients' prescriptions (ranked by frequency).
        estimated_names = [ft['name'] for ft in frequent_tests]
        custom_pt = entry.get('potential_tests') or []
        merged = list(estimated_names)
        seen_low = {n.lower() for n in merged}
        for cname in custom_pt:
            if cname.lower() not in seen_low:
                merged.append(cname)
                seen_low.add(cname.lower())

        entry['suggested_potential_tests'] = estimated_names
        entry['effective_potential_tests'] = merged
        entry['potential_tests_source'] = (
            'prescriptions' if estimated_names else ('custom' if custom_pt else 'none')
        )
        if entry['specialty']:
            specialties_set.add(entry['specialty'])
        all_items.append(entry)

    all_items.sort(key=lambda r: (-r['total_visits'], r['name'].lower()))

    summary = {
        'total_physicians': len(all_items),
        'active_physicians': sum(1 for r in all_items if r['is_active']),
        'directory_count': sum(1 for r in all_items if r['in_directory']),
        'unsaved_from_visits': sum(1 for r in all_items if not r['in_directory']),
        'total_referred_visits': sum(r['total_visits'] for r in all_items),
        'total_referred_revenue': round(sum(r['total_revenue'] for r in all_items), 2),
        'specialties': sorted(specialties_set, key=lambda s: s.lower()),
    }

    filtered = []
    for r in all_items:
        if status_filter == 'active' and not r['is_active']:
            continue
        if status_filter == 'inactive' and r['is_active']:
            continue
        if status_filter == 'unsaved' and r['in_directory']:
            continue
        if specialty_filter and (r['specialty'] or '').lower() != specialty_filter:
            continue
        if search:
            hay = ' '.join([
                r['name'], r['specialty'], r['phone'], r['email'], r['clinic_hospital'], r['notes'],
                ' '.join(r.get('effective_potential_tests') or []),
            ]).lower()
            if search not in hay:
                continue
        filtered.append(r)

    return jsonify({'items': filtered, 'summary': summary})


@app.route('/api/physicians', methods=['POST'])
def create_physician():
    data = request.get_json(silent=True) or {}
    name = (data.get('name') or '').strip()
    if not name or name.lower() == 'self':
        return jsonify({'error': 'Physician name is required (and cannot be "Self").'}), 400

    existing = Physician.query.filter(db.func.lower(Physician.name) == name.lower()).first()
    if existing:
        return jsonify({'error': f'A physician named "{existing.name}" already exists.'}), 409

    try:
        discount_rate = max(0.0, min(100.0, float(data.get('discount_rate') or 0.0)))
    except (TypeError, ValueError):
        discount_rate = 0.0

    phys = Physician(
        name=name,
        specialty=(data.get('specialty') or '').strip(),
        phone=(data.get('phone') or '').strip(),
        email=(data.get('email') or '').strip(),
        clinic_hospital=(data.get('clinic_hospital') or '').strip(),
        discount_rate=discount_rate,
        potential_tests=_normalize_potential_tests(data.get('potential_tests')),
        notes=(data.get('notes') or '').strip(),
        is_active=bool(data.get('is_active', True)),
    )
    db.session.add(phys)
    db.session.commit()
    log_activity('create', 'physicians', resource_id=str(phys.id), description=f'Added physician {phys.name}')
    return jsonify({'success': True, 'physician': phys.to_dict()}), 201


@app.route('/api/physicians/<int:physician_id>', methods=['PUT'])
def update_physician(physician_id):
    phys = db.session.get(Physician, physician_id)
    if not phys:
        return jsonify({'error': 'Physician not found'}), 404

    data = request.get_json(silent=True) or {}
    new_name = (data.get('name') if 'name' in data else phys.name) or ''
    new_name = new_name.strip()
    if not new_name or new_name.lower() == 'self':
        return jsonify({'error': 'Physician name is required (and cannot be "Self").'}), 400

    conflict = Physician.query.filter(
        db.func.lower(Physician.name) == new_name.lower(),
        Physician.id != physician_id,
    ).first()
    if conflict:
        return jsonify({'error': f'Another physician named "{conflict.name}" already exists.'}), 409

    old_name = phys.name
    phys.name = new_name
    if 'specialty' in data:
        phys.specialty = (data.get('specialty') or '').strip()
    if 'phone' in data:
        phys.phone = (data.get('phone') or '').strip()
    if 'email' in data:
        phys.email = (data.get('email') or '').strip()
    if 'clinic_hospital' in data:
        phys.clinic_hospital = (data.get('clinic_hospital') or '').strip()
    if 'discount_rate' in data:
        try:
            phys.discount_rate = max(0.0, min(100.0, float(data.get('discount_rate') or 0.0)))
        except (TypeError, ValueError):
            pass
    if 'potential_tests' in data:
        phys.potential_tests = _normalize_potential_tests(data.get('potential_tests'))
    if 'notes' in data:
        phys.notes = (data.get('notes') or '').strip()
    if 'is_active' in data:
        phys.is_active = bool(data.get('is_active'))

    # Keep all historical visits & financial A/B tests synced if physician was renamed
    renamed_visits = 0
    if old_name and old_name != new_name:
        renamed_visits = PatientVisit.query.filter(
            db.func.lower(PatientVisit.referred_by) == old_name.lower()
        ).update({'referred_by': new_name}, synchronize_session=False)
        FinancialABTest.query.filter(
            FinancialABTest.target_type == 'physician',
            db.func.lower(FinancialABTest.target_name) == old_name.lower(),
        ).update({'target_name': new_name}, synchronize_session=False)

    db.session.commit()
    log_activity(
        'update', 'physicians', resource_id=str(phys.id),
        description=f'Updated physician {phys.name}' + (f' (renamed from {old_name}, synced {renamed_visits} visits)' if old_name != new_name else ''),
    )
    return jsonify({'success': True, 'physician': phys.to_dict(), 'synced_visits': renamed_visits})


@app.route('/api/physicians/<int:physician_id>', methods=['DELETE'])
def delete_physician(physician_id):
    phys = db.session.get(Physician, physician_id)
    if not phys:
        return jsonify({'error': 'Physician not found'}), 404
    name = phys.name
    db.session.delete(phys)
    db.session.commit()
    log_activity('delete', 'physicians', resource_id=str(physician_id), description=f'Deleted physician {name} from directory')
    return jsonify({'success': True})


@app.route('/api/physicians/import-from-visits', methods=['POST'])
def import_physicians_from_visits():
    """Bulk-import all unique referring physician names currently on PatientVisit records
    into the Physicians directory table so staff can manage their profiles."""
    rows = (
        db.session.query(PatientVisit.referred_by)
        .filter(PatientVisit.referred_by.isnot(None), PatientVisit.referred_by != '', PatientVisit.referred_by != 'Self')
        .distinct()
        .all()
    )
    existing_lower = {(p.name or '').strip().lower() for p in Physician.query.all()}
    added = 0
    for (ref,) in rows:
        clean = (ref or '').strip()
        if clean and clean.lower() != 'self' and clean.lower() not in existing_lower:
            db.session.add(Physician(name=clean, is_active=True))
            existing_lower.add(clean.lower())
            added += 1
    db.session.commit()
    if added:
        log_activity('create', 'physicians', description=f'Imported {added} physician(s) from existing visits')
    return jsonify({'success': True, 'imported': added})


@app.route('/api/transactions', methods=['POST'])
def save_transaction():
    data = request.json

    # Booking timestamp is always server-generated (Cairo local time), never trusted from
    # the client — the client's own clock/timezone could be wrong or misconfigured, and this
    # value is what every Dashboard/Transaction History table displays. Computed once and
    # reused for both rows below so they always agree exactly.
    booking_date = now_cairo().strftime('%Y-%m-%d %H:%M:%S')

    # 1. Save to TransactionList (Billing info)
    total_price = float(data.get('total_price') or 0.0)
    discount_pct = max(0, min(100, int(data.get('discount_percentage') or 0)))
    raw_fraction = max(0.0, float(data.get('fraction_discount') or 0.0))
    if total_price > 0:
        after_pct = max(0.0, total_price - total_price * (discount_pct / 100.0))
        fraction_discount = round(min(after_pct, raw_fraction), 2)
        final_payment = round(max(0.0, after_pct - fraction_discount), 2)
    else:
        fraction_discount = round(raw_fraction, 2)
        final_payment = round(max(0.0, float(data.get('final_payment') or 0.0)), 2)

    # amount_paid defaults to the full due amount (fully paid) when the field is omitted;
    # remaining_fees is always computed here, never trusted from the client.
    amount_paid = round(max(0.0, float(data.get('amount_paid', final_payment))), 2)
    remaining_fees = round(max(0.0, final_payment - amount_paid), 2)
    new_transaction = TransactionList(
        transaction_id=data['transaction_id'],
        patient_id=data['patient_id'],
        patient_name=data['patient_name'],
        patient_phone=data['patient_phone'],
        date=booking_date,
        total_price=total_price,
        discount_percentage=discount_pct,
        fraction_discount=fraction_discount,
        payment_method=data['payment_method'],
        final_payment=final_payment,
        amount_paid=amount_paid,
        remaining_fees=remaining_fees,
    )
    db.session.add(new_transaction)

    # 2. Save to PatientVisit (Historical row for the Dashboard)
    raw_physician = (data.get('physician_name') or '').strip()
    new_visit = PatientVisit(
        patient_id=data['patient_id'],
        patient_name=data['patient_name'],
        visit_id=data['transaction_id'],
        date=booking_date,
        last_activity_at=booking_date,
        status='pending', # Explicitly set this to pending
        referred_by=raw_physician or 'Self',
    )
    db.session.add(new_visit)
    booked_client = Client.query.get(data['patient_id'])
    if booked_client:
        booked_client.updated_at = datetime.utcnow()
    _ensure_physician_in_directory(raw_physician)

    # 3. REMOVED: Do not overwrite the patient's test_type or sample_status here anymore!

    db.session.commit()

    # data['prices'] is the real per-test price chosen at booking time, so this is a true
    # price_at_sale snapshot (unlike the Phase 1 backfill, which had no historical price to
    # work from and used lab_tests.price at backfill time instead).
    sync_visit_tests(new_visit, data['tests'])
    sync_transaction_line_items(new_transaction, data['tests'], data.get('prices', []))
    db.session.commit()

    return jsonify({
        'success': True,
        'id': new_visit.id,
        'visit_id': new_visit.id,
        'visit_code': new_visit.visit_id,
        'message': 'Transaction and Visit recorded successfully!',
    })
    
@app.route('/api/visits', methods=['GET'])
def get_all_visits():
    """Fetches historical test orders for the Dashboard.

    Bulk-fetches everything up front instead of the old per-visit
    get_visit_test_names()/get_completed_test_names()/get_visit_report_url()/
    Client.query.get() calls, which each ran their own query PER VISIT — ~4 round-trips
    per row, or tens of thousands of queries total at real data volume (measured ~47s for
    ~5k visits). This does the same job in a handful of queries regardless of row count.

    Supports optional pagination + filtering via ?page=&per_page=&status=&date_from=&
    date_to=&gender=&search=&physician= — omit `page` to get the full unfiltered list
    exactly as before (still used by loadInitialData() for dashboard KPI counts, the demand
    chart, and per-patient visit history, all of which need the complete dataset).
    """
    query = PatientVisit.query

    status = request.args.get('status')
    if status:
        if status == 'finished_results':
            query = query.filter(PatientVisit.status.in_([
                'partially_delivered',
                'awaiting_approval',
                'finished_send_failed',
                'suspended_delivery',
                'results_delivered_by_link',
            ]))
        elif status == 'delivered_results':
            query = query.filter(PatientVisit.status == 'results_delivered_by_link')
        elif ',' in status:
            parts = [s.strip() for s in status.split(',') if s.strip()]
            query = query.filter(PatientVisit.status.in_(parts))
        else:
            query = query.filter(PatientVisit.status == status)

    activity_col = func.coalesce(func.nullif(PatientVisit.last_activity_at, ''), PatientVisit.date)

    date_from = request.args.get('date_from')
    date_to = request.args.get('date_to')
    if date_from:
        query = query.filter(activity_col >= date_from)
    if date_to:
        query = query.filter(activity_col <= date_to + ' 23:59:59')

    gender = request.args.get('gender')
    search = request.args.get('search')
    if gender or search:
        query = query.join(Client, Client.id == PatientVisit.patient_id, isouter=True)
        if gender:
            query = query.filter(Client.gender == gender)
        if search:
            like = f'%{search}%'
            query = query.filter(or_(
                PatientVisit.visit_id.ilike(like),
                PatientVisit.patient_name.ilike(like),
                Client.phone.ilike(like),
            ))

    physician = request.args.get('physician')
    if physician:
        query = query.filter(PatientVisit.referred_by.ilike(f'%{physician}%'))

    test_filter = (request.args.get('test') or '').strip()
    if test_filter:
        parts = [p.strip() for p in test_filter.split('+') if p.strip()]
        for part in parts:
            subq = (
                db.session.query(VisitTest.visit_id)
                .join(LabTest, VisitTest.lab_test_id == LabTest.id)
                .filter(LabTest.name.ilike(f'%{part}%'))
            )
            query = query.filter(PatientVisit.id.in_(subq))

    sort_dir = (request.args.get('sort') or 'desc').strip().lower()
    if sort_dir == 'asc':
        query = query.order_by(activity_col.asc(), PatientVisit.id.asc())
    else:
        query = query.order_by(activity_col.desc(), PatientVisit.id.desc())

    page = request.args.get('page', type=int)
    total = None
    if page is not None:
        per_page = max(1, min(request.args.get('per_page', 100, type=int), 500))
        total = query.count()
        visits = query.offset((page - 1) * per_page).limit(per_page).all()
    else:
        visits = query.all()

    visit_ids = [v.id for v in visits]
    patient_ids = {v.patient_id for v in visits}

    clients_by_id = {c.id: c for c in Client.query.filter(Client.id.in_(patient_ids)).all()}

    # Booked tests per visit, in booking order — (lab_test_id, name) pairs.
    visit_test_rows = (db.session.query(VisitTest.visit_id, VisitTest.lab_test_id, LabTest.name)
                        .join(LabTest, VisitTest.lab_test_id == LabTest.id)
                        .filter(VisitTest.visit_id.in_(visit_ids))
                        .order_by(VisitTest.visit_id, VisitTest.position)
                        .all())
    tests_by_visit = {}
    for v_id, lab_test_id, name in visit_test_rows:
        tests_by_visit.setdefault(v_id, []).append((lab_test_id, name))

    # Which (visit_id, lab_test_id) pairs have at least one saved result.
    completed_pairs = set(
        db.session.query(TestResult.visit_id, TestResult.lab_test_id)
        .filter(TestResult.visit_id.in_(visit_ids), TestResult.lab_test_id.isnot(None))
        .distinct()
        .all()
    )

    # Report paths per visit, in upload order.
    report_rows = (VisitReport.query
                   .filter(VisitReport.visit_id.in_(visit_ids))
                   .order_by(VisitReport.visit_id, VisitReport.id)
                   .all())
    reports_by_visit = {}
    for r in report_rows:
        reports_by_visit.setdefault(r.visit_id, []).append(r.file_path)

    results = []
    for v in visits:
        booked = tests_by_visit.get(v.id, [])
        completed = [name for lab_test_id, name in booked if (v.id, lab_test_id) in completed_pairs]
        patient = clients_by_id.get(v.patient_id)
        report_paths = reports_by_visit.get(v.id)

        effective_activity = (v.last_activity_at or '').strip() or v.date
        results.append({
            'id': v.id,
            'visit_id': v.visit_id,
            'patient_id': v.patient_id,
            'patient_name': f'{patient.first_name} {patient.last_name}' if patient else v.patient_name,
            'date': v.date,
            'last_activity_at': effective_activity,
            'has_newer_activity': bool(v.last_activity_at and v.date and v.last_activity_at != v.date),
            'tests': [name for _lab_test_id, name in booked],
            # Parallel to 'tests' above (same order) — lab_test_id per booked test, needed to
            # create a LabReferral ("Lab-to-Lab") against a specific test on this visit; kept
            # as a separate array rather than changing 'tests' itself so every existing
            # consumer of the plain name list is unaffected.
            'test_ids': [lab_test_id for lab_test_id, _name in booked],
            'completed_tests': completed,
            'status': getattr(v, 'status', 'pending') or 'pending',
            'phone': patient.phone if patient else 'N/A',
            'report_url': ','.join(report_paths) if report_paths else None,
            'physician_name': v.referred_by,
        })

    if page is not None:
        return jsonify({
            'items': results,
            'page': page,
            'per_page': per_page,
            'total': total,
            'total_pages': max(1, (total + per_page - 1) // per_page),
        })
    return jsonify(results)


@app.route('/api/visits/pending-approval', methods=['GET'])
@require_permission('approve_results')
def get_pending_approval_visits():
    """Test Results > Check — every visit whose results are complete and held for approval
    (LabConfig.require_results_approval was on when it finished). Never matches a visit that
    predates this feature (approval_status is NULL for those, not 'pending_approval'), and
    stays available regardless of the setting's current value so a backlog can always be
    cleared. Unpaginated — this queue is bounded by nature (it only grows as fast as staff
    let it, and gets drained by approving)."""
    visits = PatientVisit.query.filter_by(approval_status='pending_approval').order_by(PatientVisit.id.desc()).all()
    if not visits:
        return jsonify([])

    visit_ids = [v.id for v in visits]
    patient_ids = {v.patient_id for v in visits}
    clients_by_id = {c.id: c for c in Client.query.filter(Client.id.in_(patient_ids)).all()}

    visit_test_rows = (db.session.query(VisitTest.visit_id, LabTest.name)
                        .join(LabTest, VisitTest.lab_test_id == LabTest.id)
                        .filter(VisitTest.visit_id.in_(visit_ids))
                        .order_by(VisitTest.visit_id, VisitTest.position)
                        .all())
    tests_by_visit = {}
    for v_id, name in visit_test_rows:
        tests_by_visit.setdefault(v_id, []).append(name)

    report_rows = (VisitReport.query
                   .filter(VisitReport.visit_id.in_(visit_ids))
                   .order_by(VisitReport.visit_id, VisitReport.id)
                   .all())
    reports_by_visit = {}
    for r in report_rows:
        reports_by_visit.setdefault(r.visit_id, []).append(r.file_path)

    results = []
    for v in visits:
        patient = clients_by_id.get(v.patient_id)
        results.append({
            'id': v.id,
            'visit_id': v.visit_id,
            'patient_id': v.patient_id,
            'patient_name': f'{patient.first_name} {patient.last_name}' if patient else v.patient_name,
            'phone': patient.phone if patient else None,
            'date': v.date,
            'tests': tests_by_visit.get(v.id, []),
            'report_urls': reports_by_visit.get(v.id, []),
        })
    return jsonify(results)


@app.route('/api/visits/approve', methods=['POST'])
@require_permission('approve_results')
def approve_pending_results():
    """Approves one or more pending-approval visits and hands back, per visit, everything the
    frontend needs to actually send the results-ready message (the Node WhatsApp/SMS bot call
    itself always happens client-side in this app — see sendResultsReadyMessage() in
    script_lab.js). Always re-filters to approval_status == 'pending_approval' at the moment
    this runs (never trusts the id list alone) so a double-click, a stale/paginated view, or
    two staff approving concurrently can never double-approve or approve something that was
    never actually pending."""
    data = request.json or {}
    query = PatientVisit.query.filter_by(approval_status='pending_approval')
    if not data.get('approve_all'):
        visit_ids = data.get('visit_ids') or []
        if not visit_ids:
            return jsonify({'error': 'No visits specified'}), 400
        query = query.filter(PatientVisit.id.in_(visit_ids))
    visits = query.all()

    if not visits:
        return jsonify({'success': True, 'approved_count': 0, 'results': []})

    config = LabConfig.get_config()
    approver = session.get('user_id') or 'unknown'
    now = datetime.utcnow()

    patient_ids = {v.patient_id for v in visits}
    clients_by_id = {c.id: c for c in Client.query.filter(Client.id.in_(patient_ids)).all()}

    visit_ids = [v.id for v in visits]
    report_rows = (VisitReport.query
                   .filter(VisitReport.visit_id.in_(visit_ids))
                   .order_by(VisitReport.visit_id, VisitReport.id)
                   .all())
    reports_by_visit = {}
    for r in report_rows:
        reports_by_visit.setdefault(r.visit_id, []).append(r.file_path)

    results = []
    for v in visits:
        v.approval_status = 'approved'
        v.approved_by = str(approver)
        v.approved_at = now
        # This is the actual "waiting for approval" -> "delivered" transition the approval
        # workflow exists for — v.status only reaches 'results_delivered_by_link' here, not
        # when results were first entered/uploaded (see save_results()/upload_report()).
        v.status = 'results_delivered_by_link'
        v.touch_activity()
        patient = clients_by_id.get(v.patient_id)
        if patient:
            patient.sample_status = 'delivered'
            patient.updated_at = datetime.utcnow()
        results.append({
            'visit_id': v.id,
            'patient_id': v.patient_id,
            'patient_name': f'{patient.first_name} {patient.last_name}' if patient else v.patient_name,
            'phone': patient.phone if patient else None,
            'msg_enabled': bool(config.msg_enabled),
            'method': config.msg_method,
            'public_base_url': config.wa_public_base_url or '',
            'message_template': config.wa_message_template or '',
            'lab_name': config.lab_name or '',
            'lab_phone': config.lab_phone or '',
            'report_urls': reports_by_visit.get(v.id, []),
        })
    db.session.commit()

    return jsonify({'success': True, 'approved_count': len(results), 'results': results})


@app.route('/api/visits/<int:visit_id>', methods=['DELETE'])
def delete_visit(visit_id):
    """Deletes one visit/order and everything scoped to it (VisitTest, VisitReport(Page),
    TestResult.visit_id) — all already ON DELETE CASCADE (see junctions.py/test_result.py),
    so a plain delete+commit here is enough. Deliberately does NOT touch any TransactionList
    row tied to the same booking (matched by visit_id string == transaction_id string) —
    removing the order/test-tracking record shouldn't also erase the payment/financial
    record; delete that separately from Transaction History if that's really intended too."""
    visit = db.session.get(PatientVisit, visit_id)
    if not visit:
        return jsonify({'error': 'Visit not found'}), 404
    try:
        db.session.delete(visit)
        db.session.commit()
        return jsonify({'success': True})
    except Exception as e:
        db.session.rollback()
        return jsonify({'error': str(e)}), 500

@app.route('/api/visits/<visit_id>/collect', methods=['PUT'])
def collect_sample(visit_id):
    """Updates the status of a specific historical test row."""
    visit = PatientVisit.query.filter_by(visit_id=visit_id).first()
    if visit:
        visit.status = 'collected'
        visit.touch_activity()
        patient = Client.query.get(visit.patient_id)
        if patient:
            patient.updated_at = datetime.utcnow()
        db.session.commit()
        return jsonify({"success": True, "last_activity_at": visit.last_activity_at})
    return jsonify({"error": "Visit not found"}), 404    

@app.route('/api/transactions', methods=['GET'])
def get_all_transactions():
    """Fetches transaction history. Bulk-fetches test names for the returned transactions
    instead of the old per-transaction get_transaction_test_names() query-per-row (same N+1
    pattern fixed in get_all_visits() — see docs/sumV2.md). Supports optional pagination via
    ?page=&per_page=&date_from=&date_to= — omit `page` to get the full unfiltered list
    exactly as before (still used by fetchTransactionsData() for Financial Overview, which
    needs the complete dataset for revenue totals)."""
    query = TransactionList.query

    date_from = request.args.get('date_from')
    date_to = request.args.get('date_to')
    if date_from:
        query = query.filter(TransactionList.date >= date_from)
    if date_to:
        query = query.filter(TransactionList.date <= date_to + ' 23:59:59')

    if request.args.get('unpaid_only') in ('true', '1'):
        query = query.filter(TransactionList.remaining_fees > 0)

    physician_filter = (request.args.get('physician') or '').strip()
    if physician_filter:
        visit_subq = (
            db.session.query(PatientVisit.visit_id)
            .filter(PatientVisit.referred_by.ilike(f'%{physician_filter}%'))
        )
        query = query.filter(TransactionList.transaction_id.in_(visit_subq))

    test_filter = (request.args.get('test') or '').strip()
    if test_filter:
        parts = [p.strip() for p in test_filter.split('+') if p.strip()]
        for part in parts:
            test_subq = (
                db.session.query(TransactionLineItem.transaction_id)
                .join(LabTest, TransactionLineItem.lab_test_id == LabTest.id)
                .filter(LabTest.name.ilike(f'%{part}%'))
            )
            query = query.filter(TransactionList.id.in_(test_subq))

    # Sum of remaining_fees across every row matching the filters above, not just the
    # current page — computed from the same query before pagination narrows it down.
    total_remaining = query.with_entities(db.func.sum(TransactionList.remaining_fees)).scalar() or 0

    query = query.order_by(TransactionList.id.desc())

    page = request.args.get('page', type=int)
    total = None
    if page is not None:
        per_page = max(1, min(request.args.get('per_page', 100, type=int), 500))
        total = query.count()
        transactions = query.offset((page - 1) * per_page).limit(per_page).all()
    else:
        transactions = query.all()

    transaction_ids = [t.id for t in transactions]
    line_item_rows = (db.session.query(TransactionLineItem.transaction_id, LabTest.name)
                       .join(LabTest, TransactionLineItem.lab_test_id == LabTest.id)
                       .filter(TransactionLineItem.transaction_id.in_(transaction_ids))
                       .order_by(TransactionLineItem.transaction_id, TransactionLineItem.id)
                       .all())
    tests_by_transaction = {}
    for t_id, name in line_item_rows:
        tests_by_transaction.setdefault(t_id, []).append(name)

    # Live client name, not the snapshot taken at booking time — see get_all_visits() above,
    # which already does this for the same reason (a client rename must show up here too).
    patient_ids = {t.patient_id for t in transactions}
    clients_by_id = {c.id: c for c in Client.query.filter(Client.id.in_(patient_ids)).all()}
    txn_codes = [t.transaction_id for t in transactions if t.transaction_id]
    physician_by_tid = {}
    if txn_codes:
        for vid, ref in db.session.query(PatientVisit.visit_id, PatientVisit.referred_by).filter(PatientVisit.visit_id.in_(txn_codes)).all():
            physician_by_tid[vid] = ref or ''

    t_data = []
    for t in transactions:
        patient = clients_by_id.get(t.patient_id)
        t_data.append({
            'id': t.id,
            'transaction_id': t.transaction_id,
            'patient_id': t.patient_id,
            'patient_name': f'{patient.first_name} {patient.last_name}' if patient else t.patient_name,
            'physician_name': physician_by_tid.get(t.transaction_id, ''),
            # ADD OR DEFAULT HERE:
            'date': t.date if t.date else "2026-01-01 00:00:00",
            'tests': tests_by_transaction.get(t.id, []),
            'total_price': t.total_price,
            'discount_percentage': t.discount_percentage,
            'fraction_discount': round(float(t.fraction_discount or 0.0), 2),
            'payment_method': t.payment_method,
            'final_payment': t.final_payment,
            'amount_paid': t.amount_paid if t.amount_paid is not None else t.final_payment,
            'remaining_fees': t.remaining_fees or 0,
        })

    if page is not None:
        return jsonify({
            'items': t_data,
            'page': page,
            'per_page': per_page,
            'total': total,
            'total_pages': max(1, (total + per_page - 1) // per_page),
            'total_remaining': total_remaining,
        })
    return jsonify(t_data)


@app.route('/api/transactions/<int:transaction_id>/payment', methods=['PUT'])
def record_transaction_payment(transaction_id):
    """Records an additional payment against an existing transaction (Transaction History's
    "Complete Payment" action) — lets staff settle an outstanding balance later, in full or
    in part, rather than only at the moment of booking. amount_paid is clamped to
    final_payment (can't "overpay" past the total due); remaining_fees is always
    recomputed server-side from that, same as at booking time."""
    transaction = TransactionList.query.get(transaction_id)
    if not transaction:
        return jsonify({'error': 'Transaction not found'}), 404

    data = request.json or {}
    try:
        additional = float(data.get('amount', 0))
    except (TypeError, ValueError):
        return jsonify({'error': 'Invalid amount'}), 400
    if additional <= 0:
        return jsonify({'error': 'Amount must be greater than zero'}), 400

    current_paid = transaction.amount_paid or 0
    transaction.amount_paid = min(transaction.final_payment, current_paid + additional)
    transaction.remaining_fees = max(0, transaction.final_payment - transaction.amount_paid)
    db.session.commit()

    return jsonify({
        'success': True,
        'amount_paid': transaction.amount_paid,
        'remaining_fees': transaction.remaining_fees,
    })

@app.route('/api/transactions/<int:transaction_id>', methods=['DELETE'])
def delete_transaction(transaction_id):
    """TransactionLineItem rows are ON DELETE CASCADE on transaction_id (see junctions.py),
    so deleting the transaction itself is enough. Deliberately independent of PatientVisit —
    the visit/order this was for, if it still exists, is untouched (see delete_visit())."""
    transaction = db.session.get(TransactionList, transaction_id)
    if not transaction:
        return jsonify({'error': 'Transaction not found'}), 404
    try:
        db.session.delete(transaction)
        db.session.commit()
        return jsonify({'success': True})
    except Exception as e:
        db.session.rollback()
        return jsonify({'error': str(e)}), 500

@app.route('/api/transactions/summary', methods=['GET'])
def get_transactions_summary():
    """Total collected (amount_paid, falling back to final_payment for rows predating
    partial payments — same fallback get_all_transactions() uses) for today/this
    week/this month, all measured in Africa/Cairo local time like every other date
    boundary in this app (see now_cairo())."""
    today = now_cairo().date()
    week_start = today - timedelta(days=today.weekday())  # Monday
    month_start = today.replace(day=1)

    paid_expr = db.func.coalesce(TransactionList.amount_paid, TransactionList.final_payment)

    def total_since(start_date):
        return TransactionList.query.filter(TransactionList.date >= start_date.isoformat()) \
            .with_entities(db.func.sum(paid_expr)).scalar() or 0

    return jsonify({
        'today': total_since(today),
        'this_week': total_since(week_start),
        'this_month': total_since(month_start),
    })


@app.route('/api/financial/overview-analytics', methods=['GET'])
def get_financial_overview_analytics():
    """Comprehensive financial & relational analytics for the Financial Overview dashboard.

    Supports ?range=7d|30d|90d|ytd|all (default: 30d). All date boundaries use Africa/Cairo
    local time so today/week/month/year match every other financial screen in the app.
    Accessible to users with 'financial-overview' permission, Admins/Master, OR any user
    explicitly granted visibility to a pinned dashboard graph by their Admin.
    """
    if 'user_id' not in session:
        return jsonify({'error': 'Authentication required'}), 401
    uid_raw = session.get('user_id')
    is_admin_or_master = is_session_master() or (session.get('role') or '').lower() == 'admin'
    if not is_admin_or_master:
        has_fin_perm = False
        try:
            uid_int = int(uid_raw)
            has_fin_perm = UserPermission.query.filter_by(user_id=uid_int, permission='financial-overview').first() is not None
            if not has_fin_perm:
                prefs = _load_chart_prefs_dict()
                pinned_ids = set(prefs.get('dashboardPinnedIds') or [])
                pgu = prefs.get('pinnedGraphUsers') or {}
                has_shared_pin = any(
                    cid in pinned_ids and isinstance(uids, list) and uid_int in [int(x) for x in uids if str(x).isdigit()]
                    for cid, uids in pgu.items()
                )
                if not has_shared_pin:
                    return jsonify({'error': 'Permission denied'}), 403
        except Exception:
            return jsonify({'error': 'Permission denied'}), 403
    range_key = (request.args.get('range') or '30d').strip().lower()
    if range_key not in ('7d', '30d', '90d', 'ytd', 'all'):
        range_key = '30d'

    today = now_cairo().date()
    today_str = today.isoformat()
    yesterday_str = (today - timedelta(days=1)).isoformat()
    month_str = today_str[:7]
    year_str = today_str[:4]

    if range_key == '7d':
        start_date = today - timedelta(days=6)
        prev_start = start_date - timedelta(days=7)
        prev_end = start_date - timedelta(days=1)
    elif range_key == '30d':
        start_date = today - timedelta(days=29)
        prev_start = start_date - timedelta(days=30)
        prev_end = start_date - timedelta(days=1)
    elif range_key == '90d':
        start_date = today - timedelta(days=89)
        prev_start = start_date - timedelta(days=90)
        prev_end = start_date - timedelta(days=1)
    elif range_key == 'ytd':
        start_date = today.replace(month=1, day=1)
        prev_start = start_date.replace(year=start_date.year - 1)
        try:
            prev_end = today.replace(year=today.year - 1)
        except ValueError:
            prev_end = today.replace(year=today.year - 1, day=28)
    else:
        start_date = None
        prev_start = None
        prev_end = None

    start_str = start_date.isoformat() if start_date else None
    prev_start_str = prev_start.isoformat() if prev_start else None
    prev_end_str = prev_end.isoformat() if prev_end else None

    all_txns = TransactionList.query.all()
    all_payments = Payment.query.all()
    all_clients = Client.query.all()
    all_visits = PatientVisit.query.all()

    clients_by_id = {c.id: c for c in all_clients}

    # Build exact per-transaction line-item revenue + test name lookup
    line_rows = (
        db.session.query(
            TransactionLineItem.transaction_id,
            LabTest.name,
            TransactionLineItem.price_at_sale,
        )
        .join(LabTest, TransactionLineItem.lab_test_id == LabTest.id)
        .all()
    )
    items_by_txn = {}
    for tid, tname, price in line_rows:
        items_by_txn.setdefault(tid, []).append((tname, float(price or 0.0)))

    # Classic headline totals (always independent of range filter)
    daily_rev = 0.0
    yesterday_rev = 0.0
    monthly_rev = 0.0
    yearly_rev = 0.0

    # Last 12 months timeline (YYYY-MM)
    monthly_keys = []
    cur_y, cur_m = today.year, today.month
    for _ in range(12):
        monthly_keys.append(f'{cur_y:04d}-{cur_m:02d}')
        cur_m -= 1
        if cur_m == 0:
            cur_m = 12
            cur_y -= 1
    monthly_keys.reverse()
    monthly_series = {
        k: {'month': k, 'billed': 0.0, 'collected': 0.0, 'expenses': 0.0, 'orders': 0}
        for k in monthly_keys
    }

    # Scoped metrics for selected range + previous comparison window
    def empty_bucket():
        return {
            'gross_billed': 0.0,
            'net_billed': 0.0,
            'discounts': 0.0,
            'collected': 0.0,
            'outstanding': 0.0,
            'expenses': 0.0,
            'orders': 0,
            'unpaid_orders': 0,
            'discounted_orders': 0,
        }

    cur = empty_bucket()
    prev = empty_bucket()

    # Granular breakdown maps (within selected range)
    payment_methods = {}
    test_metrics = {}
    weekday_names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    weekday_map = {
        i: {'day': weekday_names[i], 'revenue': 0.0, 'collected': 0.0, 'orders': 0}
        for i in range(7)
    }
    gender_metrics = {
        'male': {'count': 0, 'revenue': 0.0, 'orders': 0},
        'female': {'count': 0, 'revenue': 0.0, 'orders': 0},
        'other': {'count': 0, 'revenue': 0.0, 'orders': 0},
    }
    for c in all_clients:
        g = (c.gender or '').strip().lower()
        if g == 'male':
            gender_metrics['male']['count'] += 1
        elif g == 'female':
            gender_metrics['female']['count'] += 1
        else:
            gender_metrics['other']['count'] += 1

    # Cash-flow timeline buckets
    use_monthly_buckets = range_key in ('ytd', 'all')
    timeline_map = {}
    if range_key in ('7d', '30d', '90d') and start_date:
        span_days = (today - start_date).days + 1
        for i in range(span_days):
            ds = (start_date + timedelta(days=i)).isoformat()
            timeline_map[ds] = {
                'label': ds,
                'billed': 0.0,
                'collected': 0.0,
                'outstanding': 0.0,
                'expenses': 0.0,
                'orders': 0,
            }
    elif range_key == 'ytd':
        for m in range(1, today.month + 1):
            mk = f'{today.year:04d}-{m:02d}'
            timeline_map[mk] = {
                'label': mk,
                'billed': 0.0,
                'collected': 0.0,
                'outstanding': 0.0,
                'expenses': 0.0,
                'orders': 0,
            }

    top_unpaid = []
    patient_revenue_in_range = {}

    for t in all_txns:
        raw_date = (t.date or '')[:10]
        net_val = float(t.final_payment or 0.0)
        gross_val = float(t.total_price if t.total_price is not None else net_val)
        disc_val = max(0.0, gross_val - net_val)
        paid_val = float(t.amount_paid if t.amount_paid is not None else net_val)
        rem_val = float(t.remaining_fees or 0.0)

        if raw_date == today_str:
            daily_rev += net_val
        if raw_date == yesterday_str:
            yesterday_rev += net_val
        if raw_date.startswith(month_str):
            monthly_rev += net_val
        if raw_date.startswith(year_str):
            yearly_rev += net_val

        ym = raw_date[:7]
        if ym in monthly_series:
            monthly_series[ym]['billed'] += net_val
            monthly_series[ym]['collected'] += paid_val
            monthly_series[ym]['orders'] += 1

        in_cur = (start_str is None) or (raw_date >= start_str and raw_date <= today_str)
        in_prev = (
            prev_start_str is not None
            and prev_end_str is not None
            and prev_start_str <= raw_date <= prev_end_str
        )

        if in_prev:
            prev['gross_billed'] += gross_val
            prev['net_billed'] += net_val
            prev['discounts'] += disc_val
            prev['collected'] += paid_val
            prev['outstanding'] += rem_val
            prev['orders'] += 1
            if rem_val > 0.01:
                prev['unpaid_orders'] += 1
            if disc_val > 0.01:
                prev['discounted_orders'] += 1

        if not in_cur:
            continue

        cur['gross_billed'] += gross_val
        cur['net_billed'] += net_val
        cur['discounts'] += disc_val
        cur['collected'] += paid_val
        cur['outstanding'] += rem_val
        cur['orders'] += 1
        if rem_val > 0.01:
            cur['unpaid_orders'] += 1
            patient = clients_by_id.get(t.patient_id)
            top_unpaid.append({
                'id': t.id,
                'transaction_id': t.transaction_id,
                'patient_name': f'{patient.first_name} {patient.last_name}' if patient else (t.patient_name or 'Unknown'),
                'date': raw_date,
                'final_payment': round(net_val, 2),
                'amount_paid': round(paid_val, 2),
                'remaining_fees': round(rem_val, 2),
            })
        if disc_val > 0.01:
            cur['discounted_orders'] += 1

        # Timeline bucket
        bucket_key = ym if use_monthly_buckets else raw_date
        if bucket_key:
            if bucket_key not in timeline_map:
                timeline_map[bucket_key] = {
                    'label': bucket_key,
                    'billed': 0.0,
                    'collected': 0.0,
                    'outstanding': 0.0,
                    'expenses': 0.0,
                    'orders': 0,
                }
            b = timeline_map[bucket_key]
            b['billed'] += net_val
            b['collected'] += paid_val
            b['outstanding'] += rem_val
            b['orders'] += 1

        # Payment method breakdown
        pm = (t.payment_method or 'Cash').strip() or 'Cash'
        pm_row = payment_methods.setdefault(pm, {'method': pm, 'amount': 0.0, 'collected': 0.0, 'count': 0})
        pm_row['amount'] += net_val
        pm_row['collected'] += paid_val
        pm_row['count'] += 1

        # Weekday relation
        if len(raw_date) == 10:
            try:
                wd = date.fromisoformat(raw_date).weekday()
                weekday_map[wd]['revenue'] += net_val
                weekday_map[wd]['collected'] += paid_val
                weekday_map[wd]['orders'] += 1
            except ValueError:
                pass

        # Gender revenue relation
        patient = clients_by_id.get(t.patient_id)
        pg = (patient.gender or '').strip().lower() if patient else ''
        g_key = 'male' if pg == 'male' else ('female' if pg == 'female' else 'other')
        gender_metrics[g_key]['revenue'] += net_val
        gender_metrics[g_key]['orders'] += 1

        # Patient revenue lookup for physician attribution
        if t.patient_id:
            patient_revenue_in_range.setdefault(t.patient_id, []).append((raw_date, net_val))

        # Test revenue vs demand relation
        line_items = items_by_txn.get(t.id, [])
        if line_items:
            gross_items_sum = sum(p for _, p in line_items) or 1.0
            discount_ratio = (net_val / gross_items_sum) if gross_items_sum > 0 else 1.0
            for tname, price in line_items:
                tm = test_metrics.setdefault(tname, {'name': tname, 'count': 0, 'revenue': 0.0, 'gross_revenue': 0.0})
                tm['count'] += 1
                tm['gross_revenue'] += price
                tm['revenue'] += price * discount_ratio

    # Expenses (Payment table)
    expense_categories = {}
    for p in all_payments:
        pdate = (p.payment_date or '')[:10]
        amt = float(p.amount or 0.0)
        ym = pdate[:7]
        if ym in monthly_series:
            monthly_series[ym]['expenses'] += amt

        in_cur = (start_str is None) or (pdate >= start_str and pdate <= today_str)
        in_prev = (
            prev_start_str is not None
            and prev_end_str is not None
            and prev_start_str <= pdate <= prev_end_str
        )
        if in_prev:
            prev['expenses'] += amt
        if not in_cur:
            continue

        cur['expenses'] += amt
        cat = (p.category or 'other').strip().lower() or 'other'
        c_row = expense_categories.setdefault(cat, {'category': cat, 'amount': 0.0, 'count': 0})
        c_row['amount'] += amt
        c_row['count'] += 1

        bucket_key = ym if use_monthly_buckets else pdate
        if bucket_key:
            if bucket_key not in timeline_map:
                timeline_map[bucket_key] = {
                    'label': bucket_key,
                    'billed': 0.0,
                    'collected': 0.0,
                    'outstanding': 0.0,
                    'expenses': 0.0,
                    'orders': 0,
                }
            timeline_map[bucket_key]['expenses'] += amt

    # Referring Physician relation (visits in selected range + matched same-day transaction value)
    physicians_map = {}
    for v in all_visits:
        vdate = (v.date or '')[:10]
        if start_str is not None and not (start_str <= vdate <= today_str):
            continue
        ref = (v.referred_by or 'Self').strip() or 'Self'
        prow = physicians_map.setdefault(ref, {'physician': ref, 'visits': 0, 'revenue': 0.0})
        prow['visits'] += 1
        # Attribute patient's same-day revenue proportionally
        day_txns = [amt for d_str, amt in patient_revenue_in_range.get(v.patient_id, []) if d_str == vdate]
        if day_txns:
            prow['revenue'] += sum(day_txns)

    def pct_delta(cur_val, prev_val):
        if prev_start_str is None:
            return None
        if prev_val <= 0:
            return 100.0 if cur_val > 0 else 0.0
        return round(((cur_val - prev_val) / prev_val) * 100.0, 1)

    cur_profit = cur['collected'] - cur['expenses']
    prev_profit = prev['collected'] - prev['expenses']
    collection_rate = round((cur['collected'] / cur['net_billed']) * 100.0, 1) if cur['net_billed'] > 0 else 100.0
    profit_margin = round((cur_profit / cur['collected']) * 100.0, 1) if cur['collected'] > 0 else 0.0
    avg_order_value = round(cur['net_billed'] / cur['orders'], 2) if cur['orders'] > 0 else 0.0
    avg_discount_pct = round((cur['discounts'] / cur['gross_billed']) * 100.0, 1) if cur['gross_billed'] > 0 else 0.0

    # Sort & format series
    timeline_sorted = sorted(timeline_map.values(), key=lambda x: x['label'])
    for row in timeline_sorted:
        row['billed'] = round(row['billed'], 2)
        row['collected'] = round(row['collected'], 2)
        row['outstanding'] = round(row['outstanding'], 2)
        row['expenses'] = round(row['expenses'], 2)
        row['profit'] = round(row['collected'] - row['expenses'], 2)

    monthly_list = []
    for k in monthly_keys:
        row = monthly_series[k]
        prof = row['collected'] - row['expenses']
        margin = round((prof / row['collected']) * 100.0, 1) if row['collected'] > 0 else 0.0
        monthly_list.append({
            'month': k,
            'billed': round(row['billed'], 2),
            'collected': round(row['collected'], 2),
            'expenses': round(row['expenses'], 2),
            'profit': round(prof, 2),
            'margin_pct': margin,
            'orders': row['orders'],
        })

    # Reorder weekdays Sat -> Fri for Egypt/regional clinic week readability
    weekday_order = [5, 6, 0, 1, 2, 3, 4]
    weekday_list = [
        {
            'day': weekday_map[i]['day'],
            'revenue': round(weekday_map[i]['revenue'], 2),
            'collected': round(weekday_map[i]['collected'], 2),
            'orders': weekday_map[i]['orders'],
        }
        for i in weekday_order
    ]

    top_tests_by_revenue = sorted(test_metrics.values(), key=lambda x: x['revenue'], reverse=True)[:10]
    for tm in top_tests_by_revenue:
        tm['revenue'] = round(tm['revenue'], 2)
        tm['gross_revenue'] = round(tm['gross_revenue'], 2)
        tm['avg_price'] = round(tm['revenue'] / tm['count'], 2) if tm['count'] else 0.0

    top_tests_by_count = sorted(test_metrics.values(), key=lambda x: x['count'], reverse=True)[:10]
    for tm in top_tests_by_count:
        tm['revenue'] = round(tm['revenue'], 2)
        tm['gross_revenue'] = round(tm['gross_revenue'], 2)

    payment_method_list = sorted(payment_methods.values(), key=lambda x: x['collected'], reverse=True)
    for pm in payment_method_list:
        pm['amount'] = round(pm['amount'], 2)
        pm['collected'] = round(pm['collected'], 2)

    expense_cat_list = sorted(expense_categories.values(), key=lambda x: x['amount'], reverse=True)
    for ec in expense_cat_list:
        ec['amount'] = round(ec['amount'], 2)

    physicians_list = sorted(physicians_map.values(), key=lambda x: (x['revenue'], x['visits']), reverse=True)[:8]
    for ph in physicians_list:
        ph['revenue'] = round(ph['revenue'], 2)

    top_unpaid.sort(key=lambda x: x['remaining_fees'], reverse=True)

    return jsonify({
        'range': range_key,
        'today': today_str,
        'headlines': {
            'daily_rev': round(daily_rev, 2),
            'yesterday_rev': round(yesterday_rev, 2),
            'monthly_rev': round(monthly_rev, 2),
            'yearly_rev': round(yearly_rev, 2),
            'total_patients': len(all_clients),
            'total_transactions': len(all_txns),
        },
        'kpis': {
            'gross_billed': round(cur['gross_billed'], 2),
            'net_billed': round(cur['net_billed'], 2),
            'discounts': round(cur['discounts'], 2),
            'collected': round(cur['collected'], 2),
            'outstanding': round(cur['outstanding'], 2),
            'expenses': round(cur['expenses'], 2),
            'net_profit': round(cur_profit, 2),
            'orders': cur['orders'],
            'unpaid_orders': cur['unpaid_orders'],
            'discounted_orders': cur['discounted_orders'],
            'collection_rate': collection_rate,
            'profit_margin': profit_margin,
            'avg_order_value': avg_order_value,
            'avg_discount_pct': avg_discount_pct,
            'deltas': {
                'revenue_pct': pct_delta(cur['net_billed'], prev['net_billed']),
                'collected_pct': pct_delta(cur['collected'], prev['collected']),
                'expenses_pct': pct_delta(cur['expenses'], prev['expenses']),
                'profit_pct': pct_delta(cur_profit, prev_profit),
                'orders_pct': pct_delta(cur['orders'], prev['orders']),
            },
        },
        'timeline': timeline_sorted,
        'monthly_12m': monthly_list,
        'payment_methods': payment_method_list,
        'expense_categories': expense_cat_list,
        'top_tests_by_revenue': top_tests_by_revenue,
        'top_tests_by_count': top_tests_by_count,
        'weekdays': weekday_list,
        'gender': {
            'male': {
                'count': gender_metrics['male']['count'],
                'revenue': round(gender_metrics['male']['revenue'], 2),
                'orders': gender_metrics['male']['orders'],
            },
            'female': {
                'count': gender_metrics['female']['count'],
                'revenue': round(gender_metrics['female']['revenue'], 2),
                'orders': gender_metrics['female']['orders'],
            },
            'other': {
                'count': gender_metrics['other']['count'],
                'revenue': round(gender_metrics['other']['revenue'], 2),
                'orders': gender_metrics['other']['orders'],
            },
        },
        'physicians': physicians_list,
        'top_unpaid': top_unpaid[:8],
    })


def _load_chart_prefs_dict():
    config = LabConfig.get_config()
    raw = config.custom_financial_charts or ''
    default_state = {
        'customCharts': [],
        'builtInOverrides': {},
        'hiddenBuiltInIds': [],
        'dashboardPinnedIds': [],
        'dashboardRange': '30d',
        'hideDefaultDemandChart': False,
        'pinnedGraphUsers': {},
    }
    if not raw.strip():
        return default_state
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            return default_state
        rng = parsed.get('dashboardRange')
        if rng not in ('7d', '30d', '90d', 'ytd', 'all'):
            rng = '30d'
        raw_pgu = parsed.get('pinnedGraphUsers')
        clean_pgu = {}
        if isinstance(raw_pgu, dict):
            for cid, uids in raw_pgu.items():
                if isinstance(uids, list):
                    clean_ids = []
                    for x in uids:
                        try:
                            xi = int(x)
                            if xi not in clean_ids:
                                clean_ids.append(xi)
                        except Exception:
                            pass
                    clean_pgu[str(cid)] = clean_ids
        return {
            'customCharts': parsed.get('customCharts') if isinstance(parsed.get('customCharts'), list) else [],
            'builtInOverrides': parsed.get('builtInOverrides') if isinstance(parsed.get('builtInOverrides'), dict) else {},
            'hiddenBuiltInIds': parsed.get('hiddenBuiltInIds') if isinstance(parsed.get('hiddenBuiltInIds'), list) else [],
            'dashboardPinnedIds': parsed.get('dashboardPinnedIds') if isinstance(parsed.get('dashboardPinnedIds'), list) else [],
            'dashboardRange': rng,
            'hideDefaultDemandChart': bool(parsed.get('hideDefaultDemandChart', False)),
            'pinnedGraphUsers': clean_pgu,
        }
    except Exception:
        return default_state


@app.route('/api/financial/custom-charts', methods=['GET'])
@require_permission('financial-overview')
def get_custom_financial_charts():
    return jsonify(_load_chart_prefs_dict())


@app.route('/api/financial/custom-charts', methods=['PUT'])
@require_permission('financial-overview')
def save_custom_financial_charts():
    data = request.get_json(silent=True) or {}
    existing = _load_chart_prefs_dict()
    rng = data.get('dashboardRange', existing['dashboardRange'])
    if rng not in ('7d', '30d', '90d', 'ytd', 'all'):
        rng = existing['dashboardRange']
    payload = {
        'customCharts': data.get('customCharts') if isinstance(data.get('customCharts'), list) else existing['customCharts'],
        'builtInOverrides': data.get('builtInOverrides') if isinstance(data.get('builtInOverrides'), dict) else existing['builtInOverrides'],
        'hiddenBuiltInIds': data.get('hiddenBuiltInIds') if isinstance(data.get('hiddenBuiltInIds'), list) else existing['hiddenBuiltInIds'],
        'dashboardPinnedIds': data.get('dashboardPinnedIds') if isinstance(data.get('dashboardPinnedIds'), list) else existing['dashboardPinnedIds'],
        'dashboardRange': rng,
        'hideDefaultDemandChart': bool(data['hideDefaultDemandChart']) if 'hideDefaultDemandChart' in data else existing['hideDefaultDemandChart'],
        'pinnedGraphUsers': existing['pinnedGraphUsers'],
    }
    config = LabConfig.get_config()
    config.custom_financial_charts = json.dumps(payload)
    db.session.commit()
    return jsonify({'success': True, **payload})


def _evaluate_ab_test(ab, all_txns, items_by_txn, visit_by_tid):
    """Evaluate a saved FinancialABTest against real TransactionList rows in its date window."""
    start_s = (ab.start_date or '')[:10]
    end_s = (ab.end_date or '')[:10]
    target_type = (ab.target_type or 'test').lower()
    target_name = (ab.target_name or '').strip()
    target_lower = target_name.lower()
    bundle_parts = [p.strip().lower() for p in target_name.split('+') if p.strip()] if target_type == 'bundle' else []

    grp_a = {'orders': 0, 'revenue': 0.0, 'gross': 0.0, 'tests_count': 0, 'patients': set(), 'baskets': []}
    grp_b = {'orders': 0, 'revenue': 0.0, 'gross': 0.0, 'tests_count': 0, 'patients': set(), 'baskets': []}

    for t in all_txns:
        d = (t.date or '')[:10]
        if start_s and d < start_s:
            continue
        if end_s and d > end_s:
            continue

        t_items = items_by_txn.get(t.id, [])
        t_names_lower = {name.lower() for name, _ in t_items}
        if target_type == 'test':
            if target_lower and target_lower not in t_names_lower:
                continue
        elif target_type == 'bundle':
            if bundle_parts and not all(bp in t_names_lower for bp in bundle_parts):
                continue
        elif target_type == 'physician':
            v = visit_by_tid.get(t.transaction_id)
            ref = (v.referred_by if v else '') or ''
            if target_lower and ref.strip().lower() != target_lower:
                continue

        net_val = float(t.final_payment or 0.0)
        gross_val = float(t.total_price if t.total_price is not None else net_val)
        disc_pct = float(t.discount_percentage or 0.0)
        frac_disc = float(t.fraction_discount or 0.0)
        has_discount = (disc_pct > 0.01) or (frac_disc > 0.01) or ((gross_val - net_val) > 0.01)

        # Assign to Variant B if discount was applied (matching promotional discount), else Control A
        bucket = grp_b if has_discount else grp_a
        bucket['orders'] += 1
        bucket['revenue'] += net_val
        bucket['gross'] += gross_val
        bucket['tests_count'] += max(1, len(t_items))
        if t.patient_id:
            bucket['patients'].add(t.patient_id)
        bucket['baskets'].append(net_val)

    def finalize_grp(g):
        n = g['orders']
        aov = round(g['revenue'] / n, 2) if n else 0.0
        avg_tests = round(g['tests_count'] / n, 2) if n else 0.0
        return {
            'orders': n,
            'unique_patients': len(g['patients']),
            'revenue': round(g['revenue'], 2),
            'avg_order_value': aov,
            'avg_tests_per_order': avg_tests,
        }

    a_stats = finalize_grp(grp_a)
    b_stats = finalize_grp(grp_b)
    aov_lift = round(((b_stats['avg_order_value'] - a_stats['avg_order_value']) / a_stats['avg_order_value']) * 100.0, 1) if a_stats['avg_order_value'] > 0 else 0.0
    rev_lift = round(((b_stats['revenue'] - a_stats['revenue']) / a_stats['revenue']) * 100.0, 1) if a_stats['revenue'] > 0 else 0.0
    orders_lift = round(((b_stats['orders'] - a_stats['orders']) / a_stats['orders']) * 100.0, 1) if a_stats['orders'] > 0 else 0.0

    # Simple Welch-style confidence indicator on basket values when sample sizes permit
    confidence_pct = 0
    na, nb = len(grp_a['baskets']), len(grp_b['baskets'])
    if na >= 3 and nb >= 3:
        ma = sum(grp_a['baskets']) / na
        mb = sum(grp_b['baskets']) / nb
        va = sum((x - ma) ** 2 for x in grp_a['baskets']) / max(1, na - 1)
        vb = sum((x - mb) ** 2 for x in grp_b['baskets']) / max(1, nb - 1)
        se = math.sqrt((va / na) + (vb / nb))
        if se > 0:
            z = abs(mb - ma) / se
            # Normal CDF approximation via erf
            p_two = max(0.0, min(1.0, math.erfc(z / math.sqrt(2.0))))
            confidence_pct = int(round((1.0 - p_two) * 100))
    elif (na + nb) >= 4:
        confidence_pct = min(75, (na + nb) * 8)

    if na < 2 or nb < 2:
        verdict = 'Collecting Data'
    elif b_stats['revenue'] > a_stats['revenue'] * 1.05 or b_stats['avg_order_value'] > a_stats['avg_order_value'] * 1.05:
        verdict = 'Variant B Winning'
    elif a_stats['revenue'] > b_stats['revenue'] * 1.05 and a_stats['avg_order_value'] >= b_stats['avg_order_value']:
        verdict = 'Control A Winning'
    else:
        verdict = 'Inconclusive / Tie'

    return {
        'id': ab.id,
        'name': ab.name,
        'target_type': ab.target_type or 'test',
        'target_name': ab.target_name,
        'control_discount_pct': float(ab.control_discount_pct or 0.0),
        'control_fraction_discount': float(ab.control_fraction_discount or 0.0),
        'variant_discount_pct': float(ab.variant_discount_pct or 0.0),
        'variant_fraction_discount': float(ab.variant_fraction_discount or 0.0),
        'start_date': ab.start_date,
        'end_date': ab.end_date or '',
        'status': ab.status or 'running',
        'notes': ab.notes or '',
        'created_by': ab.created_by or '',
        'created_at': utc_to_cairo(ab.created_at).strftime('%Y-%m-%d %H:%M') if ab.created_at else '',
        'control': a_stats,
        'variant': b_stats,
        'aov_lift_pct': aov_lift,
        'revenue_lift_pct': rev_lift,
        'orders_lift_pct': orders_lift,
        'confidence_pct': confidence_pct,
        'verdict': verdict,
    }


@app.route('/api/financial/recommendations', methods=['GET'])
@require_permission('financial-overview')
def get_financial_recommendations():
    """Data-driven pricing, discount, bundle, physician outreach, and A/B testing
    recommendations computed from real patient transactions, test catalog, and referrals."""
    range_key = (request.args.get('range') or '90d').strip().lower()
    if range_key not in ('7d', '30d', '90d', 'ytd', 'all'):
        range_key = '90d'

    today = now_cairo().date()
    today_str = today.isoformat()
    if range_key == '7d':
        start_date = today - timedelta(days=6)
        window_days = 7
    elif range_key == '30d':
        start_date = today - timedelta(days=29)
        window_days = 30
    elif range_key == '90d':
        start_date = today - timedelta(days=89)
        window_days = 90
    elif range_key == 'ytd':
        start_date = today.replace(month=1, day=1)
        window_days = max(1, (today - start_date).days + 1)
    else:
        start_date = None
        window_days = 180

    start_str = start_date.isoformat() if start_date else None
    monthly_factor = 30.0 / max(7.0, float(window_days))

    all_txns = TransactionList.query.all()
    all_tests = LabTest.query.order_by(LabTest.name.asc()).all()
    all_visits = PatientVisit.query.all()
    all_ab = FinancialABTest.query.order_by(FinancialABTest.id.desc()).all()

    visit_by_tid = {v.visit_id: v for v in all_visits if v.visit_id}

    line_rows = (
        db.session.query(
            TransactionLineItem.transaction_id,
            LabTest.name,
            TransactionLineItem.price_at_sale,
        )
        .join(LabTest, TransactionLineItem.lab_test_id == LabTest.id)
        .all()
    )
    items_by_txn = {}
    for tid, tname, price in line_rows:
        items_by_txn.setdefault(tid, []).append((tname, float(price or 0.0)))

    catalog_by_name = {t.name: float(t.price or 0.0) for t in all_tests}

    # Filter transactions inside selected range
    scoped_txns = []
    for t in all_txns:
        d = (t.date or '')[:10]
        if start_str is None or (start_str <= d <= today_str):
            scoped_txns.append(t)

    # Split point for physician trend comparison (recent half vs prior half of window)
    if start_date:
        mid_date_str = (start_date + timedelta(days=max(1, window_days // 2))).isoformat()
    else:
        mid_date_str = (today - timedelta(days=45)).isoformat()

    # Global A/B comparison: Control (full price) vs Variant (discounted)
    ctrl_orders = 0
    ctrl_rev = 0.0
    ctrl_tests = 0
    ctrl_patient_visits = {}
    var_orders = 0
    var_rev = 0.0
    var_tests = 0
    var_patient_visits = {}
    total_fraction_discounts = 0.0

    # Per-test stats & co-occurrence pairs
    test_stats = {}
    for lt in all_tests:
        test_stats[lt.name] = {
            'test_name': lt.name,
            'catalog_price': float(lt.price or 0.0),
            'orders': 0,
            'patients': set(),
            'revenue': 0.0,
            'gross_revenue': 0.0,
            'disc_orders': 0,
            'full_orders': 0,
            'disc_basket_sum': 0.0,
            'full_basket_sum': 0.0,
            'disc_pct_sum': 0.0,
        }

    pair_counts = {}
    physician_stats = {}

    for t in scoped_txns:
        d = (t.date or '')[:10]
        net_val = float(t.final_payment or 0.0)
        gross_val = float(t.total_price if t.total_price is not None else net_val)
        disc_pct = float(t.discount_percentage or 0.0)
        frac_disc = float(t.fraction_discount or 0.0)
        total_fraction_discounts += frac_disc
        disc_val = max(0.0, gross_val - net_val)
        is_discounted = (disc_pct > 0.01) or (frac_disc > 0.01) or (disc_val > 0.01)
        eff_disc_pct = (disc_val / gross_val * 100.0) if gross_val > 0 else disc_pct

        t_items = items_by_txn.get(t.id, [])
        n_tests = max(1, len(t_items))

        if is_discounted:
            var_orders += 1
            var_rev += net_val
            var_tests += n_tests
            if t.patient_id:
                var_patient_visits[t.patient_id] = var_patient_visits.get(t.patient_id, 0) + 1
        else:
            ctrl_orders += 1
            ctrl_rev += net_val
            ctrl_tests += n_tests
            if t.patient_id:
                ctrl_patient_visits[t.patient_id] = ctrl_patient_visits.get(t.patient_id, 0) + 1

        # Distribute net revenue proportionally across line items
        line_sum = sum(p for _, p in t_items) or 0.0
        unique_names_in_txn = []
        for tname, p in t_items:
            if tname not in unique_names_in_txn:
                unique_names_in_txn.append(tname)
            st = test_stats.setdefault(tname, {
                'test_name': tname,
                'catalog_price': catalog_by_name.get(tname, p),
                'orders': 0,
                'patients': set(),
                'revenue': 0.0,
                'gross_revenue': 0.0,
                'disc_orders': 0,
                'full_orders': 0,
                'disc_basket_sum': 0.0,
                'full_basket_sum': 0.0,
                'disc_pct_sum': 0.0,
            })
            share_net = (net_val * (p / line_sum)) if line_sum > 0 else (net_val / n_tests)
            st['orders'] += 1
            if t.patient_id:
                st['patients'].add(t.patient_id)
            st['revenue'] += share_net
            st['gross_revenue'] += p
            if is_discounted:
                st['disc_orders'] += 1
                st['disc_basket_sum'] += net_val
                st['disc_pct_sum'] += eff_disc_pct
            else:
                st['full_orders'] += 1
                st['full_basket_sum'] += net_val

        # Track co-occurring pairs for bundle campaigns
        if len(unique_names_in_txn) >= 2:
            sorted_names = sorted(unique_names_in_txn)
            for idx_i in range(len(sorted_names)):
                for idx_j in range(idx_i + 1, len(sorted_names)):
                    pair_key = (sorted_names[idx_i], sorted_names[idx_j])
                    pair_counts[pair_key] = pair_counts.get(pair_key, 0) + 1

        # Track physician referrals
        visit = visit_by_tid.get(t.transaction_id)
        ref = ((visit.referred_by if visit else '') or '').strip()
        if ref and ref.lower() not in ('self', 'walk-in', 'none', '-'):
            ps = physician_stats.setdefault(ref, {
                'physician': ref,
                'visits': 0,
                'patients': set(),
                'revenue': 0.0,
                'recent_visits': 0,
                'prior_visits': 0,
                'test_counts': {},
            })
            ps['visits'] += 1
            if t.patient_id:
                ps['patients'].add(t.patient_id)
            ps['revenue'] += net_val
            if d >= mid_date_str:
                ps['recent_visits'] += 1
            else:
                ps['prior_visits'] += 1
            for tname in unique_names_in_txn:
                ps['test_counts'][tname] = ps['test_counts'].get(tname, 0) + 1

    # --- 1. Global A/B Insight ---
    ctrl_aov = round(ctrl_rev / ctrl_orders, 2) if ctrl_orders else 0.0
    var_aov = round(var_rev / var_orders, 2) if var_orders else 0.0
    ctrl_tpo = round(ctrl_tests / ctrl_orders, 2) if ctrl_orders else 0.0
    var_tpo = round(var_tests / var_orders, 2) if var_orders else 0.0
    ctrl_repeat = round((sum(1 for c in ctrl_patient_visits.values() if c >= 2) / len(ctrl_patient_visits)) * 100.0, 1) if ctrl_patient_visits else 0.0
    var_repeat = round((sum(1 for c in var_patient_visits.values() if c >= 2) / len(var_patient_visits)) * 100.0, 1) if var_patient_visits else 0.0
    aov_lift_pct = round(((var_aov - ctrl_aov) / ctrl_aov) * 100.0, 1) if ctrl_aov > 0 else 0.0
    tpo_lift_pct = round(((var_tpo - ctrl_tpo) / ctrl_tpo) * 100.0, 1) if ctrl_tpo > 0 else 0.0
    repeat_lift_pct = round(var_repeat - ctrl_repeat, 1)

    if var_orders < 3 or ctrl_orders < 3:
        global_verdict = 'Need more discounted & full-price orders for high-confidence comparison — run an A/B test below.'
    elif var_aov >= ctrl_aov and var_tpo > ctrl_tpo:
        global_verdict = f'Discounts are driving larger baskets (+{aov_lift_pct}% AOV, {var_tpo} vs {ctrl_tpo} tests/order) — targeted promos have strong upside!'
    elif var_tpo > ctrl_tpo:
        global_verdict = f'Discounted visits add more tests per order ({var_tpo} vs {ctrl_tpo}) — bundle discounts can grow total ticket size.'
    else:
        global_verdict = 'Full-price baskets currently average higher AOV — prefer targeted flat fraction discounts or bundles over blanket % discounts.'

    global_ab_insight = {
        'control': {
            'label': 'Full Price (Control A)',
            'orders': ctrl_orders,
            'unique_patients': len(ctrl_patient_visits),
            'repeat_rate_pct': ctrl_repeat,
            'avg_order_value': ctrl_aov,
            'avg_tests_per_order': ctrl_tpo,
            'total_revenue': round(ctrl_rev, 2),
        },
        'variant': {
            'label': 'Discounted (Variant B)',
            'orders': var_orders,
            'unique_patients': len(var_patient_visits),
            'repeat_rate_pct': var_repeat,
            'avg_order_value': var_aov,
            'avg_tests_per_order': var_tpo,
            'total_revenue': round(var_rev, 2),
        },
        'aov_lift_pct': aov_lift_pct,
        'tests_per_order_lift_pct': tpo_lift_pct,
        'repeat_rate_lift_pct': repeat_lift_pct,
        'verdict': global_verdict,
    }

    # --- 2. Test Discount Opportunities ---
    prices_nonzero = sorted([st['catalog_price'] for st in test_stats.values() if st['catalog_price'] > 0])
    median_price = prices_nonzero[len(prices_nonzero) // 2] if prices_nonzero else 150.0
    orders_nonzero = sorted([st['orders'] for st in test_stats.values() if st['orders'] > 0])
    median_orders = orders_nonzero[len(orders_nonzero) // 2] if orders_nonzero else 5

    discount_candidates = []
    for st in test_stats.values():
        price = float(st['catalog_price'] or 0.0)
        if price <= 0 and st['orders'] == 0:
            continue
        orders = st['orders']
        avg_disc_basket = (st['disc_basket_sum'] / st['disc_orders']) if st['disc_orders'] > 0 else 0.0
        avg_full_basket = (st['full_basket_sum'] / st['full_orders']) if st['full_orders'] > 0 else 0.0
        basket_lift = round(((avg_disc_basket - avg_full_basket) / avg_full_basket) * 100.0, 1) if (avg_full_basket > 0 and avg_disc_basket > 0) else 0.0
        avg_disc_pct = round(st['disc_pct_sum'] / st['disc_orders'], 1) if st['disc_orders'] > 0 else 0.0

        # Score & classify opportunity
        score = 45
        if basket_lift >= 15 and st['disc_orders'] >= 2:
            rec_pct = 10 if price >= median_price else 15
            tag = 'High-Elasticity Lift'
            score = min(98, int(72 + min(26, basket_lift * 0.6)))
            est_lift_ratio = 0.28
            reason = (
                f"When discounted, orders containing {st['test_name']} average {avg_disc_basket:.0f} EGP vs "
                f"{avg_full_basket:.0f} EGP at full price (+{basket_lift}% basket lift). A {rec_pct}% promo can expand multi-test orders."
            )
        elif orders == 0 and price >= median_price:
            rec_pct = 15
            tag = 'Dormant High-Value Test'
            score = min(84, int(58 + min(26, (price / max(1.0, median_price)) * 12)))
            est_lift_ratio = 0.0
            reason = (
                f"Listed at {price:.0f} EGP with 0 orders in this period. Launch an introductory {rec_pct}% or "
                f"flat {round(price * 0.15 / 5) * 5:.0f} EGP fraction-discount campaign to activate demand."
            )
        elif 0 < orders <= median_orders and price >= median_price:
            rec_pct = 15 if price >= median_price * 1.4 else 10
            tag = 'Under-Booked High Margin'
            score = min(92, int(65 + min(25, (price / max(1.0, median_price)) * 10)))
            est_lift_ratio = 0.30
            reason = (
                f"High unit price ({price:.0f} EGP) with below-median demand ({orders} orders). "
                f"A targeted {rec_pct}% discount (or flat fraction discount) can unlock price-sensitive patients."
            )
        elif orders > median_orders and st['disc_orders'] == 0:
            rec_pct = 10
            tag = 'Traffic Magnet / Bundle Anchor'
            score = min(86, int(62 + min(22, orders * 1.2)))
            est_lift_ratio = 0.22
            reason = (
                f"Popular test ({orders} orders, 0% discounts used). Offer a small {rec_pct}% or flat fraction discount "
                f"when paired with a second test to boost average bill value."
            )
        else:
            rec_pct = 10
            tag = 'Volume Booster'
            score = min(76, int(50 + min(20, orders * 1.5)))
            est_lift_ratio = 0.20
            reason = (
                f"Steady demand ({orders} orders, {st['revenue']:.0f} EGP). Test a {rec_pct}% promotional campaign "
                f"via A/B testing to measure patient volume elasticity."
            )

        rec_fraction_egp = max(5.0, float(round((price * (rec_pct / 100.0)) / 5.0) * 5))
        break_even_lift = round((rec_pct / (100.0 - rec_pct)) * 100.0, 1)
        if orders > 0:
            cur_monthly_rev = st['revenue'] * monthly_factor
            projected_monthly_rev = cur_monthly_rev * (1.0 + est_lift_ratio) * (1.0 - rec_pct / 100.0)
            uplift_egp = round(max(0.0, projected_monthly_rev - cur_monthly_rev), 2)
        else:
            # Conservative 3 activated orders/month for dormant catalog tests
            uplift_egp = round(3.0 * price * (1.0 - rec_pct / 100.0), 2)

        discount_candidates.append({
            'test_name': st['test_name'],
            'catalog_price': round(price, 2),
            'orders': orders,
            'unique_patients': len(st['patients']),
            'revenue': round(st['revenue'], 2),
            'gross_revenue': round(st['gross_revenue'], 2),
            'discounted_orders': st['disc_orders'],
            'full_price_orders': st['full_orders'],
            'avg_discount_pct': avg_disc_pct,
            'avg_basket_when_discounted': round(avg_disc_basket, 2),
            'avg_basket_when_full_price': round(avg_full_basket, 2),
            'observed_basket_lift_pct': basket_lift,
            'recommended_discount_pct': rec_pct,
            'recommended_fraction_egp': rec_fraction_egp,
            'break_even_volume_lift_pct': break_even_lift,
            'projected_monthly_uplift_egp': uplift_egp,
            'opportunity_score': score,
            'category_tag': tag,
            'reason': reason,
        })

    discount_candidates.sort(key=lambda x: (x['opportunity_score'], x['projected_monthly_uplift_egp']), reverse=True)
    discount_candidates = discount_candidates[:15]

    # --- 3. Smart Bundle & Promotion Campaigns (Co-Occurrence Analysis) ---
    bundle_campaigns = []
    sorted_pairs = sorted(pair_counts.items(), key=lambda kv: kv[1], reverse=True)[:8]
    for (t1, t2), co_count in sorted_pairs:
        p1 = catalog_by_name.get(t1, 0.0) or (test_stats.get(t1, {}).get('catalog_price') or 0.0)
        p2 = catalog_by_name.get(t2, 0.0) or (test_stats.get(t2, {}).get('catalog_price') or 0.0)
        combined = round(p1 + p2, 2)
        if combined <= 0:
            continue
        sug_disc = 12 if combined >= 300 else 10
        bundle_price = round(combined * (1.0 - sug_disc / 100.0), 2)
        single_only = max(0, (test_stats.get(t1, {}).get('orders', 0) + test_stats.get(t2, {}).get('orders', 0)) - 2 * co_count)
        est_new_bundles = max(2, int(round(single_only * 0.15 * monthly_factor)))
        uplift = round(est_new_bundles * bundle_price * 0.45, 2)
        bundle_campaigns.append({
            'bundle_name': f'{t1} + {t2}',
            'tests': [t1, t2],
            'co_occurrences': co_count,
            'combined_price': combined,
            'suggested_discount_pct': sug_disc,
            'suggested_fraction_egp': round(combined - bundle_price, 2),
            'bundle_price': bundle_price,
            'est_additional_orders_monthly': est_new_bundles,
            'projected_monthly_uplift_egp': uplift,
            'reason': (
                f"Ordered together {co_count} time(s) already while {single_only} visits ordered only one of them. "
                f"A {sug_disc}% bundle promo ({bundle_price:.0f} EGP) converts single-test patients into higher-value panels."
            ),
        })

    # If no co-occurrence pairs exist yet (e.g. small dataset), suggest high-synergy pairs from top + mid catalog tests
    if not bundle_campaigns and len(discount_candidates) >= 2:
        top_a = discount_candidates[0]
        for cand_b in discount_candidates[1:4]:
            combined = round(top_a['catalog_price'] + cand_b['catalog_price'], 2)
            if combined <= 0:
                continue
            sug_disc = 12
            bundle_price = round(combined * 0.88, 2)
            bundle_campaigns.append({
                'bundle_name': f"{top_a['test_name']} + {cand_b['test_name']}",
                'tests': [top_a['test_name'], cand_b['test_name']],
                'co_occurrences': 0,
                'combined_price': combined,
                'suggested_discount_pct': sug_disc,
                'suggested_fraction_egp': round(combined - bundle_price, 2),
                'bundle_price': bundle_price,
                'est_additional_orders_monthly': 4,
                'projected_monthly_uplift_egp': round(4 * bundle_price * 0.4, 2),
                'reason': f"Pair high-interest {top_a['test_name']} with {cand_b['test_name']} at {sug_disc}% off to introduce patients to a broader panel.",
            })

    # --- 4. Physician Referral Growth & Outreach Opportunities ---
    physician_opportunities = []
    for ps in physician_stats.values():
        visits = ps['visits']
        rev = ps['revenue']
        aov = round(rev / visits, 2) if visits else 0.0
        rec_v = ps['recent_visits']
        pri_v = ps['prior_visits']
        if pri_v > 0:
            trend_pct = round(((rec_v - pri_v) / pri_v) * 100.0, 1)
        else:
            trend_pct = 100.0 if rec_v > 0 else 0.0

        top_tests = [
            name for name, _ in sorted(ps['test_counts'].items(), key=lambda kv: kv[1], reverse=True)[:3]
        ]
        top_test_str = top_tests[0] if top_tests else 'key lab panels'

        if pri_v >= 2 and trend_pct <= -25:
            tier = 'Re-Engage (Cooling)'
            campaign = (
                f"Referrals dropped {abs(trend_pct):.0f}% ({pri_v} → {rec_v}). Schedule a quick follow-up & offer "
                f"a 15% patient voucher on {top_test_str} to win back referral volume."
            )
            uplift = round(max(1, pri_v - rec_v) * aov * 0.85 * monthly_factor, 2)
            priority = 95
        elif visits >= 5 and trend_pct >= 0:
            tier = 'Top Champion'
            campaign = (
                f"High-performing partner ({visits} referrals, {rev:.0f} EGP). Offer priority WhatsApp reporting & "
                f"co-branded 10% wellness bundle around {top_test_str} to scale referrals."
            )
            uplift = round(visits * 0.25 * aov * monthly_factor, 2)
            priority = 88
        elif aov >= (ctrl_aov * 1.15 if ctrl_aov > 0 else 250):
            tier = 'High-Value Rising Star'
            campaign = (
                f"High ticket value ({aov:.0f} EGP/patient). Provide custom referral pads with a flat fraction "
                f"discount on {top_test_str} to grow patient count."
            )
            uplift = round(max(2, visits * 0.35) * aov * monthly_factor, 2)
            priority = 82
        else:
            tier = 'Steady Partner'
            campaign = (
                f"Consistent partner ({visits} referrals). Share monthly seasonal test offers focused on {top_test_str}."
            )
            uplift = round(max(1, visits * 0.2) * aov * monthly_factor, 2)
            priority = 70

        physician_opportunities.append({
            'physician': ps['physician'],
            'visits': visits,
            'unique_patients': len(ps['patients']),
            'revenue': round(rev, 2),
            'avg_order_value': aov,
            'recent_visits': rec_v,
            'prior_visits': pri_v,
            'trend_pct': trend_pct,
            'tier': tier,
            'top_tests': top_tests,
            'recommended_campaign': campaign,
            'projected_monthly_uplift_egp': uplift,
            'priority': priority,
        })

    physician_opportunities.sort(key=lambda x: (x['priority'], x['revenue']), reverse=True)
    physician_opportunities = physician_opportunities[:12]

    # --- 5. Live Evaluated A/B Tests ---
    evaluated_ab_tests = [_evaluate_ab_test(ab, all_txns, items_by_txn, visit_by_tid) for ab in all_ab]
    active_ab_count = sum(1 for a in evaluated_ab_tests if a['status'] == 'running')

    est_monthly_uplift = round(
        sum(c['projected_monthly_uplift_egp'] for c in discount_candidates[:5])
        + sum(b['projected_monthly_uplift_egp'] for b in bundle_campaigns[:3])
        + sum(p['projected_monthly_uplift_egp'] for p in physician_opportunities[:3]),
        2,
    )

    return jsonify({
        'range': range_key,
        'today': today_str,
        'summary': {
            'total_recommendations': len(discount_candidates) + len(bundle_campaigns) + len(physician_opportunities),
            'high_impact_discount_count': sum(1 for c in discount_candidates if c['opportunity_score'] >= 70),
            'bundle_campaigns_count': len(bundle_campaigns),
            'physician_opportunities_count': len(physician_opportunities),
            'active_ab_tests_count': active_ab_count,
            'estimated_monthly_revenue_uplift': est_monthly_uplift,
            'total_fraction_discounts': round(total_fraction_discounts, 2),
        },
        'global_ab_insight': global_ab_insight,
        'discount_candidates': discount_candidates,
        'bundle_campaigns': bundle_campaigns,
        'physician_opportunities': physician_opportunities,
        'ab_tests': evaluated_ab_tests,
        'catalog_tests': [{'name': t.name, 'price': float(t.price or 0.0)} for t in all_tests],
    })


@app.route('/api/financial/ab-tests', methods=['POST'])
@require_permission('financial-overview')
def create_financial_ab_test():
    data = request.get_json(silent=True) or {}
    name = (data.get('name') or '').strip()
    target_name = (data.get('target_name') or '').strip()
    if not name or not target_name:
        return jsonify({'error': 'Experiment name and target test/campaign are required.'}), 400
    target_type = (data.get('target_type') or 'test').strip().lower()
    if target_type not in ('test', 'bundle', 'physician'):
        target_type = 'test'
    status = (data.get('status') or 'running').strip().lower()
    if status not in ('draft', 'running', 'completed'):
        status = 'running'

    ab = FinancialABTest(
        name=name[:200],
        target_type=target_type,
        target_name=target_name[:200],
        control_discount_pct=max(0.0, min(100.0, float(data.get('control_discount_pct') or 0.0))),
        control_fraction_discount=max(0.0, float(data.get('control_fraction_discount') or 0.0)),
        variant_discount_pct=max(0.0, min(100.0, float(data.get('variant_discount_pct') or 15.0))),
        variant_fraction_discount=max(0.0, float(data.get('variant_fraction_discount') or 0.0)),
        start_date=(data.get('start_date') or now_cairo().date().isoformat())[:20],
        end_date=(data.get('end_date') or '')[:20] or None,
        status=status,
        notes=(data.get('notes') or '').strip(),
        created_by=session.get('username') or 'admin',
    )
    db.session.add(ab)
    db.session.commit()
    log_activity('create', resource='financial_ab_test', resource_id=ab.id, description=f"Created A/B test '{ab.name}' on {ab.target_name}")
    return jsonify({'success': True, 'id': ab.id})


@app.route('/api/financial/ab-tests/<int:ab_id>', methods=['PUT'])
@require_permission('financial-overview')
def update_financial_ab_test(ab_id):
    ab = FinancialABTest.query.get(ab_id)
    if not ab:
        return jsonify({'error': 'A/B test not found'}), 404
    data = request.get_json(silent=True) or {}
    if 'name' in data and (data['name'] or '').strip():
        ab.name = data['name'].strip()[:200]
    if 'status' in data and data['status'] in ('draft', 'running', 'completed'):
        ab.status = data['status']
    if 'variant_discount_pct' in data:
        ab.variant_discount_pct = max(0.0, min(100.0, float(data['variant_discount_pct'] or 0.0)))
    if 'variant_fraction_discount' in data:
        ab.variant_fraction_discount = max(0.0, float(data['variant_fraction_discount'] or 0.0))
    if 'end_date' in data:
        ab.end_date = (data['end_date'] or '')[:20] or None
    if 'notes' in data:
        ab.notes = (data['notes'] or '').strip()
    db.session.commit()
    return jsonify({'success': True})


@app.route('/api/financial/ab-tests/<int:ab_id>', methods=['DELETE'])
@require_permission('financial-overview')
def delete_financial_ab_test(ab_id):
    ab = FinancialABTest.query.get(ab_id)
    if not ab:
        return jsonify({'error': 'A/B test not found'}), 404
    db.session.delete(ab)
    db.session.commit()
    return jsonify({'success': True})


@app.route('/api/dashboard/graph-prefs', methods=['GET'])
@require_permission('dashboard')
def get_dashboard_graph_prefs():
    prefs = _load_chart_prefs_dict()
    return jsonify(prefs)


@app.route('/api/dashboard/graph-prefs', methods=['PUT'])
@require_permission('dashboard')
def save_dashboard_graph_prefs():
    data = request.get_json(silent=True) or {}
    existing = _load_chart_prefs_dict()
    rng = data.get('dashboardRange', existing['dashboardRange'])
    if rng not in ('7d', '30d', '90d', 'ytd', 'all'):
        rng = existing['dashboardRange']
    payload = {
        **existing,
        'dashboardPinnedIds': data.get('dashboardPinnedIds') if isinstance(data.get('dashboardPinnedIds'), list) else existing['dashboardPinnedIds'],
        'dashboardRange': rng,
        'hideDefaultDemandChart': bool(data['hideDefaultDemandChart']) if 'hideDefaultDemandChart' in data else existing['hideDefaultDemandChart'],
    }
    config = LabConfig.get_config()
    config.custom_financial_charts = json.dumps(payload)
    db.session.commit()
    return jsonify({'success': True, **payload})


@app.route('/api/dashboard/pinned-graphs/<path:chart_id>/visibility', methods=['PUT'])
@admin_required
def update_pinned_graph_visibility(chart_id):
    """Allow Admin/Master to choose which of their users can see a specific pinned graph on the Dashboard."""
    db.session.bind = app.lab_engine
    data = request.get_json(silent=True) or {}
    raw_ids = data.get('user_ids')
    if not isinstance(raw_ids, list):
        return jsonify({'error': 'user_ids must be a list of user IDs.'}), 400

    requested_ids = []
    for x in raw_ids:
        try:
            xi = int(x)
            if xi not in requested_ids:
                requested_ids.append(xi)
        except Exception:
            pass

    existing = _load_chart_prefs_dict()
    pgu = dict(existing.get('pinnedGraphUsers') or {})
    current_allowed = set(pgu.get(chart_id) or [])

    if is_session_master():
        valid_users = {
            u.id for u in User.query.all()
            if not _is_master_user(u)
        }
        next_allowed = [uid for uid in requested_ids if uid in valid_users]
    else:
        acting_uid = session.get('user_id')
        acting_user = db.session.get(User, int(acting_uid)) if acting_uid and not str(acting_uid).startswith('master_') else None
        acting_org_id = acting_user.organization_id if acting_user else None

        org_query = User.query
        if acting_org_id is not None:
            org_query = org_query.filter(User.organization_id == acting_org_id)
        managed_user_ids = {
            u.id for u in org_query.all()
            if not _is_master_user(u)
        }
        preserved_other_orgs = [uid for uid in current_allowed if uid not in managed_user_ids]
        selected_in_org = [uid for uid in requested_ids if uid in managed_user_ids]
        next_allowed = preserved_other_orgs + [uid for uid in selected_in_org if uid not in preserved_other_orgs]

    pgu[chart_id] = next_allowed
    payload = {
        **existing,
        'pinnedGraphUsers': pgu,
    }
    config = LabConfig.get_config()
    config.custom_financial_charts = json.dumps(payload)
    db.session.commit()
    return jsonify({
        'success': True,
        'chartId': chart_id,
        'userIds': next_allowed,
        'pinnedGraphUsers': pgu,
    })

# --- PAYMENTS (money OUT: bills, rent, ordered services) ---

@app.route('/api/payments', methods=['POST'])
@require_permission('payments')
def create_payment():
    data = request.json or {}
    if not data.get('category') or not data.get('description'):
        return jsonify({'error': 'category and description are required'}), 400
    try:
        amount = float(data.get('amount'))
    except (TypeError, ValueError):
        return jsonify({'error': 'Invalid amount'}), 400

    payment = Payment(
        category=data['category'],
        description=data['description'],
        amount=amount,
        paid_to=data.get('paid_to'),
        payment_method=data.get('payment_method'),
        payment_date=data.get('payment_date') or now_cairo().strftime('%Y-%m-%d'),
        notes=data.get('notes'),
        created_by=session.get('username'),
    )
    db.session.add(payment)
    db.session.commit()
    return jsonify({'success': True, 'payment': payment.to_dict()})


@app.route('/api/payments', methods=['GET'])
@require_permission('payments')
def get_all_payments():
    """Supports optional pagination + filtering via ?page=&per_page=&date_from=&date_to=&
    category= — omit `page` to get the full unfiltered list (used by the Payments tab's own
    summary cards, which need the complete filtered set for totals)."""
    query = Payment.query

    date_from = request.args.get('date_from')
    date_to = request.args.get('date_to')
    if date_from:
        query = query.filter(Payment.payment_date >= date_from)
    if date_to:
        query = query.filter(Payment.payment_date <= date_to)

    category = request.args.get('category')
    if category:
        query = query.filter(Payment.category == category)

    total_amount = query.with_entities(db.func.sum(Payment.amount)).scalar() or 0
    query = query.order_by(Payment.id.desc())

    page = request.args.get('page', type=int)
    total = None
    if page is not None:
        per_page = max(1, min(request.args.get('per_page', 100, type=int), 500))
        total = query.count()
        payments = query.offset((page - 1) * per_page).limit(per_page).all()
    else:
        payments = query.all()

    payload = [p.to_dict() for p in payments]
    if page is not None:
        return jsonify({
            'items': payload, 'page': page, 'per_page': per_page, 'total': total,
            'total_pages': max(1, (total + per_page - 1) // per_page),
            'total_amount': total_amount,
        })
    return jsonify(payload)


@app.route('/api/payments/<int:payment_id>', methods=['PUT'])
@require_permission('payments')
def update_payment(payment_id):
    payment = db.session.get(Payment, payment_id)
    if not payment:
        return jsonify({'error': 'Payment not found'}), 404
    data = request.json or {}
    if 'amount' in data:
        try:
            payment.amount = float(data['amount'])
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid amount'}), 400
    for field in ('category', 'description', 'paid_to', 'payment_method', 'payment_date', 'notes'):
        if field in data:
            setattr(payment, field, data[field])
    db.session.commit()
    return jsonify({'success': True, 'payment': payment.to_dict()})


@app.route('/api/payments/<int:payment_id>', methods=['DELETE'])
@require_permission('payments')
def delete_payment(payment_id):
    payment = db.session.get(Payment, payment_id)
    if not payment:
        return jsonify({'error': 'Payment not found'}), 404
    db.session.delete(payment)
    db.session.commit()
    return jsonify({'success': True})


@app.route('/api/payments/summary', methods=['GET'])
@require_permission('payments')
def get_payments_summary():
    """Same today/this_week/this_month shape as get_transactions_summary() above, for the
    Payments tab's own overview cards."""
    today = now_cairo().date()
    week_start = today - timedelta(days=today.weekday())
    month_start = today.replace(day=1)

    def total_since(start_date):
        return (Payment.query
                .filter(Payment.payment_date >= start_date.strftime('%Y-%m-%d'))
                .with_entities(db.func.sum(Payment.amount)).scalar() or 0)

    return jsonify({
        'today': total_since(today),
        'this_week': total_since(week_start),
        'this_month': total_since(month_start),
    })


# --- LAB-TO-LAB REFERRALS (Day Close) ---

@app.route('/api/lab-referrals', methods=['POST'])
@require_permission('day_close')
def create_lab_referral():
    data = request.json or {}
    visit_id = data.get('visit_id')
    lab_test_id = data.get('lab_test_id')
    external_lab_name = (data.get('external_lab_name') or '').strip()
    if not visit_id or not lab_test_id or not external_lab_name:
        return jsonify({'error': 'visit_id, lab_test_id and external_lab_name are required'}), 400
    if not PatientVisit.query.get(visit_id):
        return jsonify({'error': 'Visit not found'}), 404
    if not LabTest.query.get(lab_test_id):
        return jsonify({'error': 'Test not found'}), 404

    fee = None
    if data.get('fee') not in (None, ''):
        try:
            fee = float(data['fee'])
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid fee'}), 400

    referral = LabReferral(
        visit_id=visit_id,
        lab_test_id=lab_test_id,
        external_lab_name=external_lab_name,
        sent_date=data.get('sent_date') or now_cairo().strftime('%Y-%m-%d'),
        notes=data.get('notes'),
        fee=fee,
        created_by=session.get('username'),
    )
    db.session.add(referral)
    db.session.commit()
    return jsonify({'success': True, 'referral': referral.to_dict()})


@app.route('/api/lab-referrals', methods=['GET'])
@require_permission('day_close')
def get_lab_referrals():
    """?status=sent|received|all (default 'sent' — the outstanding worklist) and optional
    date_from/date_to on sent_date."""
    query = (db.session.query(LabReferral, PatientVisit, LabTest)
             .join(PatientVisit, LabReferral.visit_id == PatientVisit.id)
             .join(LabTest, LabReferral.lab_test_id == LabTest.id))

    status = request.args.get('status', 'sent')
    if status in ('sent', 'received'):
        query = query.filter(LabReferral.status == status)

    date_from = request.args.get('date_from')
    date_to = request.args.get('date_to')
    if date_from:
        query = query.filter(LabReferral.sent_date >= date_from)
    if date_to:
        query = query.filter(LabReferral.sent_date <= date_to)

    rows = query.order_by(LabReferral.id.desc()).all()
    payload = []
    for referral, visit, test in rows:
        d = referral.to_dict()
        d['patient_name'] = visit.patient_name
        d['test_name'] = test.name
        payload.append(d)
    return jsonify(payload)


@app.route('/api/lab-referrals/<int:referral_id>', methods=['PUT'])
@require_permission('day_close')
def update_lab_referral(referral_id):
    referral = db.session.get(LabReferral, referral_id)
    if not referral:
        return jsonify({'error': 'Referral not found'}), 404
    data = request.json or {}
    if data.get('status') == 'received' and referral.status != 'received':
        referral.status = 'received'
        referral.received_date = data.get('received_date') or now_cairo().strftime('%Y-%m-%d')
    if 'external_lab_name' in data and not (data['external_lab_name'] or '').strip():
        return jsonify({'error': 'External lab name is required'}), 400
    for field in ('reference_no', 'notes', 'external_lab_name', 'sent_date'):
        if field in data:
            setattr(referral, field, data[field])
    if 'fee' in data:
        try:
            new_fee = float(data['fee']) if data['fee'] not in (None, '') else None
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid fee'}), 400
        # Once paid, the fee is already mirrored by a real Payment row (pay_lab_referral_fee()) —
        # changing it here would silently put the two out of sync.
        if referral.fee_payment_status == 'paid' and new_fee != referral.fee:
            return jsonify({'error': 'Fee is already paid and can no longer be changed'}), 409
        referral.fee = new_fee
    db.session.commit()
    return jsonify({'success': True, 'referral': referral.to_dict()})


@app.route('/api/lab-referrals/<int:referral_id>', methods=['DELETE'])
@require_permission('day_close')
def delete_lab_referral(referral_id):
    referral = db.session.get(LabReferral, referral_id)
    if not referral:
        return jsonify({'error': 'Referral not found'}), 404
    db.session.delete(referral)
    db.session.commit()
    return jsonify({'success': True})


@app.route('/api/lab-referrals/<int:referral_id>/pay', methods=['POST'])
@require_permission('day_close')
def pay_lab_referral_fee(referral_id):
    """Marks a referral's fee as paid and creates the matching Payment row (money out) in the
    same step — the two must always be created together so 'paid' never means anything other
    than 'there's a real Payment behind this'. Idempotent-safe: refuses to run twice for the
    same referral (fee_payment_status/payment_id guard), so a double-click can't double-pay."""
    referral = db.session.get(LabReferral, referral_id)
    if not referral:
        return jsonify({'error': 'Referral not found'}), 404
    if referral.fee_payment_status == 'paid':
        return jsonify({'error': 'This referral fee is already marked paid'}), 409
    if not referral.fee:
        return jsonify({'error': 'This referral has no fee to pay'}), 400

    visit = db.session.get(PatientVisit, referral.visit_id)
    test = db.session.get(LabTest, referral.lab_test_id)
    payment = Payment(
        category='lab_referral',
        description=f"Lab-to-Lab referral fee — {test.name if test else 'test'} ({referral.external_lab_name})"
                    + (f" for {visit.patient_name}" if visit else ''),
        amount=referral.fee,
        paid_to=referral.external_lab_name,
        payment_date=now_cairo().strftime('%Y-%m-%d'),
        notes=f'Auto-created when Lab Referral #{referral.id} was marked paid.',
        created_by=session.get('username'),
    )
    db.session.add(payment)
    db.session.flush()  # need payment.id before linking it below

    referral.fee_payment_status = 'paid'
    referral.payment_id = payment.id
    db.session.commit()
    return jsonify({'success': True, 'referral': referral.to_dict(), 'payment': payment.to_dict()})


# --- DAY CLOSE ---

def _lab_referral_payload(referral, visit, test):
    d = referral.to_dict()
    d['patient_name'] = visit.patient_name
    d['test_name'] = test.name
    return d


@app.route('/api/day-close/summary', methods=['GET'])
@require_permission('day_close')
def get_day_close_summary():
    """One day's operational summary — ?date=YYYY-MM-DD, defaults to today (Africa/Cairo).
    Revenue/tests/physicians/patients/gender all scope to visits *booked* that day (same
    PatientVisit.date boundary convention as get_all_transactions()/get_statistics_results());
    results scope to TestResult rows against those same visits. Lab-to-Lab's two worklists
    (pending receipt, awaiting fee payment) are running queues independent of the selected
    date — a referral doesn't age out of them just because you moved the date picker.

    `visits_detail`/`results_detail` carry the same day's data at row level (not just grouped
    counts) so the frontend can filter them client-side for the "click a summary row to see
    what's behind it" drill-down, without a separate round-trip per click."""
    date_str = request.args.get('date') or now_cairo().strftime('%Y-%m-%d')
    day_start = date_str
    day_end = date_str + ' 23:59:59'

    transactions = (TransactionList.query
                     .filter(TransactionList.date >= day_start, TransactionList.date <= day_end)
                     .all())
    revenue_billed = sum(t.total_price or 0 for t in transactions)
    revenue_collected = sum((t.amount_paid if t.amount_paid is not None else t.final_payment) or 0
                             for t in transactions)
    revenue_outstanding = sum(t.remaining_fees or 0 for t in transactions)

    visits = (PatientVisit.query
              .filter(PatientVisit.date >= day_start, PatientVisit.date <= day_end)
              .all())
    visit_ids = [v.id for v in visits]
    patient_ids = {v.patient_id for v in visits if v.patient_id}
    clients_by_id = {c.id: c for c in Client.query.filter(Client.id.in_(patient_ids)).all()}

    tests_by_visit = {}
    if visit_ids:
        for v_id, name in (db.session.query(VisitTest.visit_id, LabTest.name)
                            .join(LabTest, VisitTest.lab_test_id == LabTest.id)
                            .filter(VisitTest.visit_id.in_(visit_ids))
                            .all()):
            tests_by_visit.setdefault(v_id, []).append(name)

    gender_counts = {}
    physician_counts = {}
    test_counts = {}
    visits_detail = []
    for v in visits:
        client = clients_by_id.get(v.patient_id)
        gender = (client.gender if client else None) or 'unknown'
        physician = v.referred_by or 'Self'
        tests = tests_by_visit.get(v.id, [])
        gender_counts[gender] = gender_counts.get(gender, 0) + 1
        physician_counts[physician] = physician_counts.get(physician, 0) + 1
        for name in tests:
            test_counts[name] = test_counts.get(name, 0) + 1
        visits_detail.append({
            'visit_id': v.id, 'visit_code': v.visit_id, 'patient_name': v.patient_name,
            'date': v.date, 'gender': gender, 'physician': physician, 'tests': tests,
        })
    tests_ordered = [{'test_name': name, 'count': count} for name, count in test_counts.items()]

    results_by_status = {}
    results_detail = []
    if visit_ids:
        visit_patient_names = {v.id: v.patient_name for v in visits}
        for result in TestResult.query.filter(TestResult.visit_id.in_(visit_ids)).all():
            status = result.status or 'pending'
            results_by_status[status] = results_by_status.get(status, 0) + 1
            results_detail.append({
                'patient_name': visit_patient_names.get(result.visit_id, ''),
                'test_name': result.test_name, 'parameter_name': result.parameter_name,
                'result_value': result.result_value, 'status': status,
            })

    payments = Payment.query.filter(Payment.payment_date == date_str).all()
    total_payments = sum(p.amount or 0 for p in payments)

    referrals_sent_today = LabReferral.query.filter(LabReferral.sent_date == date_str).count()
    pending_rows = (db.session.query(LabReferral, PatientVisit, LabTest)
                     .join(PatientVisit, LabReferral.visit_id == PatientVisit.id)
                     .join(LabTest, LabReferral.lab_test_id == LabTest.id)
                     .filter(LabReferral.status == 'sent')
                     .order_by(LabReferral.sent_date)
                     .all())
    pending_referrals = [_lab_referral_payload(r, v, t) for r, v, t in pending_rows]

    # Received but the external lab's fee hasn't actually been paid yet — separate from the
    # "still out for testing" queue above; only referrals with a real fee show up here (one
    # with no fee at all has nothing to pay).
    awaiting_payment_rows = (db.session.query(LabReferral, PatientVisit, LabTest)
                     .join(PatientVisit, LabReferral.visit_id == PatientVisit.id)
                     .join(LabTest, LabReferral.lab_test_id == LabTest.id)
                     .filter(LabReferral.status == 'received',
                             LabReferral.fee_payment_status == 'unpaid',
                             LabReferral.fee.isnot(None))
                     .order_by(LabReferral.received_date)
                     .all())
    awaiting_payment_referrals = [_lab_referral_payload(r, v, t) for r, v, t in awaiting_payment_rows]

    return jsonify({
        'date': date_str,
        'revenue': {
            'billed': revenue_billed,
            'collected': revenue_collected,
            'outstanding': revenue_outstanding,
        },
        'transactions_count': len(transactions),
        'visits_count': len(visits),
        'patients_count': len(patient_ids),
        'gender_breakdown': gender_counts,
        'physicians': [{'name': name, 'count': count} for name, count in physician_counts.items()],
        'tests_ordered': tests_ordered,
        'results_breakdown': results_by_status,
        'payments_total': total_payments,
        'payments_count': len(payments),
        'visits_detail': visits_detail,
        'results_detail': results_detail,
        'lab_to_lab': {
            'sent_today': referrals_sent_today,
            'pending': pending_referrals,
            'awaiting_payment': awaiting_payment_referrals,
        },
    })


@app.route('/patient-history/')
def patient_history_empty():
    return "Please provide a valid Patient ID in the URL (e.g., /patient-history/3).", 400

# 2. MOVE THIS ROUTE: Must be above the catch-all
@app.route('/patient-history/<int:patient_id>')
def patient_history(patient_id):
    # 1. Find the patient in the database
    patient = Client.query.get_or_404(patient_id)
    
    # 2. Get all their past visits, sorted by newest first
    visits = PatientVisit.query.filter_by(patient_id=patient_id).order_by(PatientVisit.date.desc()).all()
    
    # 3. Clean up the test names for the HTML template
    for visit in visits:
        visit.formatted_tests = ", ".join(get_visit_test_names(visit.id)) or "No tests recorded"
        visit.report_url = get_visit_report_url(visit.id)
    
    # 4. Send this data to the mobile-friendly HTML page
    return render_template('patient_history.html', patient=patient, visits=visits)


@app.route('/report/<int:visit_id>')
def public_visit_report(visit_id):
    """Public, unauthenticated — what the report's QR code links to."""
    ctx = build_report_context(visit_id)
    if not ctx:
        return "Report not found.", 404
    return render_template('visit_report.html', **ctx)


@app.route('/results-entry/<int:visit_id>')
def results_entry_page(visit_id):
    """Standalone window for entering structured results for a visit's booked tests."""
    if 'user_id' not in session:
        return redirect('/login')

    # Enforce first-login / expired password creation before allowing access to any app screen
    if not is_session_master():
        must_change = bool(session.get('must_change_password'))
        if not must_change:
            try:
                db.session.bind = app.lab_engine if session.get('workspace', 'lab') == 'lab' else app.clinic_engine
                u_chk = db.session.get(User, int(session['user_id']))
                if u_chk and bool(u_chk.must_change_password):
                    must_change = True
                    session['must_change_password'] = True
            except Exception:
                pass
        if must_change:
            return redirect('/login?force_pw_change=1')
    return send_from_directory(app.static_folder, 'results_entry.html')

from werkzeug.utils import secure_filename

@app.route('/api/upload-report', methods=['POST'])
def upload_report():
    visit_id = request.form.get('visit_id')
    print(f"DEBUG: Searching for visit_id: {visit_id}")
    patient_id = request.form.get('patient_id')
    patient_name = request.form.get('patient_name')
    
    # 1. Grab ALL uploaded files (checking 'reports' or 'file' depending on your JS)
    files = request.files.getlist('reports')
    if not files:
        files = request.files.getlist('file') # Fallback
        
    if not visit_id or visit_id == 'undefined':
        return jsonify({"error": "Invalid Visit ID"}), 400
        
    if not files:
        return jsonify({"error": "No files attached"}), 400
    
    base_dir = os.path.dirname(os.path.abspath(__file__))
    upload_dir = os.path.join(base_dir, 'static', 'reports')
    
    if not os.path.exists(upload_dir):
        os.makedirs(upload_dir)
        
    saved_relative_paths = []
    
    # 2. Loop through every uploaded file
    for file in files:
        # Check if the uploaded file ends with .pdf
        if file and file.filename.lower().endswith('.pdf'):
            
            # FIX 1: Replace spaces in the patient name with underscores
            safe_patient_name = "Unknown_Patient"
            if patient_name:
                safe_patient_name = secure_filename(patient_name.replace(' ', '_'))
                
            # FIX 2: Clean the uploaded file name
            safe_original_name = secure_filename(file.filename)
            
            # FIX 3: Failsafe. If the file was named exactly ".pdf", secure_filename 
            # strips the dot leaving just "pdf". We must add ".pdf" back manually!
            if not safe_original_name.lower().endswith('.pdf'):
                safe_original_name += '.pdf'
            
            # Create a unique filename for EACH file to prevent overwriting
            filename = f"{safe_patient_name}_{visit_id}_{safe_original_name}"
            filepath = os.path.join(upload_dir, filename)
            
            file.save(filepath)
            
            relative_path = f"static/reports/{filename}"
            saved_relative_paths.append(relative_path)
            
    # If no valid PDFs were found in the loop
    if not saved_relative_paths:
        return jsonify({"error": "No valid PDF files found"}), 400
        
    visit = PatientVisit.query.filter_by(visit_id=visit_id).first()
    if visit:
        # Same shape/source as save_results()'s messaging object (src/routes/reports.py) —
        # a fresh DB read of LabConfig.msg_enabled, NOT the Settings page's live checkbox.
        # This used to be decided client-side off document.getElementById('setting-msg-
        # enabled').checked, which only matches the DB if the admin's last toggle was
        # actually saved (and reverted correctly if that save failed, e.g. lacked the
        # 'settings' permission) — a silent, easy-to-hit way for "Upload Report" to send
        # messages "Enter Results" (which always asked the DB) would correctly skip, or
        # vice versa. Both paths now agree on the same authoritative source.
        config = LabConfig.get_config()

        # An uploaded report doesn't count as "delivered" (visit.status) or the patient's
        # sample as "delivered" (Client.sample_status) until it clears approval, when that's
        # required — mirrors save_results()'s awaiting_approval handling so both entry points
        # agree on what "delivered" means. approve_pending_results() finishes the transition
        # for both fields once a permitted user actually approves it.
        if config.require_results_approval:
            visit.status = 'awaiting_approval'
            visit.approval_status = 'pending_approval'
        else:
            visit.status = 'results_delivered_by_link'
            visit.approval_status = 'not_required'
        visit.touch_activity()

        patient = Client.query.get(visit.patient_id)
        patient_phone = None

        if patient:
            patient_phone = patient.phone
            patient.updated_at = datetime.utcnow()
            if not config.require_results_approval:
                patient.sample_status = 'delivered'

        # 3. Save the new report(s) — appends to whatever this visit already has
        add_visit_reports(visit, saved_relative_paths)
        db.session.commit()

        # Return ALL URLs (old and new) so the WhatsApp message includes everything
        all_current_urls = [r.file_path for r in VisitReport.query.filter_by(visit_id=visit.id).order_by(VisitReport.id).all()]

        messaging = {
            'enabled': bool(config.msg_enabled) and not config.require_results_approval,
            'approval_pending': bool(config.require_results_approval),
            'method': config.msg_method,
            'public_base_url': config.wa_public_base_url or '',
            'message_template': config.wa_message_template or '',
            'lab_name': config.lab_name or '',
            'lab_phone': config.lab_phone or '',
            'phone': patient_phone,
            'patient_name': patient_name,
            'patient_id': patient_id,
        }

        # 4. Return the list of urls and the patient_id back to Javascript!
        return jsonify({
            "success": True,
            "message": "Status updated to delivered",
            "visit_db_id": visit.id,
            "report_urls": all_current_urls, # Sends the complete combined list back
            "phone": patient_phone,
            "patient_id": patient_id,
            "messaging": messaging,
        })
    else:
        return jsonify({"error": "Visit not found"}), 404


def _fmt_wh_num(val):
    """Format a warehouse float cleanly (e.g. 1000.0 -> '1000', 10.5 -> '10.5')."""
    try:
        f = round(float(val or 0), 4)
    except (TypeError, ValueError):
        return '0'
    if f == int(f):
        return str(int(f))
    return f'{f:g}'


def _singular_sub_unit(label):
    raw = (label or '').strip()
    if not raw:
        return 'Unit'
    low = raw.lower()
    if low.endswith('ies') and len(raw) > 3:
        return raw[:-3] + 'y'
    if low.endswith('boxes'):
        return raw[:-2]
    if low.endswith('s') and len(raw) > 2 and not low.endswith('ss'):
        return raw[:-1]
    return raw


def _parse_optional_float(val, default=0.0):
    if val is None or val == '':
        return default
    try:
        return max(0.0, float(val))
    except (TypeError, ValueError):
        return default


def _parse_optional_int(val, default=0):
    if val is None or val == '':
        return default
    try:
        return max(0, int(val))
    except (TypeError, ValueError):
        return default


def _serialize_sub_unit(su, item_amount_per_scan=0.0, today=None):
    today = today or date.today()
    step = float(item_amount_per_scan or 0.0)
    rem = float(su.remaining_amount or 0.0)
    tot = float(su.total_amount or 0.0)
    scans_remaining_est = math.ceil(rem / step) if (step > 0 and rem > 0 and su.status == 'active') else 0
    total_scans_est = math.ceil(tot / step) if (step > 0 and tot > 0) else 0
    return {
        'id': su.id,
        'batch_id': su.batch_id,
        'item_id': su.item_id,
        'unit_index': su.unit_index,
        'barcode': su.barcode,
        'sub_unit_type': su.sub_unit_type or '',
        'package_unit': su.package_unit or '',
        'total_amount': tot,
        'remaining_amount': rem,
        'consumption_unit': su.consumption_unit or '',
        'scans_count': su.scans_count or 0,
        'amount_per_scan': step,
        'scans_remaining_est': scans_remaining_est,
        'total_scans_est': total_scans_est,
        'status': su.status,
        'is_expired': su.status == 'active' and su.expiry_date < today,
        'expiry_date': su.expiry_date.isoformat() if su.expiry_date else '',
        'last_scanned_by': su.last_scanned_by or '',
        'last_scanned_at': utc_to_cairo(su.last_scanned_at).strftime('%Y-%m-%d %H:%M') if su.last_scanned_at else '',
        'finished_at': utc_to_cairo(su.finished_at).strftime('%Y-%m-%d %H:%M') if su.finished_at else '',
        'finished_memo': su.finished_memo or '',
    }


def _notify_warehouse_completion(memo, batch_id):
    """Persist a warehouse completion memo so Admins, Master, and authorized Warehouse users
    all receive it in their notification bell (permission='warehouse')."""
    db.session.add(AdminNotification(
        message=memo[:300],
        type='warn',
        target_tab='warehouse',
        permission='warehouse',
        action=f'open-batch:{batch_id}',
    ))


@app.route('/api/warehouse', methods=['GET'])
@require_permission('warehouse')
def get_warehouse():
    items = WarehouseItem.query.all()
    today = date.today()
    expired_item_ids = {
        b.item_id for b in WarehouseBatch.query.filter_by(status='active').all()
        if b.expiry_date < today
    }
    result = []
    for i in items:
        tot_amt = float(i.sub_unit_total_amount or 0.0)
        per_scan = float(i.amount_per_scan or 0.0)
        calc_scans = math.ceil(tot_amt / per_scan) if (tot_amt > 0 and per_scan > 0) else 0
        result.append({
            'id': i.id, 'name': i.name, 'category': i.category,
            'quantity': i.quantity, 'critical_level': i.critical_level, 'unit': i.unit,
            'sub_unit_type': i.sub_unit_type or '',
            'sub_units_per_box': int(i.sub_units_per_box or 1),
            'package_unit': i.package_unit or '',
            'sub_unit_total_amount': tot_amt,
            'consumption_unit': i.consumption_unit or '',
            'amount_per_scan': per_scan,
            'calculated_scans_per_unit': calc_scans,
            'updated_at': utc_to_cairo(i.updated_at).strftime("%Y-%m-%d") if i.updated_at else "",
            'has_expired_batch': i.id in expired_item_ids,
        })
    return jsonify(result)


@app.route('/api/warehouse', methods=['POST'])
@require_permission('warehouse')
def save_warehouse_item():
    data = request.json or {}
    item_id = data.get('id')
    sub_unit_type = (data.get('sub_unit_type') or '').strip()
    sub_units_per_box = max(1, _parse_optional_int(data.get('sub_units_per_box'), 1))
    package_unit = (data.get('package_unit') or '').strip()
    sub_unit_total_amount = _parse_optional_float(data.get('sub_unit_total_amount'), 0.0)
    consumption_unit = (data.get('consumption_unit') or '').strip()
    amount_per_scan = _parse_optional_float(data.get('amount_per_scan'), 0.0)

    if item_id:
        item = WarehouseItem.query.get(item_id)
        if not item:
            return jsonify({'error': 'Item not found'}), 404
        old_per_scan = float(item.amount_per_scan or 0.0)
        item.name = data['name']
        item.category = data['category']
        item.quantity = int(data['quantity'])
        item.critical_level = int(data.get('critical_level', 5))
        item.unit = data.get('unit', '')
        if 'sub_unit_type' in data:
            item.sub_unit_type = sub_unit_type
        if 'sub_units_per_box' in data:
            item.sub_units_per_box = sub_units_per_box
        if 'package_unit' in data:
            item.package_unit = package_unit
        if 'sub_unit_total_amount' in data:
            item.sub_unit_total_amount = sub_unit_total_amount
        if 'consumption_unit' in data:
            item.consumption_unit = consumption_unit
        # Amount per scan can be changed/edited anytime by Admin/Master
        if 'amount_per_scan' in data:
            if _is_admin_or_master():
                item.amount_per_scan = amount_per_scan
                if abs(amount_per_scan - old_per_scan) > 1e-6:
                    log_activity(
                        'update', resource='warehouse_item', resource_id=item.id,
                        description=(
                            f"Updated amount per scan for {item.name}: "
                            f"{_fmt_wh_num(old_per_scan)} -> {_fmt_wh_num(amount_per_scan)} {item.consumption_unit or ''}"
                        ).strip(),
                    )
            elif abs(amount_per_scan - old_per_scan) > 1e-6:
                return jsonify({'error': 'Only Admin/Master can modify the per-scan consumption amount of an existing item.'}), 403
    else:
        item = WarehouseItem(
            name=data['name'], category=data['category'],
            quantity=int(data['quantity']), critical_level=int(data.get('critical_level', 5)),
            unit=data.get('unit', ''),
            sub_unit_type=sub_unit_type,
            sub_units_per_box=sub_units_per_box,
            package_unit=package_unit,
            sub_unit_total_amount=sub_unit_total_amount,
            consumption_unit=consumption_unit,
            amount_per_scan=amount_per_scan,
        )
        db.session.add(item)
    db.session.commit()
    return jsonify({'success': True, 'id': item.id})


@app.route('/api/warehouse/<int:item_id>/amount-per-scan', methods=['PUT'])
@admin_required
def update_item_amount_per_scan(item_id):
    """Admin/Master shortcut to update the deducted amount per bottle/sub-unit barcode scan anytime."""
    data = request.json or {}
    item = WarehouseItem.query.get(item_id)
    if not item:
        return jsonify({'error': 'Item not found'}), 404
    new_val = _parse_optional_float(data.get('amount_per_scan'), -1.0)
    if new_val <= 0:
        return jsonify({'error': 'Amount per scan must be greater than zero'}), 400
    old_val = float(item.amount_per_scan or 0.0)
    item.amount_per_scan = new_val
    db.session.commit()
    log_activity(
        'update', resource='warehouse_item', resource_id=item.id,
        description=(
            f"Admin updated amount per scan for {item.name}: "
            f"{_fmt_wh_num(old_val)} -> {_fmt_wh_num(new_val)} {item.consumption_unit or ''}"
        ).strip(),
    )
    tot_amt = float(item.sub_unit_total_amount or 0.0)
    return jsonify({
        'success': True,
        'item_id': item.id,
        'amount_per_scan': new_val,
        'calculated_scans_per_unit': math.ceil(tot_amt / new_val) if tot_amt > 0 else 0,
    })

@app.route('/api/warehouse/<int:item_id>', methods=['DELETE'])
@require_permission('warehouse')
def delete_warehouse_item(item_id):
    item = WarehouseItem.query.get(item_id)
    if not item:
        return jsonify({'error': 'Not found'}), 404
    try:
        db.session.delete(item)
        db.session.commit()
        return jsonify({'success': True})
    except Exception:
        # WarehouseBill/WarehouseBatch/WarehouseWorkOrder all reference this item with no
        # ON DELETE CASCADE (purchase/batch/issue history shouldn't silently vanish just
        # because the item itself is removed) — this used to surface as an unhandled 500
        # that the frontend's bulk-delete loop never checked, so it reported "deleted
        # successfully" while the item, still fully intact, stayed in the list.
        db.session.rollback()
        return jsonify({'error': 'Cannot delete: this item has bills, received batches, or work orders on record.'}), 409

# --- WAREHOUSE BILLS ROUTES ---
@app.route('/api/warehouse/bills', methods=['GET'])
@require_permission('warehouse')
def get_warehouse_bills():
    bills = WarehouseBill.query.order_by(WarehouseBill.id.desc()).all()
    received_bill_ids = {
        b.bill_id for b in WarehouseBatch.query.filter(WarehouseBatch.bill_id.isnot(None)).all()
    }
    items_by_id = {i.id: i for i in WarehouseItem.query.all()}
    result = []
    for b in bills:
        it = items_by_id.get(b.item_id)
        result.append({
            'id': b.id, 'order_id': b.order_id, 'item_id': b.item_id, 'item_name': b.item_name,
            'present_stock': b.present_stock, 'ordered_stock': b.ordered_stock, 'unit': b.unit,
            'price_per_unit': b.price_per_unit, 'total_price': b.total_price, 'category': b.category,
            'user': b.user, 'date_time': b.date_time, 'status': b.status,
            'work_order_id': b.work_order_id,
            'received': b.id in received_bill_ids,
            'item_sub_unit_type': (it.sub_unit_type or '') if it else '',
            'item_sub_units_per_box': int(it.sub_units_per_box or 1) if it else 1,
            'item_package_unit': (it.package_unit or '') if it else '',
            'item_sub_unit_total_amount': float(it.sub_unit_total_amount or 0.0) if it else 0.0,
            'item_consumption_unit': (it.consumption_unit or '') if it else '',
            'item_amount_per_scan': float(it.amount_per_scan or 0.0) if it else 0.0,
        })
    return jsonify(result)

@app.route('/api/warehouse/bills', methods=['POST'])
@require_permission('warehouse')
def create_warehouse_bill():
    data = request.json
    bill = WarehouseBill(
        order_id=data['order_id'], item_id=data['item_id'], item_name=data['item_name'],
        present_stock=data['present_stock'], ordered_stock=data['ordered_stock'],
        unit=data['unit'], price_per_unit=data['price_per_unit'], total_price=data['total_price'],
        category=data['category'], user=data['user'],
        date_time=now_cairo().strftime('%Y-%m-%d %H:%M:%S'),  # server-authoritative, never the client's clock
        status='demanded'
    )
    db.session.add(bill)
    db.session.commit()
    return jsonify({'success': True})

WAREHOUSE_BILL_STATUSES = {'demanded', 'ordered', 'delivered'}

def _is_admin_or_master():
    role = (session.get('role') or '').lower()
    user_id = str(session.get('user_id', ''))
    return role == 'admin' or user_id.startswith('master_')

@app.route('/api/warehouse/bills/<int:bill_id>/status', methods=['PUT'])
@require_permission('warehouse')
def update_bill_status(bill_id):
    """Warehouse bill status transitions:
    - Confirming a bill (`ordered`) requires Admin/Master or `confirm_warehouse_bills` permission.
    - Marking a bill `delivered` is allowed for regular warehouse users ONLY AFTER the bill
      has been confirmed (`ordered`) by an Admin or authorized user.
    - Reverting a confirmed/delivered bill back to `demanded` also requires confirmation authority."""
    data = request.json or {}
    new_status = data.get('status')
    if new_status not in WAREHOUSE_BILL_STATUSES:
        return jsonify({'error': f"Invalid status — must be one of {sorted(WAREHOUSE_BILL_STATUSES)}"}), 400
    can_confirm = user_can_confirm_warehouse_bills()
    if new_status == 'ordered' and not can_confirm:
        return jsonify({'error': 'Only Admins or authorized users can confirm (mark as ordered) a bill'}), 403
    bill = WarehouseBill.query.get(bill_id)
    if not bill:
        return jsonify({'error': 'Bill not found'}), 404

    if not can_confirm:
        if new_status == 'delivered' and bill.status == 'demanded':
            return jsonify({
                'error': 'This bill must be confirmed by an Admin or authorized user before it can be marked Delivered.'
            }), 403
        if new_status == 'demanded' and bill.status in ('ordered', 'delivered'):
            return jsonify({
                'error': 'Only Admins or authorized users can revert a confirmed or delivered bill back to Requested.'
            }), 403

    bill.status = new_status
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/warehouse/bulk-bills', methods=['POST'])
@require_permission('warehouse')
def create_bulk_bill():
    """Bulk-creates one WarehouseBill per selected item, all sharing one work_order_id, so
    they display/print together in Bills History as a single "New Bill — N items" record
    instead of N separate ones. Reuses the exact same fields/status ('demanded') as a
    single-item quick order (create_warehouse_bill()) — this is just several of those
    grouped, triggered from the "New Bill" button on the Warehouse screen."""
    data = request.json or {}
    items = data.get('items', [])
    if not items:
        return jsonify({'error': 'No items selected'}), 400

    now = now_cairo()
    work_order_id = 'BB-' + now.strftime('%Y%m%d%H%M%S')
    user = data.get('user', 'Unknown User')
    # Server-authoritative — never the client's clock (see save_transaction()'s booking_date).
    date_time = now.strftime('%Y-%m-%d %H:%M:%S')

    created = []
    for entry in items:
        item = WarehouseItem.query.get(entry.get('item_id'))
        if not item:
            continue
        ordered_stock = int(entry.get('quantity', 0))
        if ordered_stock <= 0:
            continue
        price_per_unit = float(entry.get('price_per_unit', 0))

        bill = WarehouseBill(
            order_id=f"{work_order_id}-{item.id}",
            item_id=item.id, item_name=item.name,
            present_stock=item.quantity, ordered_stock=ordered_stock,
            unit=item.unit, price_per_unit=price_per_unit,
            total_price=round(price_per_unit * ordered_stock, 2),
            category=item.category, user=user, date_time=date_time,
            status='demanded', work_order_id=work_order_id,
        )
        db.session.add(bill)
        created.append(bill)

    if not created:
        return jsonify({'error': 'No valid items to order'}), 400

    db.session.commit()
    return jsonify({'success': True, 'work_order_id': work_order_id, 'items_count': len(created)})

@app.route('/api/warehouse/bulk-bills/<bulk_bill_id>/status', methods=['PUT'])
@require_permission('warehouse')
def update_bulk_bill_status(bulk_bill_id):
    """Updates every bill in a bulk bill at once — enforces the same confirmation rule as
    update_bill_status(): users without confirmation authority cannot mark unconfirmed bills
    as Delivered until an Admin or authorized user confirms them first."""
    data = request.json or {}
    new_status = data.get('status')
    if new_status not in WAREHOUSE_BILL_STATUSES:
        return jsonify({'error': f"Invalid status — must be one of {sorted(WAREHOUSE_BILL_STATUSES)}"}), 400
    can_confirm = user_can_confirm_warehouse_bills()
    if new_status == 'ordered' and not can_confirm:
        return jsonify({'error': 'Only Admins or authorized users can confirm (mark as ordered) a bill'}), 403
    bills = WarehouseBill.query.filter_by(work_order_id=bulk_bill_id).all()
    if not bills:
        return jsonify({'error': 'Bill not found'}), 404

    if not can_confirm:
        if new_status == 'delivered' and any(b.status == 'demanded' for b in bills):
            return jsonify({
                'error': 'This bill must be confirmed by an Admin or authorized user before it can be marked Delivered.'
            }), 403
        if new_status == 'demanded' and any(b.status in ('ordered', 'delivered') for b in bills):
            return jsonify({
                'error': 'Only Admins or authorized users can revert a confirmed or delivered bill back to Requested.'
            }), 403

    for bill in bills:
        bill.status = new_status

    db.session.commit()
    return jsonify({'success': True, 'items_updated': len(bills)})

# --- WAREHOUSE BATCHES (expiry-dated stock received against a delivered bill) ---
@app.route('/api/warehouse/bills/<int:bill_id>/receive', methods=['POST'])
@require_permission('warehouse')
def receive_warehouse_bill(bill_id):
    """Logs a delivered bill into the warehouse as dated box/batch record(s).
    When sub-unit packaging is provided (e.g. 12 bottles per box, 1 Litre / 1000 ml each),
    mints a Box Barcode per box (each scan = 1 bottle taken, expires after N scans) AND
    individual Bottle Barcodes for every sub-unit inside each box (each scan = item.amount_per_scan)."""
    data = request.json or {}
    bill = WarehouseBill.query.get(bill_id)
    if not bill:
        return jsonify({'error': 'Bill not found'}), 404
    if bill.status != 'delivered':
        return jsonify({'error': 'Bill must be marked Delivered before receiving into warehouse'}), 400
    if WarehouseBatch.query.filter_by(bill_id=bill.id).first():
        return jsonify({'error': 'This bill has already been received into warehouse'}), 400

    expiry_raw = data.get('expiry_date')
    if not expiry_raw:
        return jsonify({'error': 'Expiry date is required'}), 400
    try:
        expiry_date = datetime.strptime(expiry_raw, '%Y-%m-%d').date()
    except ValueError:
        return jsonify({'error': 'Expiry date must be in YYYY-MM-DD format'}), 400

    quantity_received = int(data.get('quantity_received') or bill.ordered_stock or 0)
    if quantity_received <= 0:
        return jsonify({'error': 'Quantity received must be greater than zero'}), 400

    item = WarehouseItem.query.get(bill.item_id)
    if not item:
        return jsonify({'error': 'Warehouse item not found'}), 404

    sub_unit_type = (data.get('sub_unit_type') if 'sub_unit_type' in data else (item.sub_unit_type or '')).strip()
    package_unit = (data.get('package_unit') if 'package_unit' in data else (item.package_unit or '')).strip()
    consumption_unit = (data.get('consumption_unit') if 'consumption_unit' in data else (item.consumption_unit or '')).strip()
    sub_unit_total_amount = _parse_optional_float(
        data.get('sub_unit_total_amount') if 'sub_unit_total_amount' in data else item.sub_unit_total_amount,
        0.0,
    )
    raw_count = data.get('sub_units_per_box') if 'sub_units_per_box' in data else item.sub_units_per_box
    sub_units_per_box = _parse_optional_int(raw_count, 0)
    incoming_amount_per_scan = (
        _parse_optional_float(data.get('amount_per_scan'), 0.0)
        if 'amount_per_scan' in data
        else float(item.amount_per_scan or 0.0)
    )

    has_sub_units = bool(
        sub_units_per_box > 0 and (sub_unit_type or sub_units_per_box > 1 or sub_unit_total_amount > 0)
    )

    if has_sub_units:
        if quantity_received > 50:
            return jsonify({'error': 'Maximum 50 tracked boxes per single receive operation.'}), 400
        if sub_units_per_box > 500:
            return jsonify({'error': 'Maximum 500 sub-units (bottles) per box.'}), 400

        # Persist packaging defaults back on item if they weren't filled yet (or when updated by Admin/Master)
        is_admin_user = session.get('role') == 'admin' or is_session_master()
        if not item.sub_unit_type and sub_unit_type:
            item.sub_unit_type = sub_unit_type
        if not item.package_unit and package_unit:
            item.package_unit = package_unit
        if consumption_unit and (not item.consumption_unit or is_admin_user):
            item.consumption_unit = consumption_unit
        if sub_unit_total_amount > 0 and (not item.sub_unit_total_amount or is_admin_user):
            item.sub_unit_total_amount = sub_unit_total_amount
        if (item.sub_units_per_box or 1) <= 1 and sub_units_per_box > 1:
            item.sub_units_per_box = sub_units_per_box
        if incoming_amount_per_scan > 0:
            old_step = float(item.amount_per_scan or 0.0)
            if old_step <= 0 or is_admin_user:
                item.amount_per_scan = incoming_amount_per_scan
                if old_step > 0 and abs(incoming_amount_per_scan - old_step) > 1e-6:
                    log_activity(
                        'update', resource='warehouse', resource_id=item.id,
                        description=(
                            f"Admin updated '{item.name}' amount per scan on receive: "
                            f"{_fmt_wh_num(old_step)} -> {_fmt_wh_num(incoming_amount_per_scan)} {consumption_unit}"
                        ),
                    )

        created_batches_payload = []
        today = date.today()
        item_step = float(item.amount_per_scan or 0.0)

        for box_idx in range(1, quantity_received + 1):
            box_label = f'Box {box_idx}/{quantity_received}' if quantity_received > 1 else 'Box 1/1'
            batch = WarehouseBatch(
                item_id=item.id, bill_id=bill.id, item_name=item.name, unit=item.unit, category=item.category,
                barcode='PENDING', expiry_date=expiry_date,
                quantity_received=1, quantity_remaining=1, status='active',
                received_by=session.get('username'),
                sub_unit_type=sub_unit_type or 'units',
                package_unit=package_unit,
                sub_unit_total_amount=sub_unit_total_amount,
                consumption_unit=consumption_unit,
                sub_units_total=sub_units_per_box,
                sub_units_remaining=sub_units_per_box,
                scans_count=0,
                box_label=box_label,
            )
            db.session.add(batch)
            db.session.flush()
            batch.barcode = f"WB-{batch.id:06d}-{secrets.token_hex(3)}"

            sub_unit_rows = []
            for unit_idx in range(1, sub_units_per_box + 1):
                su = WarehouseSubUnit(
                    batch_id=batch.id,
                    item_id=item.id,
                    unit_index=unit_idx,
                    barcode=f"WBU-{batch.id:06d}-{unit_idx:02d}-{secrets.token_hex(2)}",
                    sub_unit_type=sub_unit_type or 'units',
                    package_unit=package_unit,
                    total_amount=sub_unit_total_amount,
                    remaining_amount=sub_unit_total_amount,
                    consumption_unit=consumption_unit,
                    scans_count=0,
                    status='active',
                    expiry_date=expiry_date,
                )
                db.session.add(su)
                sub_unit_rows.append(su)
            db.session.flush()

            created_batches_payload.append({
                'batch_id': batch.id,
                'barcode': batch.barcode,
                'box_label': box_label,
                'item_name': item.name,
                'expiry_date': expiry_date.isoformat(),
                'sub_unit_type': batch.sub_unit_type,
                'package_unit': batch.package_unit,
                'sub_unit_total_amount': batch.sub_unit_total_amount,
                'consumption_unit': batch.consumption_unit,
                'sub_units_total': batch.sub_units_total,
                'sub_units_remaining': batch.sub_units_remaining,
                'amount_per_scan': item_step,
                'sub_units': [_serialize_sub_unit(su, item_step, today) for su in sub_unit_rows],
            })

        item.quantity += quantity_received
        db.session.commit()

        first = created_batches_payload[0]
        return jsonify({
            'success': True,
            'batch_id': first['batch_id'],
            'barcode': first['barcode'],
            'item_name': item.name,
            'expiry_date': expiry_date.isoformat(),
            'quantity_received': quantity_received,
            'has_sub_units': True,
            'sub_unit_type': first['sub_unit_type'],
            'package_unit': first['package_unit'],
            'sub_unit_total_amount': first['sub_unit_total_amount'],
            'consumption_unit': first['consumption_unit'],
            'sub_units_total': first['sub_units_total'],
            'amount_per_scan': item_step,
            'sub_units': first['sub_units'],
            'batches': created_batches_payload,
        })

    # Legacy simple batch (no box/sub-unit tracking configured)
    batch = WarehouseBatch(
        item_id=item.id, bill_id=bill.id, item_name=item.name, unit=item.unit, category=item.category,
        barcode='PENDING', expiry_date=expiry_date, quantity_received=quantity_received,
        quantity_remaining=quantity_received, status='active',
        received_by=session.get('username'),
        sub_units_total=0, sub_units_remaining=0, scans_count=0,
    )
    db.session.add(batch)
    db.session.flush()  # populates batch.id for the barcode token
    batch.barcode = f"WB-{batch.id:06d}-{secrets.token_hex(3)}"

    item.quantity += quantity_received
    db.session.commit()

    return jsonify({
        'success': True, 'batch_id': batch.id, 'barcode': batch.barcode,
        'item_name': item.name, 'expiry_date': expiry_date.isoformat(),
        'quantity_received': quantity_received,
        'has_sub_units': False,
        'sub_units': [],
        'batches': [],
    })


@app.route('/api/warehouse/batches', methods=['GET'])
@require_permission('warehouse')
def get_warehouse_batches():
    query = WarehouseBatch.query
    item_id = request.args.get('item_id')
    if item_id:
        query = query.filter_by(item_id=int(item_id))
    if request.args.get('expired_only') == 'true':
        query = query.filter_by(status='active').filter(WarehouseBatch.expiry_date < date.today())
    batches = query.order_by(WarehouseBatch.expiry_date.asc()).all()
    today = date.today()
    batch_ids = [b.id for b in batches]
    item_ids = {b.item_id for b in batches}
    items_by_id = {i.id: i for i in WarehouseItem.query.filter(WarehouseItem.id.in_(item_ids)).all()} if item_ids else {}

    sub_counts = {}
    if batch_ids:
        all_subs = WarehouseSubUnit.query.filter(WarehouseSubUnit.batch_id.in_(batch_ids)).all()
        for su in all_subs:
            entry = sub_counts.setdefault(su.batch_id, {'total': 0, 'active': 0, 'exhausted': 0})
            entry['total'] += 1
            if su.status == 'active':
                entry['active'] += 1
            elif su.status == 'exhausted':
                entry['exhausted'] += 1

    result = []
    for b in batches:
        it = items_by_id.get(b.item_id)
        sc = sub_counts.get(b.id, {'total': 0, 'active': 0, 'exhausted': 0})
        result.append({
            'id': b.id, 'item_id': b.item_id, 'item_name': b.item_name, 'unit': b.unit, 'category': b.category,
            'barcode': b.barcode, 'expiry_date': b.expiry_date.isoformat(),
            'quantity_received': b.quantity_received, 'quantity_remaining': b.quantity_remaining,
            'status': b.status, 'is_expired': b.status == 'active' and b.expiry_date < today,
            'received_by': b.received_by,
            'received_at': utc_to_cairo(b.received_at).strftime('%Y-%m-%d %H:%M') if b.received_at else '',
            'sub_unit_type': b.sub_unit_type or '',
            'package_unit': b.package_unit or '',
            'sub_unit_total_amount': float(b.sub_unit_total_amount or 0.0),
            'consumption_unit': b.consumption_unit or '',
            'sub_units_total': int(b.sub_units_total or 0),
            'sub_units_remaining': int(b.sub_units_remaining or 0),
            'scans_count': int(b.scans_count or 0),
            'box_label': b.box_label or '',
            'finished_at': utc_to_cairo(b.finished_at).strftime('%Y-%m-%d %H:%M') if b.finished_at else '',
            'finished_memo': b.finished_memo or '',
            'sub_units_generated': sc['total'],
            'sub_units_active': sc['active'],
            'sub_units_exhausted': sc['exhausted'],
            'item_amount_per_scan': float(it.amount_per_scan or 0.0) if it else 0.0,
        })
    return jsonify(result)


@app.route('/api/warehouse/batches/<int:batch_id>/sub-units', methods=['GET'])
@require_permission('warehouse')
def get_batch_sub_units(batch_id):
    batch = WarehouseBatch.query.get(batch_id)
    if not batch:
        return jsonify({'error': 'Batch not found'}), 404
    item = WarehouseItem.query.get(batch.item_id)
    step = float(item.amount_per_scan or 0.0) if item else 0.0
    today = date.today()
    subs = (
        WarehouseSubUnit.query
        .filter_by(batch_id=batch.id)
        .order_by(WarehouseSubUnit.unit_index.asc())
        .all()
    )
    return jsonify({
        'batch_id': batch.id,
        'item_id': batch.item_id,
        'item_name': batch.item_name,
        'barcode': batch.barcode,
        'box_label': batch.box_label or '',
        'expiry_date': batch.expiry_date.isoformat(),
        'status': batch.status,
        'is_expired': batch.status == 'active' and batch.expiry_date < today,
        'sub_unit_type': batch.sub_unit_type or '',
        'package_unit': batch.package_unit or '',
        'sub_unit_total_amount': float(batch.sub_unit_total_amount or 0.0),
        'consumption_unit': batch.consumption_unit or '',
        'sub_units_total': int(batch.sub_units_total or 0),
        'sub_units_remaining': int(batch.sub_units_remaining or 0),
        'scans_count': int(batch.scans_count or 0),
        'finished_memo': batch.finished_memo or '',
        'amount_per_scan': step,
        'sub_units': [_serialize_sub_unit(su, step, today) for su in subs],
    })


@app.route('/api/warehouse/scan-consume', methods=['POST'])
@require_permission('warehouse')
def scan_consume_warehouse_barcode():
    """Unified barcode scanner for both Box Barcodes (WB-...) and Individual Bottle/Sub-Unit
    Barcodes (WBU-...):
    - Box barcode scan: deducts 1 bottle/sub-unit from the box. When all N bottles are taken,
      marks box exhausted (barcode expires), returns a completion memo, and notifies Admins +
      authorized Warehouse users.
    - Bottle/sub-unit barcode scan: deducts the item's live `amount_per_scan` (e.g. 10 ml)
      from that bottle's remaining amount. When remaining amount reaches 0, marks bottle
      exhausted (barcode expires), returns a completion memo, and notifies Admins + authorized
      Warehouse users."""
    data = request.json or {}
    barcode = (data.get('barcode') or '').strip()
    confirm_override = bool(data.get('confirm_fefo_override'))
    if not barcode:
        return jsonify({'error': 'Barcode is required'}), 400

    today = date.today()
    username = session.get('username') or 'Unknown'

    # 1. Check if it is a Box / Batch barcode (WB-...)
    batch = WarehouseBatch.query.filter_by(barcode=barcode).first()
    if batch:
        if batch.status == 'exhausted':
            return jsonify({
                'error': batch.finished_memo or f'Box barcode expired — this box of {batch.item_name} is already finished.',
                'expired_barcode': True,
                'scan_type': 'box',
                'finished_memo': batch.finished_memo or '',
            }), 400
        if batch.status != 'active':
            return jsonify({'error': f'This box is {batch.status} and cannot be scanned'}), 400
        if batch.expiry_date < today:
            return jsonify({'error': f'This box expired on {batch.expiry_date.isoformat()} — flagged for disposal review.'}), 400

        older_available = WarehouseBatch.query.filter(
            WarehouseBatch.item_id == batch.item_id,
            WarehouseBatch.id != batch.id,
            WarehouseBatch.status == 'active',
            WarehouseBatch.quantity_remaining > 0,
            WarehouseBatch.expiry_date >= today,
            WarehouseBatch.expiry_date < batch.expiry_date,
        ).first()
        if older_available and not confirm_override:
            return jsonify({
                'fefo_warning': True,
                'message': 'check shelf for older item of the same name please!',
                'older_batch_expiry': older_available.expiry_date.isoformat(),
                'older_batch_barcode': older_available.barcode,
            }), 409

        item = WarehouseItem.query.get(batch.item_id)
        has_box_units = int(batch.sub_units_total or 0) > 0
        unit_label = batch.sub_unit_type or batch.unit or 'units'
        singular = _singular_sub_unit(unit_label)

        if has_box_units:
            batch.sub_units_remaining = max(0, int(batch.sub_units_remaining or 0) - 1)
            batch.scans_count = int(batch.scans_count or 0) + 1
            remaining = batch.sub_units_remaining
            total = int(batch.sub_units_total or 0)
            finished = remaining <= 0
            memo = ''
            if finished:
                batch.status = 'exhausted'
                batch.quantity_remaining = 0
                batch.finished_at = datetime.utcnow()
                if item:
                    item.quantity = max(0, int(item.quantity or 0) - 1)
                memo = (
                    f"📦 {batch.item_name} ({batch.box_label or batch.barcode}) FINISHED — "
                    f"all {total} {unit_label} taken ({batch.scans_count} scans). Box barcode {batch.barcode} is now expired."
                )
                batch.finished_memo = memo
                _notify_warehouse_completion(memo, batch.id)
                log_activity('update', resource='warehouse_batch', resource_id=batch.id, description=memo)
            else:
                log_activity(
                    'update', resource='warehouse_batch', resource_id=batch.id,
                    description=(
                        f"Box scan ({batch.barcode}): 1 {singular} taken from {batch.item_name} "
                        f"({remaining}/{total} {unit_label} left)"
                    ),
                )
            db.session.commit()
            return jsonify({
                'success': True,
                'scan_type': 'box',
                'batch_id': batch.id,
                'item_id': batch.item_id,
                'item_name': batch.item_name,
                'barcode': batch.barcode,
                'box_label': batch.box_label or '',
                'expiry_date': batch.expiry_date.isoformat(),
                'unit_label': unit_label,
                'singular_label': singular,
                'sub_units_total': total,
                'sub_units_remaining': remaining,
                'scans_count': batch.scans_count,
                'finished': finished,
                'barcode_expired': finished,
                'memo': memo,
                'message': (
                    memo if finished else
                    f"1 {singular} taken from {batch.item_name} — {remaining} of {total} {unit_label} left in box (Scan {batch.scans_count}/{total})."
                ),
            })
        else:
            batch.quantity_remaining = max(0, int(batch.quantity_remaining or 0) - 1)
            batch.scans_count = int(batch.scans_count or 0) + 1
            if item:
                item.quantity = max(0, int(item.quantity or 0) - 1)
            finished = batch.quantity_remaining <= 0
            memo = ''
            if finished:
                batch.status = 'exhausted'
                batch.finished_at = datetime.utcnow()
                memo = (
                    f"📦 {batch.item_name} (Batch {batch.barcode}) FINISHED — "
                    f"all {batch.quantity_received} {batch.unit or 'units'} taken. Barcode is now expired."
                )
                batch.finished_memo = memo
                _notify_warehouse_completion(memo, batch.id)
                log_activity('update', resource='warehouse_batch', resource_id=batch.id, description=memo)
            db.session.commit()
            return jsonify({
                'success': True,
                'scan_type': 'box',
                'batch_id': batch.id,
                'item_id': batch.item_id,
                'item_name': batch.item_name,
                'barcode': batch.barcode,
                'expiry_date': batch.expiry_date.isoformat(),
                'unit_label': batch.unit or 'units',
                'singular_label': _singular_sub_unit(batch.unit or 'units'),
                'sub_units_total': batch.quantity_received,
                'sub_units_remaining': batch.quantity_remaining,
                'scans_count': batch.scans_count,
                'finished': finished,
                'barcode_expired': finished,
                'memo': memo,
                'message': (
                    memo if finished else
                    f"1 {batch.unit or 'unit'} taken from {batch.item_name} — {batch.quantity_remaining}/{batch.quantity_received} left."
                ),
            })

    # 2. Check if it is an individual Bottle / Sub-Unit barcode (WBU-...)
    sub = WarehouseSubUnit.query.filter_by(barcode=barcode).first()
    if sub:
        item = WarehouseItem.query.get(sub.item_id)
        parent_batch = WarehouseBatch.query.get(sub.batch_id)
        singular = _singular_sub_unit(sub.sub_unit_type or (item.sub_unit_type if item else '') or 'Unit')
        cons_unit = sub.consumption_unit or (item.consumption_unit if item else '') or ''

        if sub.status == 'exhausted':
            return jsonify({
                'error': sub.finished_memo or f'{singular} #{sub.unit_index} barcode expired — this {singular.lower()} is already finished.',
                'expired_barcode': True,
                'scan_type': 'sub_unit',
                'finished_memo': sub.finished_memo or '',
            }), 400
        if sub.status != 'active' or (parent_batch and parent_batch.status == 'disposed'):
            return jsonify({'error': f'This {singular.lower()} is {sub.status} and cannot be used.'}), 400
        if sub.expiry_date < today:
            return jsonify({'error': f'This {singular.lower()} expired on {sub.expiry_date.isoformat()} — cannot be used.'}), 400

        step = float((item.amount_per_scan if item else 0.0) or 0.0)
        if step <= 0:
            return jsonify({
                'error': f'No per-scan consumption amount configured for "{item.name if item else "item"}". Please ask an Admin to set "Amount per Scan" on the item.',
            }), 400

        before_rem = float(sub.remaining_amount or 0.0)
        if before_rem <= 0:
            sub.status = 'exhausted'
            db.session.commit()
            return jsonify({'error': f'{singular} #{sub.unit_index} is already empty and expired.', 'expired_barcode': True}), 400

        deducted = min(before_rem, step)
        after_rem = max(0.0, round(before_rem - step, 4))
        sub.remaining_amount = after_rem
        sub.scans_count = int(sub.scans_count or 0) + 1
        sub.last_amount_per_scan = step
        sub.last_scanned_by = username
        sub.last_scanned_at = datetime.utcnow()

        finished = after_rem <= 0.0
        memo = ''
        item_name = item.name if item else (parent_batch.item_name if parent_batch else 'Item')
        total_units_in_box = int(parent_batch.sub_units_total or 0) if parent_batch else 0
        unit_pos = f"#{sub.unit_index}/{total_units_in_box}" if total_units_in_box else f"#{sub.unit_index}"

        if finished:
            sub.status = 'exhausted'
            sub.finished_at = datetime.utcnow()
            memo = (
                f"🧪 {item_name} — {singular} {unit_pos} ({sub.barcode}) FINISHED after {sub.scans_count} scan(s) "
                f"(total {_fmt_wh_num(sub.total_amount)} {cons_unit} at {_fmt_wh_num(step)} {cons_unit}/scan). "
                f"Bottle barcode is now expired."
            )
            sub.finished_memo = memo
            _notify_warehouse_completion(memo, sub.batch_id)
            log_activity('update', resource='warehouse_sub_unit', resource_id=sub.id, description=memo)
        else:
            log_activity(
                'update', resource='warehouse_sub_unit', resource_id=sub.id,
                description=(
                    f"Bottle scan ({sub.barcode}): deducted {_fmt_wh_num(deducted)} {cons_unit} from "
                    f"{item_name} {singular} {unit_pos} ({_fmt_wh_num(after_rem)}/{_fmt_wh_num(sub.total_amount)} {cons_unit} left)"
                ),
            )

        db.session.commit()
        scans_remaining_est = math.ceil(after_rem / step) if (not finished and step > 0) else 0
        total_scans_est = math.ceil(float(sub.total_amount or 0.0) / step) if step > 0 else sub.scans_count

        return jsonify({
            'success': True,
            'scan_type': 'sub_unit',
            'sub_unit_id': sub.id,
            'batch_id': sub.batch_id,
            'item_id': sub.item_id,
            'item_name': item_name,
            'barcode': sub.barcode,
            'box_barcode': parent_batch.barcode if parent_batch else '',
            'unit_index': sub.unit_index,
            'sub_units_total': total_units_in_box,
            'singular_label': singular,
            'package_unit': sub.package_unit or '',
            'consumption_unit': cons_unit,
            'deducted_amount': deducted,
            'amount_per_scan': step,
            'total_amount': float(sub.total_amount or 0.0),
            'remaining_amount': after_rem,
            'scans_count': sub.scans_count,
            'scans_remaining_est': scans_remaining_est,
            'total_scans_est': total_scans_est,
            'expiry_date': sub.expiry_date.isoformat(),
            'finished': finished,
            'barcode_expired': finished,
            'memo': memo,
            'message': (
                memo if finished else
                f"Deducted {_fmt_wh_num(deducted)} {cons_unit} from {item_name} {singular} {unit_pos} — "
                f"{_fmt_wh_num(after_rem)} / {_fmt_wh_num(sub.total_amount)} {cons_unit} left (Scan {sub.scans_count}, ~{scans_remaining_est} left)."
            ),
        })

    return jsonify({'error': 'Unknown barcode — no matching box or bottle found in warehouse.'}), 404


@app.route('/api/warehouse/batches/<int:batch_id>/dispose', methods=['POST'])
@admin_required
def dispose_warehouse_batch(batch_id):
    """Admin-confirmed disposal for an expired, quarantined batch — the only way an expired
    batch's remaining quantity leaves stock (expired batches are already hard-excluded from
    normal FEFO withdrawal availability; see scan_work_order_batch() below)."""
    data = request.json or {}
    batch = WarehouseBatch.query.get(batch_id)
    if not batch:
        return jsonify({'error': 'Batch not found'}), 404
    if batch.status != 'active':
        return jsonify({'error': 'Batch is not active'}), 400
    if batch.expiry_date >= date.today():
        return jsonify({'error': 'This batch has not expired yet'}), 400
    reason = (data.get('reason') or '').strip()
    if not reason:
        return jsonify({'error': 'A disposal reason is required'}), 400

    item = WarehouseItem.query.get(batch.item_id)
    disposed_qty = batch.quantity_remaining
    if item:
        item.quantity = max(0, (item.quantity or 0) - disposed_qty)

    batch.status = 'disposed'
    batch.quantity_remaining = 0
    batch.sub_units_remaining = 0
    batch.disposed_by = session.get('username')
    batch.disposed_at = datetime.utcnow()
    batch.disposal_reason = reason
    WarehouseSubUnit.query.filter_by(batch_id=batch.id, status='active').update(
        {'status': 'disposed'}, synchronize_session=False
    )
    db.session.commit()

    log_activity(
        'update', resource='warehouse_batch', resource_id=batch.id,
        description=(
            f"Disposed {disposed_qty} {batch.unit or ''} of {batch.item_name} "
            f"(batch {batch.barcode}, expired {batch.expiry_date}) — reason: {reason}"
        ),
    )
    return jsonify({'success': True, 'disposed_quantity': disposed_qty})

# --- WAREHOUSE WORK ORDERS (issuing/using up stock, not purchasing more of it) ---
@app.route('/api/warehouse/work-orders', methods=['GET'])
@require_permission('warehouse')
def get_work_orders():
    rows = WarehouseWorkOrder.query.order_by(WarehouseWorkOrder.id.desc()).all()
    return jsonify([{
        'id': r.id, 'work_order_id': r.work_order_id, 'item_id': r.item_id, 'item_name': r.item_name,
        'quantity': r.quantity, 'unit': r.unit, 'category': r.category,
        'user': r.user, 'date_time': r.date_time,
        'status': r.status, 'quantity_fulfilled': r.quantity_fulfilled,
        'approved_by': r.approved_by,
        'approved_at': utc_to_cairo(r.approved_at).strftime('%Y-%m-%d %H:%M') if r.approved_at else '',
    } for r in rows])

@app.route('/api/warehouse/work-orders', methods=['POST'])
@require_permission('warehouse')
def create_work_order():
    """Records a request to issue the given quantities out of warehouse stock — stock is NOT
    touched here. An admin must approve the request (see approve_work_order()) before any of
    it can be fulfilled, and fulfillment only ever happens one unit at a time via a
    successful barcode scan against a WarehouseBatch (see scan_work_order_batch()). A
    requested quantity may legitimately exceed current stock — that's not a constraint until
    scan time, so it isn't validated here."""
    data = request.json or {}
    items = data.get('items', [])
    if not items:
        return jsonify({'error': 'No items selected'}), 400

    resolved = []
    for entry in items:
        item = WarehouseItem.query.get(entry.get('item_id'))
        if not item:
            continue
        quantity = int(entry.get('quantity', 0))
        if quantity <= 0:
            continue
        resolved.append((item, quantity))

    if not resolved:
        return jsonify({'error': 'No valid items to issue'}), 400

    now = now_cairo()
    work_order_id = 'WO-' + now.strftime('%Y%m%d%H%M%S')
    user = data.get('user', 'Unknown User')
    # Server-authoritative — never the client's clock (see save_transaction()'s booking_date).
    date_time = now.strftime('%Y-%m-%d %H:%M:%S')

    for item, quantity in resolved:
        db.session.add(WarehouseWorkOrder(
            work_order_id=work_order_id, item_id=item.id, item_name=item.name,
            quantity=quantity, unit=item.unit, category=item.category,
            user=user, date_time=date_time, status='requested', quantity_fulfilled=0,
        ))

    db.session.commit()
    return jsonify({'success': True, 'work_order_id': work_order_id, 'items_count': len(resolved)})

@app.route('/api/warehouse/work-orders/<work_order_id>/approve', methods=['PUT'])
@admin_required
def approve_work_order(work_order_id):
    lines = WarehouseWorkOrder.query.filter_by(work_order_id=work_order_id, status='requested').all()
    if not lines:
        return jsonify({'error': 'No requested lines found for this work order'}), 404
    for line in lines:
        line.status = 'approved'
        line.approved_by = session.get('username')
        line.approved_at = datetime.utcnow()
    db.session.commit()
    return jsonify({'success': True, 'items_updated': len(lines)})

@app.route('/api/warehouse/work-orders/<work_order_id>/reject', methods=['PUT'])
@admin_required
def reject_work_order(work_order_id):
    lines = WarehouseWorkOrder.query.filter_by(work_order_id=work_order_id, status='requested').all()
    if not lines:
        return jsonify({'error': 'No requested lines found for this work order'}), 404
    for line in lines:
        line.status = 'rejected'
        line.approved_by = session.get('username')
        line.approved_at = datetime.utcnow()
    db.session.commit()
    return jsonify({'success': True, 'items_updated': len(lines)})

@app.route('/api/warehouse/work-orders/<work_order_id>/scan', methods=['POST'])
@require_permission('warehouse')
def scan_work_order_batch(work_order_id):
    """Fulfills one unit of an approved work-order line by scanning a batch barcode.
    Two independent rules are enforced before any stock is touched:
    (1) an expired batch is hard-blocked, never just warned — it's already excluded from
        normal availability and should go through the disposal flow instead;
    (2) a FEFO violation (an older, still-available batch of the same item exists) is a soft
        warning: returns 409 without mutating anything unless the caller explicitly resends
        with confirm_fefo_override=true, in which case it's allowed through but flagged on
        the scan's audit row."""
    data = request.json or {}
    barcode = (data.get('barcode') or '').strip()
    confirm_override = bool(data.get('confirm_fefo_override'))
    if not barcode:
        return jsonify({'error': 'Barcode is required'}), 400

    batch = WarehouseBatch.query.filter_by(barcode=barcode).first()
    if not batch:
        return jsonify({'error': 'Unknown barcode'}), 404
    if batch.status != 'active':
        return jsonify({'error': f'This batch is {batch.status} and cannot be used'}), 400

    today = date.today()
    if batch.expiry_date < today:
        return jsonify({'error': 'This batch is expired — flagged for disposal review, not usable for fulfillment'}), 400

    line = WarehouseWorkOrder.query.filter_by(
        work_order_id=work_order_id, item_id=batch.item_id, status='approved'
    ).first()
    if not line:
        return jsonify({'error': 'No approved work-order line for this item on this work order'}), 400
    if line.quantity_fulfilled >= line.quantity:
        return jsonify({'error': 'This line is already fully fulfilled'}), 400

    older_available_batch = WarehouseBatch.query.filter(
        WarehouseBatch.item_id == batch.item_id,
        WarehouseBatch.id != batch.id,
        WarehouseBatch.status == 'active',
        WarehouseBatch.quantity_remaining > 0,
        WarehouseBatch.expiry_date >= today,
        WarehouseBatch.expiry_date < batch.expiry_date,
    ).first()

    fefo_violation = older_available_batch is not None
    if fefo_violation and not confirm_override:
        return jsonify({
            'fefo_warning': True,
            'message': 'check shelf for older item of the same name please!',
            'older_batch_expiry': older_available_batch.expiry_date.isoformat(),
        }), 409

    item = WarehouseItem.query.get(batch.item_id)
    box_finished = False
    box_memo = ''
    if int(batch.sub_units_total or 0) > 0:
        batch.sub_units_remaining = max(0, int(batch.sub_units_remaining or 0) - 1)
        batch.scans_count = int(batch.scans_count or 0) + 1
        if batch.sub_units_remaining <= 0:
            batch.status = 'exhausted'
            batch.quantity_remaining = 0
            batch.finished_at = datetime.utcnow()
            if item:
                item.quantity = max(0, int(item.quantity or 0) - 1)
            box_finished = True
            box_memo = (
                f"📦 {batch.item_name} ({batch.box_label or batch.barcode}) FINISHED — "
                f"all {batch.sub_units_total} {batch.sub_unit_type or 'units'} taken ({batch.scans_count} scans). "
                f"Box barcode {batch.barcode} is now expired."
            )
            batch.finished_memo = box_memo
            _notify_warehouse_completion(box_memo, batch.id)
    else:
        batch.quantity_remaining -= 1
        batch.scans_count = int(batch.scans_count or 0) + 1
        if batch.quantity_remaining <= 0:
            batch.status = 'exhausted'
            batch.finished_at = datetime.utcnow()
            box_finished = True
            box_memo = (
                f"📦 {batch.item_name} (Batch {batch.barcode}) FINISHED — "
                f"all {batch.quantity_received} {batch.unit or 'units'} taken. Barcode is now expired."
            )
            batch.finished_memo = box_memo
            _notify_warehouse_completion(box_memo, batch.id)
        if item:
            item.quantity = max(0, int(item.quantity or 0) - 1)
    line.quantity_fulfilled += 1
    line_complete = line.quantity_fulfilled >= line.quantity
    if line_complete:
        line.status = 'completed'

    db.session.add(WarehouseWorkOrderScan(
        work_order_line_id=line.id, batch_id=batch.id,
        scanned_by=session.get('username'), fefo_violation=fefo_violation,
    ))
    db.session.commit()

    return jsonify({
        'success': True, 'item_name': batch.item_name,
        'quantity_remaining_in_batch': batch.sub_units_remaining if int(batch.sub_units_total or 0) > 0 else batch.quantity_remaining,
        'line_fulfilled': line.quantity_fulfilled, 'line_requested': line.quantity,
        'line_complete': line_complete,
        'box_finished': box_finished,
        'memo': box_memo,
    })

@app.route('/api/hr/employees', methods=['GET'])
@require_permission('hr-management')
def get_employees():
    employees = Employee.query.all()
    employee_ids = [e.id for e in employees]

    # Batch-fetched (not per-employee queries) — an open session per employee_id, and the
    # set of employee_ids currently on an EmployeeVacation covering today.
    open_sessions_by_employee = {
        s.employee_id: s for s in AttendanceSession.query.filter(
            AttendanceSession.employee_id.in_(employee_ids), AttendanceSession.clock_out.is_(None)
        ).all()
    }
    today = now_cairo().date()
    vacationing_employee_ids = {
        v.employee_id for v in EmployeeVacation.query.filter(
            EmployeeVacation.employee_id.in_(employee_ids),
            EmployeeVacation.start_date <= today, EmployeeVacation.end_date >= today,
        ).all()
    }

    result = []
    current_time = time.time()

    for emp in employees:
        emp_dict = emp.to_dict()

        # Get the username linked to this employee
        username = getattr(emp, 'username', None)
        presence = 'offline' # Default fallback

        # If they have a username, check if they are currently pinging the server
        if username and username in PRESENCE_STORE:
            user_data = PRESENCE_STORE[username]

            # If the server hasn't heard from them in 16+ mins, assume they closed the browser abruptly
            if current_time - user_data['last_seen'] > PRESENCE_TIMEOUT_SECONDS:
                presence = 'offline'
            else:
                presence = user_data['status']

        # Attach the live presence to the dictionary before sending to Javascript
        emp_dict['presence_status'] = presence

        open_session = open_sessions_by_employee.get(emp.id)
        emp_dict['attendance_status'] = {
            'clocked_in': open_session is not None,
            'since': open_session.clock_in.strftime('%Y-%m-%d %H:%M:%S') if open_session else None,
            'on_vacation': emp.id in vacationing_employee_ids,
        }
        result.append(emp_dict)

    return jsonify(result)

@app.route('/api/hr/employees', methods=['POST'])
@require_permission('hr-management')
def save_employee():
    data = request.json
    emp_id = data.get('id')
    
    # Parse date
    join_date_str = data.get('join_date')
    parsed_date = datetime.utcnow()
    if join_date_str:
        try:
            parsed_date = datetime.strptime(join_date_str, '%Y-%m-%d')
        except:
            pass

    if emp_id:
        emp = db.session.get(Employee, emp_id)
        if not emp: return jsonify({'error': 'Employee not found'}), 404
        
        # Update existing fields. status is intentionally left untouched here — it's no
        # longer editable from the Add/Edit Employee form (the HR table's "Status" column is
        # now derived live from attendance clock-in/out + vacations instead).
        emp.name = data.get('name')
        emp.role = data.get('role')
        emp.phone = data.get('phone')
        emp.salary = float(data.get('salary', 0))

        # 🚨 NEW ASSIGNMENTS
        emp.email = data.get('email')
        emp.join_date = parsed_date
        emp.username = data.get('username') # <-- Add this line!
        if 'fingerprint_device_id' in data:
            emp.fingerprint_device_id = (str(data.get('fingerprint_device_id') or '').strip()) or None
        if 'photo_path' in data:
            emp.photo_path = data.get('photo_path') or None

    else:
        # Create new
        emp = Employee(
            name=data.get('name'),
            role=data.get('role'),
            phone=data.get('phone'),
            salary=float(data.get('salary', 0)),
            status='Active',
            # 🚨 NEW ASSIGNMENTS
            email=data.get('email'),
            join_date=parsed_date,
            username=data.get('username'), # <-- Add this line!
            fingerprint_device_id=(str(data.get('fingerprint_device_id') or '').strip()) or None,
            photo_path=data.get('photo_path') or None,
        )
        db.session.add(emp)
    
    print(f"DEBUG: Saving email '{emp.email}' and username '{emp.username}' for employee {emp.name}")    
    db.session.commit()
    return jsonify({'success': True, 'message': 'Employee saved!'})

@app.route('/api/hr/employees/<int:emp_id>', methods=['DELETE'])
@require_permission('hr-management')
def delete_employee(emp_id):
    emp = db.session.get(Employee, emp_id)
    if emp:
        db.session.delete(emp)
        db.session.commit()
        return jsonify({'success': True})
    return jsonify({'error': 'Not found'}), 404



@app.route('/api/hr/employees/email', methods=['POST'])
@require_permission('hr-management')
def send_hr_email():
    data = request.json
    emails = data.get('emails', [])
    subject = data.get('subject', '')
    message = data.get('message', '')

    if not emails:
        return jsonify({"error": "No email addresses provided"}), 400

    if not is_email_configured():
        return jsonify({
            "error": "Email isn't configured yet. Set SMTP_HOST, SMTP_USERNAME, and "
                     "SMTP_PASSWORD (optionally SMTP_PORT and SMTP_FROM) as environment "
                     "variables for the server process, then restart it.",
        }), 501

    sent, failed = [], []
    for email_address in emails:
        try:
            send_email(email_address, subject, message)
            sent.append(email_address)
        except Exception as e:
            print(f"Failed to send HR email to {email_address}: {e}")
            failed.append(email_address)

    return jsonify({
        "success": len(sent) > 0,
        "sent": len(sent),
        "failed": failed,
        "message": f"Sent to {len(sent)} of {len(emails)} recipient(s).",
    })

# --- ATTENDANCE (per-employee, managed by admin/HR — see src/models/attendance.py for why
# this is keyed by employee_id rather than username: not every employee has a login) ---

def _parse_attendance_date(raw, default):
    if not raw:
        return default
    try:
        return datetime.strptime(raw, '%Y-%m-%d').date()
    except ValueError:
        return default

def _current_month_range():
    today = now_cairo().date()
    start = today.replace(day=1)
    end = (today.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    return start, end

def _attendance_date_range():
    default_from, default_to = _current_month_range()
    date_from = _parse_attendance_date(request.args.get('from'), default_from)
    date_to = _parse_attendance_date(request.args.get('to'), default_to)
    return date_from, date_to

def _attendance_session_overlaps(employee_id, clock_in, clock_out, exclude_id=None):
    """True if [clock_in, clock_out) overlaps any existing session for this employee. An
    open session (clock_out None), whether the new one or an existing one, is treated as
    extending to "now" for overlap purposes — two simultaneous sessions for one person is
    never legitimate, unlike FEFO's soft warn/override, so this is a hard check."""
    effective_end = clock_out or now_cairo()
    query = AttendanceSession.query.filter(AttendanceSession.employee_id == employee_id)
    if exclude_id is not None:
        query = query.filter(AttendanceSession.id != exclude_id)
    for other in query.all():
        other_end = other.clock_out or now_cairo()
        if clock_in < other_end and other.clock_in < effective_end:
            return True
    return False

def _vacation_overlaps(employee_id, start_date, end_date, exclude_id=None):
    query = EmployeeVacation.query.filter(
        EmployeeVacation.employee_id == employee_id,
        EmployeeVacation.start_date <= end_date,
        EmployeeVacation.end_date >= start_date,
    )
    if exclude_id is not None:
        query = query.filter(EmployeeVacation.id != exclude_id)
    return query.first() is not None

# All attendance actions are gated the same way the rest of HR is — @require_permission
# ('hr-management') — since attendance now lives inside the HR & Staff screen and whoever
# can manage HR should be able to manage attendance too (no separate 'attendance' tab/
# permission anymore).
@app.route('/api/hr/employees/<int:emp_id>/attendance/clock-in', methods=['POST'])
@require_permission('hr-management')
def attendance_clock_in(emp_id):
    cfg = LabConfig.get_config()
    if (cfg.attendance_mode or 'manual') == 'fingerprint' and not bool(cfg.fp_allow_manual_override) and not is_session_master():
        return jsonify({
            'error': 'Clock In/Out is locked to Fingerprint Biometric Device mode. Enable "Allow HR Manual Override" in Settings → Clock In/Out to punch manually.'
        }), 403
    if not db.session.get(Employee, emp_id):
        return jsonify({'error': 'Employee not found'}), 404
    if AttendanceSession.query.filter_by(employee_id=emp_id, clock_out=None).first():
        return jsonify({'error': 'Already clocked in'}), 400
    row = AttendanceSession(employee_id=emp_id, clock_in=now_cairo(), created_by=session.get('username'))
    db.session.add(row)
    db.session.commit()
    return jsonify({'success': True, 'session': row.to_dict()})

@app.route('/api/hr/employees/<int:emp_id>/attendance/clock-out', methods=['POST'])
@require_permission('hr-management')
def attendance_clock_out(emp_id):
    cfg = LabConfig.get_config()
    if (cfg.attendance_mode or 'manual') == 'fingerprint' and not bool(cfg.fp_allow_manual_override) and not is_session_master():
        return jsonify({
            'error': 'Clock In/Out is locked to Fingerprint Biometric Device mode. Enable "Allow HR Manual Override" in Settings → Clock In/Out to punch manually.'
        }), 403
    if not db.session.get(Employee, emp_id):
        return jsonify({'error': 'Employee not found'}), 404
    open_session = AttendanceSession.query.filter_by(employee_id=emp_id, clock_out=None) \
        .order_by(AttendanceSession.clock_in.desc()).first()
    if not open_session:
        return jsonify({'error': 'Not currently clocked in'}), 400
    open_session.clock_out = now_cairo()
    db.session.commit()
    return jsonify({'success': True, 'session': open_session.to_dict()})

@app.route('/api/hr/employees/<int:emp_id>/attendance/sessions', methods=['GET'])
@require_permission('hr-management')
def get_employee_attendance_sessions(emp_id):
    date_from, date_to = _attendance_date_range()
    range_start = datetime.combine(date_from, datetime.min.time())
    range_end = datetime.combine(date_to, datetime.max.time())
    rows = AttendanceSession.query.filter(
        AttendanceSession.employee_id == emp_id,
        AttendanceSession.clock_in <= range_end,
        or_(AttendanceSession.clock_out.is_(None), AttendanceSession.clock_out >= range_start),
    ).order_by(AttendanceSession.clock_in.desc()).all()
    return jsonify([r.to_dict() for r in rows])

@app.route('/api/hr/employees/<int:emp_id>/attendance/sessions', methods=['POST'])
@require_permission('hr-management')
def create_employee_attendance_session(emp_id):
    if not db.session.get(Employee, emp_id):
        return jsonify({'error': 'Employee not found'}), 404
    data = request.json or {}
    if not data.get('clock_in'):
        return jsonify({'error': 'clock_in is required'}), 400
    try:
        clock_in = datetime.strptime(data['clock_in'], '%Y-%m-%d %H:%M')
        clock_out = datetime.strptime(data['clock_out'], '%Y-%m-%d %H:%M') if data.get('clock_out') else None
    except ValueError:
        return jsonify({'error': 'clock_in/clock_out must be in YYYY-MM-DD HH:MM format'}), 400
    if clock_out and clock_out <= clock_in:
        return jsonify({'error': 'clock_out must be after clock_in'}), 400
    if _attendance_session_overlaps(emp_id, clock_in, clock_out):
        return jsonify({'error': 'This overlaps an existing session for this employee'}), 400

    row = AttendanceSession(
        employee_id=emp_id, clock_in=clock_in, clock_out=clock_out,
        created_by=session.get('username'), note=data.get('note'),
    )
    db.session.add(row)
    db.session.commit()
    return jsonify({'success': True, 'session': row.to_dict()})

@app.route('/api/hr/attendance/sessions/<int:session_id>', methods=['PUT'])
@require_permission('hr-management')
def update_attendance_session(session_id):
    row = db.session.get(AttendanceSession, session_id)
    if not row:
        return jsonify({'error': 'Session not found'}), 404
    data = request.json or {}
    try:
        clock_in = datetime.strptime(data['clock_in'], '%Y-%m-%d %H:%M') if data.get('clock_in') else row.clock_in
        if 'clock_out' in data:
            clock_out = datetime.strptime(data['clock_out'], '%Y-%m-%d %H:%M') if data.get('clock_out') else None
        else:
            clock_out = row.clock_out
    except ValueError:
        return jsonify({'error': 'clock_in/clock_out must be in YYYY-MM-DD HH:MM format'}), 400
    if clock_out and clock_out <= clock_in:
        return jsonify({'error': 'clock_out must be after clock_in'}), 400
    if _attendance_session_overlaps(row.employee_id, clock_in, clock_out, exclude_id=row.id):
        return jsonify({'error': 'This overlaps an existing session for this employee'}), 400

    old_desc = f"{row.clock_in} - {row.clock_out or 'open'}"
    row.clock_in, row.clock_out = clock_in, clock_out
    row.note = data.get('note', row.note)
    row.edited_by = session.get('username')
    db.session.commit()

    log_activity(
        'update', resource='attendance_session', resource_id=row.id,
        description=f"Corrected attendance session for employee #{row.employee_id} ({old_desc} -> {row.clock_in} - {row.clock_out or 'open'})",
    )
    return jsonify({'success': True, 'session': row.to_dict()})

@app.route('/api/hr/attendance/sessions/<int:session_id>', methods=['DELETE'])
@require_permission('hr-management')
def delete_attendance_session(session_id):
    row = db.session.get(AttendanceSession, session_id)
    if not row:
        return jsonify({'error': 'Session not found'}), 404
    db.session.delete(row)
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/hr/employees/<int:emp_id>/attendance/permissions', methods=['GET'])
@require_permission('hr-management')
def get_employee_permissions(emp_id):
    rows = AttendancePermission.query.filter_by(employee_id=emp_id) \
        .order_by(AttendancePermission.permission_date.desc()).all()
    return jsonify([r.to_dict() for r in rows])

@app.route('/api/hr/employees/<int:emp_id>/attendance/permissions', methods=['POST'])
@require_permission('hr-management')
def create_employee_permission(emp_id):
    """Records excused hours for this employee directly (e.g. arrived late, left early) —
    admin/HR entering this IS the approval; there's no separate request/review step since
    only admin/HR can create one in the first place (self-service was removed)."""
    if not db.session.get(Employee, emp_id):
        return jsonify({'error': 'Employee not found'}), 404
    data = request.json or {}
    date_raw = data.get('permission_date')
    start_time = (data.get('start_time') or '').strip()
    end_time = (data.get('end_time') or '').strip()
    if not date_raw or not start_time or not end_time:
        return jsonify({'error': 'permission_date, start_time and end_time are all required'}), 400
    try:
        permission_date = datetime.strptime(date_raw, '%Y-%m-%d').date()
        start_dt = datetime.strptime(start_time, '%H:%M')
        end_dt = datetime.strptime(end_time, '%H:%M')
    except ValueError:
        return jsonify({'error': 'Invalid date/time format'}), 400
    if end_dt <= start_dt:
        return jsonify({'error': 'end_time must be after start_time'}), 400

    row = AttendancePermission(
        employee_id=emp_id, permission_date=permission_date,
        start_time=start_time, end_time=end_time,
        credited_hours=round((end_dt - start_dt).total_seconds() / 3600.0, 2),
        reason=(data.get('reason') or '').strip() or None,
        created_by=session.get('username'), created_at=now_cairo(),
    )
    db.session.add(row)
    db.session.commit()
    return jsonify({'success': True, 'permission': row.to_dict()})

@app.route('/api/hr/attendance/permissions/<int:permission_id>', methods=['DELETE'])
@require_permission('hr-management')
def delete_attendance_permission(permission_id):
    row = db.session.get(AttendancePermission, permission_id)
    if not row:
        return jsonify({'error': 'Permission entry not found'}), 404
    db.session.delete(row)
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/hr/employees/<int:emp_id>/attendance/vacations', methods=['GET'])
@require_permission('hr-management')
def get_employee_vacations(emp_id):
    rows = EmployeeVacation.query.filter_by(employee_id=emp_id) \
        .order_by(EmployeeVacation.start_date.desc()).all()
    return jsonify([r.to_dict() for r in rows])

@app.route('/api/hr/employees/<int:emp_id>/attendance/vacations', methods=['POST'])
@require_permission('hr-management')
def create_employee_vacation(emp_id):
    if not db.session.get(Employee, emp_id):
        return jsonify({'error': 'Employee not found'}), 404
    data = request.json or {}
    start_raw = data.get('start_date')
    end_raw = data.get('end_date')
    if not start_raw or not end_raw:
        return jsonify({'error': 'start_date and end_date are required'}), 400
    try:
        start_date = datetime.strptime(start_raw, '%Y-%m-%d').date()
        end_date = datetime.strptime(end_raw, '%Y-%m-%d').date()
    except ValueError:
        return jsonify({'error': 'start_date/end_date must be in YYYY-MM-DD format'}), 400
    if end_date < start_date:
        return jsonify({'error': 'end_date must be on or after start_date'}), 400
    if _vacation_overlaps(emp_id, start_date, end_date):
        return jsonify({'error': 'This overlaps an existing vacation for this employee'}), 400

    row = EmployeeVacation(
        employee_id=emp_id, start_date=start_date, end_date=end_date,
        reason=(data.get('reason') or '').strip() or None,
        created_by=session.get('username'), created_at=now_cairo(),
    )
    db.session.add(row)
    db.session.commit()
    return jsonify({'success': True, 'vacation': row.to_dict()})

@app.route('/api/hr/attendance/vacations/<int:vacation_id>', methods=['DELETE'])
@require_permission('hr-management')
def delete_attendance_vacation(vacation_id):
    row = db.session.get(EmployeeVacation, vacation_id)
    if not row:
        return jsonify({'error': 'Vacation not found'}), 404
    db.session.delete(row)
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/hr/employees/<int:emp_id>/attendance/percentage', methods=['GET'])
@require_permission('hr-management')
def get_employee_attendance_percentage(emp_id):
    date_from, date_to = _attendance_date_range()
    return jsonify(compute_attendance_percentage(emp_id, date_from, date_to))

@app.route('/api/hr/employees/<int:emp_id>/attendance/trend', methods=['GET'])
@require_permission('hr-management')
def get_employee_attendance_trend(emp_id):
    """Day-by-day breakdown behind the attendance line chart and the calendar view."""
    date_from, date_to = _attendance_date_range()
    return jsonify(compute_daily_trend(emp_id, date_from, date_to))

@app.route('/api/hr/attendance/config', methods=['GET'])
@require_permission('hr-management')
def get_attendance_config():
    config = LabConfig.get_config()
    holidays = Holiday.query.order_by(Holiday.date.asc()).all()
    return jsonify({
        'weekly_days_off': sorted(get_weekly_days_off(config)),
        'standard_work_hours_per_day': config.standard_work_hours_per_day,
        'holidays': [h.to_dict() for h in holidays],
    })

@app.route('/api/hr/attendance/config', methods=['POST'])
@require_permission('hr-management')
def save_attendance_config():
    data = request.json or {}
    config = LabConfig.get_config()
    if 'weekly_days_off' in data:
        try:
            days = sorted(set(int(d) for d in data['weekly_days_off'] if 0 <= int(d) <= 6))
        except (TypeError, ValueError):
            return jsonify({'error': 'weekly_days_off must be a list of integers 0-6'}), 400
        config.weekly_days_off = json.dumps(days)
    if 'standard_work_hours_per_day' in data:
        try:
            hours = float(data['standard_work_hours_per_day'])
        except (TypeError, ValueError):
            return jsonify({'error': 'standard_work_hours_per_day must be a number'}), 400
        if not (0 < hours <= 24):
            return jsonify({'error': 'standard_work_hours_per_day must be between 0 and 24'}), 400
        config.standard_work_hours_per_day = hours
    db.session.commit()
    return jsonify({'success': True, 'config': config.to_dict()})

@app.route('/api/hr/attendance/holidays', methods=['POST'])
@require_permission('hr-management')
def add_holiday():
    data = request.json or {}
    date_raw = data.get('date')
    if not date_raw:
        return jsonify({'error': 'date is required'}), 400
    try:
        holiday_date = datetime.strptime(date_raw, '%Y-%m-%d').date()
    except ValueError:
        return jsonify({'error': 'date must be in YYYY-MM-DD format'}), 400
    if Holiday.query.filter_by(date=holiday_date).first():
        return jsonify({'error': 'A holiday is already recorded for this date'}), 400

    row = Holiday(date=holiday_date, name=data.get('name'), created_by=session.get('username'), created_at=now_cairo())
    db.session.add(row)
    db.session.commit()
    return jsonify({'success': True, 'holiday': row.to_dict()})

@app.route('/api/hr/attendance/holidays/<int:holiday_id>', methods=['DELETE'])
@require_permission('hr-management')
def delete_holiday(holiday_id):
    row = db.session.get(Holiday, holiday_id)
    if not row:
        return jsonify({'error': 'Holiday not found'}), 404
    db.session.delete(row)
    db.session.commit()
    return jsonify({'success': True})

@app.route('/api/hr/attendance/percentage', methods=['GET'])
@require_permission('hr-management')
def get_all_attendance_percentage():
    date_from, date_to = _attendance_date_range()
    employee_id_filter = request.args.get('employee_id')

    employees = Employee.query.all()
    if employee_id_filter:
        employees = [e for e in employees if e.id == int(employee_id_filter)]

    report = []
    for emp in employees:
        entry = compute_attendance_percentage(emp.id, date_from, date_to)
        entry['name'] = emp.name
        entry['role'] = emp.role
        report.append(entry)

    return jsonify(report)

@app.route('/api/workspace/change', methods=['POST'])
def change_workspace():
    data = request.json
    new_workspace = data.get('workspace')
    current_username = session.get('username')

    # 1. Security Check: Only allow if user is in admins.json
    is_authorized = False
    if os.path.exists('admins.json'):
        with open('admins.json', 'r') as f:
            try:
                admins = json.load(f)
                if current_username in admins:
                    is_authorized = True
            except:
                pass
    
    if not is_authorized:
        return jsonify({'error': 'Unauthorized - Master Access Only'}), 403

    # 2. Update the session workspace
    if new_workspace in ['clinic', 'lab']:
        session['workspace'] = new_workspace
        return jsonify({'success': True, 'workspace': new_workspace})
    
    return jsonify({'error': 'Invalid workspace'}), 400

def _render_forbidden_page(title, message, back_url='/'):
    return (
        f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{title}</title>
<style>
  body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:#0b1220; color:#e5e7eb; font-family:system-ui,-apple-system,sans-serif; padding:24px; }}
  .box {{ max-width:460px; background:rgba(15,23,42,0.92); border:1px solid rgba(239,68,68,0.4);
         border-radius:14px; padding:28px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,0.45); }}
  h1 {{ margin:0 0 10px; font-size:20px; color:#f87171; }}
  p {{ margin:0 0 20px; font-size:14px; line-height:1.6; color:#cbd5e1; }}
  a {{ display:inline-block; padding:10px 18px; border-radius:8px; background:#5cbdb9; color:#04121d;
       text-decoration:none; font-weight:600; font-size:13px; }}
</style>
</head>
<body>
  <div class="box">
    <h1>🔒 {title}</h1>
    <p>{message}</p>
    <a href="{back_url}">Return</a>
  </div>
</body>
</html>""",
        403,
        {'Content-Type': 'text/html; charset=utf-8'},
    )


def _serve_pairing_for_role(role_slug):
    db.session.bind = app.lab_engine
    if role_slug == 'master':
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            if is_session_master():
                session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if 'user_id' not in session:
        return redirect('/login')

    # Enforce first-login / expired password creation before allowing access to any app screen
    if not is_session_master():
        must_change = bool(session.get('must_change_password'))
        if not must_change:
            try:
                db.session.bind = app.lab_engine if session.get('workspace', 'lab') == 'lab' else app.clinic_engine
                u_chk = db.session.get(User, int(session['user_id']))
                if u_chk and bool(u_chk.must_change_password):
                    must_change = True
                    session['must_change_password'] = True
            except Exception:
                pass
        if must_change:
            return redirect('/login?force_pw_change=1')

    actual_slug = get_role_url_slug()

    if actual_slug == 'master':
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if role_slug != actual_slug:
        return redirect(f'/{actual_slug}/whatsapp-pairing')

    if not user_can_pair_whatsapp():
        return _render_forbidden_page(
            'WhatsApp Pairing Not Authorized',
            'You do not have permission to access WhatsApp Device Connection & Pairing. Please ask the Master administrator to grant you WhatsApp Pairing access.',
            f'/{actual_slug}/dashboard',
        )

    config = LabConfig.get_config()
    pairing_url = (getattr(config, 'wa_pairing_url', '') or '').strip()
    if pairing_url and pairing_url.lower().startswith(('http://', 'https://')):
        if not bool(getattr(config, 'wa_show_custom_msg_in_pairing', False)):
            return redirect(pairing_url)

    return send_from_directory(app.static_folder, 'whatsapp_pairing.html')


def _serve_cameras_for_role(role_slug):
    db.session.bind = app.lab_engine
    if role_slug == 'master':
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            if is_session_master():
                session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if 'user_id' not in session:
        return redirect('/login')

    # Enforce first-login / expired password creation before allowing access to any app screen
    if not is_session_master():
        must_change = bool(session.get('must_change_password'))
        if not must_change:
            try:
                db.session.bind = app.lab_engine if session.get('workspace', 'lab') == 'lab' else app.clinic_engine
                u_chk = db.session.get(User, int(session['user_id']))
                if u_chk and bool(u_chk.must_change_password):
                    must_change = True
                    session['must_change_password'] = True
            except Exception:
                pass
        if must_change:
            return redirect('/login?force_pw_change=1')

    actual_slug = get_role_url_slug()

    if actual_slug == 'master':
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if role_slug != actual_slug:
        return redirect(f'/{actual_slug}/cameras')

    if not user_can_view_cameras():
        return _render_forbidden_page(
            'Live Cameras Not Authorized',
            'You do not have permission to view Live Cameras. Please ask the Master or an authorized Admin to grant you Cameras access in Security → Manage Access.',
            f'/{actual_slug}/dashboard',
        )

    cfg = LabConfig.get_config()
    if cfg.cameras_enabled is False and not is_session_master():
        return _render_forbidden_page(
            'Live Cameras Disabled',
            'Camera monitoring is currently turned off in Settings → Cameras.',
            f'/{actual_slug}/dashboard',
        )

    return send_from_directory(app.static_folder, 'cameras_monitor.html')


def _serve_spa_for_role(role_slug, tab=None, subtab=None):
    role_slug = (role_slug or '').strip().lower()
    if role_slug == 'master':
        db.session.bind = app.lab_engine
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            if is_session_master():
                session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if 'user_id' not in session:
        return redirect('/login')

    # Enforce first-login / expired password creation before allowing access to any app screen
    if not is_session_master():
        must_change = bool(session.get('must_change_password'))
        if not must_change:
            try:
                db.session.bind = app.lab_engine if session.get('workspace', 'lab') == 'lab' else app.clinic_engine
                u_chk = db.session.get(User, int(session['user_id']))
                if u_chk and bool(u_chk.must_change_password):
                    must_change = True
                    session['must_change_password'] = True
            except Exception:
                pass
        if must_change:
            return redirect('/login?force_pw_change=1')

    actual_slug = get_role_url_slug()

    if actual_slug == 'master':
        db.session.bind = app.lab_engine
        ip_ok, ip_err, _ = check_master_ip_allowed(LabConfig.get_config(), get_client_ip(), auto_bind=False)
        if not ip_ok:
            session.clear()
            return _render_forbidden_page('Master Access Restricted', ip_err, '/login')

    if tab == 'whatsapp-pairing':
        return _serve_pairing_for_role(role_slug)

    if tab == 'cameras':
        return _serve_cameras_for_role(role_slug)

    if role_slug != actual_slug:
        suffix = f'/{tab}' if tab else ''
        if tab and subtab:
            suffix += f'/{subtab}'
        return redirect(f'/{actual_slug}{suffix}')

    workspace = session.get('workspace', 'lab')
    return send_from_directory(app.static_folder, 'index_lab.html' if workspace == 'lab' else 'index.html')


@app.route('/js/config.js')
@app.route('/static/js/config.js')
def serve_runtime_config_js():
    """Serve src/static/js/config.js when present, or a dynamic runtime fallback so
    servers that don't generate the gitignored file never log 404 warnings."""
    js_dir = os.path.join(app.static_folder, 'js')
    config_file = os.path.join(js_dir, 'config.js')
    if os.path.isfile(config_file):
        return send_from_directory(js_dir, 'config.js')
    backend_port = int(os.environ.get('BACKEND_PORT', 9050))
    body = f"// Runtime fallback generated by Flask\nwindow.APP_PORTS = {{ backend: {backend_port} }};\n"
    return app.response_class(body, mimetype='application/javascript')


@app.route('/', defaults={'path': ''})
@app.route('/<path:path>')
def serve_app(path):
    clean = (path or '').strip('/')
    if not clean:
        if 'user_id' not in session:
            return redirect('/login')
        if session.get('must_change_password') and not is_session_master():
            return redirect('/login?force_pw_change=1')
        return redirect(f'/{get_role_url_slug()}/dashboard')

    # Prevent the dashboard "flash" on direct index_lab.html/index.html requests
    if clean in ('index.html', 'index_lab.html'):
        if 'user_id' not in session:
            return redirect('/login')
        if session.get('must_change_password') and not is_session_master():
            return redirect('/login?force_pw_change=1')

    # Serve real static files natively (CSS, JS, Images, React bundle, etc.)
    requested_path = os.path.join(app.static_folder, clean)
    if os.path.exists(requested_path) and os.path.isfile(requested_path):
        return send_from_directory(app.static_folder, clean)

    # Role-prefixed SPA & Pairing URLs: /<role_slug>, /<role_slug>/<tab>, /<role_slug>/<tab>/<subtab>
    parts = [p for p in clean.split('/') if p]
    if parts and parts[0].lower() not in RESERVED_URL_PREFIXES and '.' not in parts[0]:
        role_slug = parts[0].lower()
        tab = parts[1].lower() if len(parts) >= 2 else None
        subtab = parts[2].lower() if len(parts) >= 3 else None
        return _serve_spa_for_role(role_slug, tab=tab, subtab=subtab)

    # Fallback routing
    if 'user_id' in session:
        return redirect(f'/{get_role_url_slug()}/dashboard')
    return redirect('/login')


      
    # return jsonify({"error": "Invalid file type"}), 400
if __name__ == '__main__':
    if not app.debug or os.environ.get('WERKZEUG_RUN_MAIN') == 'true':
        start_backup_scheduler(app)
    app.run(host='0.0.0.0', port=int(os.environ.get('BACKEND_PORT', 9050)))
