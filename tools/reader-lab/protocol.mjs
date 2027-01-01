import {z} from "zod";
import {Probe,syntaxCheck,validateSource} from "./contract.mjs";

const n=z.number().int().min(0).max(2000);
export const accessSchema=z.object({wxVerify:n,xhsLogin:n,xhsUnavailable:n}).strict();
const reasons=z.enum(["false_body","mixed_body","missing_text","wrong_action","exception","passed"]);
const diagnostic=z.object({
  site:z.enum(["wx","xhs"]),layout:z.enum(["native","semantic","byline","columns","figure","narrow","shell","empty","ambiguous","duplicate","gates","caption","mobile","short","boundary"]),
  result:reasons, expected:z.enum(["read","insufficient","stop","refresh_link","login","verify","retry"]),
  calls:z.number().int().min(0).max(2), blocks:z.number().int().min(0).max(512),
}).strict();
const code=z.string().max(6000).transform((s,c)=>{
  try { return validateSource(s); }
  catch {c.addIssue({code:"custom",message:"rejected program"});return z.NEVER;}
});
const feedback=z.object({source:code,devBodies:n,available:n,bad:n,signals:z.array(diagnostic).max(18)}).strict();
export const taskSchema=z.object({
  phase:z.enum(["draft","revise"]), access:accessSchema, feedback:z.array(feedback).max(2),
  formatFailure:z.boolean(), priorPatterns:z.array(z.enum(["caption","adjacency","hierarchy","duplicate","render","precision"])).max(6),
}).strict().refine(t=>t.phase==="revise" || t.feedback.length===0);
const brief=z.string().trim().min(2).max(150).refine(s=>!/(?:https?:|sk-|Bearer |[\r\n])/iu.test(s));
const plan=z.object({method:brief,probe:brief,abandon:brief}).strict();
const proposal=z.object({name:brief,code:z.string().min(1).max(6000),probe:Probe}).strict();

export function parseReply(raw,phase) {
  if (typeof raw!=="string"||Buffer.byteLength(raw)>18000)throw new Error("invalid_reply");
  let obj;
  try{obj=JSON.parse(raw);}catch{throw new Error("invalid_json");}
  const report=z.object({
    approaches:z.array(plan).min(phase==="draft"?5:0).max(6),
    readers:z.array(z.unknown()).min(1).max(3),
  }).strict().safeParse(obj);
  if(!report.success)throw new Error("invalid_schema");
  const {approaches}=report.data;
  if(new Set(approaches.map(p=>p.method)).size!==approaches.length)throw new Error("duplicate");
  const readers=[],rejected=[];
  for(const [index,item] of report.data.readers.entries()){
    try {
      const parsed=proposal.parse(item);
      const checked=syntaxCheck(parsed.code);
      if(readers.some(p=>p.code===checked.code))throw Error("duplicate");
      readers.push({...parsed,...checked,index});
    }catch{rejected.push(index);}
  }
  if(!readers.length)throw Error("invalid_schema");
  return {approaches,readers,rejected};
}

export function feedbackFor(trial) {
  const labels=trial.dev.rows.map(r=>({
    site:r.site,layout:r.layout,result:r.error?"exception":r.falseBody?"false_body":
      r.wrongBody?"mixed_body":r.direct?"passed":r.expected==="read"?"missing_text":"wrong_action",
    expected:r.expected,calls:r.path.length,blocks:r.take.length,
  }));
  const unique=[...new Map(labels.map(r=>[r.site+"-"+r.layout+"-"+r.result,r])).values()];
  const failed=unique.filter(r=>r.result!=="passed").slice(0,12);
  const good=unique.filter(r=>r.result==="passed"&&r.expected==="read").slice(0,6);
  return feedback.parse({source:trial.code,devBodies:trial.dev.stats.soloBodies,
    available:trial.dev.stats.expectedBodies,bad:trial.dev.stats.alarms.length,signals:[...failed,...good]});
}

// Only source originally written by the model, fixed vocabulary and counts
// can leave the evaluator. No user markup, text, identifiers or URLs.
export const guide=[
 "You are a coding agent designing new WeChat official-article and Xiaohongshu note readers from scratch. Work solely from the supplied interface, development facts and public template hints. No browsing, network access, external code or credential handling.",
 "Your answer is JSON with exactly two keys: approaches and readers. No markdown. Use brief English. Keep the whole answer below 1600 output tokens.",
 "DRAFT: give 5 structurally different proposals as approaches, each {method,probe,abandon}, all short strings (under 100 characters each). State what the program would do differently, an input that distinguishes it and a reason to discard it. Then implement a promising complete reader or two.",
 "REVISE: approaches may be []. Use the feedback to make two substantive corrections. Return two competing full readers, one simpler if possible. Preserve successes and fix shared errors. Do not just change thresholds.",
 'Each readers item is {"name":"short name","code":"function read(p){ ... }","probe":{"site":"wx","layout":"semantic","noise":"before","paragraphs":2}}. Probe fields: site wx or xhs, layout native/semantic/figure/shell/empty/ambiguous/duplicate, noise before/after/both, paragraphs 1..4. Invent your probe. No other keys.',
 "All algorithms are your choice. Write regular synchronous JavaScript, a single function read(p). No external API, modules, time, randomness, eval, dynamic compilation or side effects. Helpers, loops, groups, topology, scoring, detectors and custom state inside the function are allowed.",
 "p={site,gate,blocks,renderable}. site wx or xhs. gate open/verify/login/unavailable/gone/denied/transient/unverified. If gate not open, there is no text and the corresponding safe action is verify/login/refresh_link/stop/stop/retry/stop respectively. Never request rendering there.",
 'Return {action:"read",take:[0,1]} to return WHOLE author text by ordered distinct zero-based block indexes (no invented text). Other actions must return take:[]; on an open page without evidence return action:"insufficient". If p.renderable is true, action:"render" reveals a single already approved snapshot and your reader is called again.',
 "p.blocks is visible text nodes in document order. A block is {text,tag,group,path,ancestry}. path is a string ARRAY of ancestors including the leaf (examples: body, article, div#js_content, section.story-content, div@articleBody, div#detail-desc, section@description, figure, figcaption, div.note-content, div.post-caption, div.author-wrapper). Each component may have multiple .classes. ancestry is a parallel integer ARRAY of structural group IDs. group is the nearest group id. Blocks with the same article ancestor share the id at its path position.",
 "Discard page titles, bylines, UI controls, image placeholders, comment threads, recommendations, sidebars. A note container alone does not prove it has a caption. Within #js_content keep real article section headings. Keep short captions, split inline spans and columns of the SAME article. One feed with two plausible articles is ambiguous. A whole section repeated in a second container is a duplicate; a deliberately repeated sentence within a block group is meaningful. Do not key on fixture wording, indices or IDs. Existing reader successes remain protected independently. Bad extraction is worse than abstaining.",
 "Development-only signals are aggregate or synthetic. No solution may use blocked page text, user identity, hidden markup or source credentials. Strictly output JSON.",
].join("\n");
