#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
source_dir="$root/src/sqlite-src-3540100"
jobs=${JOBS:-2}

if [[ $# != 2 || ! $1 =~ ^(baseline|modified)$ || ! $2 =~ ^(trace|timing)$ ]]; then
  echo "Usage: $0 {baseline|modified} {trace|timing}" >&2
  exit 2
fi

build_dir="$root/build/connected-prefix/$1-$2"
mkdir -p "$build_dir"
cd "$build_dir"

opts=""
if [[ $1 == modified ]]; then
  opts="-DSQLITE_EXPERIMENT_CONNECTED_PREFIX"
fi
if [[ $2 == trace ]]; then
  opts="$opts -DSQLITE_EXPERIMENT_PREFIX_TRACE"
  config=(--debug --disable-amalgamation 'CFLAGS=-O0 -g3')
  target=sqlite3d
else
  config=(--disable-shared --disable-readline 'CFLAGS=-O2 -DNDEBUG')
  target=libsqlite3.a
fi

if [[ ! -f Makefile ]]; then
  "$source_dir/configure" "${config[@]}"
fi
make -j"$jobs" "OPTS=$opts" "$target"
