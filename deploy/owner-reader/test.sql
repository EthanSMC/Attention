-- Disposable database, not a live acceptance script. Every write is rolled back.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.check_it(b boolean,reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF b IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'regression: %',reason; END IF; END $$;
INSERT INTO public.accounts(id,stable_handle) VALUES
 ('10000000-0000-4000-8000-000000000001','reader-owner'),('10000000-0000-4000-8000-000000000002','reader-other');
INSERT INTO public.filter_profiles(account_id,display_name,active)
SELECT id,stable_handle,true FROM accounts WHERE stable_handle IN ('reader-owner','reader-other');
INSERT INTO public.domains(id,slug,name) VALUES ('20000000-0000-4000-8000-000000000001','xhs-owner','合成来源');
INSERT INTO public.contents(id,source,canonical_url,normalized_url,outbound_url,title,first_public_at)
SELECT ('30000000-0000-4000-8000-00000000000'||i)::uuid,'xiaohongshu',u,u,u,'合成笔记'||i,now()
FROM generate_series(1,4) i, LATERAL (SELECT 'https://www.xiaohongshu.com/explore/'||repeat(i::text,24) u) a;
INSERT INTO attention_cards.binding(account_id,xhs,wx) VALUES('10000000-0000-4000-8000-000000000001',true,false);
INSERT INTO public.collections(id,account_id,domain_id,content_id,visibility,public_since,source_channel)
VALUES ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',
        '20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','public',now(),'web');
SELECT pg_temp.check_it((select count(*)=0 from attention_cards.queue),'different account cannot enqueue');
SET LOCAL ROLE attention_web_runtime;
SELECT set_config('app.account_id','10000000-0000-4000-8000-000000000001',true);
SELECT pg_temp.check_it(attention_cards.local_source('xiaohongshu') AND NOT attention_cards.local_source('wechat_official_article'),'only enabled sources');
INSERT INTO public.collections(id,account_id,domain_id,content_id,visibility,source_channel)
VALUES ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','private','web');
RESET ROLE;
SELECT pg_temp.check_it((SELECT count(*)=1 FROM attention_cards.queue),'one owned task');
SELECT pg_temp.check_it(NOT attention_cards.enqueue('40000000-0000-4000-8000-000000000001'),'pending duplicate ignored');
SELECT pg_temp.check_it(NOT has_table_privilege('attention_card_runner','public.collections','SELECT'),'no account table');
SELECT pg_temp.check_it(NOT has_table_privilege('attention_web_runtime','attention_cards.queue','SELECT'),'no raw table');
SELECT pg_temp.check_it(NOT has_function_privilege('attention_web_runtime','attention_cards.claim(text)','EXECUTE'),'claim is not public');
SET LOCAL ROLE attention_card_runner;
SELECT attention_cards.claim('xhs') AS result \gset
SELECT pg_temp.check_it(attention_cards.claim('xhs') IS NULL,'second claim ignored');
SELECT pg_temp.check_it(attention_cards.still_allowed((:'result'::jsonb->>'id')::uuid,(:'result'::jsonb->>'token')::uuid),'lease valid');
SELECT pg_temp.check_it(not attention_cards.finish((:'result'::jsonb->>'id')::uuid,gen_random_uuid(),'ready','wrong','wrong','[]',100),'wrong token rejected');
SELECT pg_temp.check_it(attention_cards.finish((:'result'::jsonb->>'id')::uuid,(:'result'::jsonb->>'token')::uuid,'ready','正确标题','本机整理的简短要点','["文章","记录"]',100),'write result');
RESET ROLE;
SELECT pg_temp.check_it(NOT attention_cards.enqueue('40000000-0000-4000-8000-000000000001'),'success duplicate ignored');
SET LOCAL ROLE attention_web_runtime;
SELECT pg_temp.check_it(attention_cards.mine('40000000-0000-4000-8000-000000000001')->>'brief'='本机整理的简短要点','owner receives card');
SELECT pg_temp.check_it(attention_cards.shared_card('30000000-0000-4000-8000-000000000001') IS NULL,'other public collector does not publish this result');
SELECT set_config('app.account_id','10000000-0000-4000-8000-000000000002',true);
SELECT pg_temp.check_it(NOT attention_cards.local_source('xiaohongshu'),'different account keeps normal resolution');
SELECT pg_temp.check_it(attention_cards.mine('40000000-0000-4000-8000-000000000001') IS NULL,'private id inaccessible');
SELECT pg_temp.check_it(attention_cards.mine('40000000-0000-4000-8000-000000000002') IS NULL,'same note of a different user');
SELECT set_config('app.account_id','10000000-0000-4000-8000-000000000001',true);
UPDATE public.collections SET visibility='public',public_since=now() WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.check_it(attention_cards.shared_card('30000000-0000-4000-8000-000000000001')=attention_cards.mine('40000000-0000-4000-8000-000000000001'),'same exact public and owner card');
UPDATE public.collections SET visibility='private',public_since=NULL WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.check_it(attention_cards.shared_card('30000000-0000-4000-8000-000000000001') IS NULL,'instant unpublish');
RESET ROLE;
UPDATE public.collections SET collection_status='deleted' WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.check_it(NOT EXISTS(SELECT FROM attention_cards.queue),'soft delete clears data');
UPDATE public.collections SET collection_status='active' WHERE id='40000000-0000-4000-8000-000000000001';
SELECT attention_cards.claim('xhs') AS stale \gset
UPDATE public.collections SET moderation_status='blocked' WHERE id='40000000-0000-4000-8000-000000000001';
SELECT pg_temp.check_it(NOT attention_cards.finish((:'stale'::jsonb->>'id')::uuid,(:'stale'::jsonb->>'token')::uuid,'ready','old','old','[]',80),'stale completion rejected');
UPDATE public.collections SET moderation_status='clear' WHERE id='40000000-0000-4000-8000-000000000001';
SELECT attention_cards.claim('xhs') AS lost \gset
UPDATE attention_cards.queue SET lease_expires=clock_timestamp()-interval '3 seconds';
SELECT attention_cards.claim('xhs') AS reclaimed \gset
SELECT pg_temp.check_it((:'lost'::jsonb->>'token')<>(:'reclaimed'::jsonb->>'token'),'recovered after crash');
SELECT pg_temp.check_it(attention_cards.finish((:'reclaimed'::jsonb->>'id')::uuid,(:'reclaimed'::jsonb->>'token')::uuid,'needs_login',null,null,'[]',0),'record sign in gate');
INSERT INTO public.collections(id,account_id,domain_id,content_id,visibility,source_channel)
VALUES ('40000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000003','private','wechat');
SELECT pg_temp.check_it(attention_cards.claim('xhs') IS NULL AND attention_cards.next_wake('xhs') IS NULL,'no retries during account gate');
ROLLBACK;
SELECT 'owner card tests passed';
