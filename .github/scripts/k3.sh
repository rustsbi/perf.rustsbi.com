set -euo pipefail
export PATH="$PWD/qemu/bin:$PATH"
curl -fLsS --retry 3 -o k3.dtb https://github.com/zevorn/spacemit-k3-qemu-images/releases/download/sdk-v1.0.2-qemu2/k3-pico-itx-qemu.dtb
echo '35e2fc80a64e41963d091cb23b142ed6dfc1e56f9e808061c6e241d7da4bf56e  k3.dtb' | sha256sum -c -
# RustSBI needs the fixed firmware RAM in the FDT as well as the SDK DRAM.
fdtput -c k3.dtb /memory@100000000
fdtput -t s k3.dtb /memory@100000000 device_type memory
fdtput -t x k3.dtb /memory@100000000 reg 1 0 0 2000000
current=$(jq -er .rustsbiCommit dist/latest.json)
baseline=$current
if test -f dist/k3/latest.json; then
  baseline=$(jq -er .rustsbiCommit dist/k3/latest.json)
fi
git clone --no-checkout https://github.com/rustsbi/rustsbi.git rustsbi
build_firmware() (
  cd rustsbi
  git switch --detach "$1"
  config=firmware/prototyper/config/default.toml
  sed -i 's/0x80000000/0x100000000/g;s/0x80200000/0x102000000/g;s/0x90000000/0x182000000/g' "$config"
  cargo prototyper build dynamic
  cp target/riscv64gc-unknown-none-elf/release/rustsbi-prototyper-dynamic.elf "../$2.elf"
  git restore "$config"
)
cargo install --locked cargo-binutils@0.4.0
build_firmware "$baseline" baseline
build_firmware "$current" current
(
  cd rustsbi
  git submodule update --init firmware/mbench
  cd firmware/mbench
  MBENCH_LOAD_ADDR=0x102000000 MBENCH_TEXT_OFFSET=0x0 cargo build --release -p mbench-target --target riscv64imac-unknown-none-elf
  cp target/riscv64imac-unknown-none-elf/release/mbench-target ../../../mbench.elf
)
python3 .github/scripts/run-k3.py
mkdir -p dist/k3
python3 .github/scripts/export-k3.py captures dist/k3/latest.json \
  --rustsbi-commit "$current" --baseline-commit "$baseline" \
  --mbench-commit "$(git -C rustsbi/firmware/mbench rev-parse HEAD)" \
  --opensbi-commit "$(cat qemu/opensbi.commit)" --qemu-commit "$QEMU_COMMIT" \
  --qemu-version "$(qemu-system-riscv64 --version | head -1) (X100 +PMP)" \
  --build-url "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
