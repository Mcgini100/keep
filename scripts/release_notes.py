#!/usr/bin/env python3
"""Prints what changed since the previous release, one bullet per change.

A commit's own bullet points are used when it has them, else its subject.
The app shows these lines in its update sheet.
"""
import re
import subprocess
import sys


def bullets(message: str) -> list[str]:
    lines = message.strip().splitlines()
    if not lines:
        return []
    own = [m.group(1).strip() for line in lines[1:] if (m := re.match(r'[-*] (.+)', line))]
    if own:
        return own
    subject = re.sub(r'^\w+(\([^)]*\))?!?: ', '', lines[0]).strip()
    return [subject[:1].upper() + subject[1:]]


def main() -> None:
    def git(*args: str) -> str:
        return subprocess.run(['git', *args], capture_output=True, text=True, check=True).stdout

    try:
        since = git('describe', '--tags', '--abbrev=0', '--match', 'v1.0.*').strip() + '..HEAD'
        log = git('log', '--no-merges', '--format=%B%x00', since)
    except subprocess.CalledProcessError:
        log = git('log', '-1', '--format=%B%x00')
    seen = dict.fromkeys(b for message in log.split('\0') for b in bullets(message))
    print('\n'.join(f'- {b}' for b in seen) or '- Small fixes')


if __name__ == '__main__':
    sys.exit(main())
