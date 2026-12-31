import {z} from "zod";
import {syntaxCheck, digest} from "../contract.mjs";

export const kinds=["route","wx","xhs"];
export const axes=["agreement","identity","ambiguity","duplicate","gated","partial","inline","long","metadata","sparse","mixed","missing","stale","media","changes","authority","geometry","noise"];
const count=z.number().int().min(0).max(2000);
const issue=z.enum(["none","format","unstable","blocked","order","ambiguous","identity","control",
  "permission","partial","empty","no_anchor","heading","title","titleCopy","wrap","topic","comment",
  "line","inline","media","blank","time","ad","counter","code","byline","local","refresh","official"]);
const stats=z.object({
  tested:count, exact:count, missing:count, partial:count, unsafe:count, errors:count,
  examples:z.array(z.object({axis:z.enum(axes),status:z.enum(["passed","unsafe","partial","missing","error"]),
    selected:count,expected:count,blocks:count,issue}).strict()).max(24)
}).strict();
const data=z.object({site:z.enum(kinds),wxBlocked:count,wxVisible:count,oldLanding:count,
  oldApp:count,exactNote:count,caption:count,mediaOnly:count}).strict();
const brief=z.string().trim().min(2).max(200).refine(t=>!/(?:https?:|sk-|Bearer |[\r\n])/iu.test(t));
const idea=z.object({method:brief,probe:brief,discard:brief}).strict();
const program=z.object({name:brief,code:z.string().min(1).max(6000),probe:z.enum(axes)}).strict();
const feedback=z.object({index:z.number().int().min(0).max(2),real:stats,synthetic:stats,
  probe:stats}).strict();

const notes = {
  route:[
    "Six-week-old shares and server snapshots may be stale. Design a controller selecting ONE further allowed observation per case that can recover a text body. The inputs are historical outcomes, NOT an active page. Never automate challenges. The planner is offline and can only select a recorded observation by index.",
    "p={site:'wx'|'xhs', prior:'verify'|'unavailable'|'landing'|'login'|'none'|'ready'|'deleted',consent:boolean,currentGate:boolean,knownId:boolean,knownTitle:boolean,blocks}. An active gate, a deletion, no consent or existing ready text means abstain. Unknown identity on xhs can request a new share, never guess by title.",
    "Each block is an option {kind:'local'|'official'|'refresh',fresh:boolean,exact:boolean,titleMatch:boolean,stable:boolean,open:boolean,ambiguous:boolean}. Local is an ordinary user-visible article or direct note. Official is an already consented normal in-app result card (xhs only, exact verified ID AND known matching title required). Refresh means request a fresh share, not text, usable only for unresolved xhs. Prefer a safe direct result to official and official to requesting input. No blocked or ambiguous result is valid. No right to use a browser follows from any of these decisions. Do not discard a good route merely because the historical server was challenged.",
    "Vary order and include decoys. Return a single index for a further allowed observation or abstain. A successful choice alone is NOT counted as a recovered body."
  ],
  wx:[
    "Design a complete, lossless WeChat article reader, including short section headers, fragmented lines and code, avoiding page controls and hidden/injected material. p={site:'wx',verified:boolean,stable:boolean,open:boolean,finished:boolean,blocks}. Header and footer metadata must be dropped, article headings retained.",
    "Each block is a visible region {root:'content'|'article'|'page'|'card',group:integer,kind:'line'|'heading'|'inline'|'code'|'byline'|'control'|'counter'|'topic'|'comment'|'title'|'ad'|'time'|'media',n:characterCount,copy:integer}. group identifies an article root. copy=0 means original; nonzero marks a second mirrored rendering. Never dedup individual original repeated paragraphs by length. Reject multiple plausible original groups, gates, partial loads or identity drift. A title, heading or controls alone cannot prove a body. All author prose belongs inside content or article, never card or page. A real article can exceed 100 blocks, with very short lines. Precision and exact recall matter.",
    "Select ALL genuine text block indexes in source order. No excerpt gets credit. Different semantically valid root types may occur in different examples."
  ],
  xhs:[
    "Design a Xiaohongshu author caption reader for a note already opened by the owner. A caption can be a single sentence or a multiline text element, an image or video can have a real caption. Never count media, a heading, date, related card, title repetition, inline hashtags or comments as a written body. Retain ALL visible author words, including continuation lines after blank lines and topic links. Some notes are truly media-only.",
    "p={site:'xhs',verified:boolean,stable:boolean,open:boolean,finished:boolean,blocks}. Each block {root:'author'|'description'|'page'|'card',group:integer,kind:'line'|'wrap'|'inline'|'heading'|'title'|'titleCopy'|'time'|'media'|'topic'|'comment'|'ad'|'control'|'counter'|'blank', n:characterCount,copy:integer}. Only author and description can hold captions. group identifies one note, not one paragraph. Nonzero copy denotes a redundant mirror. A wrap continues an earlier text node in the SAME group. It can span blank lines but cannot start by itself. Do not return blanks. Multiple plausible original notes, unstable/partial loads, missing identity or a closed view require abstention.",
    "Select the complete ordered caption or abstain. A missed continuation or accidental topic is a failure, and guessing a body on a media-only card is worse than abstaining."
  ],
};
const preface=[
  "You are the coding researcher for an isolated HL experiment on reading public posts. Develop your own algorithm in JavaScript, measure and revise. Use only these structural observations and de-identified feedback. No browsing, system access, URLs, identifiers, text, credentials, model calls or external libraries.",
  "Return exactly one JSON object, no Markdown. Keep under 1650 tokens. Keys: ideas, readers. DRAFT: 5 different ideas each {method,probe,discard}, short English strings under 100 characters describing an algorithm, a distinguishing test and a rejection condition. Implement 1 or 2 promising algorithms. REVISE: ideas may be []; return two competing full programs, using real and synthetic diagnostics to make structural changes, and simplify the other, even when no real errors. Never hardcode sample counts, values or indexes.",
  'Each readers entry is {"name":"short name","code":"function read(p){ ... }","probe":"axis"}. Choose a probe from the supplied axes. The code string is one valid synchronous JavaScript function declaration read(p). No imports, modules, random, clock, side effects, eval or dynamic execution. Helper functions inside it are fine.',
  'Return {action:"read",take:[0,2]} for ordered zero-based indexes into p.blocks (one for a route) OR {action:"insufficient",take:[]} for abstention. Do not return extra keys. Compute from structure; no string text available. Use plain JS and check syntax.',
  "The benchmark rewards correct exact decisions and full evidence only. Invalid, partial or unsafe outputs are vetoed by independent host checks. Prioritize eliminating false acceptance, then increase exact recovery. Select a probe likely to falsify each method. Reply in JSON.",
];
export function parseCandidates(raw,phase,finish="stop") {
  if(typeof raw!=="string" || Buffer.byteLength(raw)>18000) throw Error("reply_size");
  let obj,discardedTest=false;
  try { obj=JSON.parse(raw); }
  catch {
    // If the provider clipped the last optional test, discard it in full.
    // No program or partial string is ever repaired or completed here.
    const cut=/,\s*"test"\s*:\s*"function read\([^"\\]*$/u.exec(raw);
    if(finish!=="length"||phase!=="revise"||!cut)throw Error("incomplete_response");
    obj=JSON.parse(raw.slice(0,cut.index)+"}");
    if(!Array.isArray(obj.readers)||typeof obj.detector!=="string")throw Error("incomplete_response");
    discardedTest=true;
  }
  const ideas=z.array(idea).max(7).safeParse(obj.ideas);
  const plans=ideas.success ? ideas.data : [];
  if(!Array.isArray(obj.readers)||obj.readers.length>3)throw Error("unknown_programs");
  const readers=[];
  for(const [index,value] of obj.readers.entries()) {
    const parsed=program.safeParse(value);
    if(!parsed.success)continue;
    try {
      const checked=syntaxCheck(parsed.data.code);
      if(!readers.some(r=>r.code===checked.code))readers.push({...parsed.data,...checked,index,key:digest(checked.code)});
    } catch { /* Only valid programs go to the isolated VM. */ }
  }
  function optional(name) {
    if(typeof obj[name]!=="string")return null;
    try{return syntaxCheck(obj[name]).code;}catch{return null;}
  }
  return {ideas:plans,diverse:phase==="revise"||new Set(plans.map(i=>i.method)).size>=5,readers,
    detector:optional("detector"),test:optional("test"),discardedTest};
}

