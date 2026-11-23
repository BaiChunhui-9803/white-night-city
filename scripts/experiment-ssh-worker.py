"""A Linux SSH endpoint for registered experiment launchers. No shell evaluates task input."""
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


MAPS = {'1c3s5z', 'MMM', '3s5z', '3s5z_vs_3s6z', '2s3z', 'MMM2'}
ALGORITHMS = {'mappo', 'rmappo'}
MODES = {'qualify_or_train', 'qualify_only', 'train'}
ACTIVE = ('STARTING', 'RUNNING')
GIB = 1024 ** 3


def stamp():
    return datetime.now(timezone.utc).isoformat()


def launcher_argv(recipe):
    argv = recipe.get('argv')
    if not isinstance(argv, list) or not argv or not all(isinstance(arg, str) and arg for arg in argv):
        raise ValueError('Invalid launcher arguments')
    if not Path(argv[0]).is_absolute() or not Path(argv[0]).is_file():
        raise ValueError('The launcher executable must be an existing absolute path')
    return argv


def task_schema(kind, task):
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}', kind) or kind == 'smac-training' or not isinstance(task, dict):
        raise ValueError('Invalid registered task type')
    label = task.get('label', kind)
    fields = task.get('fields', [])
    if not isinstance(label, str) or not label.strip() or len(label) > 80 or not isinstance(fields, list) or len(fields) > 12:
        raise ValueError('Invalid task label or fields')
    if kind == 'general' and fields:
        raise ValueError('The general task type has no required parameters')
    clean = []
    used = set()
    for field in fields:
        key = field.get('key')
        title = field.get('label')
        entry_type = field.get('type')
        if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,39}', key) or key in used:
            raise ValueError('Invalid task parameter key')
        if not isinstance(title, str) or not title.strip() or len(title) > 80 or entry_type not in ('text', 'integer', 'number', 'boolean', 'choice'):
            raise ValueError('Invalid task parameter label or type')
        used.add(key)
        entry = {'key': key, 'label': title, 'type': entry_type, 'required': field.get('required') is True}
        for limit in ('min', 'max'):
            if limit in field:
                value = field[limit]
                if type(value) not in (int, float) or not math.isfinite(value):
                    raise ValueError('Invalid numeric range')
                entry[limit] = value
        if 'min' in entry and 'max' in entry and entry['max'] < entry['min']:
            raise ValueError('Invalid numeric range')
        if entry_type == 'choice':
            choices = field.get('choices')
            if not isinstance(choices, list) or not 1 <= len(choices) <= 24 or any(not isinstance(v, str) or not v or len(v) > 100 for v in choices) or len(set(choices)) != len(choices):
                raise ValueError('Invalid task parameter choices')
            entry['choices'] = choices
        clean.append(entry)
    return {'id': kind, 'label': label, 'fields': clean}


def config(path):
    value = json.loads(Path(path).read_text(encoding='utf-8'))
    directory = Path(value['directory'])
    if not directory.is_absolute() or value['device'] not in ('cpu', 'gpu'):
        raise ValueError('Expected an absolute working directory and a CPU or GPU device')
    slots = value.get('slots', 1)
    if type(slots) is not int or slots < 1:
        raise ValueError('Use a positive worker slot count')
    value['slots'] = slots
    for key in ('minMemoryGiB', 'minDiskGiB', 'maxCpuPercent'):
        limit = value.get(key)
        if limit is not None and (type(limit) not in (int, float) or not math.isfinite(limit) or limit < 0):
            raise ValueError('Resource limits must be non-negative numbers')
    recipes = value.get('recipes', {})
    for algorithm, recipe in recipes.items():
        modes = recipe.get('modes', ['train'])
        maps = recipe.get('maps', sorted(MAPS))
        if algorithm not in ALGORITHMS:
            raise ValueError('Invalid SMAC algorithm')
        launcher_argv(recipe)
        if not isinstance(modes, list) or not modes or not set(modes) <= MODES:
            raise ValueError('Invalid recipe modes')
        if not isinstance(maps, list) or not maps or not set(maps) <= MAPS:
            raise ValueError('Invalid recipe maps')
        recipe.update(modes=modes, maps=maps)
    value['recipes'] = recipes
    tasks = value.get('tasks', {})
    value['tasks'] = {kind: {'schema': task_schema(kind, task), 'argv': launcher_argv(task)} for kind, task in tasks.items()}
    directory.mkdir(parents=True, exist_ok=True)
    value['directory'] = directory
    return value


