"""The commands. Each is one function; run() picks it."""
import argparse, getpass, json, os, re, sys, time, webbrowser
from urllib.parse import urlencode
from . import ENV, NAME, SLUG, __version__, agents, api, store
from .store import Problem

DEFAULT_URL = 'http://127.0.0.1:8787'


def signed_in():
    url, key = store.current()
    if not url or not key:
        raise Problem(f'not signed in: run {SLUG} login')
    return url, key


def usd(n):
    return '-' if n is None else f'${n:,.2f}' if abs(n) >= 1 else f'${n:.6f}'


def table(rows, right=()):
    """Columns as wide as their widest cell; control characters from the ledger never reach the terminal."""
    rows = [[''.join(ch for ch in str('-' if c is None else c) if ch.isprintable()) for c in r] for r in rows]
    w = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
    for r in rows:
        print('  '.join(c.rjust(w[i]) if i in right else c.ljust(w[i]) for i, c in enumerate(r)).rstrip())


def describe(me):
    who = ' in '.join(x for x in (me.get('person'), me.get('team')) if x)
    return f'{who or "a key without a person"} (key {me["key_id"]}, rights: {", ".join(me["scopes"])})'


def check_key(url, key):
    """The key's own record; a key without the right to read usage still counts as good."""
    try:
        return describe(api.call(url, '/v1/me', key))
    except api.ApiError as e:
        if e.status != 403:
            raise
        api.call(url, '/v1/models', key)
        return 'a key that may not read its own usage'


def browser_key(url, open_page):
    d = api.call(url, '/api/device', body={})
    page = url + d['verification_path']
    print(f'Open {page}\nand type this code: {d["user_code"]}\nWaiting (Ctrl-C stops)...', flush=True)
    if open_page:
        webbrowser.open(page)
    end = time.monotonic() + d['expires_in']
    while time.monotonic() < end:
        time.sleep(d['interval'])
        r = api.call(url, '/api/device/token', body={'device_code': d['device_code']})
        if r['status'] == 'approved':
            return r['key']
    raise Problem('nobody typed the code in time: run it again')


def login(a):
    url = api.clean_url(a.url or os.environ.get(ENV + 'URL') or store.load().get('url') or DEFAULT_URL)
    if a.browser or a.no_open:
        key = browser_key(url, not a.no_open)
    elif a.key_stdin or not sys.stdin.isatty():
        key = sys.stdin.readline().strip()
    else:
        key = getpass.getpass(f'Gateway key for {url} (not shown as you type): ').strip()
    if not key:
        raise Problem('no key given')
    who = check_key(url, key)
    print(f'Signed in to {url} as {who}.\nThe key is in {store.sign_in(url, key, a.store)}.')


def logout(a):
    store.sign_out()
    print('Signed out: the key is gone from this machine. It still works elsewhere until it is revoked on the gateway.')


def whoami(a):
    url, key = signed_in()
    print(f'{url}\n{check_key(url, key)}')


def key(a):
    print(signed_in()[1])


def doctor(a):
    bad = 0

    def line(ok, what, fix=''):
        nonlocal bad
        bad += ok is False
        print(('ok    ' if ok else 'note  ' if ok is None else 'WRONG ') + what + (f'\n      -> {fix}' if fix and not ok else ''))
    line(True, f'{NAME} command line {__version__}, Python {sys.version.split()[0]}')
    url, k = store.current()
    if not url:
        line(False, 'no gateway address', f'run {SLUG} login')
        return 1
    if os.environ.get(ENV + 'URL') or os.environ.get(ENV + 'KEY'):
        line(None, f'{ENV}URL or {ENV}KEY is set and wins over what login kept', 'unset them if that is not what you want')
    try:
        url = api.clean_url(url)
        api.call(url, '/health', timeout=5)
        line(True, f'the gateway answers at {url}')
        newer = update(url)
        line(None if newer else True, newer or 'up to date with the gateway', f'install it again: {url}/docs/command-line')
    except Problem as e:
        line(False, str(e), 'start it, or sign in with the right address')
        return 1
    if store.File().loose():
        line(False, f'other users can read {store.File().path()}', f'chmod 600 {store.File().path()}')
    if not k:
        line(False, 'no key', f'run {SLUG} login')
        return 1
    try:
        me = api.call(url, '/v1/me', k)
        line(True, 'the key works: ' + describe(me))
        line('chat' in me['scopes'] or None, 'the key may ask models' if 'chat' in me['scopes'] else 'the key may not ask models', 'an agent needs a key with the right "chat"')
        if me.get('expires_at'):
            line(None, f'the key ends on {me["expires_at"][:10]}')
        for what in ('key', 'person_budget'):
            b = me.get(what) or {}
            if b.get('monthly_cap_usd') is not None:
                line(b['left_usd'] > 0, f'{what.replace("_", " ")}: {usd(b["left_usd"])} left of {usd(b["monthly_cap_usd"])} this month', 'wait for the first of the month, or ask for a higher limit')
    except api.ApiError as e:
        if e.status == 403:
            line(None, 'the key works but may not read its own usage')
        else:
            line(False, str(e), f'run {SLUG} login with a key that is still valid')
            return 1
    data = api.call(url, '/v1/models', k)['data']
    lanes = sorted({e['lane'] for m in data for e in m['kif'].get('endpoints', [])})
    line(bool(lanes), f'{len(data) - 1} models this key can use, answered by {", ".join(lanes) or "nobody"}', 'set a provider key on the gateway, or start Ollama there')
    print('\nNothing is wrong.' if not bad else f'\n{bad} to fix.')
    return 1 if bad else 0


