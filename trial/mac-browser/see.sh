#!/usr/bin/env bash
# Waits for the newest run and prints what each part saw.
sleep 8
id=${1:-$(gh run list -b mac-browser-trial -L1 --json databaseId --jq '.[0].databaseId')}
until [ "$(gh run view $id --json status --jq .status)" = completed ]; do sleep 15; done
d=/tmp/trial-$id; mkdir -p $d
gh run view $id --json jobs --jq '.jobs[]|[.databaseId,.name]|@tsv' | tr -d '\r' | while IFS=$'\t' read -r j n; do
  echo "#### $n"
  gh api --allow-escape-sequences repos/tristenlammi/Promptly/actions/jobs/$j/logs > "$d/$j.log"
  cut -c30- "$d/$j.log" | grep -aE "error:|nearly match|^(PASS|FAIL|NOTE) |took too long|^  (GET|POST)|Fatal" | cut -c1-900
done
gh run download $id -D $d/seen >/dev/null 2>&1; ls $d/seen
