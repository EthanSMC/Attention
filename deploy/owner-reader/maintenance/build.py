"""Build reversible root-only SQL from the release actually installed.
No database access. Keep the claim OID, owner, grants, search path and
original XHS path intact. The two pre-existing entrypoints use the same
table as the administrative interlock, not the platform stops table.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import os

HERE=Path(__file__).resolve().parent
BASE='6b5b2947c54f9ef9c67df3e106d4f5e14a0b0eb2c77a260d75d72573458e1aa3'
CATALOG='4f726724f71e636410b711c1a44a37b83918e679c4b3957d4c2bd538a3d5420e'
PREFIX="""SET LOCAL lock_timeout='1800ms';
SET LOCAL statement_timeout='8s';
SET LOCAL search_path=pg_catalog;
"""
FINGERPRINT="""SELECT encode(sha256(convert_to(string_agg(proname||'='||
 encode(sha256(convert_to(prosrc,'UTF8')),'hex'),',' ORDER BY proname COLLATE "C"),
 'UTF8')),'hex') FROM pg_proc WHERE pronamespace='attention_cards'::regnamespace"""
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

def build(dest):
    raw=(HERE.parent/'install.sql').read_bytes()
    old=raw.decode()
    before=definitions(old)
    if sha(raw)!=BASE or len(before)!=11 or aggregate(before)!=CATALOG:raise ValueError("wrong base")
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
    after=aggregate({**before,**changed})
    up=PREFIX+expect_catalog(CATALOG)+change+expect_catalog(after)+"""
DO $guard$ BEGIN
  IF has_table_privilege('attention_card_runner','attention_cards.wx_intake','SELECT,UPDATE,INSERT,DELETE')
    OR has_table_privilege('attention_web_runtime','attention_cards.wx_intake','SELECT,UPDATE,INSERT,DELETE')
    OR has_function_privilege('attention_web_runtime','attention_cards.pause_wx_intake(uuid,integer)','EXECUTE')
    OR has_function_privilege('attention_web_runtime','attention_cards.resume_wx_intake(uuid)','EXECUTE')
    OR (SELECT count(*) FROM attention_cards.wx_intake WHERE singleton AND ticket IS NULL)<>1
    THEN RAISE EXCEPTION 'bad gate isolation'; END IF;
END $guard$;
"""
    # Roll back code only. Reject rollback of a live handoff; resume that
    # exact ticket first. Do not drop the queue, outcomes, leases or stops.
    down=PREFIX+expect_catalog(after)+"""
DO $guard$ DECLARE deadline timestamptz; BEGIN
 SELECT until_at INTO STRICT deadline FROM attention_cards.wx_intake WHERE singleton FOR UPDATE;
 IF deadline > clock_timestamp() THEN RAISE EXCEPTION 'intake is still held'; END IF;
END $guard$;
"""+claim+"\n"+next_wake+"""
DROP FUNCTION attention_cards.pause_wx_intake(uuid,integer);
DROP FUNCTION attention_cards.resume_wx_intake(uuid);
DROP TABLE attention_cards.wx_intake;
"""+expect_catalog(CATALOG)+"NOTIFY attention_card_work;\n"
    dest.mkdir(mode=0o700,parents=True,exist_ok=False)
    payloads={'install-gate.sql':up,'rollback-gate.sql':down}
    for name,data in payloads.items():(dest/name).write_text(data)
    manifest={'version':1,'base':BASE,'before':CATALOG,'after':after,
              'files':{f:sha(v) for f,v in payloads.items()}}
    (dest/'gate.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+"\n")
    return manifest

if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('destination',type=Path)
    print(json.dumps(build(parser.parse_args().destination),sort_keys=True))