def update(url):
    """The gateway ships this tool, so its version is the one to compare with. Nobody else is asked."""
    v = api.call(url, '/api/config', timeout=5).get('version')
    num = lambda x: [int(n) for n in re.findall(r'\d+', x)[:3]]
    return f'the gateway has version {v} of this tool, this is {__version__}' if v and num(v) > num(__version__) else None


def notice():
    """At most once a day, on the error channel, only in a terminal, and never in the way of the command."""
    try:
        d = store.load()
        if not sys.stderr.isatty() or not d.get('url') or time.time() - d.get('looked', 0) < 86400:
            return
        store.save({**d, 'looked': int(time.time())})
        new = update(d['url'])
        if new:
            print(f'\nUpdate: {new}. {d["url"]}/docs/command-line', file=sys.stderr)
    except (Problem, OSError, ValueError, TypeError):
        pass


def models(a):
    url, k = signed_in()
    data = api.call(url, '/v1/models', k)['data']
    if a.json:
        return print(json.dumps(data, indent=2))
    rows = [('model', 'tier', 'in $/M', 'out $/M', 'context', 'answered by')]
    for m in data:
        x = m['kif']
        if x.get('router'):
            rows.append((m['id'], '-', '-', '-', '-', 'the router picks one of these'))
            continue
        p, lim = x['price_usd_per_mtok'], x.get('limits') or {}
        rows.append((m['id'], x['tier'], p['input'], p['output'], lim.get('context'), ', '.join(e['lane'] for e in x['endpoints'])))
    table(rows, right=(1, 2, 3, 4))


def usage(a):
    url, k = signed_in()
    q = {'since': a.since, **({'scope': a.scope} if a.scope else {})}
    if a.by == 'session':
        d = api.call(url, '/v1/usage/sessions?' + urlencode({**q, 'limit': a.limit}), k)
        rows, name = d['data'], lambda r: r['session']
    else:
        d = api.call(url, '/v1/usage?' + urlencode(q), k)
        rows, name = d[f'by_{a.by}'][:a.limit], lambda r: r[a.by]
    if a.json:
        return print(json.dumps(d, indent=2))
    if not rows:
        return print('No calls in that time.')
    extra = a.by == 'session'
    table([(a.by, 'calls', 'tokens in', 'tokens out', 'cost') + (('last call (UTC)',) if extra else ())] + [
        (name(r), r['calls'], r['tokens_in'], r['tokens_out'], usd(r['cost_usd'])) + ((r['last'][:16].replace('T', ' '),) if extra else ()) for r in rows], right=(1, 2, 3, 4))


def agree(a, plan):
    for path, now, after, _ in plan:
        print(f'  {path}: {agents.what(path, now, after)}')
    if a.yes:
        return
    if not sys.stdin.isatty():
        raise Problem('nothing was changed: add --yes to agree without being asked')
    if input('Make these changes? [y/N] ').strip().lower() not in ('y', 'yes'):
        raise Problem('nothing was changed')


