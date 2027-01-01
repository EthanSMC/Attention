"""Re-create the approved sample in memory. Never read browser credentials."""
from __future__ import annotations
import argparse
from connection import connection,worksheet
from contextlib import contextmanager
import csv
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import tomllib
from urllib.parse import urlsplit
import uuid

PRODUCTION="https://attention.noveltystudio.cn"
MCP_ORIGIN=PRODUCTION+"/mcp"
def require(value):
    if not value:raise ValueError("input_or_grant_changed")

def fingerprint(s):
    return hashlib.sha256(s.encode()).hexdigest()

@contextmanager
def owned_mcp():
    cfg=tomllib.loads((Path.home()/".codex/config.toml").read_text()).get("mcp_servers",{})
    require(cfg.get("attention",{}).get("url")==MCP_ORIGIN)
    args=["codex"]
    for switch in ["apps","plugins","shell_tool","unified_exec","hooks"]:
        args.extend(["--disable",switch])
    for name in cfg:
        if name!="attention":
            require(re.fullmatch("[a-zA-Z0-9_-]+",name))
            args.extend(["-c","mcp_servers."+name+".enabled=false"])
    args.extend(["app-server","--stdio"])
    child=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                           start_new_session=True)
    sequence=0
    run_id=str(uuid.uuid4())
    def rpc(method,params):
        nonlocal sequence
        sequence+=1
        message={"method":method,"params":params,"jsonrpc":"2.0"}
        if method!="initialized":message["id"]=sequence
        child.stdin.write((json.dumps(message)+"\n").encode())
        child.stdin.flush()
        if method=="initialized":return None
        while line:=child.stdout.readline():
            response=json.loads(line)
            if "method" not in response and response.get("id")==sequence:
                require("error" not in response)
                return response["result"]
        raise OSError("ended_transport")
    def timeout(*args):
        raise TimeoutError()
    signal.signal(signal.SIGALRM,timeout)
    signal.alarm(90)
    try:
        rpc("initialize",{"clientInfo":{"name":"attention_batch_owner","title":"Attention approved reader","version":"1.0.0"},
                          "capabilities":{"experimentalApi":True}})
        rpc("initialized",{})
        tid=rpc("thread/start",{"ephemeral":True,"sandbox":"read-only","approvalPolicy":"never","cwd":os.getcwd()})["thread"]["id"]
        servers=rpc("mcpServerStatus/list",{"serverName":"attention","detail":"toolsAndAuthOnly","threadId":tid})["data"]
        item=next(s for s in servers if s["name"]=="attention")
        require(item.get("httpOrigin",PRODUCTION)==PRODUCTION)
        def call(tool,params):
            require(tool in ("attention_get_collection_status","attention_list_collections","attention_list_public_content") and tool in item["tools"])
            context={"skill_id":"attention","skill_version":"1.4.0","workflow_run_id":run_id}
            response=rpc("mcpServer/tool/call",{"threadId":tid,"server":"attention","tool":tool,
                          "arguments":{**params,"client_context":context}})
            require(not response.get("isError"))
            result=response.get("structuredContent")
            if not isinstance(result,dict):result=json.loads(response["content"][0]["text"])
            require(not result.get("error"))
            return result
        yield call
    finally:
        signal.alarm(0)
        child.stdin.close()
        try:child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.terminate()
            try:child.wait(timeout=4)
            except subprocess.TimeoutExpired:child.kill();child.wait()

def note_title(value):
    return re.sub(r"\s*-\s*小红书$","",value)

def values(obj):
    if isinstance(obj,str):yield obj
    if isinstance(obj,dict):
        for item in obj.values():yield from values(item)
    if isinstance(obj,list):
        for item in obj:yield from values(item)

