"""Bundle the compiled overlay alone. Never copy an .env, profile, uploaded
content or a native library from the workstation into the web image."""
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import sys
import tarfile

HERE=Path(__file__).resolve().parent
def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def pack(work,release):
    if not re.fullmatch("[0-9a-f]{16}",release):raise ValueError("release")
    out=work/"artifact"
    web=out/"web"
    web.mkdir(parents=True,exist_ok=False)
    for name in ["promote.sh","install.sql","admin.py","attention-owner.service","resolve-db.py","compose.yaml",
                 "attention-owner-browser.socket","attention-owner-browser@.service",
                 "isolated.py","check_pipeline.py","resume.sql"]:
        shutil.copyfile(HERE/name,out/name)
    shutil.copyfile(HERE/"Dockerfile",web/"Dockerfile")
    for name in ["app/start.sh","app/reader.cjs","judge.sh","guest.sh","worker.py","device.py","relay.py","service.py"]:
        src=work/"owner"/name
        if name.endswith(".py"):shutil.copyfile(src,out/name)
        with (out/"browser.sha256").open("a") as f:f.write(sha(src)+"  "+name+"\n")
    rows=json.loads((work/"owner-current.json").read_text())
    if len(rows)!=7 or not all(re.fullmatch("A0[1-7]",v["key"]) and
        re.fullmatch("[a-f0-9]{64}",v["id"]) and re.fullmatch("[a-f0-9]{64}",v["contentID"]) for v in rows):
        raise ValueError("collection_binding")
    (out/"owned.json").write_text(json.dumps([{k:v[k] for k in ("key","id","contentID")} for v in rows]))
    src=work/"linux-next"
    if not (src/"next/BUILD_ID").is_file():raise ValueError("build")
    for f in sorted(src.rglob("*")):
        if f.is_symlink():raise ValueError("unexpected symlink")
        if not f.is_file() or f.suffix==".map":continue
        rel=f.relative_to(src)
        if rel.parts[0] not in ("next","server.js") or f.suffix in (".node",".so",".dylib") or f.name.startswith(".env"):
            raise ValueError("unrecognized file")
        if any(p in f.read_bytes() for p in (b"/Users/",b"/private/tmp/attention-production-read.",b"BEGIN OPENSSH PRIVATE KEY")):
            raise ValueError("unexpected local reference")
        dest=web/rel
        dest.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(f,dest)
    if not any(b"attention_cards.shared_card" in p.read_bytes() for p in web.rglob("*.js")):raise ValueError("missing feature")
    def reset(data):
        data.uid=0;data.gid=0;data.uname="";data.gname="";data.mtime=0
        data.mode=0o700 if data.isdir() else 0o600
        return data
    archive=work/"release.tgz"
    with tarfile.open(archive,"w:gz",format=tarfile.GNU_FORMAT) as ar:
        for p in sorted(out.iterdir()):ar.add(p,arcname=p.name,filter=reset)
    installer=work/"stage.sh"
    installer.write_text((HERE/"stage.sh").read_text().replace("@RELEASE@",release).replace("@ARTIFACT@",sha(archive)))
    print(json.dumps({"release":release,"files":sum(1 for f in web.rglob("*") if f.is_file()),
          "bytes":archive.stat().st_size,"artifact":sha(archive),"installer":sha(installer)}))

if __name__=="__main__":
    os.umask(0o077)
    pack(Path(sys.argv[1]).resolve(),sys.argv[2])