def setup(a):
    url, k = signed_in()
    url = api.clean_url(url)
    models = api.call(url, '/v1/models', k)['data']
    ids = {m['id']: (m['kif'].get('limits') or {}).get('context') for m in models}
    # the router may pick any model of its ladder, so its window is the smallest there; one with a tiny window is only a last resort
    ladder = next((m['kif'].get('ladder') for m in models if m['id'] == agents.AUTO), None) or ids
    ids[agents.AUTO] = min((n for n in map(ids.get, ladder) if n and n >= 100_000), default=100_000)
    plan = agents.plan_setup(a.agent, url, ids, k)
    print(f'To send {a.agent} through {url}:')
    agree(a, plan)
    agents.apply(a.agent, plan, url)
    print(f'Done. {agents.AGENTS[a.agent][3]}\nTo put everything back: {SLUG} undo {a.agent}')
    if a.agent == 'claude' and (os.environ.get('ANTHROPIC_AUTH_TOKEN') or os.environ.get('ANTHROPIC_API_KEY')):
        print('ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY is set in this terminal and would win over the gateway key: unset it first.')


def undo(a):
    plan = agents.plan_undo(a.agent)
    print(f'To put {a.agent} back as it was:')
    agree(a, plan)
    agents.apply(a.agent, plan)
    print('Done.')


def list_agents(a):
    rows = [('agent', 'on this machine', 'set up', '')]
    for n in agents.AGENTS:
        here, done, note = agents.state(n)
        rows.append((n, 'yes' if here else 'no', 'yes' if done else 'no', note))
    table(rows)


def statusline(a):
    """One line, never an error: it sits in someone else's screen."""
    try:
        url, k = signed_in()
        t = api.call(url, '/v1/usage?since=24h', k, timeout=4)
        last = api.call(url, '/v1/usage/calls?limit=1', k, timeout=4)['data']
        n = t['totals']
        out = f'{SLUG}: {usd(n["cost_usd"])} in 24 h, {n["calls"]} call{"" if n["calls"] == 1 else "s"}' + (f', last {last[0]["model"]}' if last and last[0].get('model') else '')
    except Problem as e:
        out = f'{SLUG}: ' + ('gateway not running' if getattr(e, 'status', None) == 0 else 'not signed in' if not isinstance(e, api.ApiError) else f'gateway answered {e.status}')
    print(''.join(c for c in out if c.isprintable()))


def parser():
    p = argparse.ArgumentParser(prog=SLUG, description=f'{NAME} command line')
    p.add_argument('--version', action='version', version=__version__)
    sub = p.add_subparsers(dest='cmd', metavar='command', required=True)

    def cmd(f, help, name=None):
        s = sub.add_parser(name or f.__name__, help=help, description=help)
        s.set_defaults(f=f)
        return s
    s = cmd(login, 'sign in with a gateway key and keep it privately')
    s.add_argument('url', nargs='?', help=f'the gateway, default {DEFAULT_URL}')
    s.add_argument('--key-stdin', action='store_true', help='read the key from standard input (never give it as an argument)')
    s.add_argument('--browser', action='store_true', help='sign in on a page of the gateway instead of typing the key here')
    s.add_argument('--no-open', action='store_true', help='the same, but only print the address (for a machine without a browser)')
    s.add_argument('--store', choices=list(store.STORES), help='where to keep the key; default: the system key store, else a private file')
    cmd(logout, 'remove the key from this machine')
    cmd(whoami, 'show the gateway and whose key this is')
    cmd(key, 'print the key, for programs that ask for it')
    cmd(doctor, 'check the whole setup and say what to fix')
    cmd(models, 'list the models this key can use').add_argument('--json', action='store_true')
    s = cmd(usage, 'what your calls cost')
    s.add_argument('--by', choices=['session', 'model', 'tag', 'day'], default='session')
    s.add_argument('--since', default='7d', help='24h, 7d, 30d or a date; default 7d')
    s.add_argument('--scope', choices=['own', 'team', 'all'], help='whose calls; default your own')
    s.add_argument('--limit', type=int, default=20)
    s.add_argument('--json', action='store_true')
    for f, h in ((setup, 'send a coding agent through the gateway, after showing what changes'), (undo, 'put an agent back as it was')):
        s = cmd(f, h)
        s.add_argument('agent', choices=list(agents.AGENTS))
        s.add_argument('--yes', action='store_true', help='agree without being asked')
    cmd(list_agents, 'show which agents are here and which are set up', 'agents')
    cmd(statusline, 'one line for an agent\'s status bar')
    return p


def run(argv=None):
    a = parser().parse_args(argv)
    try:
        code = a.f(a)
        sys.stdout.flush()
        if a.cmd not in ('key', 'statusline', 'doctor'):
            notice()
    except Problem as e:
        print(f'{SLUG}: {e}', file=sys.stderr)
        code = 1
    except KeyboardInterrupt:
        code = 130
    except BrokenPipeError:  # "| head"
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        code = 0
    sys.exit(code or 0)
