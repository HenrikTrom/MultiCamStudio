#!/usr/bin/env python3
"""Move legacy calibration results into timestamp directories without overwriting data.

Run once with the MCCS data directory as argument. Unique results from data/logs
are retained using the timestamp in their JSON; duplicate results are removed
only after matching their complete parsed contents. Images are never changed.
"""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil


def contents(path):
    return json.dumps(json.loads(path.read_text()), sort_keys=True, separators=(',', ':'))


def migrate(data):
    data = Path(data).resolve()
    root = data / 'calibration'
    root.mkdir(parents=True, exist_ok=True)
    replacements = {}

    def remember(source, destination):
        for prefix in [str(data), '/home/docker/workspace/data']:
            replacements[prefix + '/' + str(source.relative_to(data))] = prefix + '/' + str(destination.relative_to(data))

    def move(source, destination):
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            if contents(source) != contents(destination):
                raise FileExistsError(f'Different calibration already exists: {destination}')
            source.unlink()
        else:
            shutil.move(str(source), str(destination))
        remember(source, destination)
        print(f'{source.relative_to(data)} -> {destination.relative_to(data)}')

    for source in sorted(root.glob('*/logs/Calibration*x*.json')):
        move(source, source.parent.parent / source.name)
    for directory in sorted(root.glob('*/logs')):
        remember(directory, directory.parent)
        if not any(directory.iterdir()):
            directory.rmdir()

    known = {contents(path): path for path in sorted(root.glob('*/Calibration*x*.json'))}
    legacy = data / 'logs'
    for source in sorted(legacy.rglob('*.json')) if legacy.exists() else []:
        value = contents(source)
        if value in known:
            move(source, known[value])
            continue
        document = json.loads(value)
        if not document.get('CAMERAS'):
            raise ValueError(f'Unrecognized file; leaving it untouched: {source}')
        timestamp = datetime.strptime(document['timestamp'], '%Y-%m-%d_%H:%M:%S').strftime('%Y-%m-%d-%H-%M-%S')
        resolution = re.search(r'(\d+x\d+)', source.name)
        if resolution is None:
            raise ValueError(f'Cannot determine calibration resolution: {source}')
        destination = root / timestamp / f'Calibration{resolution[1]}.json'
        if destination.exists() and contents(destination) != value:
            # Preserve both historical versions if their timestamps coincide.
            suffix = hashlib.sha256(source.read_bytes()).hexdigest()[:12]
            destination = destination.with_name(f'Calibration{resolution[1]}-{suffix}.json')
        move(source, destination)
        known[value] = destination

    remember(legacy, root)
    def update(value):
        if isinstance(value, str):
            return replacements.get(value, value)
        if isinstance(value, list):
            return [update(item) for item in value]
        if isinstance(value, dict):
            return {key: update(item) for key, item in value.items()}
        return value

    for path in root.rglob('*.json'):
        original = json.loads(path.read_text())
        changed = update(original)
        if changed != original:
            temporary = path.with_suffix('.migration.tmp')
            temporary.write_text(json.dumps(changed, indent=2) + '\n')
            temporary.replace(path)
    ignored = legacy / '.gitignore'
    if ignored.exists() and ignored.read_text().strip() == '_*.json':
        ignored.unlink()
    if legacy.exists():
        for directory in sorted((path for path in legacy.rglob('*') if path.is_dir()), reverse=True):
            if not any(directory.iterdir()):
                directory.rmdir()
        if not any(legacy.iterdir()):
            legacy.rmdir()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data', type=Path)
    migrate(parser.parse_args().data)
