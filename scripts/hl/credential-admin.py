"""One-time provisioner. Run as the site administrator, outside the app.

Check the ciphertext checksum against the independent host-pinned transfer.
Validate the model alias with DeepSeek before enabling the credential.
"""
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tempfile


def main():
    os.umask(0o077)
    if os.geteuid() != 0 or len(sys.argv) not in (3, 5):
        raise SystemExit("expected admin privileges and release ID")
    op, release = sys.argv[1:3]
    if not re.fullmatch("[0-9a-f]{16}", release):
        raise SystemExit("unexpected release")
    public_dir = Path("/run/attention-release")
    vault = Path("/etc/attention-production/hl")
    run = Path("/run/attention-hl-secret-" + release)
    private = run / "once.pem"
    public = public_dir / (release + "-recipient.pem")
    if public_dir.is_symlink() or public_dir.stat().st_uid or public_dir.stat().st_mode & 0o022:
        raise SystemExit("untrusted delivery directory")
    if op == "init":
        run.mkdir(mode=0o700)
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:3072",
                        "-out", str(private)], check=True, stderr=subprocess.DEVNULL)
        key = subprocess.check_output(["openssl", "pkey", "-in", str(private), "-pubout"])
        with public.open("xb") as f:
            f.write(key)
        public.chmod(0o644)
        print("recipient", hashlib.sha256(key).hexdigest())
        return
    if op != "install" or len(sys.argv) != 5:
        raise SystemExit("invalid phase")
    # Only access the exact unprivileged spool, never an arbitrary local path.
    source = Path(sys.argv[3])
    reader_user = os.environ.get("ATTENTION_READER_USER", "")
    if reader_user == "root" or not re.fullmatch(r"[a-z_][a-z0-9_-]{0,30}", reader_user):
        raise SystemExit("set the dedicated unprivileged account")
    if not re.fullmatch("/home/" + re.escape(reader_user) + r"/attention-hl\.[a-zA-Z0-9]+/[a-f0-9]{16}\.sealed", str(source)):
        raise SystemExit("unexpected input path")
    if source.resolve() != source or not source.is_file() or source.stat().st_size != 384:
        raise SystemExit("invalid input file")
    with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        data = f.read(385)
    if hashlib.sha256(data).hexdigest() != sys.argv[4]:
        raise SystemExit("transport verification failed")
    if vault.is_symlink() or vault.stat().st_uid or vault.stat().st_gid != 1000 or vault.stat().st_mode & 0o777 != 0o750:
        raise SystemExit("unexpected target directory")
    destination = vault / "attention_hl_deepseek"
    if destination.exists() or destination.is_symlink():
        raise SystemExit("refusing to replace existing key")
    result = subprocess.run(["openssl", "pkeyutl", "-decrypt", "-inkey", str(private),
        "-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256", "-pkeyopt",
        "rsa_mgf1_md:sha256"], input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode or not re.fullmatch(rb"sk-[A-Za-z0-9_-]{16,250}", result.stdout):
        raise SystemExit("invalid credential")
    api = http.client.HTTPSConnection("api.deepseek.com", timeout=15, context=ssl.create_default_context())
    try:
        api.request("GET", "/models", headers={"Authorization": "Bearer " + result.stdout.decode("ascii")})
        response = api.getresponse()
        if response.status != 200:
            raise SystemExit("DeepSeek model check returned " + str(response.status))
        payload = json.loads(response.read(65536))
        if not any(x.get("id") == "deepseek-flash" for x in payload.get("data", [])):
            raise SystemExit("requested model not listed")
    except Exception:
        raise SystemExit("provider metadata unavailable") from None
    finally:
        api.close()
    with tempfile.NamedTemporaryFile(dir=vault) as f:
        f.write(result.stdout + b"\n")
        f.flush()
        os.fsync(f.fileno())
        os.fchown(f.fileno(), 0, 1000)
        os.fchmod(f.fileno(), 0o440)
        os.link(f.name, destination)
    private.unlink()
    public.unlink()
    run.rmdir()
    print("verified deepseek-flash, installed dedicated key")


if __name__ == "__main__":
    main()