def reconstruct(source,ctx,call):
    require(hashlib.sha256(source.read_bytes()).hexdigest()==ctx["sheet"])
    with source.open(encoding="utf-8-sig",newline="") as f:sheet=list(csv.reader(f))
    prior=json.loads((source.parent/"local-fetcher-e2e-results.json").read_text())["results"]
    refs=ctx["references"]
    require(len(refs)==7 and len(set(refs))==7)
    found={}
    for n in range(0,500,20):
        listing=call("attention_list_collections",{"limit":20,"offset":n})
        for item in listing["items"]:
            ref=fingerprint(ctx["salt"]+item["collection_id"])
            if ref in refs:found[ref]=item["collection_id"]
        if len(found)==7 or n+20>=listing["total_count"]:break
    require(len(found)==7)
    entries=[]
    for n,ref in enumerate(refs):
        st=call("attention_get_collection_status",{"collection_id":found[ref]})
        require(st["collection"]["collection_status"]=="active" and st["collection"]["moderation_status"]=="clear")
        c=st["content"]
        url=c["public_read_url"]
        address=urlsplit(url)
        site="xhs" if n>=4 else "wx"
        require(c["source"]==("xiaohongshu" if n>=4 else "wechat_official_article"))
        entries.append({"key":f"A{n+1:02}","site":site,"url":url,"title":note_title(c["title"]) if n>=4 else "",
                        "identity":address.path.split("/")[-1] if n>=4 else ""})
        time.sleep(.15)
    require(sheet[1][0]==entries[3]["url"])
    for n in (5,6,7,8):
        text=sheet[n-1][0]
        url=re.search(r"https?://\S+",text)[0]
        key=f"B{n:02}"
        if n==8:
            entries.append({"key":key,"site":"wx","url":url,"title":"","identity":""})
            continue
        record=next(x for x in prior if x["row"]==n)
        require(fingerprint(text)[:16]==record["originalFingerprint"])
        note=next((m[0] for s in values(record["resolve"]["finalUrl"]) if (m:=re.search(r"\b[a-f0-9]{24}\b",s))),None)
        title=record["metadata"].get("title")
        if n==7:
            require(note==entries[4]["identity"])
            title=entries[4]["title"]
        require((n==5 and not note) or (n>5 and note and title))
        entries.append({"key":key,"site":"xhs","url":url.replace("http://","https://"),
                        "title":note_title(title) if note else "","identity":note or ""})
    data=(json.dumps(entries,separators=(",",":"))+"\n").encode()
    require(hmac.compare_digest(hashlib.sha256(data).hexdigest(),ctx["seal"]))
    return data

def main():
    options=argparse.ArgumentParser()
    options.add_argument("scope",type=Path)
    options.add_argument("--run",action="store_true",help="Invoke only this verified batch on its approved ECS")
    args=options.parse_args()
    f=args.scope
    require(f.is_file() and not f.is_symlink() and f.stat().st_uid==os.getuid() and not f.stat().st_mode&0o077)
    scope=json.loads(f.read_text())
    source=worksheet()
    with owned_mcp() as call:
        payload=reconstruct(source,scope,call)
    if not args.run:
        print("授权范围和 11 个入口均已核对。没有启动浏览器。")
        return
    node=scope["instance"]
    require(re.fullmatch("[0-9a-f]{16}",node))
    remote=connection()
    command=["ssh","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no",
             "-o","ConnectTimeout=15","-o","ConnectionAttempts=2","-o","ForwardAgent=no",
             "-o","ClearAllForwardings=yes","-o","IdentitiesOnly=yes","-o","ServerAliveInterval=15",
             "-o","ServerAliveCountMax=6","-i",remote["identity"],remote["target"],
             "cd "+remote["home"]+"/"+node+" && python3 -B read_once.py"]
    task=subprocess.run(command,input=payload,capture_output=True,timeout=590)
    result=json.loads(task.stdout)
    if task.returncode or result.get("status")!="complete":
        print("没有完成读取。请核对授权、平台验证状态和容量。未自动重试。")
        sys.exit(2)
    for row in result["rows"]:
        require(row["key"] in ("A05","A06","A07","B05","B06","B07"))
        require(re.fullmatch("[a-zA-Z_]{2,36}",row["status"]))
        print(row["key"],row["status"],int(row.get("chars",0)))
if __name__=="__main__":
    try:main()
    except Exception:
        print("未能核对输入或完成读取，已停止。",file=sys.stderr)
        sys.exit(1)
