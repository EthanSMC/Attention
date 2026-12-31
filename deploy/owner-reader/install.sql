-- Additive, opt-in installation on the existing Attention database.
-- The separate role has no access to the shared content or account tables.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';
CREATE SCHEMA attention_cards;
REVOKE ALL ON SCHEMA attention_cards FROM PUBLIC;
CREATE ROLE attention_card_runner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
GRANT USAGE ON SCHEMA attention_cards TO attention_card_runner, attention_web_runtime;

CREATE TABLE attention_cards.binding (
  one boolean PRIMARY KEY DEFAULT true CHECK(one),
  account_id uuid NOT NULL UNIQUE REFERENCES public.accounts(id) ON DELETE CASCADE,
  xhs boolean NOT NULL DEFAULT false, wx boolean NOT NULL DEFAULT false,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE attention_cards.queue (
  collection_id uuid PRIMARY KEY REFERENCES public.collections(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES public.contents(id) ON DELETE CASCADE,
  site text NOT NULL CHECK(site IN ('xhs','wx')),
  revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN
    ('pending','reading','ready','media','needs_login','verification','blocked','unresolved','failed')),
  tries integer NOT NULL DEFAULT 0 CHECK(tries BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease uuid, lease_expires timestamptz,
  awaiting_title boolean NOT NULL DEFAULT false,
  title varchar(180), brief varchar(180), labels jsonb NOT NULL DEFAULT '[]',
  char_count integer NOT NULL DEFAULT 0 CHECK(char_count BETWEEN 0 AND 80000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state='reading' AND lease IS NOT NULL AND lease_expires IS NOT NULL)
      OR (state<>'reading' AND lease IS NULL AND lease_expires IS NULL)),
  CHECK (jsonb_typeof(labels)='array' AND jsonb_array_length(labels)<=5),
  CHECK ((state='ready' AND char_count>0) OR (state<>'ready' AND char_count=0 AND brief IS NULL))
);
CREATE INDEX attention_cards_pending ON attention_cards.queue(site,available_at) WHERE state IN ('pending','reading');
CREATE TABLE attention_cards.stops (
  site text PRIMARY KEY CHECK(site IN ('xhs','wx')),
  reason text NOT NULL CHECK(reason IN ('verification','needs_login','blocked')),
  stopped_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE attention_cards.binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE attention_cards.queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE attention_cards.stops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA attention_cards FROM PUBLIC,attention_web_runtime,attention_card_runner;

-- No arbitrary destinations or credential parameters from a client.
-- The canonical content identity is stable across changing tracking URLs.
CREATE VIEW attention_cards.eligible WITH (security_barrier=true) AS
SELECT c.id AS collection_id, c.account_id,c.content_id,c.collected_at,
       CASE WHEN t.source='xiaohongshu' THEN 'xhs' ELSE 'wx' END AS site,
       encode(sha256(convert_to(c.content_id::text||'|'||t.normalized_url,'UTF8')),'hex') AS revision,
       t.normalized_url AS canonical, t.title, t.source,
       c.visibility='public' AND c.public_since IS NOT NULL AND c.filter_revoked_at IS NULL AS shared,
       a.stable_handle
  FROM public.collections c
  JOIN attention_cards.binding b ON b.account_id=c.account_id
  JOIN public.accounts a ON a.id=c.account_id AND a.status='active'
  JOIN public.domains d ON d.id=c.domain_id AND d.active
  JOIN public.contents t ON t.id=c.content_id
 WHERE c.collection_status='active' AND c.moderation_status='clear'
   AND t.content_status='active' AND t.public_safety_status='allowed' AND t.takedown_status='none'
   AND t.community_moderation_status='clear' AND t.summary_status<>'hidden'
   AND ((b.xhs AND t.source='xiaohongshu' AND t.normalized_url ~ '^https://(www\.)?xiaohongshu\.com/(explore|discovery/item)/[0-9a-f]{24}/?$')
    OR (b.wx AND t.source='wechat_official_article' AND
      (t.normalized_url ~ '^https://mp\.weixin\.qq\.com/s/[0-9a-zA-Z_-]{20,40}$'
       OR t.normalized_url ~ '^https://mp\.weixin\.qq\.com/s\?__biz=[A-Za-z0-9%_+./=-]{1,190}&mid=[0-9]{1,20}&idx=[0-9]{1,6}$')));

CREATE FUNCTION attention_cards.enqueue(k uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e record; n integer;
BEGIN
  SELECT * INTO e FROM attention_cards.eligible WHERE collection_id=k;
  IF NOT FOUND THEN
    DELETE FROM attention_cards.queue WHERE collection_id=k;
    RETURN false;
  END IF;
  INSERT INTO attention_cards.queue AS q(collection_id,account_id,content_id,site,revision,available_at)
  VALUES(e.collection_id,e.account_id,e.content_id,e.site,e.revision,
         clock_timestamp()+CASE WHEN e.site='xhs' AND nullif(btrim(e.title),'') IS NULL THEN interval '12 seconds' ELSE interval '0 seconds' END)
  ON CONFLICT(collection_id) DO UPDATE SET
    account_id=EXCLUDED.account_id,content_id=EXCLUDED.content_id,site=EXCLUDED.site,revision=EXCLUDED.revision,
    state='pending',tries=0,available_at=EXCLUDED.available_at,updated_at=clock_timestamp(),lease=NULL,lease_expires=NULL,
    title=NULL,brief=NULL,labels='[]',char_count=0,awaiting_title=false
  WHERE (q.account_id,q.content_id,q.revision) IS DISTINCT FROM (EXCLUDED.account_id,EXCLUDED.content_id,EXCLUDED.revision);
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n>0 THEN PERFORM pg_notify('attention_card_work',''); END IF;
  RETURN n>0;
END
$$;

CREATE FUNCTION attention_cards.changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.account_id IS DISTINCT FROM NEW.account_id THEN
    DELETE FROM attention_cards.queue WHERE collection_id=NEW.id;
  END IF;
  IF EXISTS (SELECT FROM attention_cards.binding WHERE account_id=NEW.account_id) THEN
    PERFORM attention_cards.enqueue(NEW.id);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attention_owner_saved AFTER INSERT OR UPDATE OF collection_status,moderation_status,account_id,content_id,domain_id
  ON public.collections FOR EACH ROW EXECUTE FUNCTION attention_cards.changed();

-- A save may return an existing collection without issuing another INSERT.
-- Enqueuing here as well is safe: the collection key and revision are unique.
CREATE FUNCTION attention_cards.attempt_completed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM attention_cards.binding b JOIN public.collections c
              ON c.account_id=b.account_id AND c.id=NEW.result_collection_id
              AND c.content_id=NEW.result_content_id WHERE b.account_id=NEW.account_id)
  THEN PERFORM attention_cards.enqueue(NEW.result_collection_id); END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attention_owner_saved_again AFTER UPDATE OF status ON public.input_attempts
  FOR EACH ROW WHEN(NEW.result_collection_id IS NOT NULL AND NEW.result_content_id IS NOT NULL AND
    NEW.status IN ('accepted','already_collected','merged_with_existing_content'))
  EXECUTE FUNCTION attention_cards.attempt_completed();

-- The metadata worker can supply the title after the collection exists.
-- Do not repeat a terminal read or let an unrelated actor submit a task.
CREATE FUNCTION attention_cards.metadata_ready() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.source='xiaohongshu' AND NEW.title IS DISTINCT FROM OLD.title AND
     NEW.title IS NOT NULL AND length(btrim(NEW.title)) BETWEEN 2 AND 180 THEN
    UPDATE attention_cards.queue q SET available_at=clock_timestamp(),state='pending',updated_at=clock_timestamp()
     WHERE q.content_id=NEW.id AND q.state IN ('pending','unresolved') AND q.tries<3
       AND EXISTS(SELECT FROM attention_cards.eligible e WHERE e.collection_id=q.collection_id AND e.revision=q.revision);
    IF FOUND THEN PERFORM pg_notify('attention_card_work',''); END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attention_owner_metadata AFTER UPDATE OF title ON public.contents
  FOR EACH ROW WHEN (NEW.source='xiaohongshu' AND OLD.title IS DISTINCT FROM NEW.title)
  EXECUTE FUNCTION attention_cards.metadata_ready();

CREATE FUNCTION attention_cards.claim(which_site text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job attention_cards.queue%ROWTYPE; e record; direct text;
BEGIN
  IF which_site NOT IN ('xhs','wx') OR EXISTS(SELECT 1 FROM attention_cards.stops WHERE site=which_site) THEN RETURN NULL;END IF;
  UPDATE attention_cards.queue SET state='failed',lease=NULL,lease_expires=NULL,updated_at=clock_timestamp()
   WHERE site=which_site AND state='reading' AND lease_expires<=clock_timestamp() AND tries>=3;
  SELECT q.* INTO job FROM attention_cards.queue q
    JOIN attention_cards.eligible e1 ON (e1.collection_id,e1.account_id,e1.content_id,e1.revision)=
      (q.collection_id,q.account_id,q.content_id,q.revision)
    WHERE q.site=which_site AND q.tries<3 AND ((q.state='pending' AND q.available_at<=clock_timestamp())
       OR (q.state='reading' AND q.lease_expires<=clock_timestamp()))
    ORDER BY q.available_at,q.collection_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO e FROM attention_cards.eligible WHERE collection_id=job.collection_id AND account_id=job.account_id
      AND content_id=job.content_id AND revision=job.revision;
  IF NOT FOUND THEN RETURN NULL;END IF;
  -- Only same-account successful input attempts can donate a share URL.
  -- Never use the last signed URL written to the shared content by a different collector.
  IF which_site='xhs' THEN
    SELECT CASE WHEN cl.resolved_url ~ '^https://(www\.)?xiaohongshu\.com/(explore|discovery/item)/' THEN cl.resolved_url
           WHEN cl.safe_selected_url ~ '^https://(www\.)?xiaohongshu\.com/(explore|discovery/item)/' THEN cl.safe_selected_url END
      INTO direct
      FROM public.content_links cl JOIN public.input_attempts ia ON ia.id=cl.input_attempt_id
     WHERE cl.content_id=job.content_id AND cl.safety_status='allowed' AND cl.source_adapter='xiaohongshu'
       AND ia.account_id=job.account_id AND ia.result_content_id=job.content_id AND ia.result_collection_id=job.collection_id
       AND ia.status IN ('accepted','already_collected','merged_with_existing_content')
     ORDER BY cl.observed_at DESC LIMIT 1;
  ELSE
    SELECT cl.resolved_url INTO direct FROM public.content_links cl
      JOIN public.input_attempts ia ON ia.id=cl.input_attempt_id AND ia.account_id=job.account_id
     WHERE cl.content_id=job.content_id AND ia.result_collection_id=job.collection_id
       AND ia.result_content_id=job.content_id AND cl.source_adapter='wechat_official_article'
       AND cl.safety_status='allowed' AND cl.resolved_url LIKE 'https://mp.weixin.qq.com/s?%'
       AND ia.status IN ('accepted','already_collected','merged_with_existing_content')
     ORDER BY cl.observed_at DESC LIMIT 1;
  END IF;
  UPDATE attention_cards.queue SET state='reading',tries=tries+1,lease=gen_random_uuid(),
     awaiting_title=which_site='xhs' AND nullif(btrim(e.title),'') IS NULL,
     lease_expires=clock_timestamp()+interval '4 minutes',updated_at=clock_timestamp()
    WHERE collection_id=job.collection_id RETURNING * INTO job;
  RETURN jsonb_build_object('id',job.collection_id,'token',job.lease,'site',job.site,
    'title',left(coalesce(e.title,''),180),'canonical',e.canonical,'direct',CASE WHEN length(direct)<=3200 THEN direct END);
END
$$;

CREATE FUNCTION attention_cards.still_allowed(k uuid,t uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM attention_cards.queue q JOIN attention_cards.eligible e
      ON (e.collection_id,e.account_id,e.content_id,e.revision)=(q.collection_id,q.account_id,q.content_id,q.revision)
      WHERE q.collection_id=k AND q.lease=t AND q.state='reading' AND q.lease_expires>clock_timestamp()
        AND NOT EXISTS(SELECT FROM attention_cards.stops s WHERE s.site=q.site))
$$;
CREATE FUNCTION attention_cards.next_wake(which_site text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=0 THEN NULL ELSE greatest(1,ceil(extract(epoch FROM min(
      CASE WHEN q.state='reading' THEN q.lease_expires ELSE q.available_at END)-clock_timestamp()))::integer) END
  FROM attention_cards.queue q JOIN attention_cards.eligible e
    ON (e.collection_id,e.account_id,e.content_id,e.revision)=(q.collection_id,q.account_id,q.content_id,q.revision)
  WHERE q.site=which_site AND q.state IN ('pending','reading') AND NOT EXISTS(
     SELECT 1 FROM attention_cards.stops s WHERE s.site=q.site)
$$;

CREATE FUNCTION attention_cards.finish(k uuid,t uuid,outcome text,heading text,description text,topics jsonb,n integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE q attention_cards.queue%ROWTYPE; final_state text;
BEGIN
  SELECT * INTO q FROM attention_cards.queue WHERE collection_id=k AND state='reading' AND lease=t
     AND lease_expires>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT attention_cards.still_allowed(k,t) THEN
    DELETE FROM attention_cards.queue WHERE collection_id=k AND lease=t;
    RETURN false;
  END IF;
  IF outcome IS NULL OR outcome NOT IN ('ready','media','needs_login','verification','blocked','unresolved','failed','transient') THEN
    RAISE EXCEPTION 'invalid outcome';
  END IF;
  IF outcome IN ('needs_login','verification','blocked') THEN
    INSERT INTO attention_cards.stops(site,reason) VALUES(q.site,outcome) ON CONFLICT(site) DO NOTHING;
  END IF;
  final_state=CASE WHEN outcome='unresolved' AND q.awaiting_title AND q.tries<3 AND
                   EXISTS(SELECT FROM attention_cards.eligible WHERE collection_id=k AND length(btrim(title)) BETWEEN 2 AND 180
                          AND title !~ '^[a-f0-9]{24}$') THEN 'pending'
                   WHEN outcome='transient' AND q.tries<3 THEN 'pending'
                   WHEN outcome='transient' THEN 'failed' ELSE outcome END;
  IF outcome NOT IN ('ready','media') THEN
    n=0; heading=NULL; description=NULL; topics='[]'::jsonb;
  ELSE
    IF n IS NULL OR n<0 OR n>80000 OR (outcome='ready')<>(n>0) OR nullif(btrim(heading),'') IS NULL
      OR length(coalesce(heading,''))>180 OR length(coalesce(description,''))>least(160,n*2/3)
      OR concat_ws(' ',heading,description) ~* 'https?://|www[.]|xsec_|cookie[=:]|bearer[ ]|[[:cntrl:]]'
      OR topics IS NULL OR jsonb_typeof(topics)<>'array' OR jsonb_array_length(topics)>5
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(topics) x
           WHERE jsonb_typeof(x)<>'string' OR length(x #>> '{}') NOT BETWEEN 1 AND 24
              OR (x #>> '{}') ~* '[[:cntrl:]#@/:<>]|xsec_|www[.]') THEN
      RAISE EXCEPTION 'invalid presentation';
    END IF;
  END IF;
  UPDATE attention_cards.queue SET state=final_state,lease=NULL,lease_expires=NULL,
    available_at=clock_timestamp()+CASE WHEN final_state='pending' THEN interval '1 minute'*q.tries ELSE interval '0' END,
    updated_at=clock_timestamp(),title=nullif(btrim(heading),''),brief=nullif(btrim(description),''),
    labels=topics,char_count=n WHERE collection_id=k AND lease=t;
  RETURN FOUND;
END
$$;

-- Never expose a login result through another collector's public attribution.
-- The two projections use the very same presentation data.
CREATE VIEW attention_cards.card_data WITH (security_barrier=true) AS
SELECT q.collection_id,q.content_id,q.account_id,e.shared,e.stable_handle,q.state,
  jsonb_strip_nulls(jsonb_build_object('state',CASE WHEN q.state='pending' THEN coalesce(s.reason,q.state) ELSE q.state END,
      'title',q.title,'brief',q.brief,
      'tags',q.labels,'chars',q.char_count,'site',q.site)) AS card
FROM attention_cards.queue q JOIN attention_cards.eligible e
  ON (e.collection_id,e.account_id,e.content_id,e.revision)=(q.collection_id,q.account_id,q.content_id,q.revision)
LEFT JOIN attention_cards.stops s ON s.site=q.site;

CREATE FUNCTION attention_cards.mine(k uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT x.card FROM attention_cards.card_data x
   WHERE x.collection_id=k AND x.account_id=nullif(current_setting('app.account_id',true),'')::uuid
$$;
-- Check the current principal before any cloud redirect lookup. A direct
-- publisher URL already has a stable identity. A verification redirect
-- must not become the identity of the user's newly saved collection.
CREATE FUNCTION attention_cards.local_source(kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM attention_cards.binding b JOIN public.accounts a ON a.id=b.account_id
     WHERE b.account_id=nullif(current_setting('app.account_id',true),'')::uuid AND a.status='active'
      AND ((kind='wechat_official_article' AND b.wx) OR (kind='xiaohongshu' AND b.xhs)))
$$;
CREATE FUNCTION attention_cards.shared_card(k uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT x.card FROM attention_cards.card_data x
   WHERE x.content_id=k AND x.shared AND x.state IN ('ready','media')
    AND EXISTS(SELECT FROM public.public_content_attributions_current a
                WHERE a.content_id=x.content_id AND a.stable_handle=x.stable_handle)
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA attention_cards FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA attention_cards FROM PUBLIC,attention_web_runtime,attention_card_runner;
GRANT EXECUTE ON FUNCTION attention_cards.mine(uuid),attention_cards.shared_card(uuid),
  attention_cards.local_source(text) TO attention_web_runtime;
GRANT EXECUTE ON FUNCTION attention_cards.claim(text),attention_cards.still_allowed(uuid,uuid),
  attention_cards.finish(uuid,uuid,text,text,text,jsonb,integer),attention_cards.next_wake(text) TO attention_card_runner;
