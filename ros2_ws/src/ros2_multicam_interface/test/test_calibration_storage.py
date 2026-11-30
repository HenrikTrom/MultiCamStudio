#!/usr/bin/env python3
"""Legacy layout migration preserves history and repairs saved paths."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from migrate_calibration_layout import migrate


class StorageTests(unittest.TestCase):
    def test_history_duplicates_paths_and_idempotency(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            session = root / 'calibration' / '2026-11-30-09-49-57'
            (session / 'logs').mkdir(parents=True)
            latest = {'timestamp': '2026-11-30_09:51:05', 'CAMERAS': [{'SerialNumber': '101'}]}
            (session / 'logs' / 'Calibration640x480.json').write_text(json.dumps(latest))
            legacy = root / 'logs'
            (legacy / 'archive').mkdir(parents=True)
            (legacy / 'Calibration640x480.json').write_text(json.dumps(latest, indent=4))
            old = {'timestamp': '2026-10-06_17:21:09', 'CAMERAS': [{'SerialNumber': '202'}]}
            (legacy / '_2026-10-06_17:21:09_640x480.json').write_text(json.dumps(old))
            (legacy / 'archive' / 'copy-Calibration640x480.json').write_text(json.dumps(old, indent=4))
            (legacy / '.gitignore').write_text('_*.json')
            pointer = root / 'calibration' / 'latest.json'
            pointer.write_text(json.dumps({'calibration': '/home/docker/workspace/data/calibration/2026-11-30-09-49-57/logs/Calibration640x480.json'}))
            (session / 'settings.json').write_text(json.dumps({'savedir': str(session / 'logs')}))
            migrate(root)
            self.assertFalse(legacy.exists())
            self.assertFalse((session / 'logs').exists())
            self.assertEqual(json.loads((session / 'Calibration640x480.json').read_text()), latest)
            self.assertEqual(json.loads((root / 'calibration/2026-10-06-17-21-09/Calibration640x480.json').read_text()), old)
            self.assertEqual(json.loads(pointer.read_text())['calibration'],
                             '/home/docker/workspace/data/calibration/2026-11-30-09-49-57/Calibration640x480.json')
            self.assertEqual(json.loads((session / 'settings.json').read_text())['savedir'], str(session))
            before = {str(path.relative_to(root)): path.read_bytes() for path in root.rglob('*.json')}
            migrate(root)
            self.assertEqual(before, {str(path.relative_to(root)): path.read_bytes() for path in root.rglob('*.json')})


if __name__ == '__main__':
    unittest.main()
