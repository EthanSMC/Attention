-- Installation fragment. The package builder supplies the transaction
-- and the two existing function bodies pinned to this release.
CREATE TABLE attention_cards.wx_intake (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    ticket uuid,
    paused_at timestamptz,
    until_at timestamptz,
    CHECK ((ticket IS NULL AND paused_at IS NULL AND until_at IS NULL)
        OR (ticket IS NOT NULL AND paused_at IS NOT NULL AND until_at IS NOT NULL
            AND until_at > paused_at AND until_at <= paused_at + interval '15 minutes'))
);
ALTER TABLE attention_cards.wx_intake ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON attention_cards.wx_intake FROM PUBLIC, attention_web_runtime, attention_card_runner;
INSERT INTO attention_cards.wx_intake(singleton) VALUES (true);

-- Admin only. No SQL parameters can specify an account, destination, or
-- platform. A duplicate request cannot extend the deadline. A different
-- ticket cannot steal a live pause or release another operator's pause.
CREATE FUNCTION attention_cards.pause_wx_intake(requested uuid, seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE g attention_cards.wx_intake%ROWTYPE; at_time timestamptz;
BEGIN
    IF requested IS NULL OR seconds IS NULL OR seconds NOT BETWEEN 10 AND 900 THEN
        RAISE EXCEPTION 'invalid maintenance duration or ticket';
    END IF;
    SELECT * INTO STRICT g FROM attention_cards.wx_intake WHERE singleton FOR UPDATE;
    at_time := clock_timestamp();
    IF g.ticket = requested THEN RETURN g.until_at > at_time; END IF;
    IF g.until_at > at_time THEN RETURN false; END IF;
    UPDATE attention_cards.wx_intake SET ticket=requested,paused_at=at_time,
        until_at=at_time + seconds * interval '1 second' WHERE singleton;
    PERFORM pg_notify('attention_card_work','');
    RETURN true;
END
$$;

CREATE FUNCTION attention_cards.resume_wx_intake(requested uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
    IF requested IS NULL THEN RETURN false; END IF;
    UPDATE attention_cards.wx_intake SET ticket=NULL,paused_at=NULL,until_at=NULL
     WHERE singleton AND ticket=requested;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM pg_notify('attention_card_work','');
    RETURN true;
END
$$;
REVOKE ALL ON FUNCTION attention_cards.pause_wx_intake(uuid,integer),
  attention_cards.resume_wx_intake(uuid) FROM PUBLIC, attention_web_runtime, attention_card_runner;
