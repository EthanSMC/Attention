// Copy into tests/integration/owner-card.test.ts in the release workspace.
// Only runs against a fresh local cluster with the private socket and marker.
import {expect,it,vi} from "vitest";
import {existsSync} from "node:fs";
import {createDatabase} from "@attention/db";
import {collectFromWeb} from "../../apps/web/src/server/collection-service";
import {getCollectionStatus} from "../../apps/web/src/server/collection-status-service";
import {loadMyCollections, loadPublicContents} from "../../apps/web/src/server/content-queries";

vi.mock("../../apps/web/src/server/fetcher-client",()=>({
  FetcherClientError: class extends Error {},
  // Simulate an origin which always returns its own gate from the cloud.
  resolveExternalUrl: async (url:string)=>({finalUrl:url.includes("weixin.")?
    "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha":"https://www.xiaohongshu.com/login",redirectChain:[]}),
}));

it("local-only cards keep attribution, deduplicate saves and keep shared content pristine",async()=>{
  const path=process.env.PGHOST;
  if(!path?.startsWith("/private/tmp/attention-production-read.")||
     !existsSync(path+"/test-database-only")||process.env.PGPORT!=="58163")throw Error("sandbox required");
  vi.stubEnv("ATTENTION_OWNER_CARDS","on");
  vi.stubEnv("ATTENTION_HMAC_SECRET","synthetic-".repeat(5));
  vi.stubEnv("PGUSER","postgres");
  const root=createDatabase("postgres:///postgres");
  vi.stubEnv("PGUSER","attention_web_runtime");
  const client=createDatabase("postgres:///postgres");
  vi.stubEnv("PGUSER","attention_card_runner");
  const worker=createDatabase("postgres:///postgres");
  try{
    expect((await root.sql`SELECT current_setting('unix_socket_directories') AS path`)[0]?.path).toBe(path);
    expect((await client.sql`SELECT current_user AS u`)[0]?.u).toBe("attention_web_runtime");
    expect((await worker.sql`SELECT current_user AS u`)[0]?.u).toBe("attention_card_runner");
    const [u]=await root.sql`INSERT INTO accounts(stable_handle) VALUES ('test-private-poster') RETURNING id`;
    const id=u.id;
    await root.sql`INSERT INTO filter_profiles(account_id,display_name,active) VALUES (${id},'合成作者',true)`;
    await root.sql`INSERT INTO attention_cards.binding(account_id,xhs,wx) VALUES (${id},true,true)`;
    const principal={accountId:id,isMember:false,isFilter:true};
    for(const site of ["wx","xhs"]){
      const raw=site==="wx"?"https://mp.weixin.qq.com/s/"+"p".repeat(22):
        "https://www.xiaohongshu.com/explore/"+"b".repeat(24)+"?xsec_source=app_share&xsec_token=fixture";
      const submit=(key:string)=>collectFromWeb(client.db,principal,{idempotency_key:key+site,
        raw_input:raw,visibility:"public"});
      const saved=await submit("original-");
      expect(saved).toMatchObject({status:"accepted",enrichment_action:"none",public_read_url:null,summary_status:"pending"});
      if(saved.status!=="accepted")throw Error("unaccepted");
      expect(await submit("original-")).toMatchObject({collection_id:saved.collection_id,enrichment_action:"none"});
      expect(await submit("duplicate-")).toMatchObject({status:"already_collected",collection_id:saved.collection_id,enrichment_action:"none"});
      const k=saved.collection_id;
      const s=await getCollectionStatus(client.db,principal,{collection_id:k});
      expect(s.content).toMatchObject({enrichment_action:"none",public_read_url:null});
      await root.sql`UPDATE attention_cards.queue SET available_at=clock_timestamp() WHERE collection_id=${k}`;
      const [r]=await worker.sql`SELECT attention_cards.claim(${site}) AS job`;
      expect(r.job).toMatchObject({id:k,site});
      if(site==="xhs")expect(r.job.direct).toContain("xsec_token=fixture");
      expect((await worker.sql`SELECT attention_cards.claim(${site}) AS job`)[0].job).toBeNull();
      const [ok]=await worker.sql`SELECT attention_cards.finish(${k},${r.job.token},'ready','本地合成标题',
         '核对完成的两个主要观点。','["本地","合成"]'::jsonb,500) AS ok`;
      expect(ok.ok).toBe(true);
      const owner=(await loadMyCollections(client.db,id)).find(c=>c.id===k);
      const shared=(await loadPublicContents(client.db)).find(c=>c.source===owner?.source);
      const common={summary:"核对完成的两个主要观点。",title:"本地合成标题",tags:["本地","合成"],reading:{status:"ready",characters:500}};
      expect(owner).toMatchObject(common);expect(shared).toMatchObject(common);
      const ready=await getCollectionStatus(client.db,principal,{collection_id:k});
      expect(ready.content).toMatchObject({enrichment_action:"reuse_summary",public_read_url:null,summary_status:"ready"});
      expect(await submit("duplicate-after-")).toMatchObject({collection_id:k,enrichment_action:"reuse_summary"});
      const [check]=await root.sql`SELECT count(*) AS cnt,max(tries) AS taken FROM attention_cards.queue WHERE collection_id=${k}`;
      expect(Number(check.cnt)).toBe(1);expect(check.taken).toBe(1);
      const [unchanged]=await root.sql`SELECT ai_summary AS brief FROM public.contents WHERE id=${saved.content_id}`;
      expect(unchanged.brief).toBeNull();
    }
  }finally{await Promise.all([root.close(),worker.close(),client.close()]);vi.unstubAllEnvs();}
},25000);
