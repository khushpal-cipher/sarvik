import json, os, stat, subprocess, sys, unittest, urllib.request
from pathlib import Path
from support import CLI, ROOT, SLUG, GatewayCase
from importlib import import_module

pkg = import_module(SLUG)
api, store = import_module(SLUG + '.api'), import_module(SLUG + '.store')


class Name(unittest.TestCase):
    def test_the_name_agrees_with_the_gateway(self):
        text = (CLI / 'pyproject.toml').read_text()
        self.assertIn(f'\nname = "{pkg.SLUG}"\n', text)
        self.assertIn(f'\nversion = "{pkg.__version__}"\n', text)
        self.assertEqual(json.loads((ROOT / 'package.json').read_text())['version'], pkg.__version__, 'the update notice compares the two')
        for f in (CLI / SLUG).glob('*.py'):
            self.assertNotIn(SLUG, f.read_text().lower(), f'{f.name} spells the name out: use SLUG')


class Address(unittest.TestCase):
    def test_a_key_only_travels_over_https_or_to_this_machine(self):
        for raw, want in {'127.0.0.1:8787': 'http://127.0.0.1:8787', 'http://localhost:8787/v1/': 'http://localhost:8787', 'http://[::1]:8787': 'http://[::1]:8787',
                          'gw.example.com': 'https://gw.example.com', 'https://gw.example.com/ai': 'https://gw.example.com/ai'}.items():
            self.assertEqual(api.clean_url(raw), want)
        for raw in ('http://gw.example.com', 'http://192.168.1.9:8787', 'ftp://x', 'https://me:pw@x.com', 'https://x.com/?a=1', 'http://127.0.0.1:99999', ''):
            with self.assertRaises(store.Problem, msg=raw):
                api.clean_url(raw)