def connect(settings):
    db = sqlite3.connect(settings['directory'] / 'jobs.sqlite3', timeout=12)
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, spec TEXT NOT NULL, status TEXT NOT NULL,
            created INTEGER NOT NULL, registered TEXT NOT NULL, started TEXT, ended TEXT,
            gpu INTEGER, pid INTEGER, identity TEXT, launcher_pid INTEGER, launcher_identity TEXT,
            note TEXT NOT NULL DEFAULT '', exit_code INTEGER
        );
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    db.execute("INSERT OR IGNORE INTO metadata VALUES ('instance',?)", (uuid.uuid4().hex,))
    db.commit()
    return db


def process_identity(pid):
    if not pid or os.name != 'posix':
        return None
    try:
        fields = Path('/proc/{}/stat'.format(pid)).read_text().rsplit(')', 1)[1].split()
        if fields[0] == 'Z':
            return None
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        return boot + ':' + fields[19]
    except (OSError, IndexError):
        return None


def check_workers(db):
    for row in db.execute("SELECT id,status,created,pid,identity,launcher_pid,launcher_identity FROM jobs WHERE status IN ('STARTING','RUNNING')").fetchall():
        if row['status'] == 'STARTING' and time.time() - row['created'] > 75:
            db.execute("UPDATE jobs SET status='NEEDS_REVIEW', ended=?, note=? WHERE id=? AND status='STARTING'",
                       (stamp(), 'The registered launcher did not start.', row['id']))
        if row['status'] == 'RUNNING' and row['identity'] and process_identity(row['pid']) != row['identity']:
            if row['launcher_identity'] and process_identity(row['launcher_pid']) == row['launcher_identity']:
                db.execute("UPDATE jobs SET note=? WHERE id=?", ('Launcher is running without its original supervisor.', row['id']))
            else:
                db.execute("UPDATE jobs SET status='INTERRUPTED', ended=?, note=? WHERE id=? AND status='RUNNING'",
                           (stamp(), 'The recorded supervisor is no longer running. End marks the time of detection.', row['id']))


def cpu_reading():
    def read():
        values = [int(v) for v in Path('/proc/stat').read_text().splitlines()[0].split()[1:9]]
        return sum(values), values[3], values[4]
    try:
        first = read()
        time.sleep(.15)
        second = read()
        total, idle, wait = [b - a for a, b in zip(first, second)]
        if total > 0:
            return 100 * (total - idle - wait) / total, 100 * wait / total
    except (OSError, IndexError, ValueError):
        pass
    return None, None


def system_memory():
    try:
        fields = {line.split(':')[0]: int(line.split()[1]) * 1024
                  for line in Path('/proc/meminfo').read_text().splitlines()
                  if line.startswith(('MemTotal:', 'MemAvailable:'))}
        return fields.get('MemAvailable'), fields.get('MemTotal')
    except (OSError, ValueError, IndexError):
        return None, None


def gpu_readings(reserved):
    try:
        stats = subprocess.run(['nvidia-smi', '--query-gpu=index,uuid,utilization.gpu,memory.used,memory.total',
                                '--format=csv,noheader,nounits'], check=True, capture_output=True, text=True, timeout=6).stdout
        busy = subprocess.run(['nvidia-smi', '--query-compute-apps=gpu_uuid', '--format=csv,noheader'],
                              check=True, capture_output=True, text=True, timeout=6).stdout.splitlines()
        occupied = {value.strip() for value in busy if value.strip().startswith('GPU-')}
        rows = []
        for line in stats.splitlines():
            index, identity, utilization, used, total = [part.strip() for part in line.split(',')]
            index, utilization, used, total = int(index), float(utilization), int(used), int(total)
            idle = index not in reserved and identity not in occupied and used < 500 and utilization <= 10
            rows.append({'index': index, 'utilization': utilization, 'usedMiB': used, 'totalMiB': total,
                         'tone': 'green' if idle else 'red', 'owners': reserved.get(index, [])})
        return rows
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def resources(settings, jobs):
    utilization, iowait = cpu_reading()
    free, total = system_memory()
    disk = shutil.disk_usage(settings['directory'])
    active = [row for row in jobs if row['status'] in ACTIVE]
    reserved = {row['gpu']: [row['id']] for row in active if row['gpu'] is not None}
    gpus = gpu_readings(reserved) if settings['device'] == 'gpu' else []
    available = sum(gpu['tone'] == 'green' for gpu in gpus)
    limit = settings.get('maxCpuPercent')
    memory_limit = settings.get('minMemoryGiB')
    disk_limit = settings.get('minDiskGiB')
    cpu_ok = limit is None or utilization is not None and utilization <= limit
    memory_ok = memory_limit is None or free is not None and free >= memory_limit * GIB
    disk_ok = disk_limit is None or disk.free >= disk_limit * GIB
    ready = len(active) < settings['slots'] and cpu_ok and memory_ok and disk_ok and (settings['device'] == 'cpu' or available > 0)

    def tone(measurement, okay):
        return 'unknown' if measurement is None else 'green' if okay else 'red'

    checked = stamp()
    return ready, {
        'cpu': {'value': utilization, 'threads': os.cpu_count(), 'iowait': iowait, 'checkedAt': checked, 'tone': tone(utilization, cpu_ok)},
        'memory': {'free': free, 'total': total, 'tone': tone(free, memory_ok)},
        'disk': {'free': disk.free, 'total': disk.total, 'tone': tone(disk.free, disk_ok)},
        'gpuTone': ('green' if available else 'red') if gpus else 'unknown',
        'availableGpus': available if gpus else None, 'checkedAt': checked, 'gpus': gpus,
    }


