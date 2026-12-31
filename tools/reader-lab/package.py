"""Construct a signed-by-digest experiment input bundle. Exclude all account data."""
import hashlib
import json
from pathlib import Path
import sys
import tarfile

code=Path(__file__).resolve().parent
reader_digest="3cfa99b587d98f464f57940ad5124c610fbcd8457e23ca34ba85fce857b6ff6c"

def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()

def assemble(corpus, output):
    allowed=["lab.cjs","broker.cjs"]
    data={name:code/"dist"/name for name in allowed}
    data["container-run.sh"]=code/"container-run.sh"
    for name in ["signals.json","index.cjs","platform-cases.jsonl"]:
        data[name]=corpus/name
    if digest(data["index.cjs"])!=reader_digest:
        raise ValueError("production baseline differs")
    signals=json.loads(data["signals.json"].read_text())
    if set(signals)!={"wxVerify","xhsUnavailable","xhsLogin"} or not all(type(x)==int and 0<=x<=2000 for x in signals.values()):
        raise ValueError("unexpected fields")
    if data["signals.json"].read_text().strip()!=json.dumps(signals,indent=2):
        raise ValueError("unexpected extra fields")
    meta=[json.loads(s) for s in data["platform-cases.jsonl"].read_text().splitlines()]
    if len(meta)!=19:
        raise ValueError("only the pinned HTML benchmark is allowed")
    for i,item in enumerate(meta):
        name=f"public-html/{i}.html"
        if digest(corpus/name)!=item["sha256"] or not item["fixture"].startswith("https://github.com/"):
            raise ValueError("unexpected public fixture")
        data[name]=corpus/name
    check=output.with_suffix(".sha256")
    check.write_text("".join(digest(p)+"  "+name+"\n" for name,p in sorted(data.items())))
    data["manifest.sha256"]=check
    with tarfile.open(output,"x",format=tarfile.GNU_FORMAT) as archive:
        for name,p in sorted(data.items()):
            if not p.is_file() or p.is_symlink():
                raise ValueError("regular files only")
            info=archive.gettarinfo(str(p),arcname=name)
            info.uid=info.gid=info.mtime=0
            info.uname=info.gname="root"
            info.mode=0o444 if name!="container-run.sh" else 0o500
            with p.open("rb") as stream:
                archive.addfile(info,stream)
    print(digest(output),output.name)

if __name__=="__main__":
    assemble(Path(sys.argv[1]),Path(sys.argv[2]))
