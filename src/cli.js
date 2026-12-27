// The command line tool (cli/) as the gateway hands it out: an installer, the package, and instructions a coding agent follows.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NAME, SLUG } from './brand.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const file = `${SLUG}-${version}-py3-none-any.whl`; // built by "npm run cli:build"
export function wheel() {
  try { const body = readFileSync(new URL('../cli/dist/' + file, import.meta.url)); return { file, body, sha256: createHash('sha256').update(body).digest('hex') }; } catch { return null; }
}
// The address the caller used. It ends up in a shell script, so anything but a plain host name falls back to the default.
export const address = host => (process.env.KIF_PUBLIC_URL || (/^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(host) ? 'http://' + host : /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) ? 'https://' + host : 'http://127.0.0.1:8787')).replace(/\/+$/, '');

export function installer(host = '') {
  const w = wheel(), at = address(host);
  if (!w) return `echo '${NAME}: the package is not built on this gateway. Whoever runs it does: npm run cli:build' >&2\nexit 1\n`;
  return `#!/bin/sh
# Installs the ${NAME} command line tool. All of it is one function, so half a download runs nothing.
set -eu
main() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsS '${at}/cli/${w.file}' -o "$tmp/${w.file}"
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/${w.file}"); else got=$(shasum -a 256 "$tmp/${w.file}"); fi
  if [ "\${got%% *}" != '${w.sha256}' ]; then echo 'The download does not match its checksum. Nothing was installed.' >&2; exit 1; fi
  if command -v uv >/dev/null 2>&1; then uv tool install --force "$tmp/${w.file}"
  elif command -v pipx >/dev/null 2>&1; then pipx install --force "$tmp/${w.file}"
  else echo 'This needs uv (https://docs.astral.sh/uv/) or pipx. Nothing was installed.' >&2; exit 1; fi
  echo 'Next: ${SLUG} login ${at}'
}
main
`;
}

export const agentSetup = (host = '') => { const at = address(host); return `Connect this coding agent to ${NAME}, the gateway at ${at}

You are the agent being connected. The person asked you to follow these steps. Tell them what you do as you go.

1. Run: ${SLUG} --version
   If it is not installed, show the person this command and run it only if they agree: curl -fsS ${at}/install.sh | sh
2. Run: ${SLUG} whoami
   If it is not signed in, ask the person to run this in their own terminal and tell you when it is done: ${SLUG} login ${at}
   Never ask for the key, never read it, and never run "${SLUG} key".
3. Pick your own name from: claude, codex, pi, omp, hermes, openclaw. If you are none of these, stop and say so.
4. Run: ${SLUG} setup <your name>
   Without a terminal it changes nothing and lists the files and settings it would change. Show that list and ask the person if they agree.
5. Only after a clear yes, run: ${SLUG} setup <your name> --yes
6. Run: ${SLUG} doctor
   Report what it says, and that the change takes effect when they start you again.
   To put everything back: ${SLUG} undo <your name>
`; };
