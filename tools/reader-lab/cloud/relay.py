"""Per-browser CONNECT broker. The TLS session terminates at the publisher."""
import asyncio
import ipaddress
import os
import re
import socket
from pathlib import Path

# Only the official UI and the assets required by that UI. No proxy chaining,
# external "unlockers", cookies, custom signatures, or arbitrary destinations.
WX = {"mp.weixin.qq.com", "res.wx.qq.com", "mmbiz.qlogo.cn", "mmbiz.qpic.cn", "wxsnsdy.wxs.qq.com"}
XHS = {"xhslink.cn", "xhslink.com", "www.xhslink.cn", "www.xhslink.com", "xiaohongshu.com", "www.xiaohongshu.com"}
SUFFIX = (".xiaohongshu.com", ".xhscdn.com")
LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")

def allowed(host):
    if len(host)>253 or not all(LABEL.fullmatch(part) for part in host.split(".")):
        return False
    return host in WX or host in XHS or host.endswith(SUFFIX)

def public(address):
    if "%" in address:
        return False
    addr=ipaddress.ip_address(address)
    if getattr(addr,"ipv4_mapped",None):
        addr=addr.ipv4_mapped
    if addr.version==6 and (addr.sixtofour or addr.teredo or addr in ipaddress.ip_network("64:ff9b::/96")):
        return False
    return addr.is_global and not (addr.is_multicast or addr.is_reserved or addr.is_loopback or addr.is_link_local)

def request(data):
    header=data.split(b"\r\n",1)[0]
    m=re.fullmatch(rb"CONNECT ([a-z0-9.-]{1,253}):443 HTTP/1\.[01]",header)
    if not m:
        raise ValueError("invalid")
    host=m[1].decode("ascii")
    if not allowed(host):
        raise ValueError("blocked")
    return host

async def upstream(host):
    if not allowed(host):
        raise ValueError("destination")
    records=await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host,443,type=socket.SOCK_STREAM),6)
    if not records or len(records)>48 or any(not public(i[4][0]) for i in records):
        raise ValueError("not_public")
    # A single pinned IP. Do not switch IP to evade a challenge.
    chosen=next((i for i in records if i[0]==socket.AF_INET),records[0])
    address=chosen[4][0]
    r,w=await asyncio.wait_for(asyncio.open_connection(address,443,family=chosen[0]),10)
    if ipaddress.ip_address(w.get_extra_info("peername")[0])!=ipaddress.ip_address(address):
        w.close()
        raise ValueError("mismatch")
    return r,w

class Broker:
    def __init__(self,*,xhs_only=False,wx_only=False):
        if xhs_only and wx_only:raise ValueError("exclusive source")
        self.wx_only=wx_only
        self.xhs_only=xhs_only
        self.slots=asyncio.Semaphore(62)
        self.fails={"refused":0,"transport":0,"large":0}
        self.used=0
        self.connections=0
        self.active=set()

    async def transfer(self,reader,writer):
        while data:=await asyncio.wait_for(reader.read(65536),75):
            self.used+=len(data)
            if self.used>460*1024*1024:
                self.fails["large"]+=1
                raise ValueError("budget")
            writer.write(data)
            await writer.drain()

    async def accept(self,r,w):
        streams=[w]
        pending=[]
        try:
            async with self.slots:
                try:
                    header=await asyncio.wait_for(r.readuntil(b"\r\n\r\n"),5)
                    host=request(header)
                    if self.xhs_only and host in WX:raise ValueError("wrong publisher")
                    if self.wx_only and host not in WX:raise ValueError("wrong publisher")
                except (ValueError,asyncio.LimitOverrunError):
                    self.fails["refused"]+=1
                    w.write(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                    await w.drain()
                    return
                self.connections+=1
                if self.connections>2400:
                    return
                server,remote=await upstream(host)
                streams.append(remote)
                w.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                await w.drain()
                pending=[asyncio.create_task(self.transfer(r,remote)),asyncio.create_task(self.transfer(server,w))]
                await asyncio.wait(pending,return_when=asyncio.FIRST_COMPLETED)
        except (TimeoutError,OSError,ValueError,asyncio.IncompleteReadError):
            self.fails["transport"]+=1
        finally:
            for t in pending:
                if not t.done():
                    t.cancel()
            if pending:
                await asyncio.gather(*pending,return_exceptions=True)
            for s in streams:s.close()

    async def serve(self,file):
        path=Path(file)
        if path.exists() or path.is_symlink():
            raise FileExistsError("active_relay")
        listener=await asyncio.start_unix_server(self.accept,path=file,limit=16384)
        os.chmod(path,0o600)
        return listener
