"""Read and control the configured experiment console backend without its HTTP UI."""
import contextlib
import json
import math
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


class BridgeError(Exception):
    pass


def number(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def text(value, limit=480):
    return value[:limit] if isinstance(value, str) else ''


def timestamp(value):
    return value if isinstance(value, str) and value else None


def time_seconds(value):
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()
    except (TypeError, AttributeError, ValueError, OverflowError):
        return 0


def times(raw):
    return {
        'registeredAt': timestamp(raw.get('registered_at')),
        'startedAt': timestamp(raw.get('started_at')),
        'trainingAt': timestamp(raw.get('formal_training_started_at')),
        'endedAt': timestamp(raw.get('ended_at')),
    }


def execution_phases(raw, timeline):
    stages = timeline.get('subtasks') or []
    terminal = raw.get('status')
    phases = []
    for stage in stages:
        start = timestamp(stage.get('started_at'))
        if not start:
            continue
        end = timestamp(stage.get('ended_at'))
        code = number(stage.get('exit_code'))
        name = text(stage.get('purpose') or stage.get('job') or 'Execution', 160)
        reference = str(stage.get('job') or '') + ' ' + name
        resumed = bool(re.search(r'\b(?:resum\w*|continuation|restor\w*)\b|续训|恢复', reference.replace('_', ' '), re.I))
        failed = (code is not None and code != 0) or (not end and terminal in ('FAILED', 'INTERRUPTED', 'CANCELLED'))
        state = 'interrupted' if failed else 'resumed' if resumed else 'complete' if code == 0 else 'recorded' if end else 'running'
        if not end and terminal not in ('RUNNING', 'STARTING'):
            end = timestamp(timeline.get('ended_at')) if failed else None
            if not failed and not resumed:
                state = 'recorded'
        phases.append({'name': name, 'from': start, 'to': end, 'status': state, 'code': code})
    if not phases and timestamp(timeline.get('started_at')):
        state = 'complete' if terminal == 'COMPLETE' else 'running' if terminal == 'RUNNING' else 'recorded'
        if terminal in ('FAILED', 'INTERRUPTED', 'CANCELLED'):
            state = 'interrupted'
        phases.append({'name': 'Execution', 'from': timeline['started_at'], 'to': timestamp(timeline.get('ended_at')),
                       'status': state, 'code': None})
    return phases


def identity(raw, job_id, provider, timeline):
    spec = raw.get('spec') or {}
    return {
        'id': text(job_id, 128), 'provider': text(provider, 80),
        'title': text(spec.get('title') or spec.get('label'), 100).strip() or text(job_id, 128),
        'taskType': 'smac-training' if spec.get('map') or spec.get('algorithm') else text(spec.get('taskType'), 40) or 'general',
        'map': text(spec.get('map'), 90), 'algorithm': text(spec.get('algorithm'), 40),
        'label': text(spec.get('label'), 100), 'status': text(raw.get('status'), 60) or 'UNKNOWN',
        'times': times(timeline), 'phases': execution_phases(raw, timeline),
    }


def job_summary(console, job, archived, source_key):
    spec = job.get('spec') or {}
    state = job.get('state') or {}
    active = state.get('active_job') or {}
    gpu = number(active.get('gpu'))
    device = ('GPU ' + str(gpu)) if gpu is not None else text(job.get('device'), 40)
    progress = []
    for run in job.get('training') or []:
        steps = number(run.get('total_env_steps'))
        if steps is None or steps < 0:
            continue
        checkpoint = run.get('checkpoint') or {}
        progress.append({
            'seed': text(str(run.get('seed') or run.get('variant') or ''), 90),
            'steps': steps, 'target': number(run.get('planned_env_steps')) or number(spec.get('steps')),
            'checkpoint': number(checkpoint.get('total_env_steps')) or number(checkpoint.get('steps')),
        })
    return {
        **identity(job, job['id'], console.job_provider(job), console.timeline(job)),
        'archived': console.record_id(source_key, job) in archived, 'mode': text(spec.get('mode'), 60),
        'seeds': [s for s in spec.get('seeds', []) if type(s) is int],
        'phase': text(job.get('phase_label') or job.get('current_stage') or active.get('job') or state.get('status'), 200),
        'device': device, 'directory': text(job.get('directory'), 420), 'error': text(job.get('error') or state.get('error'), 480),
        'progress': progress,
        'qualification': [{'wins': q['wins'], 'episodes': q['episodes'],
                           'passed': q['passed'] if isinstance(q.get('passed'), bool) else None}
                          for q in job.get('qualification') or []
                          if number(q.get('wins')) is not None and number(q.get('episodes')) is not None and q['episodes'] > 0],
    }


def archive_summary(record):
    return {
        **identity(record, record['job_id'], record['provider'], record['timeline']),
        'recordId': record['id'], 'archived': record['archived'], 'archivedAt': timestamp(record.get('archived_at')),
        'events': [{'action': event['action'], 'at': event['at'], 'actor': text(event.get('actor'), 128),
                    'note': text(event.get('note'), 240)} for event in record['events']],
    }


def resource_summary(console, remote, connected):
    raw = remote.get('resources') or {}
    advice = console.assess_resources(raw, connected=connected)
    cpu = raw.get('cpu') or {}
    cpu_tone = advice['cpu']['tone']
    gpu_advice = {g['index']: g['tone'] for g in advice['gpus']}
    assignment = raw.get('platform_gpu_assignments') or {}
    age = datetime.now(timezone.utc).timestamp() - time_seconds(assignment.get('checked_at'))
    owners = {}
    if connected and -30 <= age <= 90:
        for item in assignment.get('items') or []:
            if item.get('verified'):
                label = ' '.join(filter(None, [text(item.get('map'), 70), text(item.get('algorithm'), 40).upper()]))
                if label:
                    owners.setdefault(item['gpu_index'], []).append(label)

    def storage(tone, free, total):
        return {'free': number(free), 'total': number(total), 'tone': tone}

    gpus = []
    for gpu in raw.get('gpus') or []:
        index = gpu['index']
        tone = gpu_advice.get(index, 'unknown')
        gpus.append({'index': index, 'utilization': number(gpu.get('utilization')), 'usedMiB': number(gpu.get('used_mib')),
                     'totalMiB': number(gpu.get('total_mib')), 'tone': tone, 'owners': owners.get(index, [])})
    memory = raw.get('memory') or {}
    sampled = time_seconds(raw.get('checked_at'))
    current_free = advice['available_gpus'] if advice['gpu_tone'] != 'unknown' else None
    last_free = current_free
    if current_free is None and sampled and gpus:
        # Recover the count at the time of the sample for display. Dispatch still uses current_free.
        last_advice = console.assess_resources(raw, connected=True, now=datetime.fromtimestamp(sampled, timezone.utc))
        if last_advice['gpu_tone'] != 'unknown':
            last_free = last_advice['available_gpus']
    return {
        'cpu': {'value': number(cpu.get('utilization_percent')), 'threads': number(cpu.get('logical_cpus') or raw.get('cpu_threads')),
                'iowait': number(cpu.get('iowait_percent')), 'checkedAt': timestamp(cpu.get('checked_at')), 'tone': cpu_tone},
        'memory': storage(advice['memory_tone'], memory.get('MemAvailable'), memory.get('MemTotal')),
        'disk': storage(advice['disk_tone'], raw.get('disk_free_bytes'), raw.get('disk_total_bytes')),
        'gpuTone': advice['gpu_tone'], 'availableGpus': current_free, 'lastAvailableGpus': last_free,
        'checkedAt': timestamp(raw.get('checked_at')), 'gpus': gpus,
    }


def overview(console, instance, cache, failed_at, issue=None):
    remote = cache.get('remote') or {}
    success = time_seconds(cache.get('last_success') or remote.get('checked_at'))
    age = datetime.now(timezone.utc).timestamp() - success
    offline = bool(issue) or (bool(failed_at) and failed_at / 1000 >= success)
    connected = not offline and 0 <= age <= 120
    source_key = instance.archive_source_key(remote)
    archive = instance.archives.list()
    archived = {row['id'] for row in archive if row['archived']}
    scheduler = remote.get('scheduler') or {}
    profiles = (remote.get('catalog') or {}).get('profiles') or {}
    return {
        'connection': 'offline' if offline else 'online' if connected else 'cached',
        'observedAt': timestamp(cache.get('last_success') or remote.get('checked_at')),
        'issue': issue,
        'scheduler': {
            'status': text(scheduler.get('status'), 60) or 'UNKNOWN', 'next': timestamp(scheduler.get('next_id')),
            'verified': scheduler.get('identity_verified') if connected else None, 'paused': bool(remote.get('paused')),
            'managed': bool(remote.get('dispatch_managed_by_native')), 'workers': number(scheduler.get('max_workers')),
        },
        'resources': resource_summary(console, remote, connected),
        'jobs': [job_summary(console, job, archived, source_key) for job in remote.get('jobs') or []],
        'archives': [archive_summary(row) for row in archive],
        'events': [{'at': event['time'], 'jobId': text(event.get('job_id'), 128), 'kind': text(event.get('kind'), 70)}
                   for event in (remote.get('events') or [])[:15] if timestamp(event.get('time'))],
        'profiles': {name: {'epochs': number(p.get('ppo_epoch')), 'miniBatches': number(p.get('num_mini_batch')),
                            'rolloutThreads': number(p.get('n_rollout_threads')), 'episodeLength': number(p.get('episode_length'))}
                     for name, p in profiles.items()},
    }


def request_issue(error):
    message = str(error).lower()
    if isinstance(error, subprocess.TimeoutExpired) or 'timed out' in message:
        return 'The SSH check timed out.'
    if 'permission denied' in message or 'host key verification' in message:
        return 'The SSH session could not be authenticated.'
    return 'The experiment server could not be sampled over SSH.'


def safe_write_error(error):
    message = str(error)
    if '已有未完成任务' in message or 'unfinished job' in message.lower():
        return 'An unfinished job already exists for this map and algorithm.'
    if '旧平台新增任务' in message:
        return 'An independent controller is managing dispatch.'
    if '只能取消' in message or 'Only queued jobs' in message:
        return 'Only queued jobs can be cancelled.'
    if 'Job not found' in message or 'Archive record not found' in message:
        return 'The experiment record could not be found.'
    if 'Request ID already used' in message or 'Job directory already exists' in message:
        return 'This request ID already belongs to another job.'
    if isinstance(error, subprocess.TimeoutExpired) or re.search(r'timed out|connection (?:reset|closed)', message.lower()):
        return 'The server acknowledgement was not received. Check the queue before retrying.'
    return 'The experiment backend rejected or could not complete this action.'


def invoke(directory, action, payload):
    root = Path(directory).resolve(strict=True)
    if not (root / 'server.py').is_file() or not (root / 'archive_store.py').is_file():
        raise BridgeError('The experiment console directory is unavailable.')
    sys.path.insert(0, str(root))
    import server as console

    instance = console.Console()
    cache_path = console.STATE / 'last_snapshot.json'
    cache = console.read(cache_path, {'remote': None})
    if not isinstance(cache, dict):
        cache = {'remote': None}
    failed_at = payload.get('failedAt') or 0
    issue = None
    if action == 'refresh':
        try:
            remote = instance.remote.command('snapshot')
        except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            issue = request_issue(error)
        else:
            checked = remote.get('checked_at')
            instance.archives.observe(instance.archive_source_key(remote), remote.get('jobs') or [], checked,
                                      stale=(remote.get('scheduler') or {}).get('identity_verified') is False)
            cache = {'remote': remote, 'connection': 'online', 'stale': False,
                     'last_success': console.stamp(), 'error': None}
            console.atomic(cache_path, cache)
            failed_at = 0
    if action in ('status', 'refresh'):
        return overview(console, instance, cache, failed_at, issue)

    try:
        if action == 'archive':
            instance.cache = dict(cache, stale=(datetime.now(timezone.utc).timestamp() - time_seconds(cache.get('last_success'))) > 120
                                  or failed_at / 1000 >= time_seconds(cache.get('last_success')))
            result = instance.archive_job({'job_id': payload['id'], 'provider': payload['provider'],
                                           'source': 'web_ui', 'actor': 'White Night City'})
            return {'id': result['job_id']}
        if action == 'restore':
            result = instance.archives.restore(payload['id'], {'source': 'web_ui', 'actor': 'White Night City'})
            return {'id': result['job_id']}
        if action == 'submit':
            result = instance.remote.command('submit', payload)
            return {'id': result['id'], 'status': result['status']}
        if action == 'control':
            instance.remote.command('control', payload)
            return {'ok': True}
    except (ValueError, KeyError, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise BridgeError(safe_write_error(error)) from error
    raise BridgeError('Unsupported experiment action.')


def main():
    try:
        _, directory, action = sys.argv
        raw = json.load(sys.stdin)
        with contextlib.redirect_stdout(sys.stderr):
            result = invoke(directory, action, raw)
        print(json.dumps({'value': result}, allow_nan=False))
    except BridgeError as error:
        print(json.dumps({'error': str(error)}))
    except Exception:
        print(json.dumps({'error': 'The configured experiment backend could not be read.'}))


if __name__ == '__main__':
    main()
