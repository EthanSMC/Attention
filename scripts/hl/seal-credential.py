"""Send only a one-time encrypted DeepSeek credential to a verified server.

The recipient public key must come from the trusted administrator via the
existing host-pinned SSH session. No APIs receive the cleartext here.
"""
import os
import re
from pathlib import Path
import stat
import subprocess
import sys


def main():
    if len(sys.argv) != 3:
        raise SystemExit("expected recipient.pem and a new ciphertext file")
    base = Path.home() / ".config/attention"
    source = base / "deepseek.env"
    if base.is_symlink() or base.stat().st_uid != os.getuid() or base.stat().st_mode & 0o077:
        raise SystemExit("not a private config directory")
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_size > 1024:
            raise SystemExit("expected a private credential file")
        match = re.fullmatch(rb"DEEPSEEK_API_KEY=(sk-[A-Za-z0-9_-]{16,250})\r?\n?", stream.read(1025))
        if not match:
            raise SystemExit("unexpected credential format")
    result = subprocess.run(["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", sys.argv[1],
        "-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256", "-pkeyopt",
        "rsa_mgf1_md:sha256"], input=match[1], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode or len(result.stdout) != 384:
        raise SystemExit("could not wrap credential")
    with os.fdopen(os.open(sys.argv[2], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "wb") as stream:
        stream.write(result.stdout)
    print("created sealed credential")


if __name__ == "__main__":
    main()
