#!/bin/bash
# Unpack gzipped models into the publish assets folder (uncompressed data files).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$ROOT/../models" && pwd)"
DST="$ROOT/__cursor/assets/models"
mkdir -p "$DST"
for f in "$SRC"/*.gz; do
  base="$(basename "$f" .gz)"
  if [[ ! -f "$DST/$base" ]]; then
    gzip -dc "$f" > "$DST/$base"
  fi
done
ls -lh "$DST" | head
echo "assets ready in $DST"
