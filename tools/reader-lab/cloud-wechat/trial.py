"""ECS bounded runner. Only fixed outcome codes and numeric evidence leave it."""
import asyncio
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sys
import time
from relay import Broker,WX
import service

BASE=Path(__file__).resolve().parent
KEYS=("A01","A02","A03","A04","B08")
CODES={"body","verification","blocked","login","changed","missing","identity","unexpected_navigation",
       "network","timeout","invalid_reply","unverified","size","reader_disagreement","invalid_paragraphs",
       "incomplete_selection","selection_rejected","unavailable","incomplete"}
NUMERIC={"http","articleResponses","verifyResponses","navs","chars","paragraphs","controls","blocks"}
NUMERIC.update({"refusedMain","otherOrigin","otherPath","postNavigation"})
NUMERIC.update({"widgetRequests","widgetResponses","widgetFailures","blockedResources"})
FLAGS={"manual","painted","stable","matched","closedDuringView"}
FLAGS.update({"officialSecurity","inApp","nonWeb","thirdParty","gatePage"})
STOP={"verification","blocked","login","identity","unexpected_navigation"}
def wire(v):return (json.dumps(v,ensure_ascii=True,separators=(",",":"))+"\n").encode()
def report(v):
    sys.stdout.buffer.write(wire(v));sys.stdout.buffer.flush()

async def approved(gate,assist,used):
    fixed=json.loads((BASE/"frozen/route.json").read_text())
    if hashlib.sha256(fixed["code"].encode()).hexdigest()!=fixed["hash"]:return "veto"
    p=await asyncio.create_subprocess_exec("/bin/bash",str(BASE/"decide.sh"),stdin=-1,stdout=-1,stderr=-3)
    try:
        arg=dict(code=fixed["code"],hash=fixed["hash"],state=dict(gate=gate,assist=assist,used=used,permitted=True))
        out,_=await asyncio.wait_for(p.communicate(wire(arg)),16)
        if p.returncode or out not in (b"stop\n",b"web\n",b"ownerStep\n"):return "veto"
        return out.decode().strip()
    finally:
        if p.returncode is None:p.kill();await p.wait()

def verified(mode):
    if mode=="rehearsal":
        return [dict(key=k,url="https://mp.weixin.qq.com/s/"+chr(65+i)*22) for i,k in enumerate(KEYS)]
    permitted=BASE/"permit.json"
    if not permitted.is_file() or permitted.is_symlink() or permitted.stat().st_mode&0o077:raise ValueError("permission")
    access=json.loads(permitted.read_bytes())
    if access.get("mode")!=mode or not time.time()<access["until"]<=time.time()+3600:raise ValueError("permission")
    line=sys.stdin.buffer.readline(3600)
    if not line.endswith(b"\n"):raise ValueError("incomplete")
    rows=json.loads(line)
    if not isinstance(rows,list) or len(rows)!=5:raise ValueError("scope")
    for k,r in zip(KEYS,rows):
        if set(r)!={"key","url"} or r["key"]!=k or not re.fullmatch(r"https://mp\.weixin\.qq\.com/s/[A-Za-z0-9_-]{20,40}",r["url"]):
            raise ValueError("source")
    fingerprints={r["key"]:hashlib.sha256(r["url"].encode()).hexdigest() for r in rows}
    if len(set(fingerprints.values()))!=5 or access["pins"]!=fingerprints:raise ValueError("mismatch")
    # Consume even on an interrupted dispatch. Never loop over a challenge.
    permitted.unlink()
    return rows

def safe_outcome(x,key):
    if x.get("key")!=key or x.get("reason") not in CODES:raise ValueError("bad_row")
    if any(type(x[k])!=int or not 0<=x[k]<=100000 for k in NUMERIC&x.keys()):raise ValueError("numbers")
    if any(type(x[k])!=bool for k in FLAGS&x.keys()):raise ValueError("flags")
    if x["reason"]=="body":
        if x.get("http")!=200 or not 60<=x.get("chars",0)<=80000 or not all(x.get(f) for f in ("matched","stable","painted")):
            raise ValueError("no_body")
    elif x.get("chars")!=0:raise ValueError("false_accept")
    return {k:v for k,v in x.items() if k in NUMERIC|FLAGS|{"key","reason"}}

async def owner_ack():
    loop=asyncio.get_running_loop()
    future=loop.create_future()
    def available():
        loop.remove_reader(0)
        if not future.done():future.set_result(os.read(0,32)==b"confirmed\n")
    loop.add_reader(0,available)
    try:return await asyncio.wait_for(future,930)
    except TimeoutError:return False
    finally:loop.remove_reader(0)

def memory_available():
    return int(next(i.split()[1] for i in Path("/proc/meminfo").read_text().splitlines() if i.startswith("MemAvailable:")))

