#!/usr/bin/env bash
# Unity WebGL 압축 형식과 실제 자산 형식을 각각 S3 메타데이터에 기록한다.
set -euo pipefail
build_dir=${1:?Unity WebGL 빌드 폴더 필요}
destination=${2:?s3://버킷/릴리스경로 필요}
[[ -f "$build_dir/index.html" && "$destination" == s3://* ]] || exit 2
cd "$build_dir"
upload() {
  local path=$1 name=$1 mime=application/octet-stream encoding=''
  case "$path" in
    *.br) encoding=br; name=${path%.br} ;;
    *.gz) encoding=gzip; name=${path%.gz} ;;
  esac
  case "$name" in
    *.wasm) mime=application/wasm ;;
    *.js) mime=application/javascript ;;
    *.html) mime=text/html ;;
    *.css) mime=text/css ;;
    *.json) mime=application/json ;;
    *.png) mime=image/png ;;
    *.svg) mime=image/svg+xml ;;
    *.ico) mime=image/x-icon ;;
  esac
  local -a options=(--only-show-errors --content-type "$mime")
  if [[ -n "$encoding" ]]; then options+=(--content-encoding "$encoding"); fi
  aws s3 cp "$path" "${destination%/}/${path#./}" "${options[@]}"
}
find . -type f ! -name '.DS_Store' ! -path ./index.html -print0 |
  while IFS= read -r -d '' path; do upload "$path"; done
upload ./index.html
