import calendar
import csv
import io
import json
import time
from datetime import datetime, timedelta, timezone

from flask import Blueprint, Response, current_app, g, jsonify, request, session
from sqlalchemy import func, or_

from src.models.system_log import SystemLog
from src.models.user import db
from src.utils.access_control import is_session_master, user_can_view_system_logs
from src.utils.system_logger import _derive_source_from_path, record_system_log
from src.utils.timezone import CAIRO_TZ, now_cairo

system_logs_bp = Blueprint('system_logs', __name__, url_prefix='/api/system-logs')

_SKIP_HTTP_LOG_PATHS = {
    '/api/system-logs',
    '/api/system-logs/download',
    '/api/system-logs/client-error',
    '/api/auth/presence',
    '/api/activity/view',
    '/api/notifications',
    '/api/whatsapp/suspended',
}


def _bind_lab():
    db.session.bind = current_app.lab_engine


@system_logs_bp.before_app_request
def _track_request_start():
    g._sys_log_start = time.monotonic()


@system_logs_bp.after_app_request
def _capture_http_system_log(response):
    try:
        path = request.path or ''
        if not path.startswith('/api/') and not path.startswith('/iclock'):
            return response
        if path in _SKIP_HTTP_LOG_PATHS or path.startswith('/api/system-logs'):
            return response

        start = getattr(g, '_sys_log_start', None)
        duration_ms = int((time.monotonic() - start) * 1000) if start is not None else None
        status = int(getattr(response, 'status_code', 200) or 200)
        method = (request.method or 'GET').upper()

        should_log = False
        level = 'INFO'
        category = 'api_request'

        if status >= 500:
            should_log = True
            level = 'ERROR'
            category = 'http_5xx'
        elif status >= 400:
            # Skip expected unauthenticated login check 401 on /api/auth/current_user
            if not (status == 401 and path == '/api/auth/current_user'):
                should_log = True
                level = 'WARNING'
                category = 'http_4xx'
        elif method in ('POST', 'PUT', 'PATCH', 'DELETE'):
            should_log = True
            level = 'INFO'
            category = 'api_write'
        elif duration_ms is not None and duration_ms >= 800:
            should_log = True
            level = 'WARNING'
            category = 'slow_request'

        if should_log:
            detail_parts = []
            if request.query_string:
                detail_parts.append(f"Query: ?{request.query_string.decode('utf-8', errors='ignore')[:400]}")
            if status >= 400 and response.is_json:
                try:
                    raw_body = response.get_data(as_text=True)[:1000]
                    if raw_body:
                        detail_parts.append(f"Response: {raw_body}")
                except Exception:
                    pass
            msg = f"{method} {path} -> {status}"
            if duration_ms is not None:
                msg += f" ({duration_ms}ms)"
            record_system_log(
                message=msg,
                level=level,
                source=_derive_source_from_path(path),
                category=category,
                details='\n'.join(detail_parts),
                method=method,
                path=path,
                status_code=status,
                duration_ms=duration_ms,
            )
    except Exception:
        pass
    return response


def _cairo_local_to_naive_utc(dt_cairo):
    return dt_cairo.astimezone(timezone.utc).replace(tzinfo=None)


def _compute_period_window(args):
    """Parse period filter: hours | day | month | year | all -> (start_utc, end_utc, period_label, file_tag)."""
    period = (args.get('period') or 'day').strip().lower()
    now_local = now_cairo()

    if period == 'hours':
        try:
            hours = int(args.get('hours') or 24)
        except (TypeError, ValueError):
            hours = 24
        hours = max(1, min(hours, 720))
        end_utc = datetime.utcnow()
        start_utc = end_utc - timedelta(hours=hours)
        return start_utc, end_utc, f'Last {hours} Hour(s)', f'last_{hours}h_{now_local.strftime("%Y%m%d_%H%M")}'

    if period == 'day':
        date_str = (args.get('date') or now_local.strftime('%Y-%m-%d')).strip()
        try:
            y, m, d = [int(x) for x in date_str.split('-')]
            start_local = datetime(y, m, d, 0, 0, 0, tzinfo=CAIRO_TZ)
        except Exception:
            start_local = datetime(now_local.year, now_local.month, now_local.day, 0, 0, 0, tzinfo=CAIRO_TZ)
            date_str = start_local.strftime('%Y-%m-%d')
        end_local = start_local + timedelta(days=1)
        return _cairo_local_to_naive_utc(start_local), _cairo_local_to_naive_utc(end_local), f'Day {date_str}', f'day_{date_str}'

    if period == 'month':
        month_str = (args.get('month') or now_local.strftime('%Y-%m')).strip()
        try:
            y, m = [int(x) for x in month_str.split('-')]
            last_day = calendar.monthrange(y, m)[1]
            start_local = datetime(y, m, 1, 0, 0, 0, tzinfo=CAIRO_TZ)
            end_local = datetime(y, m, last_day, 23, 59, 59, 999999, tzinfo=CAIRO_TZ)
        except Exception:
            y, m = now_local.year, now_local.month
            last_day = calendar.monthrange(y, m)[1]
            month_str = f'{y:04d}-{m:02d}'
            start_local = datetime(y, m, 1, 0, 0, 0, tzinfo=CAIRO_TZ)
            end_local = datetime(y, m, last_day, 23, 59, 59, 999999, tzinfo=CAIRO_TZ)
        return _cairo_local_to_naive_utc(start_local), _cairo_local_to_naive_utc(end_local), f'Month {month_str}', f'month_{month_str}'

    if period == 'year':
        year_str = (args.get('year') or str(now_local.year)).strip()
        try:
            y = int(year_str)
            start_local = datetime(y, 1, 1, 0, 0, 0, tzinfo=CAIRO_TZ)
            end_local = datetime(y, 12, 31, 23, 59, 59, 999999, tzinfo=CAIRO_TZ)
        except Exception:
            y = now_local.year
            year_str = str(y)
            start_local = datetime(y, 1, 1, 0, 0, 0, tzinfo=CAIRO_TZ)
            end_local = datetime(y, 12, 31, 23, 59, 59, 999999, tzinfo=CAIRO_TZ)
        return _cairo_local_to_naive_utc(start_local), _cairo_local_to_naive_utc(end_local), f'Year {year_str}', f'year_{year_str}'

    return None, None, 'All Time', f'all_{now_local.strftime("%Y%m%d")}'


