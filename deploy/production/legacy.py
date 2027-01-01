"""Preserve the original TLS, auth, API, OAuth and CLI routes for existing clients."""
import os
from pathlib import Path
import re
import sys


def compatibility(source):
    if source.count("server_name attention-staging.noveltystudio.cn;") != 2:
        raise ValueError("unexpected legacy virtual host")
    if source.count("proxy_pass http://127.0.0.1:9199;") < 3:
        raise ValueError("legacy proxy changed")
    if "location = / " in source or "location = /ai " in source:
        raise ValueError("existing redirect")
    text = source.replace("proxy_pass http://127.0.0.1:9199;", "proxy_pass http://127.0.0.1:9281;")
    text, count = re.subn(r"(?m)^([ \t]*listen 443 ssl;.*)$",
        r"\1" + "\n    location = / { return 302 https://attention.noveltystudio.cn/; }\n"
        "    location = /ai { return 302 https://attention.noveltystudio.cn/ai$is_args$args; }", text)
    if count != 1:
        raise ValueError("missing TLS listener")
    return text


if __name__ == "__main__":
    path = Path(sys.argv[1])
    if path.is_symlink() or not path.is_file():
        raise SystemExit("expected a regular file")
    updated = compatibility(path.read_text())
    temp = path.with_suffix(".attention-candidate")
    with temp.open("x") as stream:
        stream.write(updated)
    temp.chmod(path.stat().st_mode & 0o777)
    os.replace(temp, path)