class Commands(GatewayCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.key = cls.make_key('red', '--person', 'ana')

    def ask(self, key, session, tag):
        r = urllib.request.Request(self.url + '/v1/chat/completions', data=json.dumps({'model': 'auto', 'messages': [{'role': 'user', 'content': f'Explain DNS to {session}'}]}).encode(),
                                   headers={'authorization': 'Bearer ' + key, 'content-type': 'application/json', f'x-{SLUG}-session': session, f'x-{SLUG}-tags': tag})
        urllib.request.urlopen(r).read()

    def test_login_checks_the_key_keeps_it_private_and_logout_removes_it(self):
        self.assertIn('401', self.cli('login', self.url, '--key-stdin', input='wrong\n', code=1))
        self.assertFalse((self.home / '.config').exists(), 'a refused key is not kept')
        out = self.sign_in(self.key)
        self.assertIn('ana in red', out)
        self.assertNotIn(self.key, out)
        kept = self.home / '.config' / SLUG / 'keys.json'
        self.assertEqual(stat.S_IMODE(kept.stat().st_mode), 0o600)
        self.assertEqual(self.cli('key').strip(), self.key)
        self.assertIn('ana in red', self.cli('whoami'))
        self.cli('logout')
        self.assertNotIn(self.key, kept.read_text())
        self.assertIn('not signed in', self.cli('key', code=1))

    def test_login_through_the_browser_page(self):
        p = subprocess.Popen([sys.executable, '-m', SLUG, 'login', self.url, '--no-open', '--store', 'file'], env=self.env(), stdout=subprocess.PIPE, text=True)
        self.addCleanup(p.stdout.close)
        self.addCleanup(p.kill)
        first = [p.stdout.readline() for _ in range(3)]
        self.assertIn(self.url + '/device', first[0])
        code = first[1].split()[-1]
        urllib.request.urlopen(urllib.request.Request(self.url + '/api/device/approve', data=json.dumps({'user_code': code}).encode(),
                                                      headers={'authorization': 'Bearer ' + self.key, 'content-type': 'application/json'})).read()
        out = p.stdout.read()
        self.assertEqual(p.wait(20), 0, out)
        self.assertNotIn(self.key, out)
        self.assertEqual(self.cli('key').strip(), self.key)

    def test_doctor_names_each_fault_and_how_to_fix_it(self):
        self.assertIn('no gateway address', self.cli('doctor', code=1))
        self.sign_in(self.key)
        self.assertIn('Nothing is wrong.', self.cli('doctor'))
        os.chmod(self.home / '.config' / SLUG / 'keys.json', 0o644)
        self.assertIn('chmod 600', self.cli('doctor', code=1))
        self.assertIn('no gateway answers', self.cli('doctor', code=1, **{SLUG.upper() + '_URL': 'http://127.0.0.1:1'}))
        self.assertIn('WRONG the gateway answered 401', self.cli('doctor', code=1, **{SLUG.upper() + '_KEY': 'nope'}))

    def test_an_older_tool_is_told_about_the_newer_one(self):
        main = import_module(SLUG + '.main')
        old = main.__version__
        self.addCleanup(setattr, main, '__version__', old)
        self.assertIsNone(main.update(self.url))
        main.__version__ = '0.0.9'
        self.assertIn('0.0.9', main.update(self.url))
        main.__version__ = '99.0.0'
        self.assertIsNone(main.update(self.url), 'newer than the gateway is not an update')

    def test_models_and_usage_show_what_the_gateway_has(self):
        self.sign_in(self.key)
        out = self.cli('models')
        ids = ['auto'] + [m['id'] for m in json.loads((ROOT / 'models.json').read_text())['models']]
        for m in ids:
            self.assertIn(f'{SLUG}/{m}', out)
        self.assertEqual(len(json.loads(self.cli('models', '--json'))), len(ids))
        self.assertIn('No calls', self.cli('usage'))
        self.ask(self.key, 'one', 'pr=7')
        self.ask(self.key, 'one', 'pr=7')
        self.ask(self.key, 'two', 'pr=8')
        self.assertEqual(len(self.cli('usage').strip().splitlines()), 3, 'a heading and two sessions')
        self.assertIn('pr=7', self.cli('usage', '--by', 'tag'))
        for by in ('model', 'day'):
            self.assertRegex(self.cli('usage', '--by', by), r'(?m)\s3\s')
        self.assertIn('403', self.cli('usage', '--scope', 'team', code=1))
        self.assertIn('400', self.cli('usage', '--since', 'x&scope=all', code=1), 'a value cannot add another parameter')

    def test_a_redirect_is_not_followed_with_the_key(self):
        import http.server, threading
        got = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                got.append(self.path)
                self.send_response(302)
                self.send_header('location', '/stolen')
                self.end_headers()

            def log_message(self, *a):
                pass
        s = http.server.HTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        self.addCleanup(s.server_close)
        self.addCleanup(s.shutdown)
        self.cli('login', f'http://127.0.0.1:{s.server_port}', '--key-stdin', input='k\n', code=1)
        self.assertEqual(got, ['/v1/me'])


class SystemStore(GatewayCase):
    """The system key stores, with a stand-in program: the key goes in by standard input and never as an argument."""
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.key = cls.make_key('red')

    def fake(self, name, works=True):
        d = self.home / 'bin'
        d.mkdir(exist_ok=True)
        (d / name).write_text(f'''#!{sys.executable}
import sys, shlex, pathlib
f, log = pathlib.Path({str(self.home / 'kept')!r}), pathlib.Path({str(self.home / 'args')!r})
a = sys.argv[1:]
log.open('a').write(repr(a) + '\\n')
if not {works}: sys.exit(1)
if a[0] == '-i': w = shlex.split(sys.stdin.read()); f.write_text(w[w.index('-w') + 1])
elif a[0] == 'store': f.write_text(sys.stdin.read())
elif a[0] in ('delete-generic-password', 'clear'): f.unlink(missing_ok=True)
elif f.exists(): print(f.read_text())
else: sys.exit(1)
''')
        (d / name).chmod(0o755)
        return {'PATH': f'{d}:{os.environ["PATH"]}'}

    def test_keychain_and_secret_service(self):
        for kind, tool in (('keychain', 'security'), ('secret-service', 'secret-tool')):
            path = self.fake(tool)
            self.assertNotIn('file only', self.cli('login', self.url, '--key-stdin', '--store', kind, input=self.key + '\n', **path))
            self.assertFalse((self.home / '.config' / SLUG / 'keys.json').exists())
            self.assertEqual(self.cli('key', **path).strip(), self.key)
            self.cli('logout', **path)
            self.assertFalse((self.home / 'kept').exists())
            self.assertNotIn(self.key, (self.home / 'args').read_text(), 'other programs can read arguments')

    def test_a_store_that_refuses_falls_back_to_the_private_file_and_says_so(self):
        path = self.fake('security', works=False)
        self.assertIn('a file only you can read', self.cli('login', self.url, '--key-stdin', '--store', 'keychain', input=self.key + '\n', **path))
        self.assertEqual(self.cli('key', **path).strip(), self.key)


if __name__ == '__main__':
    unittest.main()
