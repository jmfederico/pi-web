#!/usr/bin/env sh
set -eu
umask 077

fail() {
  printf 'pi-web: %s\n' "$*" >&2
  exit 1
}

mode=install
tarball=
installed_root=
case "${1-}" in
  --rollback) mode=rollback; shift ;;
  --update-root)
    [ "$#" -eq 2 ] || fail 'Expected an installed locked root.'
    installed_root="$2"
    [ -n "$installed_root" ] || fail 'Expected an installed locked root.'
    shift 2 ;;
  --tarball)
    [ "$#" -eq 2 ] || fail 'Usage: install.sh --tarball /path/to/release.tgz'
    case "$2" in /*) tarball="$2" ;; *) fail 'Use an absolute tarball path.' ;; esac
    shift 2 ;;
  --help|-h)
    printf '%s\n' 'Usage: install.sh [--rollback | --tarball /path/to/release.tgz]' \
      'Install or update to the latest locked PI WEB release using your existing Pi.' \
      'Use --rollback to select the previous installed release without downloading anything.' \
      'No services are installed or restarted by this script. See https://pi-web.dev/install.'
    exit 0 ;;
esac
[ "$#" -eq 0 ] || fail 'Usage: install.sh [--rollback | --tarball /path/to/release.tgz]'

command -v node >/dev/null 2>&1 || fail 'Install Node.js and add it to PATH first.'
root="${installed_root:-${XDG_DATA_HOME:-$HOME/.local/share}/pi-web/locked}"
case "$root" in /*) ;; *) fail 'The locked install root must be an absolute path.' ;; esac
if [ -n "$installed_root" ]; then
  [ -f "$root/current/.pi-web-locked-release" ] || fail 'No locked release at the requested update root.'
fi
mkdir -p "$root/releases" "$root/bin"
root="$(cd -P "$root" && pwd)"
stage="$(mktemp -d "$root/.stage.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM

# rename(2) replaces the symlink itself (portable mv can follow it into the
# destination directory). Nothing else writes current or removes a release.
activate() {
  node - "$root" "$stage" "$1" "$mode" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [root, stage, candidate, mode] = process.argv.slice(2);
const current = path.join(root, 'current');
const pending = path.join(stage, 'current');
let active;
try { active = fs.readlinkSync(current); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
function releasePath(target) {
  if (!/^releases\/release\.[a-zA-Z0-9]+$/.test(target ?? '') ||
      !fs.existsSync(path.join(root, target, '.pi-web-locked-release'))) {
    throw new Error('Cannot locate a usable locked PI WEB release; nothing changed.');
  }
  return path.join(root, target);
}
let target = candidate;
if (mode === 'rollback') {
  if (active === undefined) throw new Error('No locked PI WEB installation to roll back.');
  try { target = fs.readFileSync(path.join(releasePath(active), 'previous'), 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('No previous locked PI WEB release to roll back to.');
  }
} else {
  const staged = path.join(stage, 'release');
  const version = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package/package.json'), 'utf8')).version;
  if (active !== undefined) {
    if (version(releasePath(active)) === version(staged)) {
      fs.writeSync(1, 'The staged version is already active. Keeping the current and previous releases.\n');
      process.exit(0);
    }
    fs.writeFileSync(path.join(staged, 'previous'), active);
  }
  // After this move even interrupted activations cannot remove a live release.
  fs.renameSync(staged, path.join(root, candidate));
}
releasePath(target);
fs.symlinkSync(target, pending);
fs.renameSync(pending, current);
JS
}

# A lock is needed only for promotion/rollback, not downloads or preflight.
# Holding it from this shell also works with either platform's system utilities.
promote() (
  lock="$root/.activating"
  mkdir "$lock" || fail "Another activation is in progress. If no installer is running, remove the empty directory $lock and retry."
  trap 'rmdir "$lock"' EXIT
  trap 'exit 1' HUP INT TERM
  activate "$1"
)

if [ "$mode" = rollback ]; then
  promote ''
else
  command -v npm >/dev/null 2>&1 || fail 'Install npm and add it to PATH first.'
  # The public package tarball has the same integrity-checked delivery as npm
  # global, but pack does not resolve its dependencies or run lifecycle hooks.
  # npm 12 rejects loading one filename as both the user and global config.
  : > "$stage/user.npmrc"
  : > "$stage/global.npmrc"
  npm_locked() {
    npm --global=false --userconfig="$stage/user.npmrc" --globalconfig="$stage/global.npmrc" \
      --registry=https://registry.npmjs.org --replace-registry-host=never "$@"
  }
  mkdir "$stage/release"
  if [ -z "$tarball" ]; then
    (cd "$stage" && npm_locked pack @jmfederico/pi-web@latest --prefer-online --ignore-scripts --pack-destination "$stage")
    set -- "$stage"/*.tgz
    [ "$#" -eq 1 ] && [ -f "$1" ] || fail 'npm did not produce one PI WEB release tarball.'
    tarball="$1"
  fi
  tar -xzf "$tarball" -C "$stage/release"
  (
    cd "$stage/release"
    node <<'JS'
const fs = require('node:fs');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const pkg = read('package/package.json');
const metadata = 'package/dist/locked-runtime';
if (!fs.existsSync(`${metadata}/manifest.json`) || !fs.existsSync(`${metadata}/lock.json`)) {
  throw new Error('This PI WEB release does not provide a locked runtime. Use a release that supports locked installs or install PI WEB globally with npm.');
}
const manifest = read(`${metadata}/manifest.json`);
const lock = read(`${metadata}/lock.json`);
if (pkg.name !== '@jmfederico/pi-web' || [manifest, lock, lock.packages?.['']].some(
  (file) => file?.name !== pkg.name || file?.version !== pkg.version
) || lock.lockfileVersion !== 3 || manifest.private !== true) {
  throw new Error('Locked runtime metadata does not match the PI WEB package.');
}
// npm 12 needs an explicit allowlist to rebuild native dependencies locally.
fs.writeFileSync('package.json', JSON.stringify({ ...manifest, allowScripts: { 'node-pty': true } }));
fs.copyFileSync(`${metadata}/lock.json`, 'package-lock.json');
JS
    npm_locked ci --ignore-scripts --omit=dev --include=prod --include=peer --include=optional \
      --legacy-peer-deps=false --install-strategy=hoisted --no-audit --no-fund
    npm_locked rebuild node-pty --ignore-scripts=false
    # Probe the candidate itself, never a pi-web command found earlier on PATH.
    # Import the host SDK too: the launcher runtime probe intentionally doesn't.
    ./package/dist/bin/pi-web-sessiond.sh --check-runtime
    ./package/dist/bin/pi-web.sh --version
    touch .pi-web-locked-release
  )
  launcher="$root/bin/pi-web"
  launcher_target=../current/package/dist/bin/pi-web.sh
  if [ ! -e "$launcher" ] && [ ! -L "$launcher" ]; then
    # Another first installer may win this race; check the resulting link below.
    ln -s "$launcher_target" "$launcher" || [ -L "$launcher" ]
  fi
  [ -L "$launcher" ] && [ "$(readlink "$launcher")" = "$launcher_target" ] \
    || fail "Unexpected launcher at $launcher; nothing activated."
  promote "releases/release.${stage##*.}"
fi

printf '\n%s\n' "Locked PI WEB is ready at $root/bin/pi-web." \
  'No services were restarted. Add the directory to PATH or use the full path.' \
  'First install or switching from another install method: run "pi-web install" with the locked launcher.' \
  'Existing locked services: run "pi-web restart" when ready to apply this change.' \
  'Run those commands from a host terminal; restarting services interrupts active sessions and terminals.'
