"""Collect ten alternating rounds on the fixed eight-hart K3 machine."""

import json
import subprocess
import time
from pathlib import Path

BOOTS = 10
CAPTURES = Path("captures")
IMAGES = {"current": "current.elf", "baseline": "baseline.elf", "opensbi": "default"}


def boot(name, filename):
    command = [
        "qemu-system-riscv64", "-machine", "k3-pico-itx", "-dtb", "k3.dtb",
        "-nographic", "-no-reboot", "-bios", IMAGES[name], "-kernel", "mbench.elf",
        "-append", "mode=bench profile=quick",
    ]
    log = CAPTURES / filename
    with log.open("wb") as stream, subprocess.Popen(
        command, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT
    ) as proc:
        # This board need not implement SBI shutdown. Wait for a complete END line.
        try:
            started = time.monotonic()
            while time.monotonic() - started < 300:
                data = log.read_bytes()
                if b"@@MBENCH:END " in data and b"\n" in data.split(b"@@MBENCH:END ")[-1]:
                    return
                if not data and time.monotonic() - started > 30:
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.2)
            print(log.read_text(errors="replace")[-4000:])
            raise RuntimeError(f"{filename}: missing mbench END")
        finally:
            if proc.poll() is None:
                proc.kill()


def main():
    CAPTURES.mkdir()
    for name in ("opensbi", "current", "baseline"):
        boot(name, f"warmup-{name}.log")
    for index in range(BOOTS):
        pair = ("current", "baseline") if index % 2 == 0 else ("baseline", "current")
        for name in (("opensbi", *pair) if index % 4 >= 2 else (*pair, "opensbi")):
            boot(name, f"{name}-{index + 1:02}.log")
        print(f"Completed round {index + 1}/{BOOTS}", flush=True)
    (CAPTURES / "manifest.json").write_text(json.dumps({"boots": BOOTS}))


if __name__ == "__main__":
    main()
