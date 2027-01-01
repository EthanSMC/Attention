"""A one-task user service. No DB role, general commands, cookies or web port."""
import asyncio
import json
import os
from pathlib import Path
import socket
import struct
import sys
from worker import final_card, wire, xhs

def serve():
    if os.getuid()==0 or "CREDENTIALS_DIRECTORY" in os.environ:raise ValueError()
    with socket.fromfd(0,socket.AF_UNIX,socket.SOCK_STREAM) as sock:
        pid,uid,_=struct.unpack("3i",sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if uid!=os.getuid() or pid<=1:raise ValueError()
        groups=Path("/proc",str(pid),"cgroup").read_text().splitlines()
        demo="0::/system.slice/attention-owner-selfcheck.service" in groups
        if not demo and "0::/system.slice/attention-owner.service" not in groups:raise ValueError()
        sock.settimeout(15)
        with sock.makefile("rb") as r:
            sock.sendall(b"BOUND\n")
            request=r.readline(8192)
            if not request.endswith(b"\n"):raise ValueError()
            job=json.loads(request)
            if set(job)!={"site","canonical","direct","title"} or job["site"]!="xhs":raise ValueError()
            def authorized():
                sock.sendall(b"CHECK\n")
                return r.readline(5)==b"YES\n"
            if demo:
                job={"site":"xhs","canonical":"https://www.xiaohongshu.com/explore/"+"a"*24,
                     "direct":None,"title":"合成测试文章"}
            result=asyncio.run(xhs(job,authorized,smoke=demo))
            code,title,brief,tags,n=final_card(result)
            if code in ("ready","media"):
                reply=dict(state=code,title=title,brief=brief,labels=tags,chars=n)
            else:reply=dict(state=code)
            sock.sendall(wire(reply))

if __name__=="__main__":
    os.umask(0o077)
    try:serve()
    except Exception as exc:
        print("reader channel stopped",type(exc).__name__,file=sys.stderr)
        sys.exit(1)
