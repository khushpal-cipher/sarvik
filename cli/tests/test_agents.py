"""Every agent: set up in a throwaway home folder, read back with the agent's own format, and undone byte for byte."""
import json, os, stat, subprocess, unittest
from support import SLUG, GatewayCase

try:
    import tomllib
except ImportError:
    tomllib = None
CLAUDE = '{\n    "env": {"FOO": "é", "ANTHROPIC_AUTH_TOKEN": "sk-old-secret", "ANTHROPIC_CUSTOM_HEADERS": "x-team: a"},\n    "permissions": {"allow": ["Read"]}\n}'
FILES = {
    'claude': {'.claude/settings.json': CLAUDE},
    'codex': {'.codex/config.toml': '# mine\nmodel = "gpt-x"\napproval_policy = "on-request"\n\n[features]\na = true\n\n[tui]\nanimations = false'},
    'pi': {'.pi/agent/models.json': '{"providers": {"ollama": {"baseUrl": "http://x"}}}', '.pi/agent/settings.json': '{\n\t"defaultModel": "old",\n\t"theme": "dark"\n}\n'},
    'omp': {'.omp/agent/models.yml': 'providers:\n    mine:\n        baseUrl: http://x\n', '.omp/agent/config.yml': 'theme: dark\nmodelRoles:\n  default: a/b\n  smol: c/d\nother: 1\n'},
    'hermes': {'.hermes/config.yaml': 'model:\n  default: old\n  provider: openrouter\n\n# about tools\ntools:\n  - a\nproviders: {}\n'},
    'openclaw': {'.openclaw/openclaw.json': '{"agents": {"defaults": {"workspace": "~/w", "model": {"primary": "old/x"}}}}', '.openclaw/.env': 'OTHER=1'},
}


