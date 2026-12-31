"""Package only the reviewed reader overlay, against the previously verified tree."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

BASE = "e60cd8f248b6937f"
ROOT = Path(__file__).resolve().parents[2]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package(installed, output):
    manifest = json.loads((installed / "RELEASE.json").read_text())
    if manifest["id"] != BASE or hashlib.sha256(json.dumps(manifest["files"], sort_keys=True).encode()).hexdigest()[:16] != BASE:
        raise ValueError("unexpected application baseline")
    overlay = ["apps/fetcher/src/index.ts"]
    overlay.extend(str(p.relative_to(ROOT)) for p in (ROOT / "apps/fetcher/src/hl").glob("*.ts"))
    for name, original in manifest["files"].items():
        if name not in overlay and digest(installed / name) != original:
            raise ValueError("unexpected input change " + name)
    output.mkdir(mode=0o700)
    (output / "image").mkdir()
    for source in sorted(overlay):
        if not (installed / source).is_file() or digest(ROOT / source) != digest(installed / source):
            raise ValueError("test the exact deployed source: " + source)
        dest = output / source
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / source, dest)
    for name in ["compose.yaml", "promote.sh", "verify.py", "smoke.mjs", "package.py"]:
        shutil.copyfile(ROOT / "deploy/hl" / name, output / name)
    shutil.copyfile(ROOT / "deploy/hl/Dockerfile", output / "image/Dockerfile")
    app = installed / "apps/fetcher"
    for entry, name in [("src/index.ts", "index.cjs"), ("src/hl/cli.ts", "hl.cjs")]:
        subprocess.run([str(app / "node_modules/.bin/esbuild"), entry, "--bundle", "--platform=node",
                        "--target=node24", "--format=cjs", "--outfile=" + str(output / "image" / name)],
                       check=True, cwd=app)
    files = {str(p.relative_to(output)): digest(p) for p in sorted(output.rglob("*")) if p.is_file()}
    rid = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:16]
    (output / "READER.json").write_text(json.dumps({"files": files, "base": BASE, "id": rid}, sort_keys=True) + "\n")
    subprocess.run([sys.executable, "-B", str(output / "verify.py")], check=True)
    archive = output.parent / ("reader-" + rid + ".tar")
    with tarfile.open(archive, "w", format=tarfile.GNU_FORMAT) as tar:
        for name in sorted([*files, "READER.json"]):
            p = output / name
            info = tar.gettarinfo(p, arcname=name)
            if not info.isreg() or p.is_symlink():
                raise ValueError("not a regular input")
            info.uid = info.gid = info.mtime = 0
            info.mode = 0o644
            info.uname = info.gname = "root"
            with p.open("rb") as f:
                tar.addfile(info, f)
    print(digest(archive), archive.name)


if __name__ == "__main__":
    package(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