def _build_filtered_query(args):
    q = SystemLog.query
    start_utc, end_utc, period_label, file_tag = _compute_period_window(args)

    if start_utc is not None:
        q = q.filter(SystemLog.timestamp >= start_utc)
    if end_utc is not None:
        q = q.filter(SystemLog.timestamp <= end_utc)

    level = (args.get('level') or '').strip().upper()
    if level and level != 'ALL':
        if level == 'ERRORS':
            q = q.filter(SystemLog.level.in_(['ERROR', 'CRITICAL']))
        else:
            q = q.filter(SystemLog.level == level)

    source = (args.get('source') or '').strip().lower()
    if source and source != 'all':
        q = q.filter(SystemLog.source == source)

    search = (args.get('search') or '').strip()
    if search:
        like = f'%{search}%'
        q = q.filter(
            or_(
                SystemLog.message.ilike(like),
                SystemLog.details.ilike(like),
                SystemLog.path.ilike(like),
                SystemLog.username.ilike(like),
                SystemLog.category.ilike(like),
            )
        )

    return q, period_label, file_tag


@system_logs_bp.route('', methods=['GET'])
def list_system_logs():
    _bind_lab()
    if not user_can_view_system_logs():
        return jsonify({'error': 'Forbidden: System Logs permission required.'}), 403

    base_q, period_label, _ = _build_filtered_query(request.args)

    try:
        page = max(1, int(request.args.get('page') or 1))
    except (TypeError, ValueError):
        page = 1
    try:
        per_page = max(10, min(int(request.args.get('per_page') or 50), 200))
    except (TypeError, ValueError):
        per_page = 50

    total = base_q.count()
    total_pages = max(1, (total + per_page - 1) // per_page)
    items = (
        base_q.order_by(SystemLog.timestamp.desc(), SystemLog.id.desc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .all()
    )

    # Summary KPIs for the selected time window (independent of level chip if needed, or scoped to current filter)
    summary_args = dict(request.args)
    summary_args.pop('level', None)
    summary_q, _, _ = _build_filtered_query(summary_args)
    level_rows = summary_q.with_entities(SystemLog.level, func.count(SystemLog.id)).group_by(SystemLog.level).all()
    counts = {str(lv or '').upper(): int(cnt) for lv, cnt in level_rows}
    avg_dur = summary_q.with_entities(func.avg(SystemLog.duration_ms)).filter(SystemLog.duration_ms.isnot(None)).scalar()

    now_local = now_cairo()
    return jsonify({
        'items': [row.to_dict() for row in items],
        'page': page,
        'per_page': per_page,
        'total': total,
        'total_pages': total_pages,
        'period_label': period_label,
        'server_today': now_local.strftime('%Y-%m-%d'),
        'server_month': now_local.strftime('%Y-%m'),
        'server_year': str(now_local.year),
        'is_master': is_session_master(),
        'summary': {
            'total': sum(counts.values()),
            'errors': counts.get('ERROR', 0) + counts.get('CRITICAL', 0),
            'critical': counts.get('CRITICAL', 0),
            'warnings': counts.get('WARNING', 0),
            'info': counts.get('INFO', 0) + counts.get('DEBUG', 0),
            'avg_duration_ms': int(round(float(avg_dur))) if avg_dur is not None else 0,
        },
    })


@system_logs_bp.route('/download', methods=['GET'])
def download_system_logs():
    _bind_lab()
    if not user_can_view_system_logs():
        return jsonify({'error': 'Forbidden: System Logs permission required.'}), 403

    q, period_label, file_tag = _build_filtered_query(request.args)
    fmt = (request.args.get('format') or 'log').strip().lower()
    if fmt not in ('log', 'txt', 'csv', 'json'):
        fmt = 'log'

    rows = q.order_by(SystemLog.timestamp.desc(), SystemLog.id.desc()).limit(50000).all()
    dicts = [r.to_dict() for r in rows]

    if fmt == 'json':
        payload = json.dumps(
            {
                'exported_at': now_cairo().isoformat(),
                'filter': period_label,
                'count': len(dicts),
                'logs': dicts,
            },
            ensure_ascii=False,
            indent=2,
        )
        return Response(
            payload,
            mimetype='application/json; charset=utf-8',
            headers={'Content-Disposition': f'attachment; filename="system_logs_{file_tag}.json"'},
        )

    if fmt == 'csv':
        buf = io.StringIO()
        buf.write('\ufeff')  # UTF-8 BOM for Excel Arabic/Unicode compatibility
        writer = csv.writer(buf)
        writer.writerow(['ID', 'Timestamp (Cairo)', 'Level', 'Source', 'Category', 'Method', 'Path', 'Status', 'Latency (ms)', 'User', 'IP', 'Message', 'Details'])
        for d in dicts:
            writer.writerow([
                d['id'],
                d['timestamp_display'],
                d['level'],
                d['source'],
                d['category'],
                d['method'],
                d['path'],
                d['status_code'] if d['status_code'] is not None else '',
                d['duration_ms'] if d['duration_ms'] is not None else '',
                d['username'],
                d['ip_address'],
                d['message'],
                d['details'],
            ])
        return Response(
            buf.getvalue(),
            mimetype='text/csv; charset=utf-8',
            headers={'Content-Disposition': f'attachment; filename="system_logs_{file_tag}.csv"'},
        )

    # Human-readable .log / .txt format
    ext = 'txt' if fmt == 'txt' else 'log'
    lines = [
        '=' * 86,
        f'HELIX LAB SYSTEM LOGS EXPORT — {period_label}',
        f'Exported At (Cairo): {now_cairo().strftime("%Y-%m-%d %H:%M:%S")} | Total Entries: {len(dicts)}',
        '=' * 86,
        '',
    ]
    for d in dicts:
        meta = []
        if d['method'] and d['path']:
            meta.append(f"{d['method']} {d['path']}")
        elif d['path']:
            meta.append(d['path'])
        if d['status_code'] is not None:
            meta.append(f"HTTP {d['status_code']}")
        if d['duration_ms'] is not None:
            meta.append(f"{d['duration_ms']}ms")
        if d['username']:
            meta.append(f"user={d['username']}")
        if d['ip_address']:
            meta.append(f"ip={d['ip_address']}")
        meta_str = f" | {' · '.join(meta)}" if meta else ''
        lines.append(f"[{d['timestamp_display']}] [{d['level']:<8}] [{d['source']}/{d['category']}] {d['message']}{meta_str}")
        if d['details']:
            for det_line in str(d['details']).splitlines():
                lines.append(f"    {det_line}")
            lines.append('')

    return Response(
        '\n'.join(lines) + '\n',
        mimetype='text/plain; charset=utf-8',
        headers={'Content-Disposition': f'attachment; filename="system_logs_{file_tag}.{ext}"'},
    )


@system_logs_bp.route('/client-error', methods=['POST'])
def report_client_error():
    """Capture uncaught browser JavaScript errors or promise rejections into system_logs."""
    if 'user_id' not in session:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}
    msg = str(data.get('message') or 'Frontend runtime error').strip()
    if not msg:
        return jsonify({'success': True})
    level = str(data.get('level') or 'ERROR').upper()
    if level not in ('CRITICAL', 'ERROR', 'WARNING', 'INFO'):
        level = 'ERROR'
    record_system_log(
        message=msg[:1500],
        level=level,
        source='frontend',
        category=str(data.get('category') or 'js_error')[:60],
        details=str(data.get('stack') or data.get('details') or '')[:8000],
        path=str(data.get('page_url') or request.path or '')[:300],
    )
    return jsonify({'success': True}), 201


@system_logs_bp.route('/clear', methods=['DELETE'])
def clear_system_logs():
    _bind_lab()
    if not is_session_master():
        return jsonify({'error': 'Master authorization required to clear system logs.'}), 403

    older_than_days = request.args.get('older_than_days')
    if older_than_days is not None and str(older_than_days).strip() != '':
        try:
            days = max(1, int(older_than_days))
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid older_than_days value.'}), 400
        cutoff = datetime.utcnow() - timedelta(days=days)
        deleted = SystemLog.query.filter(SystemLog.timestamp < cutoff).delete()
    else:
        deleted = SystemLog.query.delete()
    db.session.commit()

    record_system_log(
        message=f'Master cleared {deleted} system log entries.',
        level='INFO',
        source='system',
        category='maintenance',
    )
    return jsonify({'success': True, 'deleted': int(deleted)})