async def run(mode):
    if os.getuid()==0 or BASE.stat().st_mode&0o077 or mode not in ("rehearsal","owner","public"):raise PermissionError()
    lock=(BASE/"work/trial.lock").open("a")
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    if memory_available()<2450*1024:raise RuntimeError("capacity")
    rows=verified(mode)
    # These are the publisher's own verification widget origins. Only the
    # owner-facing guest may load their static UI. No automated interaction.
    if mode=="owner":WX.update({"ssl.captcha.qq.com","t.captcha.qq.com","captcha.gtimg.com","turing.captcha.qcloud.com"})
    broker=Broker(wx_only=True)
    channel=BASE/"bridge/connect.sock"
    screen=BASE/"display/screen.sock"
    if channel.exists() or screen.exists():raise ValueError("busy")
    server=proc=None;results=[]
    order=list(KEYS) if mode=="rehearsal" else [KEYS[-1],*KEYS[:-1]]
    stopped=False;seen=set();viewed=False;offered=False;issued=set()
    try:
        if mode!="rehearsal":server=await broker.serve(channel)
        proc=await asyncio.create_subprocess_exec("/bin/bash",str(BASE/"guest.sh"),mode,stdin=-1,stdout=-1,stderr=-3,
                env={"LANG":"C.UTF-8","PATH":"/usr/bin:/bin"},start_new_session=True)
        async def read(seconds):
            ln=await asyncio.wait_for(proc.stdout.readline(),seconds)
            if not ln or len(ln)>8200:raise ValueError("no_reply")
            return json.loads(ln)
        if (await read(40))!={"kind":"standby"}:raise ValueError("not_started")
        proc.stdin.write(wire({"articles":rows}));await proc.stdin.drain()
        while True:
            msg=await read(88)
            if msg=={"kind":"done"}:break
            if stopped or len(results)>=5:raise ValueError("more_attempts")
            key=order[len(results)]
            if msg.get("key")!=key:raise ValueError("wrong_source")
            if msg["kind"]=="before":
                if mode=="rehearsal" or key in issued or await approved("open",mode=="owner" and key=="B08",viewed)!="web":
                    raise ValueError("route_veto")
                issued.add(key)
                proc.stdin.write(wire({"op":"visit"}))
            elif msg["kind"]=="verify_gate":
                if mode!="owner" or key!="B08" or key not in issued or offered:raise ValueError("gate")
                offered=await approved("verification",True,viewed)=="ownerStep"
                proc.stdin.write(wire({"op":"offer" if offered else "stop"}))
            elif msg["kind"]=="owner_view":
                if mode!="owner" or key!="B08" or viewed or not offered or not screen.is_socket():raise ValueError("owner_step")
                viewed=True
                report({"kind":"owner_required"})
                confirmed=await owner_ack()
                proc.stdin.write(wire({"op":"checked" if confirmed else "abort"}))
                await proc.stdin.drain()
                if not confirmed:
                    # Stop new navigation immediately on cancellation even
                    # if the publisher window fails to shut down cleanly.
                    row={"key":key,"reason":"verification","manual":True,"chars":0}
                    with contextlib.suppress(TimeoutError,ValueError,KeyError,OSError):
                        note=await read(2)
                        if isinstance(note,dict) and note.get("kind")=="stopped_view" and note.get("reason")=="verification":
                            row=safe_outcome(note,key)
                    report(row)
                    report({"kind":"complete","attempts":1,"body":0,"skipped":4,
                            "operator":True,"traffic":broker.connections})
                    return
            elif msg["kind"]=="decide":
                if key in seen:raise ValueError("already_judged")
                seen.add(key)
                picks=await service.judge({"key":key,"site":"wx","tags":0,"lines":msg["lines"]})
                proc.stdin.write(wire({"take":picks}))
            elif msg["kind"]=="case":
                row=safe_outcome(msg,key)
                if mode!="rehearsal" and key not in issued:raise ValueError("missing_plan")
                if row["reason"]=="body" and key not in seen:raise ValueError("unsigned")
                stopped=row["reason"] in STOP or (viewed and key=="B08" and row["reason"]!="body")
                results.append(row)
                report(row)
            else:raise ValueError("unknown_message")
            await proc.stdin.drain()
        if not stopped and len(results)!=5:raise ValueError("lost_result")
        if mode=="rehearsal" and (len(results)!=4 or any(r["reason"]!="body" for r in results[:2]) or
                results[2]["chars"]!=0 or results[3]["reason"]!="verification"):raise ValueError("synthetic_failure")
        report({"kind":"complete","attempts":len(results),"body":sum(x["reason"]=="body" for x in results),
                "skipped":5-len(results),"operator":viewed,"traffic":broker.connections})
    finally:
        if server:server.close()
        if proc is not None and proc.returncode is None:
            proc.stdin.close()
            try:await asyncio.wait_for(proc.wait(),6)
            except (TimeoutError,asyncio.CancelledError):
                with contextlib.suppress(ProcessLookupError):os.killpg(proc.pid,signal.SIGKILL)
                await proc.wait()
        for p in (screen,channel):
            if p.is_socket():p.unlink()
        lock.close()

if __name__=="__main__":
    os.umask(0o077)
    try:asyncio.run(run(sys.argv[1]))
    except Exception as e:
        report(dict(kind="stopped",detail=type(e).__name__))
        sys.exit(1)
