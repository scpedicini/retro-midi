"""Check a deployment source without extracting any ROMs into the build."""
import hashlib
from pathlib import Path
import re
import sys
import zipfile

registry = Path(__file__).resolve().parents[1] / "Sources/RetroMIDI/SoundCanvasROMs.swift"
required = set(re.findall(r'sha256: "([0-9a-f]{64})"', registry.read_text()))
if len(required) != 5:
    sys.exit("Expected five Sound Canvas hashes")

with zipfile.ZipFile(sys.argv[1]) as archive:
    for entry in archive.infolist():
        if entry.file_size not in (32768, 262144, 1048576):
            continue
        if entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            required.discard(hashlib.sha256(archive.read(entry)).hexdigest())
if required:
    sys.exit("Incomplete Sound Canvas ROM set")