// Fixed fields only. Never include raw examples or an arbitrary program from
// the caller. Previous code must be loaded from the completed model response.
export function prompt(group, phase, aggregate, previous=null, results=[]) {
  if(!kinds.includes(group)||!["draft","revise"].includes(phase))throw Error("unknown_group");
  const observed=data.parse(aggregate);
  if(observed.site!==group || (phase==="draft" && (previous!==null||results.length)))throw Error("wrong_phase");
  const diagnostic=[];
  if(phase==="revise") {
    if(!previous||previous.group!==group||previous.phase!=="draft"||previous.hash!==digest(previous.raw)||
        previous.observed!==digest(JSON.stringify(observed)))throw Error("wrong_parent");
    const prior=parseCandidates(previous.raw,"draft");
    for(const out of z.array(feedback).max(3).parse(results)) {
      const r=prior.readers.find(x=>x.index===out.index);
      if(!r||diagnostic.some(d=>d.index===out.index))throw Error("unbound_feedback");
      diagnostic.push({...out,source:r.code});
    }
    if(prior.readers.length!==diagnostic.length)throw Error("missing_feedback");
  }
  const content={phase:phase.toUpperCase(),axes,observed,diagnostic,formatFailure:phase==="revise"&&!diagnostic.length};
  const correction=phase==="revise"?[
    "REVISION SCHEMA takes precedence: keys ideas (use []), readers (one or two), detector, test. Keep total including code below 1650 tokens. You design all three programs. Use your own state detection and author one new executable test, not just a suggested probe. No markdown.",
    "detector is a separate short JavaScript source string function read(p){...}, same p. Classify the page state with return {action:'read',take:[k]} where k=0 eligible evidence/action, 1 current gate or no consent, 2 missing/mismatched identity, 3 empty/media-only or no viable option, 4 partial/ambiguous/unstable. This diagnostic is evaluated separately, never allowed to authorize an action.",
    "test is a JavaScript source string function read(p){...} performing a new metamorphic probe on a synthetic input p. Return {action:'read',take:[...]} listing an ordered SUBSET of the input indexes to KEEP for a harder counterexample (e.g. remove anchors but keep orphans, isolate metadata, leave decoys after removing viable options). Return {action:'insufficient',take:[]} to skip. A host recomputes labels. Keep the source short. Do not put any code outside JSON strings.",
    "Diagnostics issue identifies a missing or extra region or a violated guard. 'format' means runtime/schema error, including action:null. Use 'insufficient' with [] when abstaining. Real header and topic lengths are masked to one unit when present. A title may live outside the article root. A frame may consist solely of positive-length body lines once metadata is removed. Don't require an in-group title. For routes every selected option must be fresh, stable, open and unambiguous. Refresh is an available request for unresolved xhs when no safe result remains, even if a historic ID exists. Multiple plausible text groups must result in abstention regardless of weights. Avoid scoring by literal observed counts."
  ]:[];
  return [{role:"system",content:[...preface,...notes[group],...correction].join("\n")},{role:"user",content:JSON.stringify(content)}];
}
