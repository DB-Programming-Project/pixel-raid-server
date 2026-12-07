#!/usr/bin/env bash
# 새 릴리스의 의존성 설치 후 심볼릭 링크를 전환하고, 준비 검사 실패 시 이전 릴리스를 복원한다.
set -euo pipefail
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) process.exit(1)' ||
  { echo 'Node.js 24 이상을 설치하세요.' >&2; exit 1; }
source_dir=$(cd "$(dirname "$0")/.." && pwd)
root=/opt/pixel-raid
install -d "$root/releases"
exec 9>"$root/.deploy.lock"
flock -n 9 || { echo '다른 배포가 진행 중입니다.' >&2; exit 1; }
release=$(mktemp -d "$root/releases/api.XXXXXXXX")
chmod 755 "$release"
cp -R "$source_dir/src" "$source_dir/package.json" "$source_dir/package-lock.json" "$release/"
(cd "$release" && npm ci --omit=dev --ignore-scripts)
previous=$(readlink "$root/current" || true)
activate() {
  ln -s "$1" "$release/link.next"
  mv -Tf "$release/link.next" "$root/current"
}
activate "$release"
if systemctl restart pixel-raid; then
  for ((i=0; i<15; i++)); do
    if curl -fsS --max-time 3 "${READY_URL:-http://127.0.0.1:3000/api/ready}" >/dev/null; then
      echo "배포 완료 $release"
      exit 0
    fi
    sleep 1
  done
fi
if [[ -n "$previous" ]]; then
  activate "$previous"
  systemctl restart pixel-raid
else
  systemctl stop pixel-raid
  unlink "$root/current"
fi
echo '준비 검사 실패. journalctl -u pixel-raid 에서 원인을 확인하세요.' >&2
exit 1
