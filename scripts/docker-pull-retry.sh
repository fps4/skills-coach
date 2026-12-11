#!/usr/bin/env bash
# Pull images for a CI step, trying up to three times with a pause between. A registry that answers
# 5xx for a minute (Docker Hub's token service did on 2026-12-11) should not fail a check. Only the
# pull is retried: the scan or build that follows it runs once and its failure is a real one.
#
#   scripts/docker-pull-retry.sh IMAGE [IMAGE...]
set -euo pipefail

[ "$#" -ge 1 ] || { echo "usage: $0 IMAGE [IMAGE...]" >&2; exit 2; }

attempts=3
pause="${PULL_RETRY_PAUSE:-20}"

for image in "$@"; do
  for try in $(seq 1 "$attempts"); do
    if docker pull --quiet "$image" >/dev/null; then
      echo "pulled $image"
      break
    fi
    if [ "$try" -eq "$attempts" ]; then
      echo "::error::could not pull $image after $attempts tries"
      exit 1
    fi
    echo "::warning::pull of $image failed (try $try of $attempts); retrying in ${pause}s"
    sleep "$pause"
  done
done
