"""Manually opened sign-in desktop. No batch, credentials or URLs accepted."""
import asyncio
import fcntl
import json
import os
import secrets
import sys
import time
import service
from read_once import LIMITS,resource_snapshot

async def request(op):
    if op not in ("login","check","desktop","detach","shutdown"):raise ValueError()
    r,w=await asyncio.open_unix_connection(str(service.CONTROL))
    try:
        w.write(service.encoded({"op":op}))
        await w.drain()
        return json.loads(await asyncio.wait_for(r.readline(),40))
    finally:
        w.close()
        await w.wait_closed()

async def visit():
    base=service.BASE
    profile=base/"private-browser"
    if os.getuid()==0 or not profile.is_dir() or profile.is_symlink() or profile.stat().st_mode&0o077:
        raise RuntimeError("no_grant")
    if resource_snapshot()<2700 or service.CONTROL.exists() or service.TUNNEL.exists():
        raise RuntimeError("busy")
    unit="attention-authorize-"+secrets.token_hex(6)
    launch=["systemd-run","--user","--quiet","--wait","--collect","--pipe","--unit="+unit,
            *("--property="+s for s in LIMITS if not s.startswith("RuntimeMaxSec=")),
            "--property=RuntimeMaxSec=1080","/usr/bin/python3","-B",str(base/"service.py"),"authorize"]
    child=await asyncio.create_subprocess_exec(*launch,stdin=asyncio.subprocess.DEVNULL,stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL)
    up=False
    try:
        if await asyncio.wait_for(child.stdout.readline(),45)!=b"public browser ready\n":return "not_ready"
        up=True
        state=await request("desktop")
        if state.get("status")!="viewer_ready":
            info=state.get("info") or {}
            return "signed_in" if info.get("account") and not info.get("gate") else "unavailable"
        print("owner_window_ready",flush=True)
        # Only an explicit Finish, a disconnect or the desktop lifetime ends
        # this interactive operation. Never collect keyboard input here.
        source=asyncio.StreamReader()
        protocol=asyncio.StreamReaderProtocol(source)
        await asyncio.get_running_loop().connect_read_pipe(lambda:protocol,sys.stdin.buffer)
        try:await asyncio.wait_for(source.read(1),900)
        except TimeoutError:pass
        info=(await request("check")).get("info",{})
        if info.get("account") and not info.get("gate"):return "signed_in"
        return "not_confirmed"
    finally:
        if up:
            try:await request("detach");await request("shutdown")
            except Exception:pass
        try:await asyncio.wait_for(child.wait(),15)
        except TimeoutError:
            stop=await asyncio.create_subprocess_exec("systemctl","--user","stop",unit,
                stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL)
            await stop.wait()

if __name__=="__main__":
    os.umask(0o077)
    try:
        with (service.BASE/"work/batch.lock").open("a") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            result=asyncio.run(visit())
            if result in ("signed_in","not_confirmed"):
                marker=service.BASE/"work/authorization-status.json"
                tmp=marker.with_suffix(".tmp")
                with tmp.open("x") as f:
                    json.dump({"status":result,"closedAt":int(time.time())},f)
                os.replace(tmp,marker)
            print(result,flush=True)
    except Exception:print("not_ready",flush=True)
