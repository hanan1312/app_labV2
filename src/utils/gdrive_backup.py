"""Automatic & manual SQLite database backup to Google Drive (REST API v3).

Uses only Python's standard library (sqlite3, urllib, threading, tempfile) so no
extra pip packages are required. Authentication uses an OAuth2 Refresh Token
(client_id + client_secret + refresh_token), which works with both personal
Gmail Google Drive accounts and Google Workspace / Shared Drives, and avoids
redirect-URI restrictions on raw IP servers.
"""

from datetime import datetime, timedelta
import json
import os
import sqlite3
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from config import DB_PATH
from src.utils.timezone import now_cairo

FREQUENCY_INTERVALS = {
    '24h': timedelta(hours=24),
    '1w': timedelta(days=7),
    '1m': timedelta(days=30),
}

VALID_FREQUENCIES = set(FREQUENCY_INTERVALS.keys())
TIMESTAMP_FMT = '%Y-%m-%d %H:%M:%S'

_backup_lock = threading.Lock()
_scheduler_started = False
_scheduler_guard = threading.Lock()


def parse_cairo_timestamp(ts_str):
    if not ts_str:
        return None
    try:
        return datetime.strptime(str(ts_str).strip()[:19], TIMESTAMP_FMT)
    except ValueError:
        return None


def compute_next_backup_at(enabled, frequency, last_backup_at):
    """Return formatted next scheduled backup time (Cairo) or '' if disabled."""
    if not enabled:
        return ''
    interval = FREQUENCY_INTERVALS.get(frequency or '24h', FREQUENCY_INTERVALS['24h'])
    last_dt = parse_cairo_timestamp(last_backup_at)
    if not last_dt:
        return 'Pending (next scheduler cycle)'
    return (last_dt + interval).strftime(TIMESTAMP_FMT)


def is_backup_due(enabled, frequency, last_backup_at, now_dt=None):
    """True when automatic backup is enabled and the configured interval has elapsed."""
    if not enabled:
        return False
    interval = FREQUENCY_INTERVALS.get(frequency or '24h', FREQUENCY_INTERVALS['24h'])
    last_dt = parse_cairo_timestamp(last_backup_at)
    if not last_dt:
        return True
    current = now_dt or now_cairo().replace(tzinfo=None)
    return (current - last_dt) >= interval


def create_sqlite_snapshot(src_path, dest_path):
    """Create an online, consistent snapshot of a live SQLite database."""
    if not os.path.exists(src_path):
        raise FileNotFoundError(f'Database file not found: {src_path}')
    src_conn = sqlite3.connect(src_path, timeout=30.0)
    dst_conn = sqlite3.connect(dest_path)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()
    return os.path.getsize(dest_path)


def _http_error_detail(err):
    try:
        raw = err.read().decode('utf-8', errors='replace')
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            if 'error_description' in parsed:
                return f"{parsed.get('error', 'error')}: {parsed['error_description']}"
            if isinstance(parsed.get('error'), dict) and parsed['error'].get('message'):
                return parsed['error']['message']
            if isinstance(parsed.get('error'), str):
                return parsed['error']
        return raw[:300] or str(err)
    except Exception:
        return str(err)


