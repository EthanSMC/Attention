-- Run manually on the Attention database only after the owner has completed
-- the official login / verification and authorized resumption of this site.
-- psql -X -v ON_ERROR_STOP=1 -v site=xhs -f resume.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='3s';
SELECT set_config('attention.resume_source', :'site', true);
DO $$
DECLARE target text:=current_setting('attention.resume_source'); count_resumed integer;
BEGIN
  IF target NOT IN ('xhs','wx') THEN RAISE EXCEPTION 'unknown source';END IF;
  DELETE FROM attention_cards.stops WHERE site=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'source is not paused'; END IF;
  UPDATE attention_cards.queue q SET state='pending',tries=0,lease=NULL,lease_expires=NULL,
    available_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE q.site=target AND q.state IN ('verification','needs_login','blocked') AND EXISTS (
    SELECT 1 FROM attention_cards.eligible e WHERE e.collection_id=q.collection_id
      AND e.account_id=q.account_id AND e.revision=q.revision AND e.content_id=q.content_id
  );
  GET DIAGNOSTICS count_resumed=ROW_COUNT;
  RAISE NOTICE 'Resumed % blocked job(s)',count_resumed;
  PERFORM pg_notify('attention_card_work','');
END $$;
COMMIT;
