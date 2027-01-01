"""Submit a fixed private trial over SSH, without placing article links on disk.
The optional local viewer appears only while the publisher asks the owner.
"""
import argparse
import json
import os
from pathlib import Path
import re
import select
import socket
import subprocess
import sys
import time

from scope import sample,commitments,require,SCOPE
from connection import connection

def ssh(extra=None):
    remote=connection()
    return ["/usr/bin/ssh","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no",
            "-o","ForwardAgent=no","-o","ForwardX11=no","-o","IdentitiesOnly=yes","-o","ConnectTimeout=15",
            "-o","ConnectionAttempts=2","-o","ServerAliveInterval=20","-o","ServerAliveCountMax=5",
            "-i",remote["identity"],
            *(extra or ["-o","ClearAllForwardings=yes"]),remote["target"]]

def write(m):
    print(json.dumps(m,separators=(",",":")),flush=True)

def view(folder):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1",0));port=probe.getsockname()[1]
    proc=subprocess.Popen(ssh(["-N","-o","ExitOnForwardFailure=yes","-L","127.0.0.1:%d:%s/display/screen.sock"%(port,folder)]),
        stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(42):
            require(proc.poll() is None)
            try:
                # Verify noVNC's static HTML only. Never inspect the live framebuffer.
                import http.client
                conn=http.client.HTTPConnection("127.0.0.1",port,timeout=1.3)
                conn.request("GET","/vnc_lite.html?scale=true")
                reply=conn.getresponse()
                require(reply.status==200 and b"noVNC" in reply.read(65000))
                conn.close()
                break
            except OSError:time.sleep(0.3)
        else:raise RuntimeError("unavailable")
        write(dict(kind="owner_required",localPort=port))
        ready,_,_=select.select([sys.stdin],[],[],885)
        return bool(ready) and sys.stdin.buffer.readline(16)==b"confirmed\n"
    finally:
        proc.terminate()
        try:proc.wait(timeout=5)
        except subprocess.TimeoutExpired:proc.kill();proc.wait()

def validate_output(v):
    if v.get("kind")=="complete":
        require(set(v)=={"kind","body","attempts","skipped","operator","traffic"} and all(
          type(x) in (int,bool) for k,x in v.items() if k!="kind"))
    else:
        require(v.get("key") in ("A01","A02","A03","A04","B08") and
                v.get("reason") in ("body","verification","blocked","login","changed","missing","identity",
                    "unexpected_navigation","network","timeout","invalid_reply","unverified","size","reader_disagreement",
                    "invalid_paragraphs","incomplete_selection","selection_rejected","unavailable","incomplete"))
        require(set(v)<={"key","reason","http","articleResponses","verifyResponses","navs","chars","paragraphs",
            "controls","blocks","manual","painted","stable","matched","refusedMain","otherOrigin","otherPath",
            "postNavigation","closedDuringView","officialSecurity","inApp","nonWeb","thirdParty","gatePage",
            "widgetRequests","widgetResponses","widgetFailures","blockedResources"} and all(type(x) in (int,bool)
                and 0<=x<=100000 for k,x in v.items() if k not in ("key","reason")))
    return v

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("experiment")
    parser.add_argument("directory",type=Path)
    parser.add_argument("--owner",action="store_true")
    args=parser.parse_args()
    require(re.fullmatch("[0-9a-f]{16}",args.experiment))
    instance=json.loads(SCOPE.read_text())["instance"]
    require(re.fullmatch("[0-9a-f]{16}",instance))
    folder=connection()["home"]+"/"+instance+"/wx-lab-"+args.experiment
    mode="owner" if args.owner else "public"
    directory=args.directory.resolve()
    require(directory.is_dir() and not directory.stat().st_mode&0o077 and directory.stat().st_uid==os.getuid())
    with (directory/"launch.reserved").open("x") as receipt:
        receipt.write(str(time.time_ns())+"\n")
    sources=sample()
    permit={"pins":commitments(sources),"until":int(time.time())+720,"mode":mode}
    p=subprocess.run([*ssh(),"cd "+folder+" && umask 077 && set -C && cat > permit.json"],
        input=json.dumps(permit).encode(),capture_output=True,timeout=30)
    require(p.returncode==0)
    payload=(json.dumps([{"key":k,"url":v} for k,v in sources.items()])+"\n").encode()
    limits=" -p NoNewPrivileges=yes -p MemoryHigh=1260M -p MemoryMax=1690M -p MemorySwapMax=0 -p CPUQuota=105% -p TasksMax=255 -p LimitCORE=0 -p RuntimeMaxSec=1330 "
    command="cd "+folder+" && systemd-run --user --wait --collect --pipe --quiet"+limits+"/usr/bin/python3 -B "+folder+"/trial.py "+mode
    child=subprocess.Popen([*ssh(),command],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    complete=False;operator=False
    try:
        child.stdin.write(payload);child.stdin.flush()
        del payload,sources
        with (directory/"cloud.jsonl").open("x") as out:
            for line in child.stdout:
                require(len(line)<2300)
                value=json.loads(line)
                if value=={"kind":"owner_required"}:
                    require(args.owner and not operator)
                    operator=True
                    decision=view(folder)
                    child.stdin.write(b"confirmed\n" if decision else b"abort\n")
                    child.stdin.flush()
                    write({"kind":"viewer_closed","acknowledged":decision})
                    continue
                if value.get("kind")=="stopped":
                    write({"kind":"stopped","class":value.get("detail") if value.get("detail") in
                      ["ValueError","RuntimeError","TimeoutError","PermissionError"] else "other"})
                    break
                validate_output(value)
                if value.get("kind")=="complete":complete=True
                out.write(json.dumps(value,separators=(",",":"))+"\n");out.flush()
                write(value)
    finally:
        child.stdin.close()
        try:child.wait(timeout=12)
        except subprocess.TimeoutExpired:child.terminate();child.wait(timeout=10)
    require(complete and child.returncode==0)
if __name__=="__main__":
    os.umask(0o077)
    try:main()
    except Exception as e:
        import traceback
        print("experiment_halted",type(e).__name__,[r.lineno for r in traceback.extract_tb(e.__traceback__)[-3:]])
        sys.exit(1)
