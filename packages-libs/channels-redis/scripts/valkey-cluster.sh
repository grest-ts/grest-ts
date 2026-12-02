#!/bin/sh
# A Valkey cluster for the cluster tests, in one container on the host network: 3 primaries and 3 replicas on
# 127.0.0.1:7101-7106, so the addresses the nodes announce work from the host as they are. Then:
#   GG_TEST_REDIS_CLUSTER_URL=redis://127.0.0.1:7101
# Stop it with: docker rm -f gg-valkey-cluster
set -eu

NAME=gg-valkey-cluster
PORTS="7101 7102 7103 7104 7105 7106"

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network host valkey/valkey:8.1-alpine sh -c "
    for p in $PORTS; do
        valkey-server --port \$p --bind 127.0.0.1 --cluster-enabled yes --cluster-config-file nodes-\$p.conf \
            --cluster-node-timeout 2000 --save '' --appendonly no --daemonize yes --logfile /data/\$p.log
    done
    exec tail -f /dev/null" >/dev/null

cli() { docker exec "$NAME" valkey-cli "$@"; }

# Runs "$@" until it succeeds, for at most 30 s.
until_ok() {
    i=0
    until "$@" >/dev/null 2>&1; do
        i=$((i + 1))
        if [ "$i" -gt 60 ]; then echo "Timed out: $*" >&2; docker exec "$NAME" sh -c 'tail -n 20 /data/*.log' >&2; exit 1; fi
        sleep 0.5
    done
}

for p in $PORTS; do until_ok cli -p "$p" ping; done
cli --cluster create $(for p in $PORTS; do printf '127.0.0.1:%s ' "$p"; done) --cluster-replicas 1 --cluster-yes >/dev/null

# Ready when every node sees the cluster as ok and every replica is in sync (a CLUSTER FAILOVER needs that).
cluster_ok() { cli -p "$1" cluster info | grep -q '^cluster_state:ok'; }
replica_synced() { cli -p "$1" info replication | grep -qE '^role:master|^master_link_status:up'; }
for p in $PORTS; do
    until_ok cluster_ok "$p"
    until_ok replica_synced "$p"
done
echo "Valkey cluster ready on 127.0.0.1:7101-7106"
