"""Supply only selected receipts and de-identified state to the disconnected VM."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

def run(root,group,phase):
    if group not in ("access","proof") or phase not in ("feedback","freeze","test"):raise ValueError()
    def read(key):return json.loads((root/(group+"."+key+".json")).read_text())
    frozen=phase=="test"
    live=read("draft.observed" if phase=="feedback" else "revise.observed")
    payload=dict(phase=phase,group=group,live=live,draft=read("draft"))
    if phase!="feedback":payload["revise"]=read("revise")
    if frozen:
        seal=read("freeze")
        pin=(root/(group+".seal")).read_text().strip()
        if pin!=hashlib.sha256((root/(group+".freeze.json")).read_bytes()).hexdigest():raise ValueError("seal")
        payload["seal"]=seal["winner"]
    cmd=["docker","run","--pull=never","--rm","-i","--read-only","--network=none","--user=65534:65534",
         "--cap-drop=ALL","--security-opt=no-new-privileges","--pids-limit=23","--cpus=1.2","--memory=390m",
         "-v",str(root.parent/"evaluate.cjs")+":/evaluate.cjs:ro","node:24.11.1-bookworm-slim","node",
         "--no-addons","--max-old-space-size=225","/evaluate.cjs"]
    v=subprocess.run(cmd,input=json.dumps(payload).encode(),capture_output=True,timeout=178)
    if v.returncode:
        tag=v.stderr.decode(errors="ignore").strip()[:80]
        print("rejected",v.returncode,tag if tag in ("replay_failed","unfrozen","mismatch","requires_isolation","no_programs") else "container")
        sys.exit(2)
    data=json.loads(v.stdout)
    result=root/(group+"."+phase+".json")
    saved=(json.dumps(data,sort_keys=True,indent=2)+"\n").encode()
    if result.exists():
        if result.read_bytes()!=saved:raise ValueError("inconsistent result")
        print("identical replay")
    else:
        with result.open("xb") as file:file.write(saved)
    if phase=="freeze":
        pin=root/(group+".seal")
        if not pin.exists():pin.write_text(hashlib.sha256(saved).hexdigest()+"\n")
        top=data["winner"]
        print("frozen",group,top["phase"],top["index"],top["qualified"],top["paths"],"development",data["development"],"probes",data["adversarial"])
        print([(x["phase"],x["index"],x["bytes"],x["score"],x["risk"]) for x in data["trials"]])
    if phase=="feedback":print([{k:e[k] for k in ("correct","total","unsafe","missed","errors","mistakes")} for e in data])
    if phase=="test":print("held out",group,data["pass"],data["stats"],"regressions",len(data["delta"]["regressions"]))
if __name__=="__main__":
    os.umask(0o077)
    run(Path(sys.argv[1]).resolve(),sys.argv[2],sys.argv[3])
