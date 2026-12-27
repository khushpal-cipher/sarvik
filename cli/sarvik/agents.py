"""Connecting coding agents to the gateway: work out the edits, show them, keep the original, undo them.

The key is not written into an agent's settings where the agent can ask for it: each runs "<this tool> key" instead.
OpenClaw is the exception (see openclaw below)."""
import base64, difflib, hashlib, json, os, re, shlex, shutil, sys
from datetime import datetime, timezone
from pathlib import Path
from . import ENV, SLUG, store
from .store import Problem

ID = 'gateway'  # the provider's name inside each agent
MARK, END, WAS = f'# >>> {SLUG}', f'# <<< {SLUG}', f'# {SLUG} was: '
GONE = object()
AUTO = SLUG + '/auto'


def me_command():
    """How an agent starts this tool: the installed program by its full path, since agents may run with a short PATH."""
    exe = shutil.which(SLUG)
    return [os.path.abspath(exe)] if exe else [sys.executable, '-m', SLUG]


def shell(*args):
    return ' '.join(shlex.quote(x) for x in me_command() + list(args))


def home(var, *default):
    return Path(os.environ[var]).expanduser() if os.environ.get(var) else Path.home().joinpath(*default)


# --- JSON settings: paths set to values, and back
def jload(path, text):
    try:
        d = json.loads(text) if text.strip() else {}
    except ValueError:
        raise Problem(f'{path} is not plain JSON (comments, or a mistake in it), so it was left alone. Nothing was changed.')
    if not isinstance(d, dict):
        raise Problem(f'{path} does not hold settings as expected. Nothing was changed.')
    return d


def jget(d, path):
    for k in path:
        if not isinstance(d, dict) or k not in d:
            return GONE
        d = d[k]
    return d


def jset(d, path, value):
    chain = []
    for k in path[:-1]:
        chain.append((d, k))
        if not isinstance(d.setdefault(k, {}), dict):
            raise Problem(f'the setting {".".join(path)} has another shape than expected. Nothing was changed.')
        d = d[k]
    if value is not GONE:
        d[path[-1]] = value
        return
    d.pop(path[-1], None)
    for parent, k in reversed(chain):
        if parent[k] == {}:
            del parent[k]


def jdump(d, like):
    m = re.search(r'\n([ \t]+)"', like)
    return json.dumps(d, indent=m[1] if m else 2, ensure_ascii=False) + '\n'


def json_edit(path, text, sets):
    """sets: {path tuple: value or GONE}. Returns the new text and how to take each value back."""
    d, undo = jload(path, text), []
    for p, v in sets.items():
        old = jget(d, p)
        jset(d, p, v)
        undo.append([list(p), None if v is GONE else [v], None if old is GONE else [old]])
    return jdump(d, text), undo


def json_undo(path, text, undo):
    d = jload(path, text)
    for p, ours, old in reversed(undo):
        now = jget(d, p)
        if (now is GONE and ours is None) or (ours is not None and now == ours[0]):  # a value the person changed since stays theirs
            jset(d, p, old[0] if old else GONE)
    return jdump(d, text)


# --- TOML and YAML: marked blocks, and lines of theirs turned into marked comments
def block(lines, indent=''):
    return [indent + x if x else x for x in [MARK, *lines, END]]


def text_undo(text):
    out, skip = [], False
    for line in text.splitlines(keepends=True):
        s = line.strip()
        if s == MARK:
            skip = True
        elif s == END and skip:
            skip = False
        elif not skip:
            out.append(re.sub(rf'^{re.escape(WAS)}', '', line))
    if skip:
        raise Problem(f'the end mark "{END}" is missing, so it is not clear what to remove. Nothing was changed.')
    return ''.join(out)


def yaml_top(lines, key):
    """The lines of one top-level key: (first, after last), or None."""
    at = [i for i, l in enumerate(lines) if re.match(rf'{re.escape(key)}\s*:', l)]
    if not at:
        return None
    end = at[0] + 1
    while end < len(lines) and (not lines[end].strip() or (lines[end][0] in ' \t#-' and not lines[end].startswith('---'))):
        end += 1
    while end > at[0] + 1 and (not lines[end - 1].strip() or lines[end - 1][0] == '#'):
        end -= 1
    return at[0], end


