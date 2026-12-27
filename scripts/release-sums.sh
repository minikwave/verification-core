#!/bin/sh
# Local release integrity: build the package tarball and write SHA-256 sums.
# Run by the maintainer before tagging (or inside the Railway build). No CI service is used.
set -eu
out="${1:-dist-release}"
mkdir -p "$out"
archive=$(npm pack --ignore-scripts --silent --pack-destination "$out")
( cd "$out" && sha256sum "$archive" > SHA256SUMS.txt && cat SHA256SUMS.txt )
