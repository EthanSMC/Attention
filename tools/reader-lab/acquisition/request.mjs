// This file is shared by the trusted writer and the experiment harness.
// Whitelist all outgoing fields again on the writer side. No freeform input
// from a page, lab log or candidate is accepted as a future instruction.
import {z} from "zod";
import {digest} from "../contract.mjs";
import {kinds,prompt} from "./research.mjs";

export const lessons=["no_title_anchor","keep_continuations","author_topics","mixed_sources",
  "partial_load","permission_barriers","empty_media","incomplete_program","unstable_runtime",
  "do_not_replay_failed_share","title_collision","selector_overfit"];
const note=z.array(z.enum(lessons)).max(lessons.length);
const shape=z.object({group:z.enum(kinds),phase:z.enum(["draft","revise"]),
  observed:z.unknown(),feedback:z.array(z.unknown()).max(3),memory:note}).strict();

export function counts(rows,site) {
  const count=predicate=>rows.filter(r=>r.partition==="develop"&&predicate(r)).length;
  return {site,wxBlocked:count(r=>r.server==="verification_required"),wxVisible:count(r=>r.site==="wx"&&r.lines.length),
    oldLanding:count(r=>r.channel==="landing_no_identity"),oldApp:count(r=>r.channel==="app_only"),
    exactNote:count(r=>r.site==="xhs"&&r.matched),caption:count(r=>r.site==="xhs"&&r.lines.length),
    mediaOnly:count(r=>r.site==="xhs"&&r.matched&&!r.lines.length)};
}
export function researchRequest(raw,previous=null) {
  const {group,phase,observed,feedback,memory}=shape.parse(raw);
  if(phase==="revise"&&previous?.memoryHash!==digest(JSON.stringify(memory)))throw Error("changed_memory");
  const messages=prompt(group,phase,observed,previous,feedback);
  if(memory.length){
    messages[1].content=JSON.stringify({...JSON.parse(messages[1].content),previousFailureModes:memory});
  }
  const payload={model:"deepseek-flash",stream:false,thinking:{type:"disabled"},
    response_format:{type:"json_object"},max_tokens:1800,messages};
  const body=JSON.stringify(payload);
  if(/https?:|xsec_token|__biz=|\/Users\/|[一-龥]|sk-[a-z0-9_-]{14}/iu.test(body)||body.length>23500)
    throw Error("request_guard");
  return {payload,group,phase,memoryHash:digest(JSON.stringify(memory)),
    observed:digest(JSON.stringify(observed)),requestHash:digest(body)};
}
