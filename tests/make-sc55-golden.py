"""Run after building the Mac app with RETROMIDI_SC55_ROMS or an installed set."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
app = root / "build/RetroMIDI.app/Contents/MacOS/RetroMIDI"
fixtures = root / "tests/fixtures"
renders = {}
with tempfile.TemporaryDirectory() as directory:
    output = Path(directory) / "out.wav"
    for song in sorted(fixtures.rglob("*.mid")):
        for speakers in (False, True):
            command = [app, "--render", "sc"]
            if speakers:
                command.append("--speakers")
            subprocess.run([*command, song, output], check=True)
            data = output.read_bytes()
            start = data.index(b"data") + 8
            size = int.from_bytes(data[start - 4:start], "little")
            key = str(song.relative_to(fixtures)) + ("|speakers" if speakers else "|direct")
            renders[key] = sha256(data[start:start + size]).hexdigest()
(fixtures / "golden-sc55.json").write_text(json.dumps(renders, indent=2) + "\n")
