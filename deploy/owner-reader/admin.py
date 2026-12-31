"""Private release tool. No user data or database credentials on command lines or stdout."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys

HERE=Path(__file__).resolve().parent
PG=["/usr/bin/docker","exec","-i","attention-staging-postgres-1","sh","-ec",
    'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']
CONFIG=Path("/etc/attention-production/owner-reader.json")

def sql(statement):
    r=subprocess.run(PG,input="\\set VERBOSITY terse\n"+statement+"\n",capture_output=True,text=True,timeout=75)
    if r.returncode:
        # Errors can include statements or values, never print them. Only
        # surface explicit assertion codes from this release.
        reason=re.search(r"\bowner_check_[a-z_]{1,36}\b",r.stderr)
        raise ValueError(reason[0] if reason else "database_rejected")
    return r.stdout.strip()

def make_scope(path):
    rows=json.loads(path.read_text())
    if len(rows)!=7 or [r["key"] for r in rows]!=["A%02d"%i for i in range(1,8)]:raise ValueError("binding_labels")
    if not all(re.fullmatch("[0-9a-f]{64}",v) for r in rows for v in (r["id"],r["contentID"])):raise ValueError("hashes")
    values=",\n".join("('%s','%s','%s')"%(r["key"],r["id"],r["contentID"]) for r in rows)
    return """
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '4s';
CREATE TEMP TABLE permitted(k text PRIMARY KEY, ch text NOT NULL UNIQUE, th text NOT NULL UNIQUE) ON COMMIT DROP;
INSERT INTO permitted VALUES """+values+""";
CREATE TEMP VIEW chosen AS
  SELECT p.k,c.id AS cid,c.account_id,c.content_id,t.source,c.visibility
    FROM permitted p
    JOIN public.collections c ON encode(sha256(convert_to(c.id::text,'UTF8')),'hex')=p.ch
      AND encode(sha256(convert_to(c.content_id::text,'UTF8')),'hex')=p.th
    JOIN public.contents t ON c.content_id=t.id JOIN public.accounts a ON c.account_id=a.id
   WHERE c.collection_status='active' AND a.status='active' AND
         ((p.k IN ('A01','A02','A03','A04') AND t.source='wechat_official_article') OR
          (p.k IN ('A05','A06','A07') AND t.source='xiaohongshu'));
DO $$ BEGIN
  IF (SELECT count(*) FROM chosen)<>7 OR (SELECT count(DISTINCT account_id) FROM chosen)<>1 THEN
    RAISE EXCEPTION 'owner_check_changed';
  END IF;
END $$;
"""

def binding_plan():
    return """
INSERT INTO attention_cards.binding(account_id,xhs,wx)
  SELECT DISTINCT account_id,true,true FROM chosen;
DO $$ BEGIN
  IF (SELECT count(*) FROM attention_cards.eligible e JOIN chosen c ON c.cid=e.collection_id)<>7
  THEN RAISE EXCEPTION 'owner_check_ineligible'; END IF;
END $$;
"""

def enqueue():
    # Exercise exactly the same idempotent operation as the live triggers.
    return """
DO $$
DECLARE row record;i integer:=0;dupes integer:=0;
BEGIN
  FOR row IN SELECT cid FROM chosen ORDER BY k LOOP
    IF attention_cards.enqueue(row.cid) THEN i=i+1; END IF;
  END LOOP;
  FOR row IN SELECT cid FROM chosen ORDER BY k LOOP
    IF attention_cards.enqueue(row.cid) THEN dupes=dupes+1; END IF;
  END LOOP;
  IF dupes<>0 OR (SELECT count(*) FROM attention_cards.queue q JOIN chosen c ON c.cid=q.collection_id)<>7
    THEN RAISE EXCEPTION 'owner_check_queue'; END IF;
  IF EXISTS(SELECT FROM attention_cards.queue q JOIN chosen c ON c.cid=q.collection_id WHERE q.tries<>0 OR q.state<>'pending')
    THEN RAISE EXCEPTION 'owner_check_prior_lease'; END IF;
END $$;
"""

def admin(op,scope):
    if op=="check":
        result=sql("BEGIN;\n"+scope+"""
SELECT CASE WHEN (SELECT count(*) FROM chosen)=7 AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='attention_cards')
 AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname='attention_card_runner')
 AND EXISTS (SELECT FROM pg_roles WHERE rolname='attention_web_runtime' AND NOT rolsuper AND NOT rolbypassrls)
 THEN 'scope-verified' ELSE 'conflict' END;