class Agents(GatewayCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.key = cls.make_key('red', '--person', 'ana')

    def tree(self):
        return {str(p.relative_to(self.home)): p.read_bytes() for p in self.home.rglob('*') if p.is_file() and not str(p.relative_to(self.home)).startswith('.config')}

    def place(self, agent):
        for f, text in FILES[agent].items():
            (self.home / f).parent.mkdir(parents=True, exist_ok=True)
            (self.home / f).write_text(text)

    def test_set_up_twice_and_undone_leaves_every_byte_as_it_was(self):
        self.sign_in(self.key)
        for agent in FILES:
            for existing in (True, False):
                with self.subTest(agent=agent, existing=existing):
                    if existing:
                        self.place(agent)
                    was = self.tree()
                    out = self.cli('setup', agent, '--yes')
                    self.assertNotIn(self.key, out)
                    self.assertNotIn('sk-old-secret', out)
                    once = self.tree()
                    self.assertNotEqual(once, was)
                    self.cli('setup', agent, '--yes')
                    self.assertEqual(self.tree(), once, 'a second time changes nothing')
                    self.assertRegex(self.cli('agents'), rf'(?m)^{agent}\s+yes\s+yes\s+for {self.url}')
                    holders = [f for f, b in once.items() if self.key.encode() in b]
                    self.assertEqual(holders, [], 'the key is in no settings file')
                    self.cli('undo', agent, '--yes')
                    self.assertEqual(self.tree(), was)
                    self.assertIn('nothing to undo', self.cli('undo', agent, '--yes', code=1))
                    for f in was:
                        (self.home / f).unlink()

    def test_what_the_person_changed_afterwards_survives_the_undo(self):
        self.sign_in(self.key)
        for agent in FILES:
            with self.subTest(agent):
                self.place(agent)
                self.cli('setup', agent, '--yes')
                f = self.home / list(FILES[agent])[0]
                text = f.read_text()
                if f.suffix == '.json':
                    d = json.loads(text)
                    d['added'] = 1
                    f.write_text(json.dumps(d))
                else:
                    f.write_text(text + ('\n[added]\nx = 1\n' if f.suffix == '.toml' else 'added: 1\n'))
                self.assertIn('edited since', self.cli('agents'))
                self.cli('undo', agent, '--yes')
                after, old = f.read_text(), FILES[agent][list(FILES[agent])[0]]
                if f.suffix == '.json':
                    self.assertEqual(json.loads(after), {**json.loads(old), 'added': 1})
                else:
                    self.assertTrue(after.startswith(old), after)
                    self.assertIn('added', after)
                    self.assertNotIn(SLUG, after)
                self.cli('agents')

    def test_the_settings_say_what_each_agent_expects(self):
        self.sign_in(self.key)
        for agent in FILES:
            self.place(agent)
            self.cli('setup', agent, '--yes')
        read = lambda f: (self.home / f).read_text()
        c = json.loads(read('.claude/settings.json'))
        self.assertEqual((c['env']['ANTHROPIC_BASE_URL'], c['env']['ANTHROPIC_MODEL'], c['env']['FOO'], c['permissions']), (self.url, f'{SLUG}/auto', 'é', {'allow': ['Read']}))
        self.assertNotIn('ANTHROPIC_AUTH_TOKEN', c['env'], 'it would win over the gateway key')
        self.assertEqual(c['env']['ANTHROPIC_CUSTOM_HEADERS'], f'x-team: a\nx-{SLUG}-tool-search: 1')
        ids = [m['id'] for m in json.loads(self.cli('models', '--json'))]
        self.assertEqual([r['model'] for r in c['modelPicker']['options']], ids)
        self.assertEqual(subprocess.run(c['apiKeyHelper'], shell=True, env=self.env(), capture_output=True, text=True).stdout.strip(), self.key, 'the helper prints the key')
        t = read('.codex/config.toml')
        if tomllib:
            d = tomllib.loads(t)
            self.assertEqual((d['model'], d['model_provider'], d['approval_policy'], d['tui']), (f'{SLUG}/auto', 'gateway', 'on-request', {'animations': False}))
            self.assertEqual(d['model_providers']['gateway']['auth']['args'][-1], 'key')
        p = json.loads(read('.pi/agent/models.json'))['providers']
        self.assertEqual(c['env']['CLAUDE_CODE_MAX_CONTEXT_TOKENS'], '131072')
        self.assertEqual(p['gateway']['models'][0], {'id': f'{SLUG}/auto', 'contextWindow': 131072})
        self.assertEqual(([m['id'] for m in p['gateway']['models']], list(p)), (ids, ['ollama', 'gateway']))
        self.assertEqual(json.loads(read('.pi/agent/settings.json')), {'defaultModel': f'{SLUG}/auto', 'theme': 'dark', 'defaultProvider': 'gateway'})
        self.assertRegex(read('.omp/agent/models.yml'), r'(?m)^    gateway:\n      baseUrl')
        self.assertRegex(read('.omp/agent/config.yml'), rf'(?m)^modelRoles:\n  default: gateway/{SLUG}/auto\n  smol: c/d$')
        self.assertRegex(read('.hermes/config.yaml'), r'(?m)^  provider: custom:gateway$')
        o = json.loads(read('.openclaw/openclaw.json'))
        self.assertEqual((o['agents']['defaults'], o['models']['providers']['gateway']['apiKey']), ({'workspace': '~/w', 'model': {'primary': f'gateway/{SLUG}/auto'}}, {'source': 'exec', 'provider': 'gateway', 'id': 'value'}))
        ask = o['secrets']['providers']['gateway']
        self.assertEqual(subprocess.run([ask['command'], *ask['args']], env=self.env(), capture_output=True, text=True).stdout.strip(), self.key)
        self.assertEqual(stat.S_IMODE((self.home / '.pi/agent/extensions' / f'{SLUG}-status.ts').stat().st_mode), 0o600)

    def test_the_footer_extension_shows_the_status_line(self):
        self.sign_in(self.key)
        self.cli('setup', 'pi', '--yes')
        f = self.home / '.pi/agent/extensions' / f'{SLUG}-status.ts'
        js = f'const on = {{}}; (await import({json.dumps(f.as_uri())})).default({{ on: (e, h) => on[e] = h }}); on.agent_end({{}}, {{ ui: {{ setStatus: (k, v) => console.log(k + "|" + v) }} }});'
        r = subprocess.run(['node', '--input-type=module', '-e', js], env=self.env(), capture_output=True, text=True, timeout=20)
        self.assertRegex(r.stdout, rf'^{SLUG}\|{SLUG}: \$', r.stderr)

    def test_nothing_is_changed_without_a_yes_or_when_a_file_is_not_understood(self):
        self.sign_in(self.key)
        for agent, f, text in (('claude', '.claude/settings.json', CLAUDE), ('claude', '.claude/settings.json', '{ // mine\n}'), ('openclaw', '.openclaw/openclaw.json', '{a: 1,}'),
                               ('codex', '.codex/config.toml', '[model_providers.gateway]\nname = "mine"\n'), ('omp', '.omp/agent/models.yml', 'providers: {a: {b: 1}}\n'),
                               ('hermes', '.hermes/config.yaml', 'providers:\n  gateway:\n    api: x\n')):
            with self.subTest(text):
                (self.home / f).parent.mkdir(parents=True, exist_ok=True)
                (self.home / f).write_text(text)
                was = self.tree()
                self.assertRegex(self.cli('setup', agent, *(['--yes'] if text != CLAUDE else []), code=1), '[Nn]othing was changed')
                self.assertEqual(self.tree(), was)
                (self.home / f).unlink()

    @unittest.skipIf(hasattr(os, 'geteuid') and os.geteuid() == 0, 'root can write everywhere')
    def test_a_file_that_cannot_be_written_puts_the_others_back(self):
        self.sign_in(self.key)
        self.place('pi')
        was, d = self.tree(), self.home / '.pi/agent/extensions'
        d.mkdir()
        d.chmod(0o500)
        self.addCleanup(d.chmod, 0o700)
        self.assertIn('Everything was put back', self.cli('setup', 'pi', '--yes', code=1))
        self.assertEqual(self.tree(), was)
        self.assertIn('nothing to undo', self.cli('undo', 'pi', '--yes', code=1))

    def test_a_linked_settings_file_stays_a_link(self):
        self.sign_in(self.key)
        real = self.home / 'dotfiles.json'
        real.write_text('{}')
        (self.home / '.claude').mkdir()
        (self.home / '.claude/settings.json').symlink_to(real)
        self.cli('setup', 'claude', '--yes')
        self.assertTrue((self.home / '.claude/settings.json').is_symlink())
        self.assertIn('ANTHROPIC_BASE_URL', real.read_text())

    def test_the_status_line_is_one_line_and_never_fails(self):
        self.assertEqual(self.cli('statusline'), f'{SLUG}: not signed in\n')
        self.sign_in(self.key)
        self.assertRegex(self.cli('statusline'), rf'^{SLUG}: \$0\.000000 in 24 h, 0 calls\n$')
        up = SLUG.upper()
        self.assertEqual(self.cli('statusline', **{up + '_URL': 'http://127.0.0.1:1', up + '_KEY': 'x'}), f'{SLUG}: gateway not running\n')


if __name__ == '__main__':
    unittest.main()
