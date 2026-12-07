"""Exercise the real helper against temporary files and an ephemeral loopback port."""
import http.client
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'vendor/barehands/server.py'
spec = importlib.util.spec_from_file_location('barehands_test_server', SOURCE)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

class HelperTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='jasper-barehands-test-')
        root = Path(cls.temp.name)
        for folder in ['notes', 'media', 'ui', 'state']:
            (root / folder).mkdir()
        (root / 'notes/note.md').write_text('fixture note')
        (root / 'notes/.hidden.md').write_text('hidden fixture')
        (root / 'notes/CLAUDE.md').write_text('instruction fixture')
        (root / 'secret.md').write_text('outside fixture')
        (root / 'notes/escape.md').symlink_to(root / 'secret.md')
        (root / 'media/pixel.png').write_bytes(b'fixture image')
        (root / 'media/escape.png').symlink_to(root / 'secret.md')
        (root / 'ui/stage.html').write_text('fixture stage')
        (root / 'ui/escape.js').symlink_to(root / 'secret.md')
        helper.HERE = root
        helper.STAGE_ROOT = root / 'ui'
        helper.CONFIG = {'orbs': [{'title': 'Fixture', 'kind': 'notes', 'path': str(root / 'notes')}]}
        helper.AUTH_TOKEN = 'offline-fixture-token-' * 3
        helper.ALLOWED_ORIGINS = {'http://127.0.0.1:43194'}
        cls.server = helper.Server(('127.0.0.1', 0), helper.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.temp.cleanup()

    def setUp(self):
        helper._STATE = b'{}'
        helper._STATE_AT = 0
        helper._CMDS.clear()

    def request(self, route, method='GET', body=None, auth=True, **headers):
        if auth:
            headers['Authorization'] = 'Bearer ' + helper.AUTH_TOKEN
        if body is not None and not isinstance(body, str):
            body = json.dumps(body)
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        try:
            conn.request(method, route, body, headers)
            response = conn.getresponse()
            return response.status, dict(response.headers), response.read()
        finally:
            conn.close()

    def test_auth_origin_host_and_preflight(self):
        for route in ['/state', '/config', '/tree', '/props', '/orb', '/note?f=0/note.md', '/media/pixel.png']:
            self.assertEqual(self.request(route, auth=False)[0], 403, route)
        self.assertEqual(self.request('/state', Origin='https://untrusted.invalid')[0], 403)
        self.assertEqual(self.request('/state', Host='attacker.invalid')[0], 403)
        self.assertEqual(self.request('/state', Origin='null')[0], 403)
        self.assertEqual(self.request('/state', Origin='http://127.0.0.1:43194')[1]['Access-Control-Allow-Origin'], 'http://127.0.0.1:43194')
        self.assertEqual(self.request('/state', 'OPTIONS', auth=False, Origin='http://127.0.0.1:43194')[0], 204)
        self.assertEqual(self.request('/state?token=' + helper.AUTH_TOKEN, auth=False)[0], 200)
        self.assertNotIn('Access-Control-Allow-Origin', self.request('/state')[1])

    def test_static_and_note_jails(self):
        self.assertEqual(self.request('/barehands/stage.html', auth=False)[0], 200)
        self.assertEqual(self.request('/barehands/escape.js', auth=False)[0], 404)
        self.assertEqual(self.request('/barehands/../secret.md', auth=False)[0], 404)
        for route in ['/barehands.json', '/server.py', '/notes/note.md', '/note?f=0/../secret.md', '/note?f=0/escape.md', '/note?f=0/.hidden.md', '/note?f=0/CLAUDE.md', '/note?f=-1/note.md', '/media/escape.png', '/media/%2e%2e/secret.md']:
            self.assertEqual(self.request(route)[0], 404, route)
        self.assertEqual(self.request('/note?f=0/note.md')[2], b'fixture note')
        tree = json.loads(self.request('/tree?orb=0')[2])
        self.assertEqual([n['title'] for n in tree['notes']], ['note'])
        self.assertEqual(self.request('/media/pixel.png')[2], b'fixture image')
        self.assertEqual(self.request('/state', 'HEAD')[2], b'')
        self.assertEqual(self.request('/note?f=99/note.md', 'HEAD')[0], 404)

    def test_missing_stage_has_no_public_fallback(self):
        previous = helper.STAGE_ROOT
        helper.STAGE_ROOT = None
        try:
            for route in ['/stage.html', '/barehands/server.py', '/barehands/bin/client.py', '/barehands/vendor/three/build/three.module.js']:
                self.assertEqual(self.request(route, auth=False)[0], 404)
        finally:
            helper.STAGE_ROOT = previous

    def test_state_command_bounds_and_expiry(self):
        self.assertEqual(self.request('/cmd', 'POST', {'a': 'execute_shell'})[0], 400)
        self.assertEqual(self.request('/cmd', 'POST', {'a': 'add_img', 'src': '../secret.md'})[0], 400)
        self.assertEqual(self.request('/cmd', 'POST', {'a': 'add_img', 'src': 'pixel.png'})[0], 204)
        status, _, body = self.request('/state', 'POST', {'items': [{'title': 'fixture'}]})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)[0]['src'], '/media/pixel.png')
        self.assertEqual(json.loads(self.request('/state')[2])['items'][0]['title'], 'fixture')
        self.assertEqual(json.loads(self.request('/state', 'POST', {})[2]), [])
        helper._STATE_AT = time.monotonic() - 31
        self.assertEqual(self.request('/state')[2], b'{}')
        helper._CMDS.extend([{'a': 'clear'}] * 256)
        self.assertEqual(self.request('/cmd', 'POST', {'a': 'clear'})[0], 429)
        self.assertEqual(len(json.loads(self.request('/state', 'POST', {})[2])), 8)
        self.assertEqual(self.request('/state', 'POST', '[]')[0], 400)
        self.assertEqual(self.request('/state', 'POST', '{broken')[0], 400)
        self.assertEqual(self.request('/state', 'POST', 'x' * 262145)[0], 413)

if __name__ == '__main__':
    unittest.main(verbosity=2)
