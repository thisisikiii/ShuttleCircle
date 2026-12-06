#!/bin/sh
# Build, push and deploy ShuttleCircle (api and web) to the fleet Swarm. Called by the pipeline's deploy job
# on the self-hosted runner on the manager rizqime. Rolls back on a failed health check.
# Database migrations run inside the api at start; back up first if a change touches api/migrations.
set -eu
cd "$(dirname "$0")/.."
. deploy/fleet-lib.sh

TAG=$(git rev-parse --short=12 HEAD)
SC_API_IMAGE=localhost:5000/shuttlecircle-api:$TAG
SC_WEB_IMAGE=localhost:5000/shuttlecircle-web:$TAG
export SC_API_IMAGE SC_WEB_IMAGE

preflight shuttlecircle-api /data/cluster/env/shuttlecircle.api.env /data/cluster/env/shuttlecircle.db.env \
  /data/cluster/env/shuttlecircle.waha.env /data/cluster/configs/shuttlecircle.Caddyfile
docker build --pull -t "$SC_API_IMAGE" api
docker build --pull -t "$SC_WEB_IMAGE" web
docker push "$SC_API_IMAGE"
docker push "$SC_WEB_IMAGE"

# Database backup before the api (and its migrations) changes. Runs on the node that holds the database,
# writes /data/backups/shuttlecircle/sc-<time>-<tag>.sql.gz there and keeps the newest 7.
BK="sc-backup-$TAG"
docker service create --detach=false --quiet --name "$BK" --mode replicated-job --restart-condition none \
  --constraint node.labels.fc.sc-data==true \
  --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock \
  --mount type=bind,source=/data,target=/data \
  docker:29-cli sh -c '
    set -eu; d=/data/backups/shuttlecircle; mkdir -p $d
    c=$(docker ps -q --filter label=com.docker.swarm.service.name=shuttlecircle_db | head -1)
    [ -n "$c" ] || { echo "no running db container"; exit 1; }
    f=$d/sc-$(date -u +%Y%m%d-%H%M%S)-'"$TAG"'.sql.gz
    docker exec "$c" sh -c '"'"'pg_dump -U "$POSTGRES_USER" "${POSTGRES_DB:-$POSTGRES_USER}"'"'"' | gzip > "$f"
    [ "$(gzip -dc "$f" | head -c 100 | wc -c)" -gt 0 ] || { echo "empty dump"; exit 1; }
    ls -1t $d/sc-*.sql.gz | tail -n +8 | xargs -r rm -f
    echo "backup $f $(du -h "$f" | cut -f1)"' >/dev/null
ok=$(docker service ps "$BK" --format '{{.CurrentState}}' | grep -c '^Complete' || true)
docker service logs --raw "$BK" 2>/dev/null || true
docker service rm "$BK" >/dev/null
[ "$ok" -ge 1 ] || { echo "::error::database backup failed, not deploying"; exit 1; }

docker stack deploy --detach=false -c deploy/stack.yml shuttlecircle
{ healthy http://shuttlecircle_caddy:80/api/v1/healthz && healthy http://shuttlecircle_caddy:80/; } ||
  { rollback shuttlecircle_api shuttlecircle_web; exit 1; }
echo "deployed $SC_API_IMAGE $SC_WEB_IMAGE"
