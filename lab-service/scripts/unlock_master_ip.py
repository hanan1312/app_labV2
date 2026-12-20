#!/usr/bin/env python3
"""Emergency CLI recovery tool for Master IP Lock (e.g. after router restart / dynamic IP change).

Usage (from lab-service/):
  ./lab_app/bin/python scripts/unlock_master_ip.py                 # Disable Master IP Lock & clear bound IP
  ./lab_app/bin/python scripts/unlock_master_ip.py --rebind        # Keep lock ON, clear bound IP so next Master login re-binds
  ./lab_app/bin/python scripts/unlock_master_ip.py --allow 1.2.3.4 # Add a new IP or CIDR (e.g. 41.45.0.0/16) to allowed list
"""

import argparse
import os
import sqlite3
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DB_PATH = os.path.join(BASE_DIR, 'database', 'app.db')


def main():
    parser = argparse.ArgumentParser(description='Recover or update Master IP Lock in lab-service/database/app.db')
    parser.add_argument('--rebind', action='store_true', help='Clear master_bound_ip so next Master login captures the new IP')
    parser.add_argument('--allow', metavar='IP_OR_CIDR', help='Add an IP address or CIDR range to master_allowed_ips and switch to allowed_list mode')
    parser.add_argument('--db', default=DB_PATH, help=f'Path to SQLite database (default: {DB_PATH})')
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f'ERROR: Database not found at {args.db}', file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(args.db)
    cur = conn.cursor()
    cur.execute('SELECT id, master_ip_lock_enabled, master_ip_lock_mode, master_bound_ip, master_allowed_ips FROM lab_config LIMIT 1')
    row = cur.fetchone()
    if not row:
        print('No lab_config row found — nothing to unlock.')
        return

    row_id, enabled, mode, bound_ip, allowed_ips = row
    if args.allow:
        entries = [x.strip() for x in (allowed_ips or '').replace('\n', ',').split(',') if x.strip()]
        new_ip = args.allow.strip()
        if new_ip not in entries:
            entries.append(new_ip)
        updated_list = ', '.join(entries)
        cur.execute(
            'UPDATE lab_config SET master_ip_lock_mode = ?, master_allowed_ips = ? WHERE id = ?',
            ('allowed_list', updated_list, row_id),
        )
        conn.commit()
        print(f'Added {new_ip} to master_allowed_ips (allowed_list mode): {updated_list}')
    elif args.rebind:
        cur.execute(
            'UPDATE lab_config SET master_ip_lock_mode = ?, master_bound_ip = ? WHERE id = ?',
            ('first_ip', '', row_id),
        )
        conn.commit()
        print('Cleared master_bound_ip. Your next Master login will bind your new IP automatically.')
    else:
        cur.execute(
            'UPDATE lab_config SET master_ip_lock_enabled = 0, master_bound_ip = ? WHERE id = ?',
            ('', row_id),
        )
        conn.commit()
        print(f'Master IP Lock DISABLED and bound IP ({bound_ip or "none"}) cleared. You can now log in as Master.')

    conn.close()


if __name__ == '__main__':
    main()
