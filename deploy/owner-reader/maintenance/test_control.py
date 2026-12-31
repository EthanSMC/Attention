"""End-to-end SQL control checks on a disposable socket-only PG17 test DB."""
import contextlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import shutil
from unittest.mock import patch

import control as c

def check(db,build):
    if not re.fullmatch("attention-gate-test-[0-9a-f]{16}",db):raise ValueError("test container name required")
    inspect=subprocess.check_output(["docker","inspect","-f","{{.HostConfig.NetworkMode}}",db],text=True)
    if inspect.strip()!="none":raise ValueError("external networking prohibited")
    c.SQL_CMD=["docker","exec","-i",db,"psql","-XqAt","-vON_ERROR_STOP=1","-U","postgres","-d","postgres"]
    assert c.read("SELECT count(*) FROM public.accounts")=="0"
    buf=io.StringIO()
    with tempfile.TemporaryDirectory() as tmp,contextlib.redirect_stdout(buf):
        c.HERE=Path(tmp)
        for f in ('gate.json','install-gate.sql','rollback-gate.sql'):shutil.copyfile(build/f,c.HERE/f)
        with patch.object(c,'device',return_value=(1,'source')),patch.object(c,'mini_authenticated',return_value=False):
            if c.fingerprint()==c.installed()['after']:c.apply('rollback-gate.sql')
            assert c.fingerprint()==c.CATALOG
            c.install()
            c.install()
            c.smoke()
            ref='0000000000000001'
            c.open_window(ref)
            assert c.snapshot()['held'] and c.quiet(c.snapshot())
            c.close_window(ref,'check')
            try:c.close_window(ref,'accept')
            except c.Fault as e:assert str(e)=='mini_not_confirmed'
            else:raise AssertionError("old peer counted as Mini")
            assert c.snapshot()['held']
            c.close_window(ref,'cancel')
            assert not c.snapshot()['held']
            try:c.open_window(ref)
            except c.Fault:pass
            else:raise AssertionError('consumed ref was accepted')
            next_ref='0000000000000002'
            c.open_window(next_ref)
            with patch.object(c,'device',return_value=(2,'new')),patch.object(c,'mini_authenticated',return_value=True):
                c.close_window(next_ref,'accept')
            assert not c.snapshot()['held']
            ref='0000000000000003'
            with patch.object(c,'device',side_effect=[(1,'source'),None]):
                try:c.open_window(ref)
                except c.Fault:pass
                else:raise AssertionError("abrupt disconnect not detected")
            assert not c.snapshot()['held']
            c.apply('rollback-gate.sql')
            assert c.fingerprint()==c.CATALOG
            c.install()
            assert c.fingerprint()==c.installed()['after']
    stages=[json.loads(e)['stage'] for e in buf.getvalue().splitlines()]
    assert all(s in stages for s in ('installed','smoke_passed','already_installed','drained','source_restored','mini_active'))
    print("PASS: backup, dry run, install, status, role-restricted wake, abort, restore, verified accept and SQL rollback")

if __name__=="__main__":check(sys.argv[1],Path(sys.argv[2]))
