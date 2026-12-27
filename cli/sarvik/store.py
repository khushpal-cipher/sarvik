"""What the tool remembers: the gateway's address in a private file, the key in the system's key store where there is one."""
import json, os, shutil, stat, subprocess, sys, tempfile
from pathlib import Path
from . import ENV, SLUG


class Problem(Exception):
    """Something the person can fix; printed without a stack trace."""


def folder():
    own = os.environ.get(ENV + 'CONFIG_DIR')
    return Path(own) if own else Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / SLUG


def write_private(path, data, mode=0o600):
    """Whole file or nothing, readable by its owner only. A link is followed, so a linked settings file stays a link."""
    path = Path(os.path.realpath(path))
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data if isinstance(data, bytes) else data.encode())
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def load():
    p = folder() / 'config.json'
    try:
        d = json.loads(p.read_text())
        if not isinstance(d, dict):
            raise ValueError
        return d
    except FileNotFoundError:
        return {}
    except (ValueError, OSError) as e:
        raise Problem(f'{p} cannot be read ({type(e).__name__}): fix it, or delete it and run {SLUG} login again')


def save(d):
    write_private(folder() / 'config.json', json.dumps(d, indent=2) + '\n')


# --- key stores. Each: get(url) -> key or None, put(url, key), drop(url). The key never goes in a command's arguments,
# where other programs on the machine could read it.
def _run(args, text=None):
    try:
        return subprocess.run(args, input=text, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None


class Keychain:  # macOS
    label = 'the macOS keychain'
    tool = 'security'

    def _file(self):
        f = os.environ.get(ENV + 'KEYCHAIN')  # another keychain file than the login one
        return [f] if f else []

    def get(self, url):
        r = _run([self.tool, 'find-generic-password', '-s', SLUG, '-a', url, '-w', *self._file()])
        return r.stdout.strip() or None if r and r.returncode == 0 else None

    def put(self, url, key):
        q = lambda s: '"' + s.replace('\\', '\\\\').replace('"', '\\"') + '"'
        r = _run([self.tool, '-i'], ' '.join(['add-generic-password', '-U', '-s', q(SLUG), '-a', q(url), '-w', q(key), *map(q, self._file())]) + '\n')
        return bool(r) and self.get(url) == key  # "security -i" exits 0 even when the command inside failed

    def drop(self, url):
        _run([self.tool, 'delete-generic-password', '-s', SLUG, '-a', url, *self._file()])


class SecretService:  # Linux desktops
    label = 'the desktop key store'
    tool = 'secret-tool'

    def get(self, url):
        r = _run([self.tool, 'lookup', 'service', SLUG, 'account', url])
        return r.stdout.strip() or None if r and r.returncode == 0 else None

    def put(self, url, key):
        r = _run([self.tool, 'store', '--label', SLUG, 'service', SLUG, 'account', url], key)
        return bool(r) and self.get(url) == key

    def drop(self, url):
        _run([self.tool, 'clear', 'service', SLUG, 'account', url])


class File:
    label = 'a file only you can read'

    def path(self):
        return folder() / 'keys.json'

    def _all(self):
        try:
            return json.loads(self.path().read_text())
        except FileNotFoundError:
            return {}
        except ValueError:
            raise Problem(f'{self.path()} is damaged: delete it and run {SLUG} login again')

    def get(self, url):
        return self._all().get(url)

    def put(self, url, key):
        write_private(self.path(), json.dumps({**self._all(), url: key}) + '\n')
        return True

    def drop(self, url):
        d = self._all()
        if d.pop(url, None) is not None:
            write_private(self.path(), json.dumps(d) + '\n')

    def loose(self):
        return self.path().exists() and bool(stat.S_IMODE(self.path().stat().st_mode) & 0o077)


STORES = {'keychain': Keychain, 'secret-service': SecretService, 'file': File}


def system_store():
    if sys.platform == 'darwin' and shutil.which(Keychain.tool):
        return 'keychain'
    return 'secret-service' if shutil.which(SecretService.tool) else 'file'


def sign_in(url, key, kind=None):
    """Keeps the key; falls back to the private file when the system's store refuses. Returns where it went."""
    d = load()
    kind = kind or system_store()
    if not STORES[kind]().put(url, key):
        kind = 'file'
        File().put(url, key)
    old = d.get('store')
    if d.get('url') and (d['url'] != url or old != kind) and old in STORES:
        STORES[old]().drop(d['url'])  # one gateway at a time: the key it replaces does not stay behind
    save({**d, 'url': url, 'store': kind})
    return STORES[kind].label


def sign_out():
    d = load()
    if d.get('url') and d.get('store') in STORES:
        STORES[d['store']]().drop(d['url'])
    d.pop('store', None)
    save(d)


def current():
    """(url, key): the environment first, then what login kept."""
    d = load()
    url = os.environ.get(ENV + 'URL') or d.get('url')
    key = os.environ.get(ENV + 'KEY')
    if not key and url and url == d.get('url') and d.get('store') in STORES:
        key = STORES[d['store']]().get(url)
    return url, key
