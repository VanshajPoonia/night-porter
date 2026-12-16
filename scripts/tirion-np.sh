#!/bin/sh
set -a
. "${NP_ENV_FILE:-$HOME/.config/night-porter/env}"
set +a
exec tirion "$@"
