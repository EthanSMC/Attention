"""Check the exact artifact and web origins without emitting secrets or page text."""
import hashlib
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parents[2]
manifest = json.loads((root / "RELEASE.json").read_text())
prod = "attention.noveltystudio.cn"
legacy = "attention-staging.noveltystudio.cn"


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def verify():
    files = manifest["files"]
    require(manifest["id"] == hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:16], "version mismatch")
    for path, expected in files.items():
        file = root / path
        require(file.is_file() and not file.is_symlink() and file.resolve().is_relative_to(root), "invalid source")
        require(hashlib.sha256(file.read_bytes()).hexdigest() == expected, "source mismatch: " + path)
    require(manifest["base"] == "c0628d25e9fc573310e216304bf0a37c17ac780e", "wrong baseline")
    print(manifest["id"])


def fetch(host, port, path, status="200"):
    cmd = ["curl", "-q", "--silent", "--show-error", "--noproxy", "*", "--max-time", "15",
           "--connect-timeout", "4", "-w", "\n%{http_code}"]
    if port == 443:
        cmd += ["--resolve", host + ":443:127.0.0.1", "https://" + host + path]
    else:
        cmd += ["-H", "Host: " + host, "-H", "X-Forwarded-Proto: https",
                "http://127.0.0.1:" + str(port) + path]
    value = subprocess.check_output(cmd)
    data, code = value.rsplit(b"\n", 1)
    require(code.decode() == status, host + " " + path + " status " + code.decode())
    return data


def check(host, port):
    origin = "https://" + host
    require(json.loads(fetch(host, port, "/api/health")).get("status") == "ok", "liveness failed")
    if port != 443 or host == prod:
        body = fetch(host, port, "/ai?view=cards")
        require(len(body) > 1000 and b"__next_error__" not in body and b"Attention" in body, "data-backed page failed")
    else:
        fetch(host, port, "/ai?view=cards", "302")
    require(b"Attention" in fetch(host, port, "/login"), "login failed")
    issuer = json.loads(fetch(host, port, "/.well-known/oauth-authorization-server"))
    require(issuer["issuer"].rstrip("/") == origin, "issuer mismatch")
    for tail, endpoint in [("", "/mcp"), ("/api/runtime", "/api/runtime")]:
        resource = json.loads(fetch(host, port, "/.well-known/oauth-protected-resource" + tail))
        require(resource["resource"] == origin + endpoint and
                origin in resource["authorization_servers"], "audience mismatch")
    fetch(host, port, "/mcp", "401")
    cli = json.loads(fetch(host, port, "/cli/manifest.json"))
    require(cli["version"] == "0.3.21" and cli["artifact_path"] == "/cli/attention-0.3.21.mjs", "CLI changed")
    require(hashlib.sha256(fetch(host, port, cli["artifact_path"])).hexdigest() == cli["sha256"], "CLI digest mismatch")
    print("pass", host, port, "health feed login issuer mcp runtime cli")


if __name__ == "__main__":
    if sys.argv[1] == "manifest":
        verify()
    elif sys.argv[1] == "internal":
        check(prod, 9280)
        check(legacy, 9281)
    elif sys.argv[1] == "https":
        check(prod, 443)
        check(legacy, 443)
    else:
        raise SystemExit("invalid check")
