#!/usr/bin/env bash
# 별도 데이터 디렉터리와 Unix 소켓을 사용해 개발 DB와 분리한다.
set -euo pipefail
cd "$(dirname "$0")/.."
for bin in mysqld mysql mysqladmin node; do
  command -v "$bin" >/dev/null || { echo "테스트에 필요한 명령: $bin" >&2; exit 1; }
done
test_dir=$(mktemp -d /tmp/raid-test.XXXXXXXX)
socket="$test_dir/db.sock"
mysql_pid=''
cleanup() {
  if [[ -n "$mysql_pid" ]]; then
    kill "$mysql_pid" 2>/dev/null || true
    wait "$mysql_pid" 2>/dev/null || true
  fi
  rm -rf "$test_dir"
}
trap cleanup EXIT
args=(--no-defaults --datadir="$test_dir/data")
if [[ "$(id -u)" == 0 ]]; then args+=(--user=root); fi
mysqld "${args[@]}" --initialize-insecure >"$test_dir/init.log" 2>&1 || { cat "$test_dir/init.log" >&2; exit 1; }
mysqld "${args[@]}" --skip-networking --mysqlx=0 --socket="$socket" --pid-file="$test_dir/pid" >"$test_dir/server.log" 2>&1 &
mysql_pid=$!
for ((i=0; i<100; i++)); do
  if mysqladmin --no-defaults -uroot --socket="$socket" ping --silent 2>/dev/null; then break; fi
  kill -0 "$mysql_pid" 2>/dev/null || { cat "$test_dir/server.log" >&2; exit 1; }
  sleep 0.1
done
client=(mysql --no-defaults --default-character-set=utf8mb4 -uroot --socket="$socket")
"${client[@]}" -e 'CREATE DATABASE raid_test CHARACTER SET utf8mb4'
"${client[@]}" raid_test < test/schema-v1.sql
"${client[@]}" raid_test -e "INSERT INTO users(nickname) VALUES ('기존 게스트')"
for migration in sql/*.sql; do "${client[@]}" raid_test < "$migration"; done
"${client[@]}" -e "CREATE USER 'raid_api'@'%'"
sed 's/the_last_raid/raid_test/g' deploy/rds-grants.sql.example | "${client[@]}"
"${client[@]}" raid_test -e 'ALTER TABLE users AUTO_INCREMENT=9007199254740992; ALTER TABLE runs AUTO_INCREMENT=9007199254740992'
DB_SOCKET="$socket" DB_NAME=raid_test DB_USER=raid_api DB_PASSWORD='' DB_CA_FILE='' DB_SSL_CA='' \
  CORS_ORIGINS=https://raid.example CLIENT_ORIGINS=https://unity.example NODE_ENV=test node --test test/api.test.js
