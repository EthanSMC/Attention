"""Server entry point for one scoped batch. No daemon, timer or browser UI."""
import asyncio
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import sys
import time
import service

BASE=Path(__file__).resolve().parent
LIMITS=("MemoryHigh=1320M","MemoryMax=1810M","MemorySwapMax=0","CPUQuota=105%","TasksMax=265",
        "RuntimeMaxSec=540","LimitCORE=0","NoNewPrivileges=yes","OOMPolicy=continue")
def validate(raw,seal):
    if len(raw)>21500:raise ValueError("request_size")
    items=json.loads(raw)
    if not isinstance(items,list) or len(items)!=11:raise ValueError("scope")
    proof=hashlib.sha256(service.encoded(items)).hexdigest()
    if not hmac.compare_digest(seal,proof):raise ValueError("scope")
    return items

async def call(op,entries=None):
    if op not in ("status","confirm","check","batch","shutdown"):raise ValueError("action")
    message={"op":op}
    if op=="confirm":message["entries"]=entries
    r,w=await asyncio.open_unix_connection(str(service.CONTROL),limit=66000)
    try:
        w.write(service.encoded(message));await w.drain()
        response=await asyncio.wait_for(r.readline(),385 if op=="batch" else 55)
        return json.loads(response)
    finally:
        w.close()
        await w.wait_closed()

def resource_snapshot():
    memory=Path("/proc/meminfo").read_text().splitlines()
    return int(next(s.split()[1] for s in memory if s.startswith("MemAvailable:")))//1024

async def once(items):
    if os.getuid()==0 or BASE.stat().st_mode&0o077:raise ValueError("ownership")
    if not (BASE/"private-browser").is_dir():return {"status":"authorization_needed"}
    if any(p.exists() for p in (service.CONTROL,service.TUNNEL,BASE/"display/screen.sock")):
        return {"status":"other_session_active"}
    if resource_snapshot()<2700:return {"status":"unavailable_capacity"}
    unit="attention-once-"+secrets.token_hex(8)
    command=["systemd-run","--user","--quiet","--wait","--collect","--pipe","--unit="+unit,
             *("--property="+s for s in LIMITS),"/usr/bin/python3","-B",str(BASE/"service.py"),"session"]
    process=await asyncio.create_subprocess_exec(*command,stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
    started=False
    try:
        if await asyncio.wait_for(process.stdout.readline(),50)!=b"public browser ready\n":
            return {"status":"startup_failed"}
        started=True
        approved=await call("confirm",items)
        if approved!={"status":"bound","n":len(items)}:raise ValueError("not_bound")
        check=await call("check")
        for _ in range(4):
            info=check.get("info",{})
            if info.get("gate") or info.get("account"):break
            await asyncio.sleep(1.25)
            check=await call("check")
        info=check.get("info",{})
        if info.get("gate") or not info.get("account") or info.get("signInButton"):
            return {"status":info.get("gate") or "authorization_needed","attempted":0}
        if (BASE/"display/screen.sock").exists():raise ValueError("desktop")
        result=await call("batch")
        info=await call("status")
        if result.get("status")!="batch":return {"status":"batch_failed"}
        if any(r.get("key") not in service.KEYS for r in result["items"]):raise ValueError("foreign_id")
        return {"status":"complete","signed_in":True,"manual_browser":False,"rows":result["items"],
                "gates":info["paused"],"experiment_unit":unit,"completed_at":int(time.time())}
    finally:
        if started:
            try:await call("shutdown")
            except (ValueError,TimeoutError,ConnectionError,OSError):pass
        try:await asyncio.wait_for(process.wait(),18)
        except TimeoutError:
            # Only this freshly generated unit, never the production service.
            cleanup=await asyncio.create_subprocess_exec("systemctl","--user","stop",unit,
                stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL)
            await cleanup.wait()

def main():
    os.umask(0o077)
    try:
        with (BASE/"work/batch.lock").open("a") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            data=validate(sys.stdin.buffer.read(21501),(BASE/"conf/scope").read_text().strip())
            output=asyncio.run(once(data))
            print(json.dumps(output,separators=(",",":")),flush=True)
            return 0 if output.get("status")=="complete" else 2
    except (ValueError,KeyError,TypeError,OSError,TimeoutError,RuntimeError):
        print('{"status":"not_completed"}')
        return 1
if __name__=="__main__":sys.exit(main())
