#!/bin/sh
# Autowascenter — READ-ONLY server inventory of the Contabo VPS (62.171.143.194).
#
# Purpose: document what the EXISTING production stack looks like (compose projects,
# containers, volumes, networks, Caddy routing, database) before the new stack
# (compose project `autowascenter-new`) is placed next to it. Usage: see deploy/README.md.
#
#   sh server-inventory-readonly.sh > inventory.txt 2>&1
#
# This script ONLY READS. It never starts, stops, recreates, pulls, builds, prunes or removes
# anything, never changes Caddy, DNS or the firewall, and never prints secret VALUES:
# environment variables are listed by NAME only, connection strings are masked, .env files are
# shown as key names only. Database queries run inside BEGIN READ ONLY ... ROLLBACK.
# Run it as a user that may use docker (root or the docker group); `ufw status` needs root.
#
# Optional: point REPO at the checkout used by the old stack (default /srv/autowascenter).
REPO="${REPO:-/srv/autowascenter}"
NEW_PROJECT="autowascenter-new"

section() { printf '\n===== %s =====\n' "$1"; }

section "host"
date -u; uname -a; cat /etc/os-release 2>/dev/null | grep -E '^(NAME|VERSION)='
uptime; df -h / /var/lib/docker 2>/dev/null; free -h

section "docker versions"
docker version --format 'engine {{.Server.Version}}' 2>&1
docker compose version 2>&1

section "compose projects"
docker compose ls --all 2>&1

section "containers (all, incl. stopped)"
docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}' 2>&1

section "container mounts and networks"
for c in $(docker ps -aq); do
  docker inspect --format '{{.Name}} | restart={{.HostConfig.RestartPolicy.Name}} | readonly={{.HostConfig.ReadonlyRootfs}} | user={{.Config.User}}
  mounts: {{range .Mounts}}{{.Type}}:{{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}}->{{.Destination}}({{if .RW}}rw{{else}}ro{{end}}) {{end}}
  networks: {{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}
  published: {{range $p, $b := .NetworkSettings.Ports}}{{if $b}}{{$p}}->{{range $b}}{{.HostIp}}:{{.HostPort}} {{end}}{{end}}{{end}}' "$c" 2>&1
done

section "environment variable NAMES per container (values hidden)"
for c in $(docker ps -q); do
  printf '%s: ' "$(docker inspect --format '{{.Name}}' "$c")"
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$c" | sed 's/=.*//' | tr '\n' ' '
  echo
done

section "which database does the api use (host/db only, credentials masked)"
for c in $(docker ps -q --filter label=com.docker.compose.service=api); do
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$c" | grep '^DATABASE_URL=' \
    | sed -E 's#(postgres(ql)?://)[^@]*@#\1***:***@#'
done

section "volumes"
docker volume ls --format 'table {{.Name}}\t{{.Driver}}\t{{.Label "com.docker.compose.project"}}' 2>&1
docker system df -v 2>/dev/null | sed -n '/VOLUME NAME/,/^$/p'

section "networks"
docker network ls 2>&1
for n in $(docker network ls --filter driver=bridge -q); do
  docker network inspect --format '{{.Name}}: {{range .Containers}}{{.Name}} {{end}}' "$n" 2>&1
done

section "images"
docker image ls --format 'table {{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.CreatedSince}}\t{{.Size}}' 2>&1

section "caddy routing (Caddyfile as mounted in the running container)"
CADDY=$(docker ps -q --filter label=com.docker.compose.service=caddy | head -1)
if [ -n "$CADDY" ]; then
  docker exec "$CADDY" cat /etc/caddy/Caddyfile 2>&1
  docker exec "$CADDY" caddy version 2>&1
else
  echo "no compose service named caddy is running"; ls -la /etc/caddy 2>/dev/null
fi

section "listening ports on the host"
(ss -tulpn 2>/dev/null || netstat -tulpn 2>/dev/null) | grep -E 'LISTEN|UNCONN' | head -40

section "firewall status (read only)"
ufw status verbose 2>&1 | head -40

section "repository on the server (read only)"
if [ -d "$REPO/.git" ]; then
  git -C "$REPO" remote -v | sed -E 's#//[^@/]*@#//***@#'
  git -C "$REPO" branch --show-current
  git -C "$REPO" log -3 --format='%h %ad %s' --date=short
  git -C "$REPO" status --short | head -20
  ls -la "$REPO/deploy" 2>&1
  echo "deploy/.env keys (values hidden):"; sed -E 's/=.*/=<hidden>/' "$REPO/deploy/.env" 2>/dev/null | grep -v '^#' | grep -v '^$'
else
  echo "no git checkout at $REPO (set REPO=... to the right path)"
fi

section "database: version, tables, row counts (READ ONLY transaction)"
PG=$(docker ps -q --filter label=com.docker.compose.service=postgres | head -1)
if [ -n "$PG" ]; then
  docker exec "$PG" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -X -q' <<'SQL' 2>&1
BEGIN READ ONLY;
SELECT version();
SELECT current_database(), pg_size_pretty(pg_database_size(current_database()));
SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at;
SELECT relname AS table, n_live_tup AS approx_rows FROM pg_stat_user_tables ORDER BY relname;
SELECT status, count(*) FROM bookings GROUP BY status ORDER BY status;
SELECT min(preferred_date), max(preferred_date) FROM bookings;
SELECT conname FROM pg_constraint WHERE conname = 'bookings_no_overlap_excl';
SELECT enum_range(NULL::booking_status);
ROLLBACK;
SQL
else
  echo "no compose service named postgres is running"
fi

section "caddy container networks (candidates for CADDY_NETWORK) and who else is on them"
for c in $(docker ps -q --filter label=com.docker.compose.service=caddy); do
  for n in $(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$c"); do
    printf '%s: ' "$n"
    docker network inspect --format '{{range .Containers}}{{.Name}} {{end}}' "$n" 2>&1
  done
done

section "collision check for the new stack (expected: nothing found)"
echo "containers/volumes/networks/images whose name contains '$NEW_PROJECT':"
docker ps -a --format '{{.Names}}' | grep -- "$NEW_PROJECT" || echo "  none (containers)"
docker volume ls --format '{{.Name}}' | grep -- "$NEW_PROJECT" || echo "  none (volumes)"
docker network ls --format '{{.Name}}' | grep -- "$NEW_PROJECT" || echo "  none (networks)"
docker image ls --format '{{.Repository}}' | grep -- "$NEW_PROJECT" || echo "  none (images)"
echo "host ports 80/443 owner:"
(ss -tlpn 2>/dev/null || netstat -tlpn 2>/dev/null) | grep -E ':(80|443)\s' || echo "  not visible"

section "backups (file names only)"
BK=$(docker ps -q --filter label=com.docker.compose.service=backup | head -1)
[ -n "$BK" ] && docker exec "$BK" ls -la /backups 2>&1 | tail -20

section "end"
