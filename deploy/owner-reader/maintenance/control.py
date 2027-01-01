"""Root-side, finite administrative operations for one verified cards release.
Only control metadata and aggregate counters may leave this program. Never
run the reader, query a lease value, impersonate a device or edit stops.
"""
from pathlib import Path
from datetime import datetime,timezone
import fcntl
import json
import os
import pwd
import re
import subprocess
import sys
import tempfile
import time
import uuid

from build import BASE,CATALOG,FINGERPRINT,GATE_V1,WX_SECONDS,sha

HERE=Path(__file__).resolve().parent
CURRENT=Path('/var/lib/attention-production')
BIN=Path('/opt/attention-owner-reader')
UNIT='attention-owner.service'
PG='attention-staging-postgres-1'
CONTENTION="SET LOCAL lock_timeout='1800ms'; SET LOCAL statement_timeout='5s';"
INFO="""SELECT json_build_object(
 'held',coalesce(g.until_at>clock_timestamp(),false),
 'remaining',greatest(0,floor(extract(epoch FROM g.until_at-clock_timestamp()))::integer),
 'stop',coalesce((SELECT reason FROM attention_cards.stops WHERE site='wx'),'none'),
 'pending',q.pending,'reading',q.reading,'leases',q.leases,'live',q.live,'stale',q.stale)
FROM attention_cards.wx_intake g CROSS JOIN (
 SELECT count(*) FILTER(WHERE state='pending') AS pending,
        count(*) FILTER(WHERE state='reading') AS reading, count(lease) AS leases,
        count(*) FILTER(WHERE lease IS NOT NULL AND lease_expires>now()) AS live,
        count(*) FILTER(WHERE lease IS NOT NULL AND lease_expires<=now()) AS stale
 FROM attention_cards.queue WHERE site='wx') q WHERE g.singleton"""
SQL_CMD=['/usr/bin/docker','exec','-i',PG,'sh','-ec',
         'exec psql -XqAt -vON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']
class Fault(RuntimeError):pass
def require(cond,reason):
    if not cond:raise Fault(reason)

