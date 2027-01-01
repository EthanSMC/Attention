"""Offline full browser/VM integration rehearsal on the isolated ECS."""
import asyncio
import json
import sys
import service

async def test():
    p=await asyncio.create_subprocess_exec("/bin/bash",str(service.BASE/"guest.sh"),"batch-test",
        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
    assert await p.stdout.readline()==b"STARTED\n"
    passed=False
    while data:=await asyncio.wait_for(p.stdout.readline(),55):
        if data.startswith(b"SELECT "):
            chosen=await service.judge(json.loads(data[7:]))
            p.stdin.write(service.encoded({"take":chosen}))
            await p.stdin.drain()
        else:
            info=json.loads(data)
            passed=info.get("passed",False)
            print(json.dumps(info,separators=(",",":")),flush=True)
            break
    p.stdin.close()
    status=await asyncio.wait_for(p.wait(),12)
    return status==0 and passed
if __name__=="__main__":sys.exit(0 if asyncio.run(test()) else 1)
