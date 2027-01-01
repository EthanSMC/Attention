// Keep media as a separate, opt-in path. No URL, binary, or recognized
// text in this ledger. Duplicate detection runs on a local per-batch key.
import {createHmac,randomBytes} from "node:crypto";
const valid=n=>Number.isSafeInteger(n)&&n>0;

export function mediaSequence({identity,count,kind}) {
  if(!identity||!valid(count)||count>40||!["gallery","video"].includes(kind))throw Error("media_scope");
  const hashes=new Map(),frames=[],key=randomBytes(32);
  let closed=false;
  return {
    observe({id,ordinal,sourceOrdinal,restored,bytes}) {
      if(closed||identity!==id||ordinal!==sourceOrdinal||!valid(ordinal)||ordinal>count||frames.some(f=>f.ordinal===ordinal)||
        !Buffer.isBuffer(bytes)||!bytes.length||bytes.length>20000000||frames.length>=count)
        throw Error("media_mismatch");
      if(kind==="gallery"&&(!restored||ordinal!==frames.length+1))throw Error("preview_not_restored");
      const signature=createHmac("sha256",key).update(bytes).digest("hex");
      const sameAs=hashes.get(signature)??null;
      if(sameAs!==null&&kind==="gallery")return {verified:false,reason:"unchanged_preview",sameAs};
      if(!sameAs)hashes.set(signature,ordinal);
      frames.push({ordinal,sameAs});
      return {verified:true,distinct:sameAs===null};
    },
    finish() {
      if(closed)throw Error("closed");
      closed=true;key.fill(0);
      const distinct=hashes.size;
      hashes.clear();
      return {kind,count,observed:frames.length,distinct,allObserved:frames.length===count,
        usableAsBody:false};
    }
  };
}
export function mediaMetrics(analysis,kind) {
  if(!["gallery","video"].includes(kind)||!Array.isArray(analysis.frames)||analysis.frames.length>40||
     !analysis.frames.length)throw Error("media_scope");
  let letters=0,lines=0,weak=0,withText=0;
  for(const [i,f] of analysis.frames.entries()){
    if(f.ordinal!==i+1||[f.novelUnits,f.confidentLines,f.lowConfidence,f.units].some(n=>!Number.isSafeInteger(n)||n<0)
      ||f.novelUnits>f.units||f.units>100000)throw Error("bad_metrics");
    if(f.confidentLines>0)withText++;
    letters+=f.novelUnits;lines+=f.confidentLines;weak+=f.lowConfidence;
  }
  if(letters!==analysis.novelUnits)throw Error("media_tally");
  return {kind,frames:analysis.frames.length,withText,letters,lines,weak,
    stage:withText?"partial_media":"no_readable_media",authorBody:false,transcript:false};
}
