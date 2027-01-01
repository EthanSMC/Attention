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
from build import build as build_overlay

def upgrade_check(folder):
    # The deployment upgrades a live v1 gate with a pre-existing platform stop.
    # Reproduce that state in the disposable cluster and verify both directions.
    manifest=build_overlay(folder,upgrade=True)
    assert manifest['before']==c.GATE_V1 and c.fingerprint()==manifest['after']
    c.HERE=folder
    c.apply('rollback-gate.sql')
    assert c.fingerprint()==c.GATE_V1
    assert c.read("SELECT to_regclass('attention_cards.wx_intake') IS NOT NULL")=='t'
    token='40000000-0000-4000-8000-000000000001'
    c.hold(token,60)
    try:c.install()
    except c.Fault as exc:assert str(exc)=='reader_busy'
    else:raise AssertionError("upgrade during a handoff")
    assert c.release(token)
    c.sql("INSERT INTO attention_cards.stops(site,reason) VALUES('wx','verification')")
    stop=c.read("SELECT stopped_at FROM attention_cards.stops WHERE site='wx'")
    try:
        for attempt in range(2):
            c.install()
            c.verify_interval()
            assert c.spacing()==30 and c.wake() is None
            assert c.snapshot()['stop']=='verification'
            assert c.read("SELECT stopped_at FROM attention_cards.stops WHERE site='wx'")==stop
            if attempt==0:
                c.apply('rollback-gate.sql')
                assert c.fingerprint()==c.GATE_V1
                assert c.snapshot()['stop']=='verification'
        assert (folder/'prior-functions.sql').read_text().count('CREATE OR REPLACE FUNCTION')==3
    finally:
        # Remove only our synthetic marker from the empty network-isolated lab.
        c.sql("DELETE FROM attention_cards.stops WHERE site='wx' AND reason='verification'")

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
            upgrade_check(Path(tmp)/'upgrade')
    stages=[json.loads(e)['stage'] for e in buf.getvalue().splitlines()]
    assert all(s in stages for s in ('installed','smoke_passed','already_installed','drained','source_restored','mini_active'))
    print("PASS: backup, dry run, install, status, role-restricted wake, abort, restore, verified accept and SQL rollback")
    print("PASS: v1 upgrade and downgrade preserve the maintenance gate and verification stop timestamp")

if __name__=="__main__":check(sys.argv[1],Path(sys.argv[2]))
