"""Reject ROMs even when renamed, and archives that could conceal a ROM set."""
import hashlib
from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
if not root.is_dir():
    sys.exit(f"Missing artifact directory {root}")
registry = Path(__file__).resolve().parents[1] / "Sources/RetroMIDI/SoundCanvasROMs.swift"
hashes = set(re.findall(r'sha256: "([0-9a-f]{64})"', registry.read_text()))
if len(hashes) != 5:
    sys.exit("Expected five Sound Canvas hashes")
for path in root.rglob("*"):
    if not path.is_file():
        continue
    if (re.search(r"(?i)\.zip$|\.rom$|(?:sc.?55|wave|_)?rom\d*\.bin$|sc.?55.*\.bin$", path.name)
            or hashlib.sha256(path.read_bytes()).hexdigest() in hashes):
        sys.exit(f"Unexpected ROM or archive in {root}: {path}")
