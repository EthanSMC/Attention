import { collections, publicContentsCurrent, sql } from "@attention/db";
import { z } from "zod";
import type { PublicContent } from "../lib/attention";
import type { EnrichmentResponseFields } from "./content-enrichment-decision";

// OFF unless the separately installed database extension is present.
// Project only presentation data returned by the matching DB policy.
export function ownedCardColumn() {
  return process.env.ATTENTION_OWNER_CARDS === "on"
    ? sql<unknown>`attention_cards.mine(${collections.id})`
    : sql<unknown>`NULL::jsonb`;
}
export function publicCardColumn() {
  return process.env.ATTENTION_OWNER_CARDS === "on"
    ? sql<unknown>`attention_cards.shared_card(${publicContentsCurrent.id})`
    : sql<unknown>`NULL::jsonb`;
}

const shortText = (max: number) =>
  z.string().min(1).refine((s) => Array.from(s).length <= max && !/https?:|www\.|xsec_|[\n\r\t]/iu.test(s));

const schema = z.object({
  state: z.enum(["pending","reading","ready","media","unresolved","needs_login","verification","blocked","failed"]),
  site: z.enum(["xhs","wx"]),
  chars: z.number().int().min(0).max(80000),
  title: shortText(180).optional(),
  brief: shortText(160).optional(),
  tags: z.array(shortText(24)).max(5),
}).strict();

export function readCard(value: unknown) {
  if (!value) return null;
  const result=schema.safeParse(value);
  if(!result.success)return null;
  const v=result.data;
  if((v.state==="ready") !== (v.chars>0))return null;
  if(v.brief && (v.state!=="ready"||Array.from(v.brief).length>Math.floor(v.chars*2/3)))return null;
  return v;
}

// The local reader owns the entire lifecycle. Even during a pause or after
// an unsuccessful read, never ask the calling agent to generate a summary.
export function localDecision(value: unknown): EnrichmentResponseFields | undefined {
  const v=readCard(value);
  if(!v)return undefined;
  return {
    enrichment_action: v.brief ? "reuse_summary" : "none",
    summary_status: v.brief ? "ready" : v.state==="pending" || v.state==="reading" ? "pending" : "unavailable",
    public_read_url: null,
  };
}

export function presentCard(value: unknown, source: string, blocked=false): Partial<PublicContent> {
  const v=readCard(value);
  if(!v||blocked||source!==(v.site==="xhs"?"xiaohongshu":"wechat_official_article"))return {};
  const success=v.state==="ready"||v.state==="media";
  const result:Partial<PublicContent>={
    reading:{status:v.state,characters:v.chars},
  };
  if(!success)return result;
  if(v.title)result.title=v.title;
  result.tags=v.tags;
  result.summary=v.brief??null;
  result.summaryStatus=v.brief?"ready":"unavailable";
  return result;
}
