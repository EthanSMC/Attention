"""Reproducible wx gate package. Site material is public fingerprints only."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tarfile
from build import build,sha

HERE=Path(__file__).resolve().parent
def archive(folder,site,*,upgrade=False):
    if not re.fullmatch('[a-f0-9]{16}',site['release']) or not re.fullmatch(r'SHA256:[a-zA-Z0-9+/]{43}',site['mini']):
        raise ValueError("invalid release identity")
    if set(site)!={'release','mini','worker','device','split','artifact'} or not all(
        re.fullmatch('[0-9a-f]{64}',site[k]) for k in ('worker','device','split','artifact')):
        raise ValueError("unexpected target fields")
    folder.mkdir(mode=0o700,parents=True,exist_ok=False)
    files=folder/'components'
    manifest=build(files,upgrade=upgrade)
    for f in ('build.py','control.py'):
        (files/f).write_bytes((HERE/f).read_bytes())
    (files/'target.json').write_text(json.dumps(site,separators=(',',':'),sort_keys=True)+'\n')
    out=folder/'payload.tar'
    with tarfile.open(out,'w',format=tarfile.USTAR_FORMAT) as t:
        for p in sorted(files.iterdir()):
            raw=p.read_bytes()
            info=tarfile.TarInfo(p.name);info.mode=0o600;info.size=len(raw)
            t.addfile(info,io.BytesIO(raw))
    full=sha(out.read_bytes())
    verify='verify-interval' if upgrade else 'smoke'
    bootstrap=(HERE/'stage.sh').read_text().replace('@PAYLOAD@',full).replace('@CARDS@',site['release']).replace('@VERIFY@',verify)
    (folder/'stage.sh').write_text(bootstrap)
    print(json.dumps(dict(overlay=full[:16],payload=full,bootstrap=sha(bootstrap),
                          functions=manifest['after'],bytes=out.stat().st_size)))
if __name__=='__main__':
    os.umask(0o077)
    p=argparse.ArgumentParser()
    p.add_argument('directory',type=Path)
    p.add_argument('target',type=Path)
    p.add_argument('--upgrade',action='store_true',help='upgrade an established v1 gate without restarting the worker')
    args=p.parse_args()
    archive(args.directory.resolve(),json.loads(args.target.read_text()),upgrade=args.upgrade)
