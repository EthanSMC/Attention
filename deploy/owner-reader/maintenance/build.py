"""Build the intake gate for a clean installation or upgrade the v1 gate."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import os

HERE=Path(__file__).resolve().parent
BASE='6b5b2947c54f9ef9c67df3e106d4f5e14a0b0eb2c77a260d75d72573458e1aa3'
CATALOG='4f726724f71e636410b711c1a44a37b83918e679c4b3957d4c2bd538a3d5420e'
GATE_V1='8b985f8e459efe2b04874c3271b8f0590758e80e5d0c31b636fd022d77afae30'
WX_SECONDS=30
PREFIX="""SET LOCAL lock_timeout='1800ms';
SET LOCAL statement_timeout='8s';
SET LOCAL search_path=pg_catalog;
"""
FINGERPRINT="""SELECT encode(sha256(convert_to(string_agg(proname||'='||
 encode(sha256(convert_to(prosrc,'UTF8')),'hex'),',' ORDER BY proname COLLATE "C"),
 'UTF8')),'hex') FROM pg_proc WHERE pronamespace='attention_cards'::regnamespace"""
# Preserve the exact v1 definitions for verifying and reversing upgrades.
GUARD="""
  -- Acquire a share lock until the claim transaction finishes. A pause
  -- cannot commit in the middle of issuing a WeChat lease. No XHS lock.
  IF which_site='wx' THEN
    SELECT until_at INTO STRICT wx_until FROM attention_cards.wx_intake
        WHERE singleton FOR SHARE;
    IF wx_until > clock_timestamp() THEN RETURN NULL; END IF;
  END IF;"""
WAKE="""
  -- Expiry wakes the existing listener even if the operator disconnects.
  -- If a genuine platform stop is present, the original decision still wins.
  SELECT CASE WHEN which_site='wx' AND NOT EXISTS (
      SELECT FROM attention_cards.stops WHERE site='wx')
    THEN (SELECT CASE WHEN until_at > clock_timestamp() THEN
       greatest(1,ceil(extract(epoch FROM (until_at - clock_timestamp())))::integer)
       ELSE NULL END FROM attention_cards.wx_intake WHERE singleton)
    ELSE NULL END INTO wx_delay;
  IF wx_delay IS NOT NULL THEN RETURN wx_delay; END IF;
"""
def sha(data):
    return hashlib.sha256(data if isinstance(data,bytes) else data.encode()).hexdigest()

def definitions(sql):
    pairs=re.findall(r"CREATE (?:OR REPLACE )?FUNCTION attention_cards\.(\w+)\(.*? AS \$\$(.*?)\$\$;",sql,re.S)
    if len(pairs)!=len(dict(pairs)):raise ValueError("unexpected overload")
    return dict(pairs)

def aggregate(functions):
    return sha(",".join(k+"="+sha(v) for k,v in sorted(functions.items())))

def original(sql,name):
    start=sql.index('CREATE FUNCTION attention_cards.'+name+'(')
    end=sql.index('$$;',start)+3
    return sql[start:end].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1)

def expect_catalog(digest):
    return """DO $check$ BEGIN
  IF ("""+FINGERPRINT+""") IS DISTINCT FROM '"""+digest+"""' THEN
    RAISE EXCEPTION 'unexpected reader schema version';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='attention_cards'::regnamespace
       AND has_function_privilege('attention_card_runner',oid,'EXECUTE')) <> 4 OR
     (SELECT count(*) FROM pg_proc WHERE pronamespace='attention_cards'::regnamespace
       AND proname IN ('claim','next_wake','finish','still_allowed')
       AND has_function_privilege('attention_card_runner',oid,'EXECUTE') AND prosecdef
       AND proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) <> 4 THEN
    RAISE EXCEPTION 'unexpected reader grants or owner';
  END IF;
END $check$;
"""

def prior_gate(old):
    before=definitions(old)
    if sha(old)!=BASE or len(before)!=11 or aggregate(before)!=CATALOG:raise ValueError("wrong base")
    additive=(HERE/'intake.sql').read_text()
    claim=original(old,'claim')
    next_wake=original(old,'next_wake')
    if claim.count('\nBEGIN\n')!=1:raise ValueError("claim drift")
    gated=claim.replace('\nBEGIN\n',"\n  wx_until timestamptz;\nBEGIN"+GUARD+"\n",1)
    wake_body=before['next_wake'].strip().removesuffix(';')
    wake=next_wake.replace('LANGUAGE sql STABLE','LANGUAGE plpgsql STABLE',1).replace(
        '$$'+before['next_wake']+'$$;',"""$$
