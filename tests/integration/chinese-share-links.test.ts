import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { accounts, collections, contents, createDatabase, eq, type DatabaseHandle } from "@attention/db";
import { migrateDatabase } from "@attention/db/migrate";
import { collectFromWeb } from "../../apps/web/src/server/collection-service";

const database = process.env.TEST_READER_DATABASE_URL;
describe.skipIf(!database)("platform share URLs in owned collections", () => {
  let handle: DatabaseHandle;
  beforeAll(async () => {
    handle = createDatabase(database!);
    await migrateDatabase(handle.db);
  }, 120_000);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await handle?.close(); });

  async function newCollector(final: (url: string) => string) {
    vi.stubEnv("FETCHER_BASE_URL", "https://fetcher.example.test");
    vi.stubEnv("FETCHER_SHARED_SECRET", "s".repeat(32));
    vi.stubEnv("ATTENTION_HMAC_SECRET", "h".repeat(32));
    vi.stubGlobal("fetch", vi.fn(async (_: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(request.mode).toBe("resolve");
      return Response.json({ finalUrl: final(request.url), redirects: [], status: 302 });
    }));
    const [account] = await handle.db.insert(accounts).values({ stableHandle: "share" + randomUUID() }).returning();
    const principal = { accountId: account!.id, isMember: true, isFilter: false };
    return (input: string) => collectFromWeb(handle.db, principal, {
      idempotency_key: randomUUID(), raw_input: input, visibility: "private",
    });
  }

  it("fills a missing public WeChat sn without duplicating the article or replacing a saved link", async () => {
    const save = await newCollector(url => url);
    const identity = "https://mp.weixin.qq.com/s?__biz=fixture&mid=1234567&idx=1";
    const access = identity + "&sn=" + "a".repeat(32);
    const initial = await save(identity);
    expect(initial.status).toBe("accepted");
    if (initial.status !== "accepted") throw new Error("No article");
    const shared = await save(access + "&scene=12&from=timeline");
    expect(shared).toMatchObject({ status: "already_collected", collection_id: initial.collection_id,
      content_id: initial.content_id, public_read_url: access });
    for (const input of [identity, identity + "&sn=" + "b".repeat(32)]) {
      expect(await save(input)).toMatchObject({ status: "already_collected", content_id: initial.content_id,
        public_read_url: access });
    }
    const [article] = await handle.db.select().from(contents).where(eq(contents.id, initial.content_id));
    expect(article).toMatchObject({ normalizedUrl: identity, canonicalUrl: identity, outboundUrl: access });
    expect(await handle.db.select().from(collections).where(eq(collections.contentId, initial.content_id))).toHaveLength(1);
  });

  it("keeps a short-link note private and pending until the article itself is read", async () => {
    const note = "https://www.xiaohongshu.com/discovery/item/testnote123";
    const save = await newCollector(() => note + "?share_id=ignored&xsec_source=app_share&xsec_token=synthetic");
    const item = await save("散步记录 https://xhslink.cn/o/fixture 复制本条信息");
    expect(item).toMatchObject({ status: "accepted", source: "xiaohongshu", current_visibility: "private",
      summary_status: "pending", public_read_url: "https://www.xiaohongshu.com/explore/testnote123?xsec_source=app_share&xsec_token=synthetic" });
  });
});
