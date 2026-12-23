import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'files.py')


def run(*args):
    return subprocess.run([sys.executable, '-I', SCRIPT, *args], capture_output=True, check=True).stdout.decode('utf-8')


class Files(unittest.TestCase):
    def test_find_tail_head(self):
        with tempfile.TemporaryDirectory() as top:
            os.mkdir(os.path.join(top, 'one'))
            path = os.path.join(top, 'one', 'abc.jsonl')
            with open(path, 'wb') as file:
                file.write('first ✓\nsecond\n'.encode('utf-8'))
            self.assertEqual(run('find', top, '-maxdepth', '2', '-name', 'abc.jsonl').strip(), path.replace(os.sep, '/'))
            self.assertEqual(run('find', top + '/one', '-name', '*.jsonl', '-mmin', '-2').strip(), path.replace(os.sep, '/'))
            self.assertEqual(run('find', top + '/none', '-name', '*.jsonl'), '')
            self.assertEqual(run('head', '-n', '1', path), 'first ✓\n')
            self.assertEqual(run('tail', '-c', '7', path), 'second\n')


if __name__ == '__main__':
    unittest.main()
