#!/usr/bin/env bash
# Passive scan only. Any alert not accepted in deploy/zap-rules.tsv fails.
set -euo pipefail

target="${1:?usage: zap.sh URL}"
image="ghcr.io/zaproxy/zaproxy:2.17.1@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c"

mkdir -p zap-report
cp deploy/zap-rules.tsv zap-report/
# The scanner runs as another user: let it write the report through our group.
chmod g+rwx zap-report

docker run --rm --network host --group-add "$(id -g)" -v "$PWD/zap-report:/zap/wrk:rw" "$image" \
  zap-baseline.py -t "$target" -c zap-rules.tsv -r report.html -J report.json
