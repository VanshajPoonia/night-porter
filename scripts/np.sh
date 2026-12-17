#!/bin/sh
set -a
. "${NP_ENV_FILE:-$HOME/.config/night-porter/env}"
set +a
exec node "$(dirname "$0")/../src/cli.ts" "$@"
