"""Private SSH stdio to the owner's event worker. No shell input or URL API."""
from pathlib import Path
import json
import os
import selectors
import socket
import struct
import sys
import time

def relay():
    path=Path("/run/attention-owner/wx.sock")
    if not path.is_socket() or path.stat().st_uid!=os.getuid() or path.stat().st_mode&0o077:raise ValueError()
    with socket.socket(socket.AF_UNIX) as conn,selectors.DefaultSelector() as sel:
        conn.connect(str(path))
        if struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1]!=os.getuid():raise ValueError()
        sel.register(conn,selectors.EVENT_READ)
        sel.register(sys.stdin,selectors.EVENT_READ)
        waiting=False;handshake=False;ack=False
        incoming=b"";last=time.monotonic()
        while True:
            events=sel.select(30)
            if not events:
                if (waiting or ack) and time.monotonic()-last>115:return
                continue
            for event,_ in events:
                if event.fileobj==conn:
                    data=conn.recv(8192)
                    if not data:return
                    incoming+=data
                    if len(incoming)>8192:return
                    while b"\n" in incoming:
                        line,incoming=incoming.split(b"\n",1)
                        if waiting:return
                        item=json.loads(line)
                        if not handshake:
                            if item!={"state":"connected","version":1}:return
                            handshake=True
                        elif ack:
                            if set(item)!={"saved"} or item["saved"] not in (
                                "ready","media","discarded","failed","unresolved","transient","verification","needs_login","blocked"):return
                            ack=False
                        else:
                            if set(item)!={"site","canonical","direct"} or item["site"]!="wx":return
                            waiting=True;last=time.monotonic()
                        sys.stdout.buffer.write(line+b"\n");sys.stdout.buffer.flush()
                else:
                    result=sys.stdin.buffer.readline(4400)
                    if not waiting or not result.endswith(b"\n"):return
                    value=json.loads(result)
                    if not isinstance(value,dict) or set(value)-{"title","brief","state","labels","chars"}:return
                    conn.sendall(result)
                    waiting=False;ack=True

if __name__=="__main__":
    try:relay()
    except (OSError,ValueError):sys.exit(2)
