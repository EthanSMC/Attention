"""Resolve only the existing private Postgres endpoint on a service restart."""
from ipaddress import ip_address
import json
import os
import pwd
from pathlib import Path
import subprocess
import tempfile
import sys

def address():
    key="attention-staging_database"
    pg="attention-staging-postgres-1"
    def shown(what,template):
        args=["network","inspect"] if what==key else ["inspect"]
        r=subprocess.run(["/usr/bin/docker",*args,"--format",template,what],capture_output=True,text=True,timeout=12,check=True)
        return r.stdout.strip()
    if shown(key,"{{.Internal}}")!="true" or shown(pg,"{{.State.Running}}")!="true":raise ValueError()
    networks=json.loads(shown(pg,"{{json .NetworkSettings.Networks}}"))
    if set(networks)!={key}:raise ValueError()
    addr=ip_address(networks[key]["IPAddress"])
    if addr.version!=4 or not addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_unspecified:raise ValueError()
    # Do not follow user-controlled file names in the service runtime directory.
    path=Path("/run/attention-owner")
    uid=pwd.getpwnam(os.environ["ATTENTION_READER_USER"]).pw_uid
    if not uid or path.is_symlink() or path.stat().st_uid!=uid or path.stat().st_mode & 0o077:raise ValueError()
    fd,name=tempfile.mkstemp(dir=path)
    with os.fdopen(fd,"w") as f:
        f.write(str(addr)+"\n");os.fchmod(f.fileno(),0o644)
    os.replace(name,path/"db-address")
if __name__=="__main__":
    try:address()
    except Exception:sys.exit("private_db_unavailable")