def refresh_access_token(client_id, client_secret, refresh_token, timeout=20):
    """Exchange OAuth2 refresh token for a short-lived Google Drive access token."""
    if not (client_id and client_secret and refresh_token):
        raise ValueError('Google Drive Client ID, Client Secret, and Refresh Token are required.')

    body = urllib.parse.urlencode({
        'client_id': client_id.strip(),
        'client_secret': client_secret.strip(),
        'refresh_token': refresh_token.strip(),
        'grant_type': 'refresh_token',
    }).encode('utf-8')

    req = urllib.request.Request(
        'https://oauth2.googleapis.com/token',
        data=body,
        headers={'Content-Type': 'application/x-www-form-urlencoded'},
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        raise RuntimeError(f'Google OAuth failed ({err.code}): {_http_error_detail(err)}') from err
    except urllib.error.URLError as err:
        raise RuntimeError(f'Cannot reach Google OAuth server: {err.reason}') from err

    token = payload.get('access_token')
    if not token:
        raise RuntimeError('Google OAuth response did not include an access_token.')
    return token


def test_gdrive_connection(client_id, client_secret, refresh_token, folder_id=''):
    """Validate credentials (and optional folder access) against Google Drive API v3."""
    access_token = refresh_access_token(client_id, client_secret, refresh_token)

    about_req = urllib.request.Request(
        'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
        headers={'Authorization': f'Bearer {access_token}'},
        method='GET',
    )
    try:
        with urllib.request.urlopen(about_req, timeout=20) as resp:
            about = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        raise RuntimeError(f'Drive API check failed ({err.code}): {_http_error_detail(err)}') from err

    user_info = about.get('user') or {}
    account_label = user_info.get('emailAddress') or user_info.get('displayName') or 'Google Drive'

    folder_name = None
    clean_folder_id = (folder_id or '').strip()
    if clean_folder_id:
        encoded_id = urllib.parse.quote(clean_folder_id, safe='')
        folder_req = urllib.request.Request(
            f'https://www.googleapis.com/drive/v3/files/{encoded_id}?fields=id,name,mimeType&supportsAllDrives=true',
            headers={'Authorization': f'Bearer {access_token}'},
            method='GET',
        )
        try:
            with urllib.request.urlopen(folder_req, timeout=20) as resp:
                folder_meta = json.loads(resp.read().decode('utf-8'))
        except urllib.error.HTTPError as err:
            raise RuntimeError(
                f'Connected to {account_label}, but Folder ID "{clean_folder_id}" is not accessible ({err.code}): {_http_error_detail(err)}'
            ) from err
        if folder_meta.get('mimeType') != 'application/vnd.google-apps.folder':
            raise RuntimeError(f'The specified ID "{clean_folder_id}" is not a Google Drive folder.')
        folder_name = folder_meta.get('name')

    return {
        'account': account_label,
        'folder_name': folder_name,
    }


def upload_file_to_gdrive(access_token, file_path, filename, folder_id='', timeout=120):
    """Upload a file to Google Drive v3 using resumable upload (handles any file size)."""
    file_size = os.path.getsize(file_path)
    metadata = {'name': filename}
    clean_folder_id = (folder_id or '').strip()
    if clean_folder_id:
        metadata['parents'] = [clean_folder_id]

    init_req = urllib.request.Request(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true',
        data=json.dumps(metadata).encode('utf-8'),
        headers={
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': 'application/x-sqlite3',
            'X-Upload-Content-Length': str(file_size),
        },
        method='POST',
    )
    try:
        with urllib.request.urlopen(init_req, timeout=30) as resp:
            upload_url = resp.headers.get('Location')
    except urllib.error.HTTPError as err:
        raise RuntimeError(f'Failed to start Google Drive upload ({err.code}): {_http_error_detail(err)}') from err
    except urllib.error.URLError as err:
        raise RuntimeError(f'Cannot reach Google Drive: {err.reason}') from err

    if not upload_url:
        raise RuntimeError('Google Drive did not return a resumable upload URL.')

    with open(file_path, 'rb') as f:
        data = f.read()

    put_req = urllib.request.Request(
        upload_url,
        data=data,
        headers={
            'Content-Type': 'application/x-sqlite3',
            'Content-Length': str(file_size),
        },
        method='PUT',
    )
    try:
        with urllib.request.urlopen(put_req, timeout=timeout) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        raise RuntimeError(f'Google Drive upload failed ({err.code}): {_http_error_detail(err)}') from err
    except urllib.error.URLError as err:
        raise RuntimeError(f'Google Drive upload interrupted: {err.reason}') from err


def perform_gdrive_backup(app, triggered_by='auto', db_path=None):
    """Take a consistent SQLite snapshot and upload it to Google Drive.

    Updates LabConfig.gdrive_last_backup_* and writes an ActivityLog entry.
    Returns a dict describing the outcome; raises RuntimeError only if already running
    for manual callers or returns {'skipped': True} for auto callers.
    """
    from src.models.lab_config import LabConfig
    from src.models.user import db
    from src.models.audit import ActivityLog

    if not _backup_lock.acquire(blocking=False):
        if triggered_by == 'auto':
            return {'skipped': True, 'message': 'Backup already in progress.'}
        raise RuntimeError('A Google Drive backup is already in progress. Please wait a moment.')

    temp_path = None
    try:
        with app.app_context():
            db.session.bind = app.lab_engine
            config = LabConfig.get_config()

            client_id = (config.gdrive_client_id or '').strip()
            client_secret = (config.gdrive_client_secret or '').strip()
            refresh_token = (config.gdrive_refresh_token or '').strip()
            folder_id = (config.gdrive_folder_id or '').strip()
            frequency = config.gdrive_backup_frequency or '24h'
            enabled = bool(config.gdrive_backup_enabled)

            if not (client_id and client_secret and refresh_token):
                raise ValueError('Google Drive credentials are not configured. Save Client ID, Client Secret, and Refresh Token first.')

            now_str = now_cairo().strftime(TIMESTAMP_FMT)
            safe_stamp = now_str.replace(' ', '_').replace(':', '-')
            lab_slug = ''.join(ch if ch.isalnum() else '_' for ch in (config.lab_name or 'helix_lab')).strip('_') or 'helix_lab'
            filename = f'{lab_slug}_backup_{safe_stamp}.db'

            source_db = db_path or DB_PATH
            fd, temp_path = tempfile.mkstemp(prefix='gdrive_backup_', suffix='.db')
            os.close(fd)

            try:
                size_bytes = create_sqlite_snapshot(source_db, temp_path)
                access_token = refresh_access_token(client_id, client_secret, refresh_token)
                uploaded = upload_file_to_gdrive(access_token, temp_path, filename, folder_id=folder_id)

                size_kb = round(size_bytes / 1024, 1)
                summary = f'Uploaded {uploaded.get("name", filename)} ({size_kb} KB)'
                config.gdrive_last_backup_at = now_str
                config.gdrive_last_backup_status = 'success'
                config.gdrive_last_backup_message = summary
                db.session.add(ActivityLog(
                    username=triggered_by,
                    role='system' if triggered_by == 'auto' else 'admin',
                    workspace='lab',
                    event_type='create',
                    resource='gdrive_backup',
                    resource_id=uploaded.get('id'),
                    description=f'{summary} [mode={triggered_by}, freq={frequency}]'[:255],
                    status='success',
                ))
                db.session.commit()

                return {
                    'success': True,
                    'filename': uploaded.get('name', filename),
                    'file_id': uploaded.get('id'),
                    'size_bytes': size_bytes,
                    'last_backup_at': now_str,
                    'last_backup_status': 'success',
                    'last_backup_message': summary,
                    'next_backup_at': compute_next_backup_at(enabled, frequency, now_str),
                }
            except Exception as exc:
                err_msg = str(exc)
                config.gdrive_last_backup_status = 'error'
                config.gdrive_last_backup_message = err_msg[:500]
                db.session.add(ActivityLog(
                    username=triggered_by,
                    role='system' if triggered_by == 'auto' else 'admin',
                    workspace='lab',
                    event_type='create',
                    resource='gdrive_backup',
                    description=f'Backup failed: {err_msg}'[:255],
                    status='failed',
                ))
                db.session.commit()
                raise
    finally:
        if temp_path and os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass
        _backup_lock.release()


def _scheduler_loop(app, check_interval_seconds):
    from src.models.lab_config import LabConfig
    from src.models.user import db

    # Wait briefly after boot so startup migrations and initialization settle.
    time.sleep(30)
    while True:
        try:
            due = False
            with app.app_context():
                db.session.bind = app.lab_engine
                config = LabConfig.get_config()
                has_creds = bool(
                    (config.gdrive_client_id or '').strip()
                    and (config.gdrive_client_secret or '').strip()
                    and (config.gdrive_refresh_token or '').strip()
                )
                if config.gdrive_backup_enabled and has_creds:
                    due = is_backup_due(
                        config.gdrive_backup_enabled,
                        config.gdrive_backup_frequency,
                        config.gdrive_last_backup_at,
                    )
            if due:
                try:
                    perform_gdrive_backup(app, triggered_by='auto')
                except Exception as exc:
                    print(f'[GDrive Backup Scheduler] Scheduled backup failed: {exc}')
        except Exception as exc:
            print(f'[GDrive Backup Scheduler] Check loop error: {exc}')
        time.sleep(check_interval_seconds)


def start_backup_scheduler(app, check_interval_seconds=300):
    """Start the background Google Drive backup daemon thread once per process."""
    global _scheduler_started
    with _scheduler_guard:
        if _scheduler_started:
            return False
        _scheduler_started = True
        thread = threading.Thread(
            target=_scheduler_loop,
            args=(app, check_interval_seconds),
            name='gdrive-backup-scheduler',
            daemon=True,
        )
        thread.start()
        return True
