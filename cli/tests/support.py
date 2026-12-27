"""A real gateway on a free port with its own ledger, a stand-in provider behind it, and the tool run as a separate program."""
import json, os, re, subprocess, sys, tempfile, threading, time, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / 'cli'
sys.path.insert(0, str(CLI))
SLUG = json.loads((ROOT / 'package.json').read_text())['name']


class Upstream(BaseHTTPRequestHandler):
    seen = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        Upstream.seen.append(body)
        out = json.dumps({'id': 'x', 'object': 'chat.completion', 'created': 1, 'model': body['model'], 'usage': {'prompt_tokens': 100, 'completion_tokens': 50},
                          'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'A fine answer.'}, 'finish_reason': 'stop'}]}).encode()
        self.send_response(200)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


class GatewayCase(unittest.TestCase):
    extra_env = {}

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.dir = Path(cls.tmp.name)
        up = ThreadingHTTPServer(('127.0.0.1', 0), Upstream)
        threading.Thread(target=up.serve_forever, daemon=True).start()
        cls.addClassCleanup(up.server_close)
        cls.addClassCleanup(up.shutdown)
        cls.genv = {'PATH': os.environ['PATH'], 'PORT': '0', 'KIF_DB': str(cls.dir / 'l.db'), 'KIF_ADMIN_KEY': 'adm', 'FAKE_UPSTREAM_URL': f'http://127.0.0.1:{up.server_port}',
                    'KIF_EMBED_URL': 'off', 'KIF_JUDGE_RATE': '0', **cls.extra_env}
        log = open(cls.dir / 'log', 'w+')
        cls.gw = subprocess.Popen(['node', '--disable-warning=ExperimentalWarning', 'src/server.js'], cwd=ROOT, env=cls.genv, stdout=log, stderr=log)
        cls.addClassCleanup(log.close)
        cls.addClassCleanup(cls.gw.wait)
        cls.addClassCleanup(cls.gw.kill)
        for _ in range(200):
            m = re.search(r'listening on (http://\S+)', (cls.dir / 'log').read_text())
            if m:
                cls.url = m[1]
                return
            if cls.gw.poll() is not None:
                break
            time.sleep(0.05)
        raise RuntimeError((cls.dir / 'log').read_text())

    @classmethod
    def make_key(cls, *args):
        r = subprocess.run(['node', '--disable-warning=ExperimentalWarning', 'scripts/keys.js', 'create', *args], cwd=ROOT, env=cls.genv, capture_output=True, text=True, check=True)
        return r.stdout.strip()

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.home = Path(t.name)

    def env(self, **more):
        """Its own home folder and nothing of the real one, so no test can reach a real agent profile or key store."""
        return {'PATH': os.environ['PATH'], 'HOME': str(self.home), 'PYTHONPATH': str(CLI), **more}

    def cli(self, *args, input=None, code=0, **env):
        r = subprocess.run([sys.executable, '-m', SLUG, *args], input=input or '', env=self.env(**env), capture_output=True, text=True, timeout=30, cwd=self.home)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        self.assertNotIn('Traceback', r.stderr)
        return r.stdout + r.stderr

    def sign_in(self, key):
        return self.cli('login', self.url, '--key-stdin', '--store', 'file', input=key + '\n')
