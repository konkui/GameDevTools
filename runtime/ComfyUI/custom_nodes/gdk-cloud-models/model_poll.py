"""Poll a submitted model job. Never repeat the submission or send credentials off-origin."""
import json
import re
import time
from urllib.parse import urlsplit, urlunsplit

from .cloud_io import request_bytes


def _lookup(value, path):
    for segment in path[1:].split('/'):
        key = segment.replace('~1', '/').replace('~0', '~')
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and re.fullmatch(r'0|[1-9][0-9]{0,7}', key) and int(key) < len(value):
            value = value[int(key)]
        else:
            raise RuntimeError('Model poll: missing expected job ID or state.')
    return value


def validate_poll(poll):
    required = {'idPath', 'path', 'statusPath', 'success', 'failure'}
    if not isinstance(poll, dict) or not required <= poll.keys() <= required | {'intervalSeconds', 'maxAttempts'}:
        raise ValueError('Invalid model poll configuration fields.')
    for key in ('idPath', 'statusPath'):
        if not isinstance(poll[key], str) or not poll[key].startswith('/') or len(poll[key]) > 256 or re.search(r'~(?![01])', poll[key]):
            raise ValueError('Invalid JSON Pointer in model poll configuration.')
    path = poll['path']
    if (not isinstance(path, str) or len(path) > 512 or path.count('{id}') != 1 or
            not re.fullmatch(r'/(?:[A-Za-z0-9._~-]+/)*\{id\}(?:/[A-Za-z0-9._~-]+)*', path) or
            any(p in ('.', '..') for p in path.split('/'))):
        raise ValueError('Model polling requires a same-origin absolute path with a single {id} segment.')
    for key in ('success', 'failure'):
        states = poll[key]
        if (not isinstance(states, list) or not 1 <= len(states) <= 16 or
                any(not isinstance(s, str) or not 1 <= len(s) <= 64 for s in states)):
            raise ValueError('Model poll success/failure must be nonempty lists of status strings.')
    if set(poll['success']) & set(poll['failure']):
        raise ValueError('Model poll success and failure statuses must be disjoint.')
    for key, default, maximum in [('intervalSeconds', 2, 30), ('maxAttempts', 60, 120)]:
        n = poll.get(key, default)
        if type(n) is not int or not 1 <= n <= maximum:
            raise ValueError('Model polling interval or attempt limit is out of bounds.')


def finish_job(first_result, poll, *, headers, endpoint):
    validate_poll(poll)
    job_id = _lookup(first_result, poll['idPath'])
    if type(job_id) not in (int, str) or not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9._~-]{0,255}', str(job_id)):
        raise RuntimeError('Model poll: invalid job ID; no status request was sent.')
    base = urlsplit(endpoint)
    url = urlunsplit((base.scheme, base.netloc, poll['path'].replace('{id}', str(job_id)), '', ''))
    deadline = time.monotonic() + 240
    for index in range(poll.get('maxAttempts', 60)):
        if index:
            remaining = deadline - time.monotonic()
            if remaining <= poll.get('intervalSeconds', 2):
                break
            time.sleep(poll.get('intervalSeconds', 2))
        remaining = int(deadline - time.monotonic())
        if remaining < 1:
            break
        raw = request_bytes('Model poll (job already submitted)', 'GET', url, headers=headers,
                            limit=24 * 1024 * 1024, timeout=min(remaining, 30))
        try:
            result = json.loads(raw)
        except (ValueError, RecursionError):
            raise RuntimeError('Model poll: invalid JSON status response; check the existing job.') from None
        status = _lookup(result, poll['statusPath'])
        if not isinstance(status, str):
            raise RuntimeError('Model poll: expected a string job status.')
        if status in poll['success']:
            return result
        if status in poll['failure']:
            raise RuntimeError('Model provider reported a failed job; no resubmission was made.')
    raise RuntimeError('Model job still pending or polling timed out; check provider history before submitting again.')
