#!/bin/sh
# Bind-mounted folders arrive owned by root. Hand them to the unprivileged
# `node` user, then run Alfred as that user.
set -e
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "${ALFRED_DATA_DIR:-/data}" "${WORKSPACE:-/workspace}" 2>/dev/null || true
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
