#!/bin/sh
set -eu
shape_install_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
exec "$shape_install_root/current/bin/node" \
  "$shape_install_root/current/source/packages/cli/dist/index.js" "$@"
