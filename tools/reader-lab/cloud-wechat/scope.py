"""Rebind the five approved WeChat entries without a browser, login or write.
Use only an active owner's public card, a verified public original link and
the exact same spreadsheet. The URLs stay in the launcher's memory.
"""
import csv
import hashlib
import subprocess
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/"tools/reader-lab/cloud"))
from owner_batch import owned_mcp, require, fingerprint, PRODUCTION
from connection import worksheet

SCOPE=ROOT/"output/reader-tests/2026-12-31/cloud-reader/batch-scope.json"
SHEET=worksheet()
def canonical(link):
    require(isinstance(link,str) and re.fullmatch(r"https://mp\.weixin\.qq\.com/s/[a-zA-Z0-9_-]{20,40}",link))
    return link
def official_url(public_card):
    uid=public_card["content_id"]
    require(re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}",uid))
    path="/out/public/"+uid
    # Never use the host supplied by a card. Independently pin production.
    require(urlsplit(public_card["original_url"]).path==path)
    # Use the OS trust store. No -L, no cookies and no redirects followed.
    result=subprocess.run(["/usr/bin/curl","-q","--proto","=https","-sS","-o","/dev/null",
        "--max-time","12","--max-redirs","0","--write-out","%{response_code} %{redirect_url}",
        "--config","-"],input='url = "'+PRODUCTION+path+'"\n',text=True,capture_output=True,timeout=14)
    require(result.returncode==0 and result.stdout.startswith("302 "))
    return canonical(result.stdout[4:])

def sample():
    require(SCOPE.is_file() and not SCOPE.is_symlink() and SCOPE.stat().st_uid==os.getuid() and not SCOPE.stat().st_mode&0o077)
    s=json.loads(SCOPE.read_text())
    require(len(s["references"])==7 and len(set(s["references"]))==7 and hashlib.sha256(SHEET.read_bytes()).hexdigest()==s["sheet"])
    with SHEET.open(encoding="utf-8-sig",newline="") as f:sheet=list(csv.reader(f))
    results={}
    with owned_mcp() as call:
        def listed(tool):
            for offset in range(0,500,20):
                page=call(tool,{"limit":20,"offset":offset})
                yield from page["items"]
                if not page["has_more"]:return
        owned={fingerprint(s["salt"]+i["collection_id"]):i for i in listed("attention_list_collections")}
        public=list(listed("attention_list_public_content"))
        for n,h in enumerate(s["references"][:4]):
            item=owned[h]
            require(item["visibility"]=="public" and item["effective_visibility"]=="public")
            status=call("attention_get_collection_status",{"collection_id":item["collection_id"]})
            c,a=status["content"],status["collection"]
            require(c["source"]=="wechat_official_article" and c["public_safety_status"]=="allowed" and c["takedown_status"]=="none"
                and c["community_moderation_status"]=="clear" and a["collection_status"]=="active" and a["moderation_status"]=="clear"
                and a["effectively_public"] and c["title"]==item["title"])
            choices=[p for p in public if all(p[k]==item[k] for k in ("title","first_public_at","source","summary","tags"))]
            require(len(choices)==1)
            results["A%02d"%(n+1)]=official_url(choices[0])
    require(results["A04"]==canonical(sheet[1][0]))
    results["B08"]=canonical(re.search(r"https?://\S+",sheet[7][0])[0])
    require(len(set(results.values()))==5)
    return results
def source_token(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()
def commitments(values):
    return {k:source_token(v) for k,v in values.items()}

if __name__=="__main__":
    try:
        values=sample()
        print("checked_originals",len(values),"same_as_sheet",1,"no_article_requested")
    except Exception as exc:
        import traceback
        print("not_bound",type(exc).__name__,[v.lineno for v in traceback.extract_tb(exc.__traceback__)][-4:])
        sys.exit(1)
