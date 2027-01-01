"""One-time recovery for the original three failed pre-browser launches.
Does not create new tasks. Never reset a login, verification or blocker.
"""
from pathlib import Path
from admin import make_scope, sql

def recover(path):
    sql("BEGIN;\n"+make_scope(path)+"""
DO $$
DECLARE n integer;
BEGIN
 IF EXISTS(SELECT FROM attention_cards.stops WHERE site='xhs') OR
   (SELECT count(*) FROM chosen c JOIN attention_cards.queue q ON c.cid=q.collection_id
       JOIN attention_cards.eligible e ON e.collection_id=q.collection_id AND e.revision=q.revision
       WHERE c.k IN ('A05','A06','A07') AND q.state='failed' AND q.site='xhs' AND q.tries=3 AND q.char_count=0
          AND q.brief IS NULL AND q.lease IS NULL) <> 3
 THEN RAISE EXCEPTION 'owner_check_failed_launches'; END IF;
 UPDATE attention_cards.queue q SET state='pending',tries=0,available_at=clock_timestamp(),updated_at=clock_timestamp()
   FROM chosen c WHERE c.cid=q.collection_id AND c.k IN ('A05','A06','A07') AND q.site='xhs' AND q.state='failed';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>3 THEN RAISE EXCEPTION 'owner_check_retry_scope'; END IF;
 PERFORM pg_notify('attention_card_work','');
END $$;
COMMIT;""")

if __name__=="__main__":recover(Path(__file__).resolve().parent/"owned.json")
