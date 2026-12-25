from src.models.user import db
from src.utils.timezone import now_cairo
from datetime import datetime
import json

class LabConfig(db.Model):
    """Configuration for the laboratory management system."""
    __tablename__ = 'lab_config'

    id = db.Column(db.Integer, primary_key=True)
    lab_name = db.Column(db.String(200), default='Medical Analysis Laboratory')
    lab_director = db.Column(db.String(200), default='Lab Director')
    lab_phone = db.Column(db.String(20))
    lab_address = db.Column(db.String(500))
    logo_path = db.Column(db.Text, default='/shtk.png')
    lab_subtitle = db.Column(db.String(200), default='Pathological Analysis')
    cover_path = db.Column(db.Text, default='/img/default-cover.jpg')
    msg_enabled = db.Column(db.Boolean, default=False)
    msg_method = db.Column(db.String(20), default='whatsapp')
    msg_phone = db.Column(db.String(50), default='')
    # Standalone WhatsApp microservice connection settings (configured in WhatsApp tab)
    wa_service_url = db.Column(db.String(300), default='')
    wa_api_mode = db.Column(db.String(30), default='builtin')  # 'builtin' | 'v1_gateway'
    wa_pairing_url = db.Column(db.String(400), default='')
    wa_api_key = db.Column(db.String(300), default='')
    wa_center_id = db.Column(db.String(60), default='lab')
    wa_public_base_url = db.Column(db.String(300), default='')
    wa_message_template = db.Column(db.Text, default='')
    wa_show_custom_msg_in_pairing = db.Column(db.Boolean, default=False)

    # Master URL (/master) IP access restriction (Settings -> Master IP Lock, master-only)
    master_ip_lock_enabled = db.Column(db.Boolean, default=False)
    master_ip_lock_mode = db.Column(db.String(20), default='first_ip')  # 'first_ip' | 'allowed_list'
    master_bound_ip = db.Column(db.String(100), default='')
    master_allowed_ips = db.Column(db.Text, default='')
    master_ip_recovery_applied = db.Column(db.Boolean, default=True)
    # Custom Financial Dashboard graphs & built-in chart overrides (JSON)
    custom_financial_charts = db.Column(db.Text, default='')
    # When True, a completed visit's results-ready message is held for a permitted user to
    # approve (Test Results > Check) instead of being auto-sent — see PatientVisit.approval_status.
    require_results_approval = db.Column(db.Boolean, default=False)
    theme = db.Column(db.String(40), default='dark')

    # Report branding — lab_director/lab_phone/lab_address above double as the doctor's name /
    # header contact info on the generated report.
    lab_email = db.Column(db.String(200))
    doctor_qualification = db.Column(db.String(200))  # e.g. "M.B.B.S MD"
    doctor_reg_no = db.Column(db.String(100))
    tech_name = db.Column(db.String(200))
    tech_qualification = db.Column(db.String(200))  # e.g. "B.M.L.T"
    tech_institute = db.Column(db.String(200))
    social_facebook = db.Column(db.String(300))
    social_instagram = db.Column(db.String(300))
    social_twitter = db.Column(db.String(300))
    report_footer_note = db.Column(db.Text)
    signature_path = db.Column(db.Text)  # pathologist signature image — same data:/static-path convention as logo_path/cover_path
    signature_title = db.Column(db.String(200))  # caption under the signature, e.g. "Consultant Pathologist"
    # Whether cover_path is also drawn as the faint background wash on generated report
    # pages (see _page_decorations() in src/routes/reports.py) — independent of cover_path
    # itself, which stays in use as the web app's own page background either way.
    show_report_background = db.Column(db.Boolean, default=True)
    # Whether logo_path is drawn in the report header — independent of logo_path itself,
    # which stays in use in the sidebar either way.
    show_logo_on_report = db.Column(db.Boolean, default=True)

    # Scheduled access policy. Both existed as raw ALTER TABLE columns (src/main.py) without
    # ever being declared here — save_lab_settings() setting config.force_logout_time was
    # silently non-persistent (an unmapped attribute SQLAlchemy never flushes to the DB); it
    # only ever appeared to work within a single long-lived server process because the ORM's
    # identity map kept returning the same in-memory object. Declaring them here fixes that.
    force_logout_time = db.Column(db.String(10))  # "HH:MM" — non-admins are logged out at this time
    idle_logout_timeout = db.Column(db.Integer, default=0)  # minutes; 0 = disabled
    # New: non-admins can't log back in between force_logout_time and this time (wraps past
    # midnight if resume < logout, e.g. 22:00 -> 06:00). Admins/masters are never affected by
    # either of these — they can always log in and are never force-logged-out.
    

    # Feature toggles
    active_features = db.Column(db.Text, default=json.dumps([
        'dashboard',
        'new-test-order',
        'clients',
        'add-client',
        'pending-samples',
        'completed-tests',
        'client-history',
        'sample-status-manager',
        'reports',
        'financial'
    ]))

    # Attendance policy. weekly_days_off is a JSON list of Python date.weekday() ints
    # (Mon=0..Sun=6), same JSON-in-Text shape as active_features above — always read/written
    # as a whole list, not addressed by individual id, unlike the Holiday table.
    weekly_days_off = db.Column(db.Text, default='[4]')  # [4] = Friday only
    standard_work_hours_per_day = db.Column(db.Float, default=8.0)
    login_resume_time = db.Column(db.String(10))
    smtp_provider = db.Column(db.String(30), default='gmail')  # gmail | outlook | other
    smtp_host = db.Column(db.String(200))
    smtp_port = db.Column(db.Integer, default=587)
    smtp_user = db.Column(db.String(200))
    smtp_password = db.Column(db.String(300))
    smtp_from = db.Column(db.String(200))
    smtp_ssl = db.Column(db.Boolean, default=False)
    # Security & Sign-in Policy (Security -> Policy)
    pw_min_length = db.Column(db.Integer, default=6)
    pw_require_letter_number = db.Column(db.Boolean, default=False)
    pw_require_mixed_case = db.Column(db.Boolean, default=False)
    pw_require_symbol = db.Column(db.Boolean, default=False)
    pw_expiry_days = db.Column(db.Integer, default=0)  # 0 = never expires
    lockout_max_attempts = db.Column(db.Integer, default=5)
    lockout_duration_minutes = db.Column(db.Integer, default=5)
    login_notice = db.Column(db.Text, default='')
    show_demo_accounts = db.Column(db.Boolean, default=False)

    # Automatic Google Drive Database Backup (Settings -> Database Backup)
    gdrive_backup_enabled = db.Column(db.Boolean, default=False)
    gdrive_backup_frequency = db.Column(db.String(20), default='24h')  # '24h' | '1w' | '1m'
    gdrive_client_id = db.Column(db.String(300), default='')
    gdrive_client_secret = db.Column(db.String(300), default='')
    gdrive_refresh_token = db.Column(db.Text, default='')
    gdrive_folder_id = db.Column(db.String(200), default='')
    gdrive_last_backup_at = db.Column(db.String(40), default='')
    gdrive_last_backup_status = db.Column(db.String(20), default='')
    gdrive_last_backup_message = db.Column(db.Text, default='')

    # Clock In / Out Configuration (Settings -> Clock In / Out)
    attendance_mode = db.Column(db.String(20), default='manual')  # 'manual' | 'fingerprint' | 'hybrid'
    fp_device_brand = db.Column(db.String(40), default='zkteco')  # 'zkteco' | 'hikvision' | 'suprema' | 'generic_webhook'
    fp_connection_mode = db.Column(db.String(30), default='push_webhook')  # 'push_webhook' | 'direct_tcp'
    fp_device_name = db.Column(db.String(120), default='Main Entrance Biometric Terminal')
    fp_device_ip = db.Column(db.String(100), default='')
    fp_device_port = db.Column(db.Integer, default=4370)
    fp_device_sn = db.Column(db.String(100), default='')
    fp_comm_key = db.Column(db.String(120), default='')
    fp_api_token = db.Column(db.String(120), default='')
    fp_debounce_seconds = db.Column(db.Integer, default=60)
    fp_auto_sync_interval = db.Column(db.Integer, default=60)
    fp_allow_manual_override = db.Column(db.Boolean, default=True)
    fp_last_sync_at = db.Column(db.String(40), default='')
    fp_last_status = db.Column(db.String(30), default='')
    fp_last_message = db.Column(db.Text, default='')

    # Wi-Fi IP Cameras Configuration (Settings -> Cameras)
    cameras_enabled = db.Column(db.Boolean, default=True)
    cameras_subnet = db.Column(db.String(60), default='')
    cameras_default_layout = db.Column(db.String(20), default='auto')  # auto | 1x1 | 2x1 | 2x2 | 3x2 | 3x3
    cameras_refresh_ms = db.Column(db.Integer, default=1500)
    cameras_show_timestamps = db.Column(db.Boolean, default=True)

    # Automatic end-of-day Close Day schedule (HH:MM in Cairo time, empty = manual only)
    auto_day_close_time = db.Column(db.String(10), default='')
    last_auto_day_close_date = db.Column(db.String(20), default='')

    @staticmethod
    def get_config():
        """Get or create the lab configuration."""
        config = LabConfig.query.first()
        if not config:
            config = LabConfig()
            db.session.add(config)
            db.session.commit()
        return config

    def to_dict(self):
        try:
            features = json.loads(self.active_features) if isinstance(self.active_features, str) else self.active_features
        except (json.JSONDecodeError, TypeError):
            features = []

        try:
            days_off = json.loads(self.weekly_days_off) if isinstance(self.weekly_days_off, str) else (self.weekly_days_off or [])
        except (json.JSONDecodeError, TypeError):
            days_off = []

        return {
            'id': self.id,
            'lab_name': self.lab_name,
            'lab_director': self.lab_director,
            'lab_phone': self.lab_phone,
            'lab_address': self.lab_address,
            'logo_path': self.logo_path,
            'lab_subtitle': self.lab_subtitle,
            'active_features': features,
            'cover_path': self.cover_path,
            'msg_enabled': self.msg_enabled,
            'msg_method': self.msg_method,
            'msg_phone': self.msg_phone,
            'wa_service_url': self.wa_service_url or '',
            'wa_api_mode': self.wa_api_mode or 'builtin',
            'wa_pairing_url': self.wa_pairing_url or '',
            'wa_api_key_set': bool(self.wa_api_key),
            'wa_center_id': self.wa_center_id or 'lab',
            'wa_public_base_url': self.wa_public_base_url or '',
            'wa_message_template': self.wa_message_template or '',
            'wa_show_custom_msg_in_pairing': bool(self.wa_show_custom_msg_in_pairing),
            'master_ip_lock_enabled': bool(self.master_ip_lock_enabled),
            'master_ip_lock_mode': self.master_ip_lock_mode or 'first_ip',
            'master_bound_ip': self.master_bound_ip or '',
            'master_allowed_ips': self.master_allowed_ips or '',
            'require_results_approval': self.require_results_approval,
            'theme': self.theme,
            'lab_email': self.lab_email,
            'doctor_qualification': self.doctor_qualification,
            'doctor_reg_no': self.doctor_reg_no,
            'tech_name': self.tech_name,
            'tech_qualification': self.tech_qualification,
            'tech_institute': self.tech_institute,
            'social_facebook': self.social_facebook,
            'social_instagram': self.social_instagram,
            'social_twitter': self.social_twitter,
            'report_footer_note': self.report_footer_note,
            'signature_path': self.signature_path,
            'signature_title': self.signature_title,
            'show_report_background': self.show_report_background,
            'show_logo_on_report': self.show_logo_on_report,
            'force_logout_time': self.force_logout_time,
            'idle_logout_timeout': self.idle_logout_timeout,
            'login_resume_time': self.login_resume_time,
            'weekly_days_off': days_off,
            'standard_work_hours_per_day': self.standard_work_hours_per_day,
            'smtp_provider': self.smtp_provider or 'gmail',
            'smtp_host': self.smtp_host or '',
            'smtp_port': self.smtp_port or 587,
            'smtp_user': self.smtp_user or '',
            'smtp_password_set': bool(self.smtp_password),
            'smtp_from': self.smtp_from or '',
            'smtp_ssl': bool(self.smtp_ssl),
            'gdrive_backup_enabled': bool(self.gdrive_backup_enabled),
            'gdrive_backup_frequency': self.gdrive_backup_frequency or '24h',
            'gdrive_client_id': self.gdrive_client_id or '',
            'gdrive_client_secret_set': bool(self.gdrive_client_secret),
            'gdrive_refresh_token_set': bool(self.gdrive_refresh_token),
            'gdrive_folder_id': self.gdrive_folder_id or '',
            'gdrive_last_backup_at': self.gdrive_last_backup_at or '',
            'gdrive_last_backup_status': self.gdrive_last_backup_status or '',
            'gdrive_last_backup_message': self.gdrive_last_backup_message or '',
            'gdrive_next_backup_at': self._compute_next_gdrive_backup(),
            'attendance_mode': self.attendance_mode or 'manual',
            'fp_device_brand': self.fp_device_brand or 'zkteco',
            'fp_connection_mode': self.fp_connection_mode or 'push_webhook',
            'fp_device_name': self.fp_device_name or 'Main Entrance Biometric Terminal',
            'fp_device_ip': self.fp_device_ip or '',
            'fp_device_port': int(self.fp_device_port or 4370),
            'fp_device_sn': self.fp_device_sn or '',
            'fp_comm_key_set': bool(self.fp_comm_key),
            'fp_api_token': self.fp_api_token or '',
            'fp_debounce_seconds': int(self.fp_debounce_seconds if self.fp_debounce_seconds is not None else 60),
            'fp_auto_sync_interval': int(self.fp_auto_sync_interval or 60),
            'fp_allow_manual_override': True if self.fp_allow_manual_override is None else bool(self.fp_allow_manual_override),
            'fp_last_sync_at': self.fp_last_sync_at or '',
            'fp_last_status': self.fp_last_status or '',
            'fp_last_message': self.fp_last_message or '',
            'cameras_enabled': True if self.cameras_enabled is None else bool(self.cameras_enabled),
            'cameras_subnet': self.cameras_subnet or '',
            'cameras_default_layout': self.cameras_default_layout or 'auto',
            'cameras_refresh_ms': int(self.cameras_refresh_ms or 1500),
            'cameras_show_timestamps': True if self.cameras_show_timestamps is None else bool(self.cameras_show_timestamps),
            'auto_day_close_time': self.auto_day_close_time or '',
            'last_auto_day_close_date': self.last_auto_day_close_date or '',
        }

    def _compute_next_gdrive_backup(self):
        from src.utils.gdrive_backup import compute_next_backup_at
        return compute_next_backup_at(
            bool(self.gdrive_backup_enabled),
            self.gdrive_backup_frequency or '24h',
            self.gdrive_last_backup_at or '',
        )

    def to_public_policy_dict(self):
        return {
            'pw_min_length': self.pw_min_length or 6,
            'pw_require_letter_number': bool(self.pw_require_letter_number),
            'pw_require_mixed_case': bool(self.pw_require_mixed_case),
            'pw_require_symbol': bool(self.pw_require_symbol),
            'pw_expiry_days': self.pw_expiry_days or 0,
            'lockout_max_attempts': self.lockout_max_attempts or 5,
            'lockout_duration_minutes': self.lockout_duration_minutes or 5,
            'login_notice': self.login_notice or '',
            'show_demo_accounts': bool(self.show_demo_accounts),
            'idle_logout_timeout': self.idle_logout_timeout or 0,
            'standard_work_hours_per_day': self.standard_work_hours_per_day or 8.0,
            'lab_name': self.lab_name or '',
            'lab_subtitle': self.lab_subtitle or '',
            'logo_path': self.logo_path or '',
        }


def is_login_blocked_for_regular_users(config):
    """True if 'now' falls inside the scheduled-lockout window — from force_logout_time up to
    login_resume_time. Wraps past midnight when the resume time is earlier in the clock than
    the logout time (e.g. 22:00 -> 06:00, a "closed overnight" policy); a same-day window
    (e.g. 13:00 -> 15:00) doesn't wrap. Callers are responsible for exempting admins/masters —
    this only answers "is the window active right now", not who it applies to."""
    force_time = config.force_logout_time
    resume_time = config.login_resume_time
    if not force_time or not resume_time:
        return False

    now_str = now_cairo().strftime('%H:%M')
    if force_time <= resume_time:
        return force_time <= now_str < resume_time
    return now_str >= force_time or now_str < resume_time
