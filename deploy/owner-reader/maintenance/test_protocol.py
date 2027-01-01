"""Disposable PG17 + production listener + stdio protocol, no external network.
Only a clean sandbox, via sandbox.sh. Synthetic publisher URLs are never opened.
"""
import asyncio
import json
import os
from pathlib import Path
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import psycopg2
import worker

def connect(name="test-admin"):
    conn=psycopg2.connect(host="127.0.0.1",user="postgres",dbname="postgres",
                          application_name=name,connect_timeout=3)
    conn.autocommit=True
    return conn

def one(conn, sql, args=()):
    with conn.cursor() as c:
        c.execute(sql,args or None)
        if c.description:return c.fetchone()[0]

def pause(conn,tag,ttl=75):
    return one(conn,'SELECT attention_cards.pause_wx_intake(%s,%s)',(tag,ttl))

def resume(conn,tag):
    return one(conn,'SELECT attention_cards.resume_wx_intake(%s)',(tag,))

def put(conn,i):
    with conn.cursor() as c:
        name='30000000-0000-4000-8000-%012d'%i
        link="https://mp.weixin.qq.com/s/"+("%022d"%i)
        c.execute("""INSERT INTO public.contents(id,source,canonical_url,normalized_url,outbound_url,title)
                     VALUES (%s,'wechat_official_article',%s,%s,%s,'合成文章')""",(name,link,link,link))
        c.execute("""INSERT INTO public.collections(id,account_id,domain_id,content_id,visibility,source_channel)
                  VALUES(%s,'10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
                    %s,'private','web')""",('40000000-0000-4000-8000-%012d'%i,name))

def wait_lock(conn,who):
    for _ in range(150):
        if one(conn,"SELECT count(*)=1 FROM pg_stat_activity WHERE application_name=%s AND wait_event_type='Lock'",(who,)):
            return
        time.sleep(0.012)
    raise AssertionError("no observed DB lock")