ROLLBACK;""")
        if result!="scope-verified" or CONFIG.exists():raise ValueError("preflight")
    elif op in ("dry","install"):
        install=(HERE/"install.sql").read_text()
        head="BEGIN;\n"+scope+install+"\n"+binding_plan()
        if op=="dry":
            sql(head+enqueue()+"\nROLLBACK;")
            return
        db=sql("SELECT current_database();")
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}",db):raise ValueError("database_name")
        password=secrets.token_urlsafe(48)
        if CONFIG.exists():raise ValueError("credential_existing")
        # psql's built-in password prompt makes a SCRAM verifier locally.
        # Never pass the clear password via argv, an environment or SQL.
        with CONFIG.open("x") as f:
            os.fchmod(f.fileno(),0o600)
            json.dump({"database":db,"password":password},f);f.flush();os.fsync(f.fileno())
        try:
            # Install disabled. No claim or projection before release.
            sql(head+"""
UPDATE attention_cards.binding SET xhs=false,wx=false;
SET LOCAL password_encryption='scram-sha-256';
\\password attention_card_runner
"""+password+"\n"+password+"""
DO $$ BEGIN
IF NOT EXISTS(SELECT FROM pg_authid WHERE rolname='attention_card_runner' AND rolpassword IS NOT NULL
 AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole)
 OR has_table_privilege('attention_card_runner','public.collections','SELECT')
 OR has_table_privilege('attention_web_runtime','attention_cards.queue','SELECT')
 OR has_function_privilege('attention_web_runtime','attention_cards.claim(text)','EXECUTE')
 THEN RAISE EXCEPTION 'owner_check_roles'; END IF;
END $$;
COMMIT;""")
        except Exception:
            # A lost connection may have committed. Keep its only credential
            # unless absence of the matching role was verified.
            if sql("SELECT to_regrole('attention_card_runner') IS NULL;")=="t":CONFIG.unlink()
            raise
    elif op=="activate":
        sql("BEGIN;\n"+scope+"""
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM attention_cards.binding b JOIN chosen c ON c.account_id=b.account_id
                 WHERE NOT b.xhs AND NOT b.wx)
  THEN RAISE EXCEPTION 'owner_check_binding';END IF;
END $$;
UPDATE attention_cards.binding SET xhs=true,wx=true,activated_at=clock_timestamp();
"""+enqueue()+"\nCOMMIT;")
    elif op=="disable":
        sql("UPDATE attention_cards.binding SET xhs=false,wx=false;")
    elif op=="audit":
        out=sql("BEGIN;\n"+scope+"""
DO $$ BEGIN PERFORM set_config('app.account_id',(SELECT account_id::text FROM chosen LIMIT 1),true);END $$;
SELECT jsonb_agg(jsonb_build_object(
   'key',k,'status',coalesce(p->>'state','absent'),'tries',tries,
   'chars',coalesce((p->>'chars')::integer,0),'brief',coalesce(length(p->>'brief'),0),
   'tags',coalesce(jsonb_array_length(p->'tags'),0),'published',s IS NOT NULL,
   'consistent',CASE WHEN shared AND p->>'state' IN ('ready','media') THEN s IS NOT DISTINCT FROM p ELSE s IS NULL END
 ) ORDER BY k)
 FROM (SELECT c.k,coalesce(q.tries,0) AS tries, e.shared AND EXISTS
        (SELECT FROM public.public_content_attributions_current a WHERE a.content_id=c.content_id AND a.stable_handle=e.stable_handle) AS shared,
        attention_cards.mine(c.cid) AS p,attention_cards.shared_card(c.content_id) AS s
   FROM chosen c LEFT JOIN attention_cards.queue q ON c.cid=q.collection_id
   LEFT JOIN attention_cards.eligible e ON e.collection_id=c.cid) z;
ROLLBACK;""")
        report=json.loads(out)
        if len(report)!=7 or not all(item["consistent"] for item in report):raise ValueError("projection")
        print(json.dumps(report,ensure_ascii=True,separators=(",",":")))
    else:raise ValueError("invalid_operation")

if __name__=="__main__":
    os.umask(0o077)
    if os.getuid()!=0 or len(sys.argv)!=2:sys.exit("administrator_required")
    try:admin(sys.argv[1],make_scope(HERE/"owned.json"))
    except Exception as exc:
        reason=str(exc) if isinstance(exc,ValueError) and re.fullmatch("[a-z_]{1,60}",str(exc)) else type(exc).__name__
        sys.exit("owner_stage_error_"+reason)
