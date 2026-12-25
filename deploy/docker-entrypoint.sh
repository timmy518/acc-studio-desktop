#!/bin/sh
# Starts as root only long enough to prepare what the unprivileged node user needs, then runs the server as that user.
set -e
if [ "$(id -u)" = "0" ]; then
  NODE_UID=$(id -u node)
  for d in /data /backups; do
    # data written by an image that ran as root: handed over once (a folder that already belongs to node is left alone)
    if [ -d "$d" ] && [ "$(stat -c %u "$d")" != "$NODE_UID" ]; then chown -R node:node "$d"; fi
  done
  # the master key is mounted read-only and may be readable by root alone: the node user gets a private copy
  KEY="${AGENTCHAT_MASTER_KEY_FILE:-}"
  if [ -n "$KEY" ] && [ -f "$KEY" ] && ! setpriv --reuid=node --regid=node --init-groups test -r "$KEY"; then
    mkdir -p /home/node/.agentchat
    cp "$KEY" /home/node/.agentchat/master.key
    chown -R node:node /home/node/.agentchat
    chmod 0700 /home/node/.agentchat
    chmod 0400 /home/node/.agentchat/master.key
    export AGENTCHAT_MASTER_KEY_FILE=/home/node/.agentchat/master.key
  fi
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi
exec "$@"