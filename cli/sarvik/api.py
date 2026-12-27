"""Calls to the gateway. Standard library only."""
import ipaddress, json, urllib.error, urllib.request
from urllib.parse import urlsplit
from . import SLUG, __version__
from .store import Problem


class ApiError(Problem):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def local(host):
    try:
        return host == 'localhost' or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def clean_url(raw):
    """The gateway's address without a path. A key travels in every request, so plain http is for this machine only."""
    raw = raw.strip()
    if '://' not in raw:
        raw = ('http://' if local(raw.split(':')[0]) else 'https://') + raw
    try:
        u = urlsplit(raw)
        port = u.port
    except ValueError:
        raise Problem(f'not an address: {raw}')
    if u.scheme not in ('http', 'https') or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise Problem('the address looks like http://127.0.0.1:8787 or https://gateway.example.com')
    if u.scheme == 'http' and not local(u.hostname):
        raise Problem(f'{u.hostname} is not this machine: use https, or anyone on the way can read your key')
    host = f'[{u.hostname}]' if ':' in u.hostname else u.hostname
    path = u.path.rstrip('/')
    path = path[:-3] if path.endswith('/v1') else path
    return f'{u.scheme}://{host}{f":{port}" if port else ""}{path}'


class _Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):  # a redirect would carry the key to another host
        return None


def call(url, path, key=None, body=None, timeout=15):
    h = {'user-agent': f'{SLUG}-cli/{__version__}', 'accept': 'application/json'}
    if key:
        if not key.isascii() or not key.isprintable() or ' ' in key:
            raise Problem('that is not a key: it has a space or an unusual character in it')
        h['authorization'] = 'Bearer ' + key
    if body is not None:
        h['content-type'] = 'application/json'
    req = urllib.request.Request(url + path, headers=h, data=None if body is None else json.dumps(body).encode())
    opener = urllib.request.build_opener(_Stay, *([urllib.request.ProxyHandler({})] if local(urlsplit(url).hostname) else []))
    try:
        with opener.open(req, timeout=timeout) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read())['error']['message']
        except Exception:
            msg = 'no reason given'
        raise ApiError(e.code, f'the gateway answered {e.code}: {msg}')
    except (urllib.error.URLError, OSError) as e:
        raise ApiError(0, f'no gateway answers at {url} ({getattr(e, "reason", e)}): is it running?')
    try:
        return json.loads(raw)
    except ValueError:
        raise ApiError(0, f'{url}{path} did not answer with JSON: is that address really the gateway?')
