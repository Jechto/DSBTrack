#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
export GIT_TERMINAL_PROMPT=0
mount=${DSB_MOUNT:?Set DSB_MOUNT to the mounted project volume}
mountpoint -q "$mount" || { echo "Project volume is not mounted" >&2; exit 1; }
base="$mount/dsbtrack"
stage=/home/Github/dsbtrack-build
umask 027
install -d "$base/releases" "$base/data" "$stage"
exec 9>"$base/deploy.lock"
flock -n 9 || exit 0
repo="$base/source.git"
if [[ ! -d "$repo" ]]; then git init --bare "$repo"; fi
git --git-dir="$repo" fetch --quiet --no-tags https://github.com/Jechto/DSBTrack.git refs/heads/main
rev=$(git --git-dir="$repo" rev-parse --verify 'FETCH_HEAD^{commit}')
if ! git --git-dir="$repo" cat-file -e "$rev:compose.yaml" 2>/dev/null; then
  echo "No compose.yaml on main at $rev. Keeping the running release."
  exit 0
fi
old=''
if [[ -f "$base/deployed" ]]; then old=$(cat "$base/deployed"); fi
if [[ "$rev" == "$old" && "${1:-}" != --force ]]; then exit 0; fi
echo "Deploying $rev"
archive="$base/releases/$rev.tar"
git --git-dir="$repo" archive -o "$archive" "$rev"
install -d "$stage/$rev"
tar -xf "$archive" -C "$stage/$rev"
# Docker Snap can read the build context in /home. No volume-wide access needed.
compose() {
  local revision=$1
  shift
  (cd "$stage/$revision" && docker compose --project-name dsbtrack -f compose.yaml "$@")
}
compose "$rev" config --quiet
compose "$rev" build
if ! compose "$rev" up -d --wait --wait-timeout 120; then
  echo "Deployment failed for $rev" >&2
  if [[ -n "$old" ]]; then
    echo "Restoring $old"
    compose "$old" build
    compose "$old" up -d --wait --wait-timeout 120
  fi
  exit 1
fi
printf '%s\n' "$rev" > "$base/deployed.tmp"
mv "$base/deployed.tmp" "$base/deployed"
ln -sfn "$stage/$rev" "$stage/current"
echo "Healthy release $rev"
