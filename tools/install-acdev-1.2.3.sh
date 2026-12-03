#!/usr/bin/env bash
set -euo pipefail

base=https://dl.0x00.community/acdev/1.2.3
install_dir="$RUNNER_TEMP/puter-acdev"
mkdir -p "$install_dir"
cd "$install_dir"
for asset in acdev-1.2.3.tar.gz acdevrt-x86_64-unknown-linux-gnu.tar.zst acdevtools-x86_64-unknown-linux-gnu.tar.zst; do
  curl --fail --silent --show-error --location --retry 3 "$base/$asset" --output "$asset"
done

sha256sum --check <<'EOF'
113b023c52e14beabc30b454eb36089bdcb7a271da359e3c2fcf5061c17dd249  acdev-1.2.3.tar.gz
20b0490e03aba26afe5dd98297f0c5ccfa6d7d3e80cadd770e0647ae55812a88  acdevrt-x86_64-unknown-linux-gnu.tar.zst
1dd720c48457f8169f222c11c4a490f50984b39bf3bd38b82bd9906bf0c062c4  acdevtools-x86_64-unknown-linux-gnu.tar.zst
EOF

tar -xzf acdev-1.2.3.tar.gz
mkdir -p acdev-1.2.3/libexec
tar --zstd -xf acdevrt-x86_64-unknown-linux-gnu.tar.zst -C acdev-1.2.3/libexec
tar --zstd -xf acdevtools-x86_64-unknown-linux-gnu.tar.zst -C acdev-1.2.3/libexec
echo "$install_dir/acdev-1.2.3/bin" >> "$GITHUB_PATH"
test -x "$install_dir/acdev-1.2.3/libexec/acdev"
echo "ACDEV_RUNTIME=$install_dir/acdev-1.2.3/libexec/acdev" >> "$GITHUB_ENV"
