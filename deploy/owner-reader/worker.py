"""Owner-bound event listener. No public socket. No general URL or cookie API."""
import asyncio
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import socket
import struct
import sys
from urllib.parse import parse_qs, urlsplit

ROOT=Path(os.environ.get("ATTENTION_BROWSER_DIR",Path(__file__).resolve().parent))
RUN=Path(os.environ.get("ATTENTION_READER_RUN","/run/attention-owner"))
BROWSER_SOCKET=Path("/run/attention-owner-browser.sock")
WAIT_FOR_LOGIN={"login_required","not_logged_in","owner_step_required","needs_login"}
VERIFY={"verification","current_gate","verification_required"}
RESTRICTED={"restricted","paused_origin","blocked","access_denied","rate_limited"}
TRANSIENT={"timeout","transport_error","navigation_error","reader_error","capacity","transient","startup_error",
           "ERR_CONNECTION_TIMED_OUT","ERR_TIMED_OUT","ERR_CONNECTION_CLOSED","ERR_CONNECTION_RESET","ERR_TUNNEL_CONNECTION_FAILED"}
FORBIDDEN=re.compile(r"https?:|www\.|xsec_|cookie[=:]|bearer\s|[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.\w+|(?<!\d)1[3-9]\d{9}(?!\d)|\d{15,}|(?:验证码|密码|访问令牌|提取码)\s*[:：]?\s*[0-9a-z_-]{3,}",re.I)
def final_card(r):
    if not isinstance(r,dict):return ("failed",None,None,[],0)
    state=r.get("state")
    if state in ("ready","media"):
        title,brief,labels,n=(r.get(k) for k in ("title","brief","labels","chars"))
        if not isinstance(title,str) or not title.strip() or len(title)>180 or FORBIDDEN.search(title):raise ValueError("title")
        if type(n)!=int or not 0<=n<=80000 or (n>0)!=(state=="ready"):raise ValueError("size")
        if not isinstance(labels,list) or len(labels)>5:raise ValueError("labels")
        if any(not isinstance(t,str) or not 1<=len(t)<=24 or FORBIDDEN.search(t) or re.search(r"[\s#@/:<>]",t) for t in labels):
            raise ValueError("labels")
        if brief is not None and (not isinstance(brief,str) or not 1<=len(brief)<=min(160,n*2//3) or FORBIDDEN.search(brief)):
            raise ValueError("summary")
        return state,title,brief,labels,n
    out="unresolved"
    if state in WAIT_FOR_LOGIN:out="needs_login"
    if state in VERIFY:out="verification"
    if state in RESTRICTED:out="blocked"
    if state in TRANSIENT:out="transient"
    if state in ("selection_rejected","bad_job","unconfirmed_region","identity_mismatch","failed"):out="failed"
    return out,None,None,[],0

def wire(x):
    return (json.dumps(x,ensure_ascii=False,separators=(",",":"))+"\n").encode()

def own_source(job):
    return {k:job.get(k) for k in ("site","canonical","direct","title")}

async def isolated_job(job,authorized):
    # The socket is activated by the system service manager. The external
    # browser job is a separate account-limited process without DB access.
    if not authorized():return {"state":"revoked"}
    s=BROWSER_SOCKET.lstat()
    if not BROWSER_SOCKET.is_socket() or s.st_uid!=os.getuid() or s.st_mode&0o077:raise ValueError("peer")
    r,w=await asyncio.open_unix_connection(str(BROWSER_SOCKET),limit=5200)
    try:
        pid,uid,_=struct.unpack("3i",w.get_extra_info("socket").getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if uid!=0 or pid!=1:raise ValueError("manager")
        # Do not transmit a source until the service has accepted the
        # caller's cgroup identity. The lease token never leaves this unit.
        if await asyncio.wait_for(r.readline(),14)!=b"BOUND\n":raise ValueError("handshake")
        if not authorized():return {"state":"revoked"}
        w.write(wire(own_source(job)));await w.drain()
        for _ in range(5):
            reply=await r.readline()
            if reply==b"CHECK\n":
                allowed=bool(authorized())
                w.write(b"YES\n" if allowed else b"NO\n");await w.drain()
                if not allowed:return {"state":"revoked"}
            else:
                if not reply or len(reply)>4600:raise ValueError("response")
                return json.loads(reply) if authorized() else {"state":"revoked"}
        raise ValueError("too_many_checks")
    finally:
        w.close()

def safe_wx(job):
    if job.get("site")!="wx":raise ValueError("source")
    url=job["canonical"]
    if not re.fullmatch(r"https://mp\.weixin\.qq\.com/s(?:/[a-zA-Z0-9_-]{20,40}|\?__biz=[A-Za-z0-9%_+./=-]{1,190}&mid=\d{1,20}&idx=\d{1,6})",url):
        raise ValueError("invalid_wechat_url")
    raw=job.get("direct");direct=None
    if "?" in url and isinstance(raw,str) and len(raw)<=3200:
        try:
            origin=urlsplit(raw)
            pairs=parse_qs(origin.query,keep_blank_values=True,max_num_fields=60)
            anchor=parse_qs(urlsplit(url).query,keep_blank_values=True)
            if (origin.scheme=="https" and origin.netloc=="mp.weixin.qq.com" and origin.path=="/s" and
                not origin.fragment and all(pairs.get(k)==v for k,v in anchor.items()) and
                len(pairs.get("sn",[]))==1 and re.fullmatch(r"[a-fA-F0-9]{16,64}",pairs["sn"][0])):
                direct=url+"&sn="+pairs["sn"][0]
        except ValueError:pass
    return {"site":"wx","canonical":url,"direct":direct}

def stamp(event,**attrs):
    # Only controlled vocabulary and numeric counters. No post IDs or links.
    print(json.dumps({"event":event,**attrs},separators=(",",":")),flush=True)

class DB:
    def __init__(self):
        import psycopg2
        path=Path(os.environ["CREDENTIALS_DIRECTORY"])/"reader"
        cfg=json.loads(path.read_text())
        host=(RUN/"db-address").read_text().strip()
        self.conn=psycopg2.connect(dbname=cfg["database"],host=host,port=5432,user="attention_card_runner",
            password=cfg["password"],connect_timeout=5,application_name="attention_owner_cards",keepalives=1,
            keepalives_idle=35,keepalives_interval=10,keepalives_count=3,options="-c statement_timeout=10000 -c lock_timeout=3000")
        self.conn.autocommit=True
        self.notify=None
        with self.conn.cursor() as cur:cur.execute("LISTEN attention_card_work")
    def scalar(self,statement,params):
        with self.conn.cursor() as cur:
            cur.execute(statement,params)
            value=cur.fetchone()[0]
            # libpq may consume NOTIFY while reading a synchronous query.
            if self.conn.notifies and self.notify is not None:
                self.conn.notifies.clear()
                asyncio.get_running_loop().call_soon(self.notify)
            return value
    def claim(self,site):return self.scalar("SELECT attention_cards.claim(%s)",(site,))
    def when(self,site):return self.scalar("SELECT attention_cards.next_wake(%s)",(site,))
    def allowed(self,task):
        return self.scalar("SELECT attention_cards.still_allowed(%s::uuid,%s::uuid)",(task["id"],task["token"]))
    def finish(self,task,data):
        state,title,brief,labels,n=data
        return self.scalar("SELECT attention_cards.finish(%s::uuid,%s::uuid,%s,%s,%s,%s::jsonb,%s)",
            (task["id"],task["token"],state,title,brief,json.dumps(labels),n))

async def xhs(job,authorized,smoke=False):
    import service
    from relay import Broker
    # Force the worker to use only the selected, immutable source identity.
    if job.get("site")!="xhs" or not authorized():return {"state":"revoked"}
    lock=(ROOT/"work/browser.lock").open("a")
    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return {"state":"capacity"}
    listener=None
    proc=None
    path=ROOT/"bridge/connect.sock"
    try:
        broker=Broker(xhs_only=True)
        if path.is_socket():path.unlink()
        if not smoke:listener=await broker.serve(path)
        proc=await asyncio.create_subprocess_exec("/bin/bash",str(ROOT/"guest.sh"),"card-test" if smoke else "production",
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE if smoke else asyncio.subprocess.DEVNULL,
            env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"},limit=65536,start_new_session=True)
        if await asyncio.wait_for(proc.stdout.readline(),35)!=b"STARTED\n":
            if smoke and proc.stderr:
                first=(await asyncio.wait_for(proc.stderr.read(1024),3)).lower()
                category=next((e for e in ("uid_map","gid_map","mount proc","overlay","permission denied",
                    "read-only file system","operation not permitted","display_unavailable","namespace") if e.encode() in first),"other")
                print("offline_browser_init",category,file=sys.stderr,flush=True)
            return {"state":"startup_error"}
        if not authorized():return {"state":"revoked"}
        proc.stdin.write(wire(own_source(job)));await proc.stdin.drain()
        output=await asyncio.wait_for(proc.stdout.readline(),85)
        if output.startswith(b"SELECT "):
            inputs=json.loads(output[7:])
            if inputs.get("site")!="xhs" or inputs.get("key")!="X01":raise ValueError("scope")
            decision=await service.judge(inputs,production=True)
            proc.stdin.write(wire({"take":decision}));await proc.stdin.drain()
            output=await asyncio.wait_for(proc.stdout.readline(),30)
        if not output or len(output)>4600:raise ValueError("reply")
        parsed=json.loads(output)
        if not authorized():return {"state":"revoked"}
        return parsed
    finally:
        if listener:
            listener.close()
            if hasattr(listener,"close_clients"):listener.close_clients()
        if proc and proc.returncode is None:
            proc.stdin.close()
            try:await asyncio.wait_for(proc.wait(),9)
            except (TimeoutError,asyncio.CancelledError):
                with contextlib.suppress(ProcessLookupError):os.killpg(proc.pid,signal.SIGKILL)
                await proc.wait()
        if path.is_socket():path.unlink()
        lock.close()

class Listener:
    def __init__(self,db):
        self.db=db
        self.wake={"xhs":asyncio.Event(),"wx":asyncio.Event()}
        self.db.notify=self.signal_work
        self.finished=asyncio.Event()
        self.error=False
        self.active_device=False
        self.devices=set()

    def notify(self):
        try:
            self.db.conn.poll()
            self.db.conn.notifies.clear()
            self.signal_work()
        except Exception:
            self.error=True;self.finished.set()

    def signal_work(self):
        for event in self.wake.values():event.set()

    async def next(self,site):
        while True:
            self.wake[site].clear()
            # Only start a browser if substantial reserve remains for prod.
            if site=="xhs" and resource_snapshot()<2460 and self.db.when(site) is not None:
                await asyncio.sleep(25)
                continue
            task=self.db.claim(site)
            if task:return task
            seconds=self.db.when(site)
            try:await asyncio.wait_for(self.wake[site].wait(),seconds)
            except TimeoutError:pass

    def complete(self,task,result):
        try:record=final_card(result)
        except (ValueError,TypeError):record=final_card({"state":"bad_job"})
        accepted=self.db.finish(task,record)
        stamp("settled",source=task["site"],outcome=record[0] if accepted else "discarded",
              chars=record[-1] if accepted else 0,labels=len(record[-2]) if accepted else 0)
        return record[0] if accepted else "discarded"

    async def xhs_loop(self):
        while True:
            task=await self.next("xhs")
            try:
                async with asyncio.timeout(160):
                    result=await isolated_job(task,lambda:self.db.allowed(task))
            except (TimeoutError,OSError,ValueError,KeyError,RuntimeError) as exc:
                stamp("browser_unavailable",error=type(exc).__name__)
                result={"state":"reader_error"}
            self.complete(task,result)
            await asyncio.sleep(6)

    async def device(self,r,w):
        peer=w.get_extra_info("socket").getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12)
        if self.active_device or struct.unpack("3i",peer)[1]!=os.getuid():
            w.close();return
        self.active_device=True
        self.devices.add(asyncio.current_task())
        task=None
        try:
            w.write(wire({"state":"connected","version":1}));await w.drain()
            while True:
                incoming=asyncio.create_task(self.next("wx"))
                lost=asyncio.create_task(r.readline())
                try:
                    done,_=await asyncio.wait([incoming,lost],return_when=asyncio.FIRST_COMPLETED)
                    if incoming in done:task=incoming.result()
                    if lost in done:return
                finally:
                    for fut in (incoming,lost):
                        if not fut.done():fut.cancel()
                    await asyncio.gather(incoming,lost,return_exceptions=True)
                if not self.db.allowed(task):task=None;continue
                w.write(wire(safe_wx(task)));await w.drain()
                raw=await asyncio.wait_for(r.readline(),105)
                if not raw or len(raw)>4200:return
                result=json.loads(raw)
                saved=self.complete(task,result);task=None
                w.write(wire({"saved":saved}));await w.drain()
                await asyncio.sleep(4)
        except (ConnectionError,TimeoutError,OSError,ValueError,KeyError,asyncio.IncompleteReadError):
            stamp("device_unavailable")
        except Exception:
            self.error=True;self.finished.set()
        finally:
            if task:
                with contextlib.suppress(Exception):self.complete(task,{"state":"transient"})
            self.devices.discard(asyncio.current_task())
            self.active_device=False
            w.close()

    async def serve(self):
        loop=asyncio.get_running_loop()
        for sig in (signal.SIGTERM,signal.SIGINT):loop.add_signal_handler(sig,self.finished.set)
        loop.add_reader(self.db.conn.fileno(),self.notify)
        path=RUN/"wx.sock"
        if path.is_socket():path.unlink()
        channel=await asyncio.start_unix_server(self.device,path=path,limit=4600)
        path.chmod(0o600)
        worker=asyncio.create_task(self.xhs_loop())
        stop=asyncio.create_task(self.finished.wait())
        stamp("listening")
        (RUN/"ready").write_text("ready\n")
        try:
            await asyncio.wait([worker,stop],return_when=asyncio.FIRST_COMPLETED)
            if worker.done() and not worker.cancelled() and worker.exception():self.error=True
        finally:
            channel.close()
            (RUN/"ready").unlink(missing_ok=True)
            path.unlink(missing_ok=True)
            loop.remove_reader(self.db.conn.fileno())
            tasks=[worker,stop,*self.devices]
            for t in tasks:t.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            self.db.conn.close()
        if self.error:raise RuntimeError("listener")

def resource_snapshot():
    info=Path("/proc/meminfo").read_text().splitlines()
    return int(next(s.split()[1] for s in info if s.startswith("MemAvailable:")))//1024

if __name__=="__main__":
    os.umask(0o077)
    try:asyncio.run(Listener(DB()).serve())
    except Exception as exc:
        stamp("reader_service_error",error=type(exc).__name__)
        sys.exit(1)