def validated(raw):
    if not isinstance(raw, dict):
        raise ValueError('Expected a registered experiment')
    job_id = raw.get('id')
    if not isinstance(job_id, str) or not re.fullmatch(r'wnc_[a-f0-9]{32}', job_id):
        raise ValueError('Invalid job ID')
    if 'taskType' in raw:
        kind, title = raw.get('taskType'), raw.get('title')
        notes, parameters = raw.get('notes', ''), raw.get('parameters', {})
        if not isinstance(kind, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}', kind) or kind == 'smac-training':
            raise ValueError('Invalid task type')
        if not isinstance(title, str) or not title.strip() or len(title.strip()) > 100 or not isinstance(notes, str) or len(notes) > 1000:
            raise ValueError('Invalid task name or notes')
        if not isinstance(parameters, dict):
            raise ValueError('Invalid task parameters')
        return {'id': job_id, 'title': title.strip(), 'taskType': kind, 'notes': notes.strip(), 'parameters': parameters}
    spec = {key: raw.get(key) for key in ('id', 'map', 'algorithm', 'mode', 'seeds', 'steps', 'label', 'allow_mmm2_training')}
    if spec['map'] not in MAPS or spec['algorithm'] not in ALGORITHMS or spec['mode'] not in MODES:
        raise ValueError('Invalid experiment settings')
    seeds = spec['seeds']
    if not isinstance(seeds, list) or not seeds or any(type(seed) is not int or seed not in (1, 2, 3) for seed in seeds) or len(set(seeds)) != len(seeds):
        raise ValueError('Invalid seed list')
    if type(spec['steps']) is not int or not 9600 <= spec['steps'] <= 20_000_000 or spec['steps'] % 3200:
        raise ValueError('Invalid step budget')
    if not isinstance(spec['label'], str) or len(spec['label']) > 100:
        raise ValueError('Invalid label')
    if spec['map'] == 'MMM2' and spec['mode'] != 'qualify_only' and spec['allow_mmm2_training'] is not True:
        raise ValueError('Additional MMM2 training budget is required')
    return spec


def recipe_for(settings, spec):
    if 'taskType' not in spec:
        recipe = settings['recipes'].get(spec['algorithm'])
        return recipe if recipe and spec['map'] in recipe['maps'] and spec['mode'] in recipe['modes'] else None
    recipe = settings['tasks'].get(spec['taskType'])
    if not recipe:
        return None
    fields = {field['key']: field for field in recipe['schema']['fields']}
    parameters = spec['parameters']
    if set(parameters) - set(fields):
        return None
    for key, field in fields.items():
        item = parameters.get(key)
        if key not in parameters or item == '':
            if field['required']:
                return None
            continue
        kind = field['type']
        if kind == 'text':
            valid = isinstance(item, str) and len(item) <= 500
        elif kind == 'boolean':
            valid = type(item) is bool
        elif kind == 'choice':
            valid = isinstance(item, str) and item in field['choices']
        else:
            valid = type(item) in (int, float) and math.isfinite(item)
            if valid:
                valid = (kind != 'integer' or type(item) is int and abs(item) <= 9007199254740991) and field.get('min', -math.inf) <= item <= field.get('max', math.inf)
        if not valid:
            return None
    return recipe


