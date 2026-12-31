"""Build the first production release on the deployed tree, not the browser experiment."""
from pathlib import Path
import hashlib
import json
import shutil
import sys

ROOT = Path(__file__).resolve().parents[2]
BASE = "c0628d25e9fc573310e216304bf0a37c17ac780e"
# Fail closed on release drift. Never copy the workstation tree wholesale.
PINNED = {
    "apps/web/public/cli/manifest.json": "cde7c6161d62467826cde49ac221cb1ab5fec1f728157f7bd0fc3099b9048dec",
    "packages/content-reader/src/document-extractor.ts": "f3eba19dad2a973899daa7a57ba23f81992c3fa1a18bc7ed87c9fde9fd4de567",
    "pnpm-lock.yaml": "3c8f4377b2403670297ead8378faaa9eb2e9cc889ff9f564c130fcc2b6d5101f",
}
FILES = [
    "Dockerfile",
    "apps/web/src/server/collection-service.ts",
    "apps/web/src/server/owner-card.ts",
    "apps/web/src/lib/attention.ts",
    "apps/web/src/server/collection-service.test.ts",
    "apps/web/src/server/fetcher-client.ts",
    "apps/web/src/server/fetcher-client.test.ts",
    "apps/worker/src/production-handlers.ts",
    "apps/worker/src/production-reader-regressions.test.ts",
    "apps/reader-browser/src/runner.ts",
    "packages/collector/src/adapters/wechat-official-article.ts",
    "scripts/check-public-reader.ts",
    "tests/unit/collector/adapters.test.ts",
    "tests/integration/chinese-share-links.test.ts",
    "tests/integration/public-content-reading-recovery.test.ts",
]
TREES = ["packages/content-reader/src", "apps/fetcher/src", "apps/fetcher/bench", "deploy/production"]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def assemble(base: Path, dest: Path):
    if dest.exists() or not base.is_dir():
        raise SystemExit("Supply a deployment archive directory and a new destination")
    if any(digest(base / path) != sha for path, sha in PINNED.items()):
        raise SystemExit("Wrong source snapshot for this promotion")
    if any((base / "packages/db/drizzle").glob("0039*")):
        raise SystemExit("Unexpected schema")
    skip = {".git", ".next", "node_modules", "dist", "__pycache__"}
    for path in base.rglob("*"):
        if path.is_symlink() or path.name in skip or path.name in {".env", ".npmrc"} or path.suffix in {".key", ".pem", ".db"}:
            raise SystemExit("Unexpected file in base")
    shutil.copytree(base, dest)
    files = list(FILES)
    for tree in TREES:
        for file in (ROOT / tree).rglob("*"):
            if file.is_file() and file.suffix in {".ts", ".py", ".sh", ".md", ".conf", ".yaml", ".mjs"} and " " not in file.name:
                files.append(str(file.relative_to(ROOT)))
    for name in files:
        path = ROOT / name
        if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(ROOT):
            raise SystemExit("Invalid overlay input")
        (dest / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, dest / name)
    manifest = {str(p.relative_to(dest)): digest(p) for p in sorted(dest.rglob("*")) if p.is_file()}
    version = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()[:16]
    (dest / "RELEASE.json").write_text(json.dumps({"base": BASE, "id": version, "files": manifest}, sort_keys=True) + "\n")
    print(version)


if __name__ == "__main__":
    assemble(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
