"""Offline tests. No cloud accounts, network, keys or browser permissions."""
import asyncio
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch,AsyncMock,MagicMock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"cloud"))
import trial
import scope

class Trial(unittest.TestCase):
    def test_one_shot(self):
        rows=trial.verified("rehearsal")
        pins=scope.commitments({r["key"]:r["url"] for r in rows})
        with tempfile.TemporaryDirectory() as tmp,patch.object(trial,"BASE",Path(tmp)),patch.object(sys,"stdin") as channel:
            permit=Path(tmp)/"permit.json"
            permit.write_text(json.dumps({"pins":pins,"mode":"owner","until":int(time.time())+55}))
            permit.chmod(0o600)
            channel.buffer=io.BytesIO(trial.wire([*rows[:-1],dict(rows[-1],url=rows[0]["url"])]))
            with self.assertRaises(ValueError):trial.verified("owner")
            self.assertTrue(permit.exists())
            channel.buffer=io.BytesIO(trial.wire(rows))
            self.assertEqual(trial.verified("owner"),rows)
            self.assertFalse(permit.exists())
            with self.assertRaises(ValueError):trial.verified("owner")

    def test_reject_fake_success(self):
        row=dict(reason="body",chars=666,http=200,key="A01",matched=True,stable=True,painted=True)
        self.assertNotIn("text",trial.safe_outcome(dict(row,text="fixture"),"A01"))
        for v in [dict(reason="verification"),dict(chars=0),dict(known=False,stable=False),
                  dict(controls="123"),dict(http=429),dict(key="A02"),dict(painted=False)]:
            with self.assertRaises(ValueError):trial.safe_outcome(dict(row,**v),"A01")

    def test_declined_view_ends_even_if_guest_cannot_reply(self):
        rows=trial.verified("rehearsal")
        tape=[{"kind":"standby"},{"kind":"before","key":"B08"},{"kind":"verify_gate","key":"B08"},
            {"kind":"owner_view","key":"B08"}]
        proc=MagicMock()
        proc.stdout.readline=AsyncMock(side_effect=[*(trial.wire(m) for m in tape),TimeoutError()])
        proc.stdin.drain=AsyncMock()
        proc.returncode=0
        broker=MagicMock();broker.connections=2;broker.serve=AsyncMock(return_value=MagicMock())
        output=[]
        with tempfile.TemporaryDirectory() as tmp,patch.object(trial,"BASE",Path(tmp)),\
             patch.object(trial,"memory_available",return_value=4096*1024),\
             patch.object(trial,"verified",return_value=rows),patch.object(trial,"Broker",return_value=broker),\
             patch.object(Path,"is_socket",return_value=True),patch.object(Path,"unlink"),\
             patch.object(asyncio,"create_subprocess_exec",new=AsyncMock(return_value=proc)),\
             patch.object(trial,"approved",new=AsyncMock(side_effect=["web","ownerStep"])),\
             patch.object(trial,"owner_ack",new=AsyncMock(return_value=False)),patch.object(trial,"report",output.append):
            (Path(tmp)/"work").mkdir()
            asyncio.run(trial.run("owner"))
        self.assertEqual(output[1],{"key":"B08","reason":"verification","manual":True,"chars":0})
        self.assertEqual(output[-1]["skipped"],4)
        self.assertEqual(proc.stdout.readline.await_count,5)
        self.assertEqual(proc.stdin.write.call_args.args[0],trial.wire({"op":"abort"}))

    def test_official_origins_only(self):
        for addr in ["https://localhost/s/"+"a"*22,"https://bad.invalid/s/"+"a"*22,
                     "https://mp.weixin.qq.com/s/"+"x"*22+"?code=123","https://mp.weixin.qq.com/s/../login"]:
            with self.assertRaises(ValueError):scope.canonical(addr)

if __name__=="__main__":unittest.main()
