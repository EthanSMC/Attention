"""No URLs in argv. Read service responses over an owner-only Unix socket."""
from pathlib import Path
import argparse, json, os,socket,sys
def main():
    p=argparse.ArgumentParser()
    p.add_argument("op",choices=("status","confirm","direct","search","batch","login","renew","check","desktop","detach","shutdown"))
    p.add_argument("key",nargs="?")
    a=p.parse_args()
    msg={"op":a.op}
    if a.key:msg["key"]=a.key
    if a.op=="confirm":msg["entries"]=json.loads(sys.stdin.buffer.read(21500))
    path=Path(__file__).resolve().parent/"work/owner.sock"
    if not path.is_socket() or path.stat().st_uid!=os.getuid() or path.stat().st_mode&0o077:raise ValueError()
    with socket.socket(socket.AF_UNIX) as c:
        c.settimeout(510)
        c.connect(str(path))
        c.sendall((json.dumps(msg,separators=(",",":"))+"\n").encode())
        with c.makefile("rb") as stream:
            response=stream.readline(66000)
            if not response.endswith(b"\n"):raise ValueError()
            sys.stdout.buffer.write(response)
if __name__=="__main__":
    try:main()
    except Exception:
        print("request_unavailable",file=sys.stderr)
        sys.exit(1)