def yaml_replace(text, key, body):
    lines = text.splitlines()
    span = yaml_top(lines, key)
    if span:
        lines[span[0]:span[1]] = [WAS + l for l in lines[span[0]:span[1]]] + block([f'{key}:', *body])
    else:
        lines += block([f'{key}:', *body])
    return '\n'.join(lines) + '\n'


def yaml_entry(path, text, key, entry):
    """Adds one entry under a top-level mapping, with the indent its other entries have."""
    lines = text.splitlines()
    span = yaml_top(lines, key)
    if not span:
        return yaml_replace(text, key, ['  ' + l for l in entry])
    if not re.match(rf'{re.escape(key)}\s*:\s*(#.*)?$', lines[span[0]]):
        if re.match(rf'{re.escape(key)}\s*:\s*(\{{\s*\}}|null|~)\s*(#.*)?$', lines[span[0]]):
            return yaml_replace(text, key, ['  ' + l for l in entry])
        raise Problem(f'{path}: "{key}" is written in a form this tool does not edit. Nothing was changed.')
    body = [l for l in lines[span[0] + 1:span[1]] if l.strip() and not l.strip().startswith('#')]
    pad = re.match(r'\s*', body[0])[0] if body else '  '
    if not pad:
        raise Problem(f'{path}: "{key}" is a list, not named entries. Nothing was changed.')
    if any(re.match(rf'{pad}["\']?{ID}["\']?\s*:', l) for l in body):
        raise Problem(f'{path} already has a provider called "{ID}" that this tool did not write. Nothing was changed.')
    lines[span[0] + 1:span[0] + 1] = block(entry, pad)
    return '\n'.join(lines) + '\n'


def toml_edit(path, text, top, tables):
    lines = text.splitlines()
    first = next((i for i, l in enumerate(lines) if re.match(r'\s*\[', l)), len(lines))
    if any(re.match(rf'\s*\[\s*model_providers\s*\.\s*["\']?{ID}["\']?\s*[\].]', l) for l in lines):
        raise Problem(f'{path} already has a provider called "{ID}" that this tool did not write. Nothing was changed.')
    keys = '|'.join(k for k, _ in top)
    head = [WAS + l if re.match(rf'\s*({keys})\s*=', l) else l for l in lines[:first]]
    if any('"""' in l or "'''" in l for l in head):
        raise Problem(f'{path} has a text of several lines at its top, which this tool does not edit. Nothing was changed.')
    new = '\n'.join(block([f'{k} = {v}' for k, v in top]) + head + lines[first:] + block(tables)) + '\n'
    try:
        import tomllib
    except ImportError:
        return new
    try:
        tomllib.loads(text)
    except ValueError:
        raise Problem(f'{path} is not valid TOML as it is. Nothing was changed.')
    tomllib.loads(new)
    return new


Q = json.dumps  # a JSON string is also a valid TOML and YAML string


room = lambda n: {'contextWindow': n} if n else {}


# --- the agents. ids: {model id: its context window}. Each returns [(path, kind, edit)], kind json: edit is {path: value}; kind text: edit is text -> text.
def claude_dir():
    return home('CLAUDE_CONFIG_DIR', '.claude')


