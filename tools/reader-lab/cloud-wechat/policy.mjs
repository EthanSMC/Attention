// Host rules always win over a learned plan. Current challenges suppress all
// newly issued reads. Synthetic observations do not establish live access.
export const sampleKeys=["A01","A02","A03","A04","B08"];
export const origin="https://mp.weixin.qq.com";
const docPattern=/^https:\/\/mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]{20,40}$/u;
export function article(url) {
  return typeof url==="string"&&docPattern.test(url)&&new URL(url).href===url;
}
export function classify(raw,source,manual=false) {
  if(!article(source))return "other";
  try{
    const u=new URL(raw);
    if(u.origin!==origin||u.username||u.password||u.port)return "other";
    if(/^\/mp\/wappoc_appmsgcaptcha(?:\/|$)/u.test(u.pathname))return "verify";
    if(/^\/(?:cgi-bin\/)?login(?:\/|$)/u.test(u.pathname))return "login";
    // A user can be sent from the initial interstitial into a second
    // official verification screen. No general mp/ route permission.
    if(manual&&/^\/mp\/[a-z0-9_/-]{0,40}(?:verify|verification|captcha|wappoc|safe_check|security)[a-z0-9_/-]{0,48}$/iu.test(u.pathname))
      return "verify";
    u.hash="";
    // The publisher may append display parameters after verification.
    // Keep the exact article slug; no parameter is copied, logged or replayed.
    if(manual&&u.pathname===new URL(source).pathname)return "article";
    return u.href===source?"article":"other";
  }catch{return "other";}
}
export function navRule({target,source,manual=false,method="GET",attempts,priorChallenge=false}){
  const kind=classify(target,source,manual);
  const allow=(method==="GET" || (manual && kind==="verify" && method==="POST"))&&
    (kind==="article"||kind==="verify")&&attempts<=8;
  const reason=attempts>8?"verification":kind==="login"?"login":!allow?"unexpected_navigation":
    kind==="verify"&&!manual&&priorChallenge?"verification":null;
  return {kind,allow:allow&&!reason,reason,keepWindow:manual};
}
export function validateSample(input) {
  if(!Array.isArray(input)||input.length!==5||!input.every((r,i)=>Object.keys(r).sort().join()==="key,url"&&
    r.key===sampleKeys[i]&&article(r.url))||new Set(input.map(x=>x.url)).size!==5)throw Error("scope");
  return input;
}
export function phaseGate(code,status=0) {
  if(code==="verification_required"||code==="verification")return "verification";
  if(code==="login_required"||status===401)return "login";
  if(status===429||status===403||["restricted","access_denied","rate_limited","paywall","blocked"].includes(code))return "blocked";
  if(code==="content_removed"||status===404||status===410||code==="gone")return "unavailable";
  if(status>=400)return "network";
  return null;
}
export function terminal(reason) {
  return ["verification","login","blocked","scope","identity","untrusted","unexpected_navigation"].includes(reason);
}
export function publicProof({key,chars,paragraphs,controls,coverage,selected,confirmed,paint,
  status,route,gate,identity,stable,complete}){
  const ok=sampleKeys.includes(key)&&Number.isInteger(chars)&&chars>=60&&chars<=80000&&
    status===200&&route==="article"&&gate===null&&identity===true&&stable===true&&complete===true&&
    confirmed===true&&paint===true&&Number.isInteger(coverage)&&coverage>0&&coverage<=480&&selected===coverage&&
    Number.isInteger(paragraphs)&&paragraphs>=coverage&&paragraphs<=30000&&Number.isInteger(controls)&&controls>=0;
  return ok?{key,reason:"body",chars,paragraphs,controls,blocks:selected,stable:true,matched:true}:{key,reason:"incomplete",chars:0};
}