def race(admin):
    put(admin,1)
    operator=connect('test-operator')
    reader=connect('test-claim')
    one(reader,'SET ROLE attention_card_runner')
    tag=str(uuid.uuid4())
    with ThreadPoolExecutor(max_workers=1) as pool:
        # Claim obtains its lease first. Pause may not report success until
        # the lease is visible to a subsequent drain check.
        one(reader,'BEGIN')
        assert one(reader,"SELECT attention_cards.claim('wx') IS NOT NULL")
        task=pool.submit(pause,operator,tag)
        wait_lock(admin,'test-operator')
        assert not task.done()
        one(reader,'COMMIT')
        assert task.result(3)
        assert one(admin,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='reading'")
        assert one(admin,"SELECT attention_cards.finish(collection_id,lease,'ready','已完成','有效要点','[]',95) FROM attention_cards.queue WHERE state='reading'")
        assert resume(admin,tag)
        # Pause wins the race. A transaction begun before the pause must
        # re-read the updated gate after waiting and not take the new job.
        put(admin,2)
        assert one(reader,"SELECT attention_cards.claim('wx') IS NULL")
        one(admin,"UPDATE attention_cards.wx_intake SET last_finished_at=clock_timestamp()-interval '31 seconds'")
        tag=str(uuid.uuid4())
        one(operator,'BEGIN')
        assert pause(operator,tag)
        task=pool.submit(one,reader,"SELECT attention_cards.claim('wx') IS NULL")
        wait_lock(admin,'test-claim')
        assert not task.done()
        one(operator,'COMMIT')
        assert task.result(3)
        assert one(admin,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0")
    reader.close();operator.close()
    print('PASS: both race orders and pre-pause lease completion')
    return tag

def move_sql(conn,direction):
    src=Path('/app/sql',direction+'-gate.sql').read_text()
    try:one(conn,'BEGIN;\n'+src+'\nCOMMIT;')
    except Exception:
        one(conn,'ROLLBACK');raise

async def attach():
    proc=await asyncio.create_subprocess_exec(sys.executable,'-I','-B','/app/device.py',stdin=-1,stdout=-1,stderr=-3)
    return proc
async def line(proc,timeout=4):
    b=await asyncio.wait_for(proc.stdout.readline(),timeout)
    return json.loads(b) if b else None
async def hello():
    for _ in range(30):
        p=await attach()
        ack=await line(p)
        if ack=={'state':'connected','version':1}:return p
        assert ack is None
        p.stdin.close();await p.wait();await asyncio.sleep(.18)
    raise TimeoutError("no active device")
async def done(p):
    p.stdin.close();await asyncio.wait_for(p.wait(),5)
async def result(proc,code="ready"):
    reply={"state":code}
    if code=="ready":reply.update(title="合成文章",labels=["样本"],brief="模拟要点",chars=127)
    proc.stdin.write(worker.wire(reply));await proc.stdin.drain()
    assert await line(proc)=={"saved":code}
async def quiet(proc,seconds=.4):
    try:await line(proc,seconds)
    except asyncio.TimeoutError:return
    raise AssertionError("unexpected work or disconnect")

async def exercise(db,tag):
    listener=worker.Listener(worker.DB())
    task=asyncio.create_task(listener.serve())
    for _ in range(80):
        if (worker.RUN/'ready').exists():break
        await asyncio.sleep(.04)
    assert not task.done()
    p=await hello()
    try:
        other=await attach();assert await line(other) is None;await done(other)
        await quiet(p)
        try:move_sql(db,'rollback')
        except psycopg2.Error:pass
        else:raise AssertionError("rollback during maintenance was accepted")
        assert resume(db,tag)
        assert (await line(p))["site"]=="wx"
        # In-flight result accepted while the maintenance gate is closed.
        token=str(uuid.uuid4());assert pause(db,token)
        await result(p)
        put(db,3)
        assert 28<=listener.db.when('wx')<=75
        deadline=one(db,"SELECT last_finished_at+interval '30 seconds' FROM attention_cards.wx_intake")
        assert one(db,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0")
        await done(p)
        p=await hello()
        await quiet(p)
        assert resume(db,token)
        # A new connection, NOTIFY and maintenance release must not shorten the delay.
        assert listener.db.claim('wx') is None
        assert 1<=listener.db.when('wx')<=30
        await quiet(p,5)
        one(db,'NOTIFY attention_card_work')
        assert one(db,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0 AND lease IS NULL")
        assert (await line(p,29))["site"]=="wx"
        claimed=one(db,"SELECT updated_at FROM attention_cards.queue WHERE site='wx' AND state='reading'")
        delta=(claimed-deadline).total_seconds()
        assert 0<=delta<3,delta
        print('PASS: %.3fs from previous finish to next claim across reconnect and notifications'%(30+delta))
        await result(p)
        assert one(db,"SELECT count(*)=3 FROM attention_cards.queue WHERE state='ready' AND tries=1")
        print('PASS: old to new, duplicate denied, new save waits, in-flight result acknowledged')
        # Exercise the normal listener path, including its existing four-second delay.
        finished=one(db,"SELECT last_finished_at FROM attention_cards.wx_intake")
        put(db,7)
        assert (await line(p,34))['site']=='wx'
        claimed=one(db,"SELECT updated_at FROM attention_cards.queue WHERE site='wx' AND state='reading'")
        elapsed=(claimed-finished).total_seconds()
        assert 30<=elapsed<33,elapsed
        print('PASS: %.3fs between jobs on one connection, no additional four seconds'%elapsed)
        await result(p)
        # Real passage of time, no timer, NOTIFY or manual release required.
        one(db,"UPDATE attention_cards.wx_intake SET last_finished_at=clock_timestamp()-interval '31 seconds'")
        token=str(uuid.uuid4());assert pause(db,token,10)
        put(db,4)
        start=time.monotonic()
        await quiet(p,6)
        assert one(db,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0")
        assert (await line(p,8))['site']=='wx'
        elapsed=time.monotonic()-start
        assert 9.7<elapsed<14.2,elapsed
        await result(p)
        print('PASS: auto expiry %.2fs without control connection'%elapsed)
        # Reconnect the old process on an aborted cutover, including a
        # stale operator request, then restore and reinstall with cached plans.
        new=str(uuid.uuid4());assert pause(db,new)
        assert not resume(db,token)
        await done(p)
        p=await hello()
        await quiet(p)
        assert resume(db,new)
        before=one(db,"SELECT count(*) FROM attention_cards.queue")
        move_sql(db,'rollback')
        assert one(db,"SELECT to_regclass('attention_cards.wx_intake') IS NULL")
        assert before==one(db,"SELECT count(*) FROM attention_cards.queue")
        move_sql(db,'install')
        token=str(uuid.uuid4());assert pause(db,token)
        put(db,5)
        await quiet(p)
        assert resume(db,token)
        assert (await line(p))["site"]=="wx"
        await result(p,'verification')
        token=str(uuid.uuid4());assert pause(db,token);assert resume(db,token)
        put(db,6)
        assert listener.db.when('wx') is None
        assert listener.db.claim('wx') is None
        assert one(db,"SELECT count(*)=1 FROM attention_cards.stops WHERE reason='verification'")
        assert one(db,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='verification' AND tries=1")
        assert one(db,"SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0")
        print('PASS: operator rollback, downgrade, re-upgrade and no retry of a platform stop')
    finally:
        if p.returncode is None:await done(p)
        listener.finished.set();await asyncio.wait_for(task,5)

def main():
    if not Path('/app/test-environment').is_file() or os.getuid()==0:raise RuntimeError('sandbox only')
    up={p.name for p in Path('/sys/class/net').iterdir() if p.is_dir() and int((p/'flags').read_text(),16)&1}
    if up!={'lo'} or len(Path('/proc/net/route').read_text().splitlines())!=1:
        raise RuntimeError('no external network allowed')
    db=connect()
    assert one(db,"SHOW listen_addresses")=="127.0.0.1"
    assert one(db,"SELECT count(*)=0 FROM public.accounts")
    assert one(db,"SELECT count(*)=0 FROM attention_cards.queue")
    one(db,"INSERT INTO accounts(id,stable_handle) VALUES ('10000000-0000-4000-8000-000000000001','fictitious')")
    one(db,"INSERT INTO domains(id,slug,name) VALUES ('20000000-0000-4000-8000-000000000001','lab','测试')")
    one(db,"INSERT INTO attention_cards.binding(account_id,xhs,wx) VALUES ('10000000-0000-4000-8000-000000000001',true,true)")
    tag=race(db)
    asyncio.run(exercise(db,tag))
    db.close()
if __name__=='__main__':main()