DECLARE wx_delay integer;
BEGIN"""+WAKE+"  RETURN (\n"+wake_body+"\n  );\nEND\n$$;")
    if 'wx_delay' not in wake or 'wx_until' not in gated:raise ValueError("bad wrapper")
    change=additive+"\n"+gated+"\n"+wake+"\n"
    changed=definitions(change)
    if set(changed)!={'claim','next_wake','pause_wx_intake','resume_wx_intake'}:raise ValueError("bad overlay")
    if aggregate({**before,**changed})!=GATE_V1:raise ValueError("wrong v1 gate")
    return additive,gated,wake

# Both dispatch and the timer use the same absolute deadline. Changing the
# maintenance ticket must never erase the most recent reader completion.
DEADLINE="greatest(until_at, last_finished_at + make_interval(secs => spacing_seconds))"
PACE_GUARD=f"""
  IF which_site='wx' THEN
    SELECT {DEADLINE} INTO STRICT wx_until FROM attention_cards.wx_intake
      WHERE singleton FOR UPDATE;
    IF wx_until > clock_timestamp() OR EXISTS (
        SELECT FROM attention_cards.queue WHERE site='wx' AND state='reading'
          AND lease_expires>clock_timestamp()) THEN RETURN NULL; END IF;
  END IF;"""
PACE_WAKE=f"""
  IF which_site='wx' THEN
    IF EXISTS (SELECT FROM attention_cards.stops WHERE site='wx') THEN RETURN NULL; END IF;
    SELECT {DEADLINE} INTO STRICT wx_until FROM attention_cards.wx_intake WHERE singleton;
    IF wx_until > clock_timestamp() THEN
      RETURN greatest(1,ceil(extract(epoch FROM wx_until-clock_timestamp()))::integer);
    END IF;
    SELECT max(lease_expires) INTO wx_until FROM attention_cards.queue
      WHERE site='wx' AND state='reading' AND lease_expires>clock_timestamp();
    IF wx_until IS NOT NULL THEN
      RETURN greatest(1,ceil(extract(epoch FROM wx_until-clock_timestamp()))::integer);
    END IF;
  END IF;
"""
PACE_FINISH="""
  IF FOUND AND q.site='wx' THEN
    UPDATE attention_cards.wx_intake SET last_finished_at=clock_timestamp() WHERE singleton;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing wx intake state'; END IF;
  END IF;
  RETURN FOUND;"""
IDLE="""
DO $idle$ BEGIN
  PERFORM 1 FROM attention_cards.wx_intake WHERE singleton
    AND (until_at IS NULL OR until_at<=clock_timestamp()) FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT FROM attention_cards.queue WHERE site='wx' AND state='reading')
    THEN RAISE EXCEPTION 'handoff or read in progress'; END IF;
END $idle$;
"""

def build(dest,*,upgrade=False):
    old=(HERE.parent/'install.sql').read_text()
    additive,gated,wake=prior_gate(old)
    finish=original(old,'finish')
    if finish.count('\n  RETURN FOUND;')!=1:raise ValueError("finish drift")
    paced_claim=gated.replace(GUARD,PACE_GUARD,1)
    paced_wake=wake.replace('DECLARE wx_delay integer;', 'DECLARE wx_until timestamptz;',1).replace(WAKE,PACE_WAKE,1)
    paced_finish=finish.replace('\n  RETURN FOUND;',PACE_FINISH,1)
    change=f"""
ALTER TABLE attention_cards.wx_intake
  ADD COLUMN last_finished_at timestamptz,
  ADD COLUMN spacing_seconds integer NOT NULL DEFAULT {WX_SECONDS} CHECK (spacing_seconds>=4);
"""+paced_claim+'\n'+paced_wake+'\n'+paced_finish+'\n'
    after=aggregate({**definitions(old),**definitions(additive+change)})
    prior=GATE_V1 if upgrade else CATALOG
    up=PREFIX+expect_catalog(prior)+(IDLE if upgrade else additive)+change+expect_catalog(after)+f"""
DO $guard$ BEGIN
  IF has_table_privilege('attention_card_runner','attention_cards.wx_intake','SELECT,UPDATE,INSERT,DELETE')
    OR has_table_privilege('attention_web_runtime','attention_cards.wx_intake','SELECT,UPDATE,INSERT,DELETE')
    OR has_function_privilege('attention_web_runtime','attention_cards.pause_wx_intake(uuid,integer)','EXECUTE')
    OR has_function_privilege('attention_web_runtime','attention_cards.resume_wx_intake(uuid)','EXECUTE')
    OR (SELECT count(*) FROM attention_cards.wx_intake WHERE singleton
        AND spacing_seconds={WX_SECONDS} AND last_finished_at IS NULL)<>1
    THEN RAISE EXCEPTION 'bad gate isolation'; END IF;
END $guard$;
"""
    down=PREFIX+expect_catalog(after)+IDLE+finish+'\n'
    if upgrade:
        down+=gated+'\n'+wake+"""
ALTER TABLE attention_cards.wx_intake DROP COLUMN last_finished_at, DROP COLUMN spacing_seconds;
"""
    else:
        down+=original(old,'claim')+'\n'+original(old,'next_wake')+"""
DROP FUNCTION attention_cards.pause_wx_intake(uuid,integer);
DROP FUNCTION attention_cards.resume_wx_intake(uuid);
DROP TABLE attention_cards.wx_intake;
"""
    down+=expect_catalog(prior)+"NOTIFY attention_card_work;\n"
    dest.mkdir(mode=0o700,parents=True,exist_ok=False)
    payloads={'install-gate.sql':up,'rollback-gate.sql':down}
    for name,data in payloads.items():(dest/name).write_text(data)
    manifest={'version':2,'base':BASE,'before':prior,'after':after,'wxSeconds':WX_SECONDS,
              'files':{f:sha(v) for f,v in payloads.items()}}
    (dest/'gate.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+"\n")
    return manifest

if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('destination',type=Path)
    parser.add_argument('--upgrade',action='store_true',help='upgrade the original maintenance gate in place')
    args=parser.parse_args()
    print(json.dumps(build(args.destination,upgrade=args.upgrade),sort_keys=True))
