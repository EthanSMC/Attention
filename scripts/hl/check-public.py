"""Read-only public checks for the first Attention production cutover.

Run with python3 scripts/hl/check-public.py. Use --origin to contact the
confirmed ECS address directly with the public host name and TLS validation.
No cookie jar, login, API keys, registration, or user-generated records.
"""
import argparse
import hashlib
import os
from ipaddress import IPv4Address
import json
import subprocess
from urllib.parse import urlsplit

SITE = "https://attention.noveltystudio.cn"
OLD = "https://attention-staging.noveltystudio.cn"
ORIGIN = os.environ.get("ATTENTION_ECS_IPV4")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def get(url, code=200, redirect=None, challenge=None, origin=False):
    parts = urlsplit(url)
    args = ["curl", "-q", "-sS", "--noproxy", "*", "--connect-timeout", "5", "--max-time", "20",
            "-D", "-", "-w", "\n%{http_code}\n%{redirect_url}\n%{ssl_verify_result}"]
    if origin:
        require(ORIGIN and IPv4Address(ORIGIN).is_global, "set ATTENTION_ECS_IPV4")
        port = "443" if parts.scheme == "https" else "80"
        args += ["--resolve", f"{parts.hostname}:{port}:{ORIGIN}"]
    response = subprocess.check_output([*args, url])
    raw, status, location, tls = response.rsplit(b"\n", 3)
    headers, body = raw.split(b"\r\n\r\n", 1)
    require(int(status) == code, f"{url} unexpected status {status.decode()}")
    require(tls == b"0", f"{url} failed TLS validation")
    require(location.decode() == (redirect or ""), f"{url} unexpected redirect")
    if challenge:
        require(any(h.lower().startswith(b"www-authenticate: bearer ") and
                    f'resource_metadata="{challenge}"'.encode() in h
                    for h in headers.splitlines()), f"{url} incorrect bearer challenge")
    return body


def check(origin=False):
    def fetch(*args, **kwargs):
        return get(*args, origin=origin, **kwargs)

    def metadata(address):
        return json.loads(fetch(address))

    fetch(SITE.replace("https:", "http:") + "/ai?view=list", 308, SITE + "/ai?view=list")
    fetch(SITE + "/", 307, SITE + "/ai")
    fetch(OLD + "/", 302, SITE + "/")
    fetch(OLD + "/ai?view=list", 302, SITE + "/ai?view=list")
    feed = fetch(SITE + "/ai?view=cards").decode()
    require("最新收藏" in feed and "Attention" in feed and "__next_error__" not in feed, "feed failed")
    for path in ("/agent", "/doc/skill"):
        page = fetch(SITE + path).decode()
        require(SITE in page and OLD not in page and "127.0.0.1" not in page, f"{path} uses an old address")
    contracts = []
    for host in (SITE, OLD):
        require(metadata(host + "/api/health")["status"] == "ok", f"{host} unhealthy")
        require(b"Attention" in fetch(host + "/login"), f"{host} login page missing")
        auth = metadata(host + "/.well-known/oauth-authorization-server")
        require(auth["issuer"].rstrip("/") == host and all(
            auth[key].startswith(host + "/") for key in
            ("authorization_endpoint", "registration_endpoint", "token_endpoint", "revocation_endpoint")
        ), f"{host} invalid issuer or endpoint")
        for route, suffix, resource in (("/mcp", "", "/mcp"),
                                       ("/api/runtime/installations", "/api/runtime", "/api/runtime")):
            url = host + "/.well-known/oauth-protected-resource" + suffix
            data = metadata(url)
            require(data["resource"] == host + resource and data["authorization_servers"] == [host],
                    f"{host} resource mismatch")
            fetch(host + route, 401, challenge=url)
        cli = metadata(host + "/cli/manifest.json")
        require(cli["version"] == "0.3.21" and cli["artifact_path"] == "/cli/attention-0.3.21.mjs",
                f"{host} unexpected CLI release")
        digest = hashlib.sha256(fetch(host + cli["artifact_path"])).hexdigest()
        require(digest == cli["sha256"], f"{host} CLI digest mismatch")
        capabilities = metadata(host + "/skills/attention/capabilities/v1/index.json")
        require(capabilities["mcp"], f"{host} MCP capabilities missing")
        contracts.append((digest, capabilities))
    require(contracts[0] == contracts[1], "old and new client contracts diverged")
    print("PASS", "direct ECS" if origin else "normal DNS",
          "TLS redirects feed login agent health OAuth MCP runtime CLI capabilities")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", action="store_true", help="verify the ECS origin with SNI")
    check(parser.parse_args().origin)
