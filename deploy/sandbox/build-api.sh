#!/bin/sh
# Builds the API binary with its target dir on /data (the root disk is too small for cargo), then the runtime image.
set -e
cd ~/build-cache
docker run --rm -v ~/shuttlecircle-dev/api:/app -v ~/build-cache/registry:/usr/local/cargo/registry -v ~/build-cache/target:/app/target -w /app rust:1-bookworm sh -c "cargo test --release --locked 2>&1 | grep -E \"test result|FAILED|panicked\"; cargo build --release --locked 2>&1 | grep -E \"^(warning|error)\" -A6 | head -60"
cp target/release/shuttlecircle ./shuttlecircle
docker build -q -t scdev-api .
