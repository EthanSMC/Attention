-- Run only against an empty disposable database. No live publisher access.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.verify(b boolean, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF b IS DISTINCT FROM true THEN RAISE EXCEPTION 'failed: %',why; END IF; END $$;
SELECT pg_temp.verify(NOT EXISTS(SELECT FROM attention_cards.binding),'sandbox is not empty');
INSERT INTO accounts(id,stable_handle) VALUES ('10000000-0000-4000-8000-000000000001','isolated-gate-test');
INSERT INTO filter_profiles(account_id,display_name,active) SELECT id,'模拟作者',true FROM accounts WHERE stable_handle='isolated-gate-test';
INSERT INTO domains(id,slug,name) VALUES ('20000000-0000-4000-8000-000000000001','maintenance','模拟来源');
INSERT INTO contents(id,source,canonical_url,normalized_url,outbound_url,title,first_public_at)
 SELECT ('30000000-0000-4000-8000-00000000000'||i)::uuid,
    CASE WHEN i=3 THEN 'xiaohongshu' ELSE 'wechat_official_article' END,u,u,u,'合成测试'||i,now()
 FROM generate_series(1,4) i,LATERAL (SELECT (CASE WHEN i=3 THEN 'https://www.xiaohongshu.com/explore/'
   ELSE 'https://mp.weixin.qq.com/s/' END)||repeat(i::text,24) u) a;
INSERT INTO attention_cards.binding(account_id,xhs,wx) VALUES('10000000-0000-4000-8000-000000000001',true,true);
INSERT INTO collections(id,account_id,domain_id,content_id,visibility,public_since,source_channel)
 SELECT ('40000000-0000-4000-8000-00000000000'||i)::uuid,'10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001',('30000000-0000-4000-8000-00000000000'||i)::uuid,
    'public',now(),'web' FROM generate_series(1,3) i;
SELECT pg_temp.verify((SELECT count(*)=3 FROM attention_cards.queue),'test inputs');
SELECT pg_temp.verify(NOT has_function_privilege('attention_card_runner','attention_cards.pause_wx_intake(uuid,integer)','EXECUTE'),'runner cannot pause');
SELECT pg_temp.verify(NOT has_function_privilege('attention_web_runtime','attention_cards.resume_wx_intake(uuid)','EXECUTE'),'web cannot resume');
SELECT pg_temp.verify(NOT has_table_privilege('attention_card_runner','attention_cards.wx_intake','SELECT,UPDATE,DELETE,INSERT'),'runner cannot edit gate');
SET LOCAL ROLE attention_card_runner;
SELECT attention_cards.claim('wx') AS inflight \gset
RESET ROLE;
SELECT gen_random_uuid() AS mine \gset
SELECT gen_random_uuid() AS other \gset
SELECT pg_temp.verify(attention_cards.pause_wx_intake(:'mine',90),'acquire');
SELECT pg_temp.verify(attention_cards.pause_wx_intake(:'mine',900),'repeated hold idempotent');
SELECT pg_temp.verify((SELECT until_at-paused_at=interval '90 seconds' FROM attention_cards.wx_intake),'no extension from replay');
SELECT pg_temp.verify(NOT attention_cards.pause_wx_intake(:'other',100),'no takeover');
SELECT pg_temp.verify(NOT attention_cards.resume_wx_intake(:'other'),'no wrong release');
INSERT INTO collections(id,account_id,domain_id,content_id,visibility,source_channel)
 VALUES ('40000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000004','private','wechat');
SELECT pg_temp.verify((SELECT count(*)=2 FROM attention_cards.queue WHERE site='wx' AND state='pending' AND tries=0),'new saves enter while paused');
SET LOCAL ROLE attention_card_runner;
SELECT pg_temp.verify(attention_cards.claim('wx') IS NULL,'new wx blocked');
SELECT pg_temp.verify(attention_cards.next_wake('wx') BETWEEN 1 AND 90,'deadline scheduled');
SELECT pg_temp.verify(attention_cards.still_allowed((:'inflight'::jsonb->>'id')::uuid,(:'inflight'::jsonb->>'token')::uuid),'retains lease');
SELECT pg_temp.verify(attention_cards.finish((:'inflight'::jsonb->>'id')::uuid,(:'inflight'::jsonb->>'token')::uuid,
    'ready','已核验标题','原文要点','["样本"]',325),'finish during pause');
RESET ROLE;
SELECT pg_temp.verify((SELECT spacing_seconds=30 AND last_finished_at IS NOT NULL
    FROM attention_cards.wx_intake),'wx finish persisted');
SELECT last_finished_at AS last_wx FROM attention_cards.wx_intake \gset
SELECT pg_temp.verify(attention_cards.next_wake('wx')>30,'longer maintenance pause wins');
SET LOCAL ROLE attention_card_runner;
SELECT attention_cards.claim('xhs') AS independent \gset
SELECT pg_temp.verify(attention_cards.finish((:'independent'::jsonb->>'id')::uuid,(:'independent'::jsonb->>'token')::uuid,
    'media','媒体标题',NULL,'[]',0),'XHS continues');
RESET ROLE;
SELECT pg_temp.verify((SELECT count(*)=2 FROM attention_cards.queue WHERE site='wx' AND state='pending' AND tries=0),'pending attempts unchanged');
SELECT pg_temp.verify((SELECT count(*)=1 FROM attention_cards.queue WHERE site='wx' AND state='ready' AND char_count=325),'results preserved');
SELECT pg_temp.verify((SELECT count(*)=0 FROM attention_cards.stops),'no fake platform stop');
SELECT pg_temp.verify(attention_cards.resume_wx_intake(:'mine'),'normal release');
SELECT pg_temp.verify(NOT attention_cards.resume_wx_intake(:'mine'),'already released');
SELECT pg_temp.verify((SELECT last_finished_at=:'last_wx'::timestamptz FROM attention_cards.wx_intake),
    'XHS completion and maintenance do not reset pacing');
SET LOCAL ROLE attention_card_runner;
SELECT pg_temp.verify(attention_cards.claim('wx') IS NULL,'cooldown still active after release');
SELECT pg_temp.verify(attention_cards.next_wake('wx') BETWEEN 28 AND 30,'cooldown timer');
RESET ROLE;
SELECT pg_temp.verify((SELECT count(*)=2 FROM attention_cards.queue WHERE site='wx' AND state='pending'
    AND tries=0 AND lease IS NULL),'cooldown consumes neither attempt nor lease');
-- Only in this disposable DB. The separate protocol test waits 30 real seconds.
UPDATE attention_cards.wx_intake SET last_finished_at=clock_timestamp()-interval '31 seconds';
SELECT attention_cards.claim('wx') AS blocked \gset
SELECT pg_temp.verify(attention_cards.pause_wx_intake(:'other',75),'second hold');
SELECT pg_temp.verify(attention_cards.finish((:'blocked'::jsonb->>'id')::uuid,(:'blocked'::jsonb->>'token')::uuid,
    'verification',NULL,NULL,'[]',0),'genuine restriction can still be reported');
SELECT pg_temp.verify(attention_cards.next_wake('wx') IS NULL,'real stop takes precedence');
SELECT pg_temp.verify(attention_cards.resume_wx_intake(:'other'),'release independently of real stop');
SELECT pg_temp.verify(attention_cards.claim('wx') IS NULL,'platform stop still active');
SELECT pg_temp.verify((SELECT count(*)=1 FROM attention_cards.stops WHERE site='wx' AND reason='verification'),'genuine stop unchanged');
SELECT pg_temp.verify((SELECT count(*)=1 FROM attention_cards.queue WHERE state='verification' AND tries=1),'no forced requeue');
SELECT pg_temp.verify((SELECT count(*)=1 FROM attention_cards.queue WHERE state='pending' AND tries=0),'no phantom work');
ROLLBACK;
SELECT 'PASS: queued saves, live completion, noninterference, expiry bounds, role isolation and platform stops';
