"""Check all files, including the build context, before activation."""
import hashlib
import json
from pathlib import Path

directory = Path(__file__).resolve().parent
m = json.loads((directory / "READER.json").read_text())
if m.get("base") != "e60cd8f248b6937f":
    raise SystemExit("invalid parent")
files = m["files"]
if hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:16] != m["id"]:
    raise SystemExit("invalid release id")
present = set()
for p in directory.rglob("*"):
    if p.is_symlink() or not (p.is_file() or p.is_dir()):
        raise SystemExit("unexpected file type")
    if p.is_file():
        present.add(str(p.relative_to(directory)))
if present != set(files) | {"READER.json"}:
    raise SystemExit("unexpected file list")
for name, sha in files.items():
    if hashlib.sha256((directory / name).read_bytes()).hexdigest() != sha:
        raise SystemExit("file differs: " + name)
print(m["id"])