def claude(url, ids, key, text):
    p = claude_dir() / 'settings.json'
    d = jload(p, text(p))
    small = SLUG + '/gpt-oss-20b'
    header = f'x-{SLUG}-tool-search: 1'  # its tool texts alone are about 11,000 tokens, more than a free minute at some providers
    theirs = [l for l in str((d.get('env') or {}).get('ANTHROPIC_CUSTOM_HEADERS') or '').split('\n') if l and not l.lower().startswith(f'x-{SLUG}-tool-search')]
    rows = [r for r in (d.get('modelPicker') or {}).get('options') or [] if r.get('model') not in ids]
    sets = {('env', 'ANTHROPIC_BASE_URL'): url, ('env', 'ANTHROPIC_MODEL'): AUTO, ('env', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'): small if small in ids else AUTO,
            ('env', 'ANTHROPIC_CUSTOM_HEADERS'): '\n'.join([*theirs, header]), ('env', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'): '1',
            ('env', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS'): str(ids[AUTO]),  # it takes a model it does not know for one with a million
            ('env', 'ANTHROPIC_AUTH_TOKEN'): GONE, ('env', 'ANTHROPIC_API_KEY'): GONE,  # either would win over the helper
            ('apiKeyHelper',): shell('key'),
            ('modelPicker', 'options'): rows + [{'model': i, 'label': i, 'description': 'the gateway picks the model' if i == AUTO else 'through the gateway'} for i in ids]}
    if 'statusLine' not in d:
        sets[('statusLine',)] = {'type': 'command', 'command': shell('statusline'), 'refreshInterval': 30}
    return [(p, 'json', {k: v for k, v in sets.items() if v is not GONE or jget(d, k) is not GONE})]


def codex_dir():
    return home('CODEX_HOME', '.codex')


def codex(url, ids, key, text):
    p, c = codex_dir() / 'config.toml', me_command() + ['key']
    tables = [f'[model_providers.{ID}]', f'name = "{ID}"', f'base_url = {Q(url + "/v1")}', 'wire_api = "responses"', f'http_headers = {{ "x-{SLUG}-tool-search" = "1" }}', '',
              f'[model_providers.{ID}.auth]', f'command = {Q(c[0])}', f'args = {Q(c[1:])}']

    def edit(t):
        # Codex has no status line item that runs a command, so this shows what it has: the model, the provider, the room left
        bar = [] if re.search(r'(?m)^\s*\[\s*tui\s*[\].]|^\s*tui\b', t) else ['', '[tui]', 'status_line = ["model", "provider", "context-remaining"]']
        return toml_edit(p, t, [('model', Q(AUTO)), ('model_provider', Q(ID))], tables + bar)
    return [(p, 'text', edit)]


STATUS_EXTENSION = '''// Written by "%(slug)s setup": shows what your calls through the gateway cost, in the footer. "%(slug)s undo" removes it.
import { execFile } from "node:child_process";
const [command, ...args] = %(command)s;
export default function (agent) {
  const show = (_event, ctx) => execFile(command, args, { timeout: 10000 }, (error, out) => ctx.ui.setStatus("%(slug)s", error ? undefined : out.trim()));
  agent.on("session_start", show);
  agent.on("agent_end", show);
}
'''


def extension(folder):
    return (folder / 'extensions' / f'{SLUG}-status.ts', 'text', lambda _: STATUS_EXTENSION % {'slug': SLUG, 'command': Q(me_command() + ['statusline'])})


def pi_dir():
    return home('PI_CODING_AGENT_DIR', '.pi', 'agent')


def pi(url, ids, key, text):
    f = pi_dir()
    return [(f / 'models.json', 'json', {('providers', ID): {'baseUrl': url + '/v1', 'api': 'openai-completions', 'apiKey': '!' + shell('key'), 'models': [{'id': i, **room(n)} for i, n in ids.items()]}}),
            (f / 'settings.json', 'json', {('defaultProvider',): ID, ('defaultModel',): AUTO}), extension(f)]


def omp_dir():
    return home('PI_CODING_AGENT_DIR', '.omp', 'agent')


def omp(url, ids, key, text):
    f = omp_dir()
    m = f / 'models.yaml' if (f / 'models.yaml').exists() and not (f / 'models.yml').exists() else f / 'models.yml'
    entry = [f'{ID}:', f'  baseUrl: {Q(url + "/v1")}', '  api: openai-completions', f'  apiKey: {Q("!" + shell("key"))}', '  models:', *(l for i, n in ids.items() for l in [f'    - id: {Q(i)}', *(f'      contextWindow: {v}' for v in room(n).values())])]
    c = f / 'config.yml'

    def role(t):
        lines = t.splitlines()
        span = yaml_top(lines, 'modelRoles')
        # their other roles stay; only the default one is ours
        keep = [l for l in lines[span[0] + 1:span[1]] if l.strip() and not re.match(r'\s+["\']?default["\']?\s*:', l)] if span else []
        if span and not re.match(r'modelRoles\s*:\s*(#.*)?$', lines[span[0]]):
            raise Problem(f'{c}: "modelRoles" is written in a form this tool does not edit. Nothing was changed.')
        pad = re.match(r'\s*', keep[0])[0] if keep else '  '
        return yaml_replace(t, 'modelRoles', [f'{pad}default: {ID}/{AUTO}', *keep])
    return [(m, 'text', lambda t: yaml_entry(m, t, 'providers', entry)), (c, 'text', role), extension(f)]


def hermes_dir():
    return home('HERMES_HOME', '.hermes')


def hermes(url, ids, key, text):
    p = hermes_dir() / 'config.yaml'
    entry = [f'{ID}:', f'  api: {Q(url + "/v1")}', f'  key_cmd: {Q(shell("key"))}', '  transport: chat_completions', f'  default_model: {Q(AUTO)}', '  models:', *(f'    {Q(i)}: {{}}' for i in ids)]
    return [(p, 'text', lambda t: yaml_replace(yaml_entry(p, t, 'providers', entry), 'model', [f'  default: {Q(AUTO)}', f'  provider: custom:{ID}']))]


def openclaw_dir():
    if os.environ.get('OPENCLAW_STATE_DIR'):
        return home('OPENCLAW_STATE_DIR')
    return home('OPENCLAW_HOME') / '.openclaw'


def openclaw(url, ids, key, text):
    # It runs as a background service that reads ~/.openclaw/.env, so the key goes there, in a file only the owner can read.
    f, var = openclaw_dir(), ENV + 'KEY'
    p = home('OPENCLAW_CONFIG_PATH') if os.environ.get('OPENCLAW_CONFIG_PATH') else f / 'openclaw.json'

    def dotenv(t):
        if re.search(rf'(?m)^\s*(export\s+)?{var}\s*=', t):
            raise Problem(f'{f / ".env"} already sets {var}. Nothing was changed.')
        return t + ('' if not t or t.endswith('\n') else '\n') + '\n'.join(block([f'{var}={key}'])) + '\n'
    return [(p, 'json', {('models', 'providers', ID): {'baseUrl': url + '/v1', 'api': 'openai-completions', 'apiKey': '${' + var + '}', 'models': [{'id': i, 'name': i, **room(n)} for i, n in ids.items()]},
                         ('agents', 'defaults', 'model', 'primary'): f'{ID}/{AUTO}'}), (f / '.env', 'text', dotenv)]


# name: (edits, its folder, its program, what to do after)
AGENTS = {
    'claude': (claude, claude_dir, 'claude', 'Start claude. /model lists every model of the gateway.'),
    'codex': (codex, codex_dir, 'codex', 'Start codex. Its status line cannot show the gateway\'s figures: it has no item for them.'),
    'pi': (pi, pi_dir, 'pi', 'Start pi. /model lists every model of the gateway.'),
    'omp': (omp, omp_dir, 'omp', 'Start omp. /model lists every model of the gateway.'),
    'hermes': (hermes, hermes_dir, 'hermes', f'Start hermes. Another model: /model custom:{ID}:<model>. Its status bar cannot show the gateway\'s figures: it has no place for them.'),
    'openclaw': (openclaw, openclaw_dir, 'openclaw', 'Restart its gateway: openclaw gateway restart.'),
}

sha = lambda b: hashlib.sha256(b).hexdigest()


def record_path(name):
    return store.folder() / 'agents' / f'{name}.json'


def record(name):
    try:
        return json.loads(record_path(name).read_text())
    except FileNotFoundError:
        return None
    except ValueError:
        raise Problem(f'{record_path(name)} is damaged, so it is not clear what was changed.')


def read(path):
    try:
        b = Path(path).read_bytes()
        b.decode()
        return b
    except FileNotFoundError:
        return None
    except (UnicodeDecodeError, OSError) as e:
        raise Problem(f'{path} cannot be read ({type(e).__name__}). Nothing was changed.')


def before(r, now):
    """What the file is without our edits, or None when it should not exist. Untouched since: the original, byte for byte."""
    old = None if r['original'] is None else base64.b64decode(r['original'])
    if now is None:
        return None
    if sha(now) == r['written']:
        return old
    text = json_undo(r['path'], now.decode(), r['undo']) if r['kind'] == 'json' else text_undo(now.decode())
    return None if old is None and text.strip() in ('', '{}') else text.encode()


def plan_setup(name, url, ids, key):
    """[(path, bytes now, bytes after, record)]. Setting up again starts from the file without the earlier edits."""
    prev = {r['path']: r for r in (record(name) or {}).get('files', [])}

    def was(path):
        now = read(path)
        return before(prev[str(path)], now) if str(path) in prev else now
    out = []
    for path, kind, edit in AGENTS[name][0](url, ids, key, lambda path: (was(path) or b'').decode()):
        old = was(path)
        text = (old or b'').decode()
        new, undo = json_edit(path, text, edit) if kind == 'json' else (edit(text), None)
        new = new.encode()
        out.append((path, read(path), new, {'path': str(path), 'kind': kind, 'original': None if old is None else base64.b64encode(old).decode(), 'written': sha(new), 'undo': undo}))
    return out


def plan_undo(name):
    r = record(name)
    if not r:
        raise Problem(f'{name} was not set up by this tool, so there is nothing to undo')
    out = []
    for f in r['files']:
        now = read(f['path'])
        out.append((Path(f['path']), now, before(f, now), None))
    return out


def what(path, now, after):
    """What a person is asked to agree to: names of settings, never values, because a value may be a key."""
    if after is None:
        return 'removed' if now is not None else 'already gone'
    if now == after:
        return 'no change'
    if now is None:
        return 'new file'
    a, b = ([l.rstrip().rstrip(',') for l in x.decode().splitlines()] for x in (now, after))
    n = [l for l in difflib.ndiff(a, b) if l[0] in '+-']
    names = dict.fromkeys(m[1] for l in n if (m := re.match(r'[+-]\s+(?:# \S+ was: )?[\[{ "\']*([\w.@/-]+)["\'\]]*\s*[:=\]]', l)) and not m[1].startswith('#'))
    return f'{len(n)} lines changed: ' + ', '.join(list(names)[:12])


def apply(name, plan, url=None):
    """All files or none. The record is written first, so an interruption can always be undone."""
    for path, now, _, _ in plan:
        if read(path) != now:
            raise Problem(f'{path} changed a moment ago: run it again. Nothing was changed.')
    rec, old = record_path(name), read(record_path(name))
    if url:
        store.write_private(rec, json.dumps({'url': url, 'when': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'files': [r for *_, r in plan]}, indent=1))
    done = []
    try:
        for path, now, after, _ in plan:
            if now == after:
                continue
            done.append((path, now))
            put(path, after)
        if not url:
            rec.unlink()
    except OSError as e:
        for path, now in done:
            put(path, now)
        rec.unlink(missing_ok=True) if old is None else store.write_private(rec, old)
        raise Problem(f'{e.filename or name} cannot be written ({e.strerror}). Everything was put back.')


def put(path, data):
    if data is None:
        Path(path).unlink(missing_ok=True)
    else:
        store.write_private(path, data, mode=os.stat(path).st_mode & 0o777 if os.path.exists(path) else 0o600)


def state(name):
    """(is it here, is it set up, note)"""
    _, folder, program, _ = AGENTS[name]
    here = bool(shutil.which(program)) or folder().is_dir()
    r = record(name)
    if not r:
        return here, False, ''
    changed = [f['path'] for f in r['files'] if (lambda b: b is None or sha(b) != f['written'])(read(f['path']))]
    return here, True, f'for {r["url"]} on {r["when"][:10]}' + (f'; edited since: {", ".join(changed)}' if changed else '')