def run(cmd,request=None,timeout=18):
    r=subprocess.run(cmd,input=request or "",text=True,capture_output=True,timeout=timeout,
                     env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8','HOME':'/root'})
    if r.returncode:raise Fault('command_failed')
    return r.stdout.strip()

def sql(query):
    r=subprocess.run(SQL_CMD,input="\\set VERBOSITY terse\n"+query+"\n",text=True,capture_output=True,timeout=25)
    if r.returncode:
        raise Fault('db_lock_timeout' if 'lock timeout' in r.stderr else 'database_rejected')
    return r.stdout.strip()

def read(query):
    return sql('BEGIN READ ONLY;\n'+CONTENTION+'\n'+query+';\nROLLBACK;')

def installed():
    return json.loads((HERE/'gate.json').read_text())

def fingerprint():
    return read(FINGERPRINT)

def preflight():
    global GID,UID,INSTANCE,STATUS,CONFIG
    require(os.getuid()==0 and HERE.stat().st_uid==0 and not HERE.stat().st_mode&0o077,'private_install')
    CONFIG=json.loads((HERE/'target.json').read_text())
    INSTANCE=CONFIG['release']
    require(re.fullmatch('[a-f0-9]{16}',INSTANCE) and re.fullmatch('[a-f0-9]{16}',HERE.name),'version')
    require(HERE==Path('/opt/attention-production/cards')/INSTANCE/'maintenance'/HERE.name,'release_path')
    require((CURRENT/'current-cards').read_text().strip()==INSTANCE and
        all((CURRENT/('cards-'+INSTANCE+'.'+mark)).is_file() for mark in ('schema','activated','browser-reset')),
        'release_changed')
    expected=installed()
    require(expected['version']==2 and expected['base']==BASE and expected['before'] in (CATALOG,GATE_V1)
            and expected['wxSeconds']==WX_SECONDS and re.fullmatch('[a-f0-9]{64}',expected['after']),'manifest')
    require(set(expected['files'])=={'install-gate.sql','rollback-gate.sql'},'file_list')
    for n,val in expected['files'].items():
        require(sha((HERE/n).read_bytes())==val,'component_changed')
    site=HERE.parent.parent
    require(sha((site/'install.sql').read_bytes())==BASE and (site/'artifact.sha256').read_text().strip()==CONFIG['artifact']
        and sha((site/'isolated.tgz').read_bytes())==CONFIG['split'],'release_artifact')
    require(sha((BIN/INSTANCE/'worker.py').read_bytes())==CONFIG['worker'] and
        sha((BIN/'device.py').read_bytes())==CONFIG['device'],'runtime_changed')
    def prop(k):return run(['/usr/bin/systemctl','show','--value','-p',k,UNIT])
    require(prop('ActiveState')=='active' and prop('WorkingDirectory')==str(BIN/INSTANCE),'worker_unavailable')
    account=pwd.getpwnam(prop('User'))
    UID,GID=account.pw_uid,account.pw_gid
    require(UID>0 and GID>0 and re.fullmatch('[a-z_][a-z0-9_-]{0,30}',account.pw_name),'not_dedicated')
    require(re.fullmatch(r'SHA256:[a-zA-Z0-9+/]{43}',CONFIG['mini']),'unexpected_fingerprint')
    require(run(['/usr/bin/docker','inspect','-f','{{.State.Health.Status}}',PG])=='healthy','postgres_down')
    require((Path('/run/attention-owner')/'ready').is_file(),'worker_not_ready')
    STATUS=Path('/run/attention-release')/('wx-intake-'+HERE.name)
    require(STATUS.parent.stat().st_uid==0 and not STATUS.parent.stat().st_mode&0o022,'unsafe_progress')

def emit(stage,**values):
    row={'at':datetime.now(timezone.utc).isoformat(timespec='seconds'),'stage':stage,**values}
    body=json.dumps(row,separators=(',',':'))+'\n'
    if 'STATUS' in globals():
        fd,tmp=tempfile.mkstemp(dir=STATUS.parent,prefix='.wx-intake-')
        with os.fdopen(fd,'w') as f:
            os.fchown(fd,0,GID);os.fchmod(fd,0o640);f.write(body)
        os.replace(tmp,STATUS)
    print(body,end='',flush=True)

def socket_refs(pid):
    values=set()
    for fd in Path('/proc',str(pid),'fd').iterdir():
        try:link=os.readlink(fd)
        except OSError:continue
        if link.startswith('socket:['):values.add(link[8:-1])
    return values

def mini_authenticated(pid):
    # Only a positive match for this exact public fingerprint counts.
    # Never log a journal line, client address, existing key or environment.
    name=pwd.getpwuid(UID).pw_name
    pattern='^Accepted publickey for '+re.escape(name)+' from .* '+re.escape(CONFIG['mini'])+'([ ]|$)'
    for _ in range(5):
        root=Path('/proc',str(pid))
        pid=int(next(line.split()[1] for line in (root/'status').read_text().splitlines() if line.startswith('PPid:')))
        if pid<=1:break
        if Path('/proc',str(pid),'comm').read_text().strip() not in ('sshd','sshd-session'):continue
        log=subprocess.run(['/usr/bin/journalctl','--no-pager','-q','-b','--since','-20 min','-n','1',
            '_PID='+str(pid),'--grep='+pattern,'-o','json','--output-fields=_PID'],stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,timeout=5)
        if log.returncode==0 and log.stdout.strip():return True
    return False

def device():
    main=int(run(['/usr/bin/systemctl','show','--value','-p','MainPID',UNIT]))
    path='/run/attention-owner/wx.sock'
    rows=[s.split() for s in run(['/usr/bin/ss','-xHan']).splitlines() if path in s and 'ESTAB' in s]
    if not rows:return None
    require(len(rows)==1 and rows[0][5] in socket_refs(main),'ambiguous_peer')
    peer=rows[0][7]
    candidates=[]
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            if proc.stat().st_uid!=UID or (proc/'comm').read_text().strip()!='python3':continue
            if peer not in socket_refs(proc.name):continue
            if (proc/'cmdline').read_bytes().split(b'\0')[:-1]!=[b'/usr/bin/python3',b'-I',b'-B',b'/opt/attention-owner-reader/device.py']:continue
            stamp=(proc/'stat').read_text().split()[21]
            candidates.append((int(proc.name),stamp))
        except (FileNotFoundError,ProcessLookupError,PermissionError):continue
    require(len(candidates)==1,'peer_unverified')
    return candidates[0]

def snapshot():
    data=json.loads(read(INFO))
    require(set(data)=={'held','remaining','stop','pending','reading','leases','live','stale'} and
      data['stop'] in ('none','blocked','needs_login','verification') and type(data['held']) is bool and
      all(type(v) is int and v>=0 for k,v in data.items() if k not in ('held','stop')),'bad_snapshot')
    return data

def quiet(data):
    return data['stop']=='none' and all(data[x]==0 for x in ('pending','reading','leases','live','stale'))

def hold(ticket,seconds):
    value=sql("BEGIN;\n"+CONTENTION+"\nSELECT attention_cards.pause_wx_intake('"+str(uuid.UUID(ticket))+
              "',"+str(int(seconds))+");\nCOMMIT;")
    require(value=='t','another_handoff')

def release(ticket):
    return sql("BEGIN;\n"+CONTENTION+"\nSELECT attention_cards.resume_wx_intake('"+str(uuid.UUID(ticket))+"');\nCOMMIT;")=='t'

def wake():
    value=read("SET LOCAL ROLE attention_card_runner; SELECT attention_cards.next_wake('wx')")
    return int(value) if value else None

def apply(path,mode='COMMIT'):
    require(mode in ('COMMIT','ROLLBACK'),'mode')
    sql("BEGIN;\n"+(HERE/path).read_text()+"\n"+mode+";")

def backup():
    # No personal data, passwords or table rows. This is the exact code
    # restored by rollback-gate.sql, independently saved before upgrading.
    text=read("""SELECT pg_get_functiondef(oid) FROM pg_proc
      WHERE pronamespace='attention_cards'::regnamespace AND proname IN ('claim','next_wake','finish') ORDER BY proname""")
    require(text.count('CREATE OR REPLACE FUNCTION')==3,'no_backup')
    target=HERE/'prior-functions.sql'
    if target.exists():require(target.read_text()==text+'\n','backup_mismatch')
    else:
        with target.open('x') as f:f.write(text+'\n');f.flush();os.fsync(f.fileno())

def spacing():
    seconds=int(read('SELECT spacing_seconds FROM attention_cards.wx_intake WHERE singleton'))
    require(seconds==WX_SECONDS,'spacing_mismatch')
    return seconds

def install():
    before,after=installed()['before'],installed()['after']
    current=fingerprint()
    if current==after:
        emit('already_installed',seconds=spacing(),**snapshot());return
    require(current==before,'unknown_schema')
    if before==CATALOG:
        require(read("SELECT to_regclass('attention_cards.wx_intake') IS NULL")=='t','unexpected_table')
    else:
        data=snapshot()
        require(not data['held'] and not data['reading'] and not data['leases'],'reader_busy')
    backup();emit('backup_verified')
    apply('install-gate.sql','ROLLBACK')
    require(fingerprint()==before,'dry_run')
    emit('transaction_rehearsed')
    apply('install-gate.sql')
    try:
        require(fingerprint()==after,'post_install_fingerprint')
        data=snapshot()
        require(not data['held'],'unexpected_hold')
        seconds=spacing()
    except Exception:
        if fingerprint()==after and not snapshot()['held']:apply('rollback-gate.sql')
        raise
    emit('installed',seconds=seconds,**data)

def verify_interval():
    # Metadata only. Never attempt a live claim or release a platform stop.
    data=snapshot()
    seconds=spacing()
    if data['stop']!='none':
        require(wake() is None,'unexpected_wake')
    emit('interval_verified',seconds=seconds,connected=device() is not None,**data)

def smoke():
    prior=snapshot()
    initial=device()
    require(initial and quiet(prior) and not prior['held'],'skip_busy')
    ticket=str(uuid.uuid4())
    hold(ticket,30)
    try:
        held=snapshot()
        require(held['held'] and quiet(held) and 1<=(wake() or 0)<=30,'short_gate')
        emit('smoke_held',**held)
        time.sleep(2)
        require(device()==initial,'device_changed')
    finally:
        require(release(ticket),'release_failed')
    data=snapshot()
    require(not data['held'] and device()==initial,'release_check')
    emit('smoke_passed',**data)

def active_file(ref):
    require(re.fullmatch('[a-f0-9]{16}',ref),'operation_id')
    return HERE/('window-'+ref+'.json')

def open_window(ref):
    f=active_file(ref)
    start=device()
    require(start and not f.exists(),'missing_source_or_replayed')
    require(not snapshot()['held'],'already_held')
    ticket=str(uuid.uuid4())
    # A receipt is durable before the DB operation. Only root can read it.
    with f.open('x') as out:
        json.dump({'initial':list(start),'ticket':ticket},out);out.flush();os.fsync(out.fileno())
    hold(ticket,900)
    keep=False
    try:
        for _ in range(42):
            data=snapshot()
            if not data['held'] or data['stop']!='none' or data['pending'] or data['stale'] or device()!=start:
                raise Fault('new_work_stop_or_changed_peer')
            if quiet(data):
                require(1<=(wake() or 0)<=900,'no_deadline')
                emit('drained',**data)
                keep=True
                return
            emit('draining',**data)
            time.sleep(3)
        raise Fault('drain_timeout')
    finally:
        if not keep:release(ticket)

def close_window(ref,op):
    ctx=json.loads(active_file(ref).read_text())
    real=device()
    data=snapshot()
    corresponding=read("SELECT coalesce(ticket='"+str(uuid.UUID(ctx['ticket']))+"',false) FROM attention_cards.wx_intake WHERE singleton")=='t'
    require(corresponding,'stale_window')
    matches=real is not None and list(real)==ctx['initial']
    mini=real is not None and not matches and mini_authenticated(real[0])
    if op=='check':
        emit('window',original=matches,mini=mini,connected=bool(real),**data);return
    require(data['held'] and data['remaining']>8 and not data['reading'] and not data['leases'],'not_idle')
    if op=='accept':
        require(mini and quiet(data) and device()==real,'mini_not_confirmed')
    else:
        require(real and not mini and device()==real,'restore_source_first')
    require(release(ctx['ticket']),'stale_window')
    final=snapshot()
    require(not final['held'],'unexpected_pause')
    emit('mini_active' if op=='accept' else 'source_restored',**final)

def main(args):
    preflight()
    lock=os.open('/var/lib/attention-staging/operation.lock',os.O_RDWR|os.O_CLOEXEC|os.O_NOFOLLOW)
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    require(len(args) in (1,2),'operation')
    op=args[0]
    if op=='install' and len(args)==1:install();return
    require(fingerprint()==installed()['after'],'schema_changed')
    if op=='smoke' and len(args)==1:smoke()
    elif op=='verify-interval' and len(args)==1:verify_interval()
    elif op=='status' and len(args)==1:emit('status',**snapshot(),connected=bool(device()))
    elif op=='rollback' and len(args)==1:
        require(not snapshot()['held'] and (HERE/'prior-functions.sql').is_file(),'handoff_in_progress')
        apply('rollback-gate.sql')
        require(fingerprint()==installed()['before'],'rollback_check')
        emit('rolled_back')
    elif op=='hold' and len(args)==2:open_window(args[1])
    elif op in ('check','accept','cancel') and len(args)==2:close_window(args[1],op)
    else:raise Fault('operation')

if __name__=='__main__':
    os.umask(0o077)
    try:main(sys.argv[1:])
    except Exception as exc:
        emit('failed',reason=str(exc) if isinstance(exc,Fault) else type(exc).__name__)
        sys.exit(1)
