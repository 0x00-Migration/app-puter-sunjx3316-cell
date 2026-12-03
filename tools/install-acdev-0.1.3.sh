#!/usr/bin/env bash
set -euo pipefail
base=https://dl.0x00.community/acdev/0.1.3
root="$RUNNER_TEMP/puter-acdev"
mkdir -p "$root"
cd "$root"
for asset in acdev-0.1.3.tar.gz acdevrt-x86_64-unknown-linux-gnu.tar.zst acdevtools-x86_64-unknown-linux-gnu.tar.zst; do
  curl --fail --silent --show-error --location --retry 3 "$base/$asset" --output "$asset"
done
sha256sum --check <<'EOF'
f821f72e41a969c69b6e9db0e1d9561de06a2d09f2882eef3da1d710738ad24b  acdev-0.1.3.tar.gz
ba3323e4f8f31115d72b3fa0e4e0ddb55f136a933bc122e049214b8b297956ec  acdevrt-x86_64-unknown-linux-gnu.tar.zst
9363ddd6f981e0a236d533a480b5b4bd3f537abdb4071cb7ecab0fcf06c2d63c  acdevtools-x86_64-unknown-linux-gnu.tar.zst
EOF
tar -xzf acdev-0.1.3.tar.gz
mkdir -p acdev-0.1.3/libexec
tar --zstd -xf acdevrt-x86_64-unknown-linux-gnu.tar.zst -C acdev-0.1.3/libexec
tar --zstd -xf acdevtools-x86_64-unknown-linux-gnu.tar.zst -C acdev-0.1.3/libexec
echo "$root/acdev-0.1.3/bin" >> "$GITHUB_PATH"