def start(settings, config_file, raw):
    spec = validated(raw)
    with closing(connect(settings)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        instance = db.execute("SELECT value FROM metadata WHERE key='instance'").fetchone()[0]
        if raw.get('instance') != instance:
            raise ValueError('This is no longer the originally selected worker instance')
        old = db.execute('SELECT * FROM jobs WHERE id=?', (spec['id'],)).fetchone()
        if old:
            if json.loads(old['spec']) != spec:
                raise ValueError('This job ID is already used by a different request')
            return {'accepted': True, 'id': spec['id'], 'status': old['status']}
        if recipe_for(settings, spec) is None:
            return {'accepted': False, 'message': 'This server has no launcher for the selected task and parameters.'}
        check_workers(db)
        ready, sample = resources(settings, db.execute('SELECT * FROM jobs').fetchall())
        if not ready:
            return {'accepted': False, 'message': 'The server currently has no available worker slot or device.'}
        gpu = next((g['index'] for g in sample['gpus'] if g['tone'] == 'green'), None)
        db.execute("""INSERT INTO jobs (id,spec,status,created,registered,gpu) VALUES (?,?,'STARTING',?,?,?)""",
                   (spec['id'], json.dumps(spec), int(time.time()), stamp(), gpu))

    try:
        subprocess.Popen([sys.executable, '-B', __file__, 'run', config_file, spec['id']],
                         start_new_session=True, cwd=settings['directory'],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        with closing(connect(settings)) as db, db:
            db.execute("UPDATE jobs SET status='NEEDS_REVIEW', ended=?, note=? WHERE id=? AND status='STARTING'",
                       (stamp(), 'Unable to start the registered launcher.', spec['id']))
        return {'accepted': True, 'id': spec['id'], 'status': 'NEEDS_REVIEW'}
    return {'accepted': True, 'id': spec['id'], 'status': 'STARTING'}


def run(settings, job_id):
    folder = settings['directory'] / job_id
    with closing(connect(settings)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT * FROM jobs WHERE id=?', (job_id,)).fetchone()
        if not row or row['status'] != 'STARTING':
            return
        spec = json.loads(row['spec'])
        recipe = recipe_for(settings, spec)
        if not recipe:
            db.execute("UPDATE jobs SET status='NEEDS_REVIEW', ended=?, note=? WHERE id=?",
                       (stamp(), 'The launcher recipe changed before execution.', job_id))
            return
        db.execute("UPDATE jobs SET status='RUNNING', started=?, pid=?, identity=? WHERE id=?",
                   (stamp(), os.getpid(), process_identity(os.getpid()), job_id))

    note, code = '', None
    try:
        folder.mkdir()
        (folder / 'spec.json').write_text(json.dumps(spec, indent=2), encoding='utf-8')
        env = dict(os.environ, WNC_EXPERIMENT_DEVICE=settings['device'], WNC_EXPERIMENT_SPEC=str(folder / 'spec.json'),
                   WNC_EXPERIMENT_PROGRESS=str(folder / 'progress.json'), CUDA_VISIBLE_DEVICES='' if row['gpu'] is None else str(row['gpu']))
        with (folder / 'launcher.log').open('ab') as output:
            with subprocess.Popen(recipe['argv'], cwd=folder, env=env, stdin=subprocess.DEVNULL,
                                  stdout=output, stderr=subprocess.STDOUT) as launcher:
                with closing(connect(settings)) as db, db:
                    db.execute("UPDATE jobs SET launcher_pid=?, launcher_identity=? WHERE id=?",
                               (launcher.pid, process_identity(launcher.pid), job_id))
                code = launcher.wait()
    except OSError:
        note = 'The registered launcher could not execute. Review this job on the server.'
    with closing(connect(settings)) as db, db:
        db.execute("UPDATE jobs SET status=?, ended=?, exit_code=?, note=? WHERE id=?",
                   ('COMPLETE' if code == 0 else 'INTERRUPTED', stamp(), code, note, job_id))


def job_view(settings, row):
    folder = settings['directory'] / row['id']
    spec = json.loads(row['spec'])
    progress = {}
    try:
        progress_path = folder / 'progress.json'
        if progress_path.stat().st_size <= 65536:
            value = json.loads(progress_path.read_text(encoding='utf-8'))
            if isinstance(value, dict):
                progress = value
    except (OSError, ValueError):
        pass
    legacy = 'taskType' not in spec
    steps = progress.get('steps') if legacy else progress.get('completed')
    total = spec.get('steps') if legacy else progress.get('total')
    unit = progress.get('unit')
    unit = 'steps' if legacy else unit[:24] if isinstance(unit, str) and unit.strip() else 'items'
    checkpoint = progress.get('checkpoint')
    phase = progress.get('phase', '')
    resume = progress.get('resumed') is True
    state = row['status']
    phases = []
    if row['started']:
        status = 'interrupted' if state == 'INTERRUPTED' else 'resumed' if resume else 'complete' if state == 'COMPLETE' else 'running'
        phases.append({'name': phase[:160] if isinstance(phase, str) and phase else 'Registered launcher',
                       'from': row['started'], 'to': row['ended'], 'status': status, 'code': row['exit_code']})
    return {
        'id': row['id'], 'provider': 'ssh_worker', 'title': spec.get('title') or spec.get('label') or row['id'],
        'taskType': spec.get('taskType', 'smac-training'), 'notes': spec.get('notes', ''), 'parameters': spec.get('parameters'),
        'map': spec.get('map'), 'algorithm': spec.get('algorithm'), 'label': spec.get('label'),
        'status': state, 'times': {'registeredAt': row['registered'], 'startedAt': row['started'],
                                   'trainingAt': None, 'endedAt': row['ended']},
        'phases': phases, 'archived': False, 'mode': spec.get('mode'), 'phase': phase[:160] if isinstance(phase, str) else '',
        'device': 'GPU ' + str(row['gpu']) if row['gpu'] is not None else settings['device'].upper(), 'directory': str(folder),
        'error': row['note'], 'seeds': spec.get('seeds', []), 'qualification': [],
        'progress': [{'seed': 'Progress', 'steps': steps, 'target': total if type(total) is int and total > 0 else None,
                      'unit': unit, 'checkpoint': checkpoint if type(checkpoint) is int and checkpoint >= 0 else None}]
        if type(steps) is int and steps >= 0 else [],
    }


def snapshot(settings):
    with closing(connect(settings)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        check_workers(db)
        jobs = db.execute('SELECT * FROM jobs ORDER BY created DESC,id').fetchall()
        instance = db.execute("SELECT value FROM metadata WHERE key='instance'").fetchone()[0]
    ready, sample = resources(settings, jobs)
    slots = settings['slots'] - sum(row['status'] in ACTIVE for row in jobs)
    if settings['device'] == 'gpu':
        slots = min(slots, sample['availableGpus'] or 0)
    active = any(row['status'] in ACTIVE for row in jobs)
    return {
        'connection': 'online', 'observedAt': stamp(), 'issue': None, 'instance': instance,
        'admission': {'device': settings['device'], 'available': ready and bool(settings['recipes'] or settings['tasks']),
                      'freeSlots': max(0, slots) if ready else 0,
                      'algorithms': list(settings['recipes']), 'modes': sorted({mode for b in settings['recipes'].values() for mode in b['modes']}),
                      'recipes': [{'algorithm': algorithm, 'modes': recipe['modes'], 'maps': recipe['maps']}
                                  for algorithm, recipe in settings['recipes'].items()],
                      'taskTypes': [task['schema'] for task in settings['tasks'].values()]},
        'scheduler': {'status': 'RUNNING' if active else 'IDLE', 'next': None, 'verified': True,
                      'paused': False, 'managed': False, 'workers': settings['slots']},
        'resources': sample, 'jobs': [job_view(settings, row) for row in jobs], 'archives': [], 'events': [], 'profiles': {},
    }


def main():
    action, config_path = sys.argv[1:3]
    if action == 'probe':
        if config_path not in ('cpu', 'gpu'):
            raise ValueError('Unknown device')
        _, sample = resources({'directory': Path.home(), 'device': config_path, 'slots': 1}, [])
        result = {
            'connection': 'online', 'observedAt': stamp(), 'issue': None,
            'scheduler': {'status': 'MONITORING', 'next': None, 'verified': None, 'paused': False, 'managed': False, 'workers': None},
            'resources': sample, 'jobs': [], 'archives': [], 'events': [], 'profiles': {},
        }
        print(json.dumps({'value': result}, allow_nan=False))
        return
    settings = config(config_path)
    if action == 'run' and re.fullmatch(r'wnc_[a-f0-9]{32}', sys.argv[3]):
        run(settings, sys.argv[3])
        return
    if action == 'snapshot':
        result = snapshot(settings)
    elif action == 'submit':
        result = start(settings, config_path, json.load(sys.stdin))
    else:
        raise ValueError('Unsupported action')
    print(json.dumps({'value': result}, allow_nan=False))


if __name__ == '__main__':
    main()
