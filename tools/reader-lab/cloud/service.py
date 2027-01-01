"""One dedicated, in-memory browser for an owner-approved finite batch."""
import asyncio
from pathlib import Path
import hashlib
import json
import os
import re
import signal
import struct
import sys
import time
from relay import Broker

BASE=Path(os.environ.get("ATTENTION_BROWSER_DIR",Path(__file__).resolve().parent))
CONTROL=BASE/"work/owner.sock"
TUNNEL=BASE/"bridge/connect.sock"
SITES=("wx","xhs")
KEYS=("A01","A02","A03","A04","A05","A06","A07","B05","B06","B07","B08")
MODES={"status","login","renew","search","direct","batch","shutdown","check","confirm","desktop","detach"}
def encoded(value):return (json.dumps(value,separators=(",",":"))+"\n").encode()

async def judge(row,*,production=False):
    allowed=("X01",) if production else KEYS
    if set(row)!={"key","site","tags","lines"} or row["key"] not in allowed or row["site"] not in SITES:
        raise ValueError("invalid_view")
    lines=row["lines"]
    if type(row["tags"])!=int or not 0<=row["tags"]<=20 or not isinstance(lines,list) or not 0<len(lines)<=480:
        raise ValueError("invalid_view")
    if any(type(n)!=int or not 0<n<=80000 for n in lines) or sum(lines)>80000:raise ValueError("lengths")
    wx=row["site"]=="wx"
    clean=dict(row,partition="check",stable=True,matched=True,channel="visible" if wx else "app_only",
        server="verification_required" if wx else "source_not_found")
    if production and (wx or row["key"]!="X01"):raise ValueError()
    if not production and not wx and not row["key"]in ("A05","A06","A07","B06","B07"):raise ValueError()
    archive=json.loads((BASE/"judge/candidates.json").read_text())
    packet={"command":"apply","candidates":archive,"observations":{
        "version":1,"content":"visible_structure_only","rows":[clean]}}
    query=await asyncio.create_subprocess_exec("/bin/bash",str(BASE/"judge.sh"),
        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
    try:
        out,_=await asyncio.wait_for(query.communicate(encoded(packet)),20)
        if query.returncode!=0 or len(out)>15000:return []
        picks=json.loads(out)[row["site"]]
        if len(picks)!=1 or picks[0]["error"] or picks[0]["veto"] or picks[0]["key"]!=row["key"]:return []
        prefix=1 if wx else 2
        if picks[0]["take"]!=list(range(prefix,prefix+len(lines))):return []
        return [i-prefix for i in picks[0]["take"]]
    except (ValueError,KeyError,TimeoutError,TypeError):
        if query.returncode is None:query.kill()
        return []

async def handle_request(client,conn):
    try:
        secret=conn.get_extra_info("socket").getsockopt(1,17,12)
        if struct.unpack("3i",secret)[1]!=os.getuid():return
        raw=await asyncio.wait_for(client.readline(),5)
        req=json.loads(raw)
        if not isinstance(req,dict) or set(req)-{"op","key","entries"}:raise ValueError()
        op=req.get("op")
        if op not in MODES or req.get("key",KEYS[0]) not in KEYS:raise ValueError()
        if op in ("direct","search") and req.get("key") not in KEYS:raise ValueError()
        if "entries" in req:
            if op!="confirm" or hashlib.sha256(encoded(req["entries"])).hexdigest()!=seal:raise ValueError()
        if locked.locked():
            conn.write(encoded({"status":"busy"}));await conn.drain();return
        async with locked:
            if op=="shutdown":
                done.set()
                conn.write(encoded({"status":"closing"}))
            elif op=="status" and not ready.is_set():
                conn.write(encoded({"status":"starting"}))
            else:
                await asyncio.wait_for(ready.wait(),30)
                proc.stdin.write(encoded(req));await proc.stdin.drain()
                result=await asyncio.wait_for(proc.stdout.readline(),480 if op=="batch" else 100)
                for _ in range(24):
                    if result.startswith(b"SELECT "):
                        try: answer=await judge(json.loads(result[7:]))
                        except Exception:answer=[]
                        proc.stdin.write(encoded({"take":answer}));await proc.stdin.drain()
                    elif result.startswith(b"STEP "):
                        item=json.loads(result[5:])
                        name=item.get("key")
                        outcome=item.get("status")
                        if name in KEYS and isinstance(outcome,str) and re.fullmatch(r"[a-zA-Z_]{2,36}",outcome):
                            row={"key":name,"status":outcome,"at":int(time.time())}
                            for k in ("chars","han","tags","selected","matches","idLinks","alias","article","media","stable","matched","crossChecked","onlyTopicLinks"):
                                if type(item.get(k)) in (bool,int):row[k]=item[k]
                            sizes=item.get("lineUnits")
                            if isinstance(sizes,list) and 0<len(sizes)<=60 and all(type(n)==int and 0<n<=80000 for n in sizes) and sum(sizes)==row.get("chars"):
                                row["lineUnits"]=sizes
                            with (BASE/"work/results.jsonl").open("ab") as f:
                                f.write(encoded(row))
                    else:break
                    result=await asyncio.wait_for(proc.stdout.readline(),110)
                if not result:raise ValueError()
                v=json.loads(result)
                if not isinstance(v,dict) or len(result)>65536:raise ValueError()
                if op=="status":v["traffic"]={"requests":broker.connections,"errors":broker.fails,"MiB":round(broker.used/1048576,1)}
                conn.write(encoded(v))
                del result
            await conn.drain()
    except (asyncio.TimeoutError,asyncio.LimitOverrunError,ValueError,TypeError,ConnectionError,KeyError):
        conn.write(encoded({"status":"rejected"}))
    finally:conn.close()

async def launch():
    global broker,proc,ready,done,locked,seal
    if os.getuid()==0 or BASE.stat().st_mode&0o077:raise RuntimeError("unsafe_owner")
    os.umask(0o077)
    seal=(BASE/"conf/scope").read_text().strip()
    broker=Broker()
    done,ready,locked=asyncio.Event(),asyncio.Event(),asyncio.Lock()
    loop=asyncio.get_running_loop()
    for sig in (signal.SIGTERM,signal.SIGINT):loop.add_signal_handler(sig,done.set)
    listener=await broker.serve(TUNNEL)
    if CONTROL.exists():raise RuntimeError("already_running")
    controller=await asyncio.start_unix_server(handle_request,path=CONTROL,limit=24576)
    try:
        mode=sys.argv[1] if len(sys.argv)==2 else "session"
        if mode not in ("authorize","session","public"):raise ValueError("unsupported_mode")
        proc=await asyncio.create_subprocess_exec("/bin/bash",str(BASE/"guest.sh"),mode,
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,limit=1600000)
        state=await asyncio.wait_for(proc.stdout.readline(),40)
        if state!=b"STARTED\n":raise RuntimeError("start_failed")
        ready.set()
        print("public browser ready",flush=True)
        waiters=[asyncio.create_task(proc.wait()),asyncio.create_task(done.wait())]
        await asyncio.wait(waiters,return_when=asyncio.FIRST_COMPLETED)
        for waiter in waiters:
            if not waiter.done():waiter.cancel()
    finally:
        listener.close();controller.close()
        if hasattr(listener,"close_clients"):listener.close_clients()
        if "proc" in globals() and proc.returncode is None:
            proc.stdin.close()
            try:await asyncio.wait_for(proc.wait(),8)
            except asyncio.TimeoutError:proc.terminate()
        CONTROL.unlink(missing_ok=True);TUNNEL.unlink(missing_ok=True)

if __name__=="__main__":
    try:asyncio.run(launch())
    except Exception as exc:
        print("session stopped",type(exc).__name__,file=sys.stderr)
        sys.exit(1)
