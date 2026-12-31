// The initial hypotheses are baselines for the agent, not its action space.
// Every entry is evaluated in exactly the same embedded JS engine.
const wrap = body => 'function read(p){\n' +
 ' if(p.gate!=="open")return {action:({unavailable:"refresh_link",gone:"stop",transient:"retry",denied:"stop",unverified:"stop"})[p.gate]||p.gate,take:[]};\n' +
 ' const a=p.blocks.map((b,i)=>({...b,i,s:b.path.join(" ")}));\n' +
 ' const pick=xs=>({action:xs.length?"read":"insufficient",take:xs.map(b=>b.i)});\n' +
 body + '\n}';

export const approaches = [
  { name:"Semantic sections", difference:"Ignore platform ID; rely on structural landmarks.",
    probe:"An article tag survives but its inner class changes.",reject:"The article contains author or footer text.",
    code:wrap(' return pick(a.filter(b=>/article|@articleBody|@description/.test(b.s)&&!/header|footer|h[1-6]|aside/.test(b.s)));') },
  { name:"Neighbour density", difference:"Find consecutive prose by structural grouping and density.",
    probe:"The caption has no article tag but contains two sentences.",reject:"A longer comment thread replaces the author.",
    code:wrap(' const scores={};for(const b of a) if(b.text.length>8) scores[b.group]=(scores[b.group]||0)+b.text.length; const g=Object.keys(scores).sort((i,j)=>scores[j]-scores[i])[0]; return pick(a.filter(b=>String(b.group)===g&&b.text.length>8));') },
  { name:"Author boundary", difference:"Remove interface and other people’s content before grouping.",
    probe:"Move a long comment before the post.",reject:"Two unrelated posts are merged or a caption vanishes.",
    code:wrap(' const xs=a.filter(b=>!/comment|related|aside|footer|author|header|nav|h[1-6]|skeleton/.test(b.s));return pick(xs);') },
  { name:"Caption first", difference:"Prefer visible media descriptions and short author captions.",
    probe:"A note consists of only a caption and a single picture.",reject:"The description is mistaken for a reader comment.",
    code:wrap(' return pick(a.filter(b=>/figcaption|caption|detail-desc|note-content|@description/.test(b.s)&&!/comment|aside/.test(b.s)));') },
  { name:"Second view", difference:"Distinguish an unloaded shell from a real post before choosing text.",
    probe:"A permitted rendered snapshot becomes available after an empty first view.",reject:"The program requests another view when no such permission exists.",
    code:wrap(' if(p.renderable&&a.every(b=>/skeleton|加载中/.test(b.s+b.text)))return {action:"render",take:[]}; return pick(a.filter(b=>/js_content|detail-desc|story-content|entry-body|@articleBody/.test(b.s)&&!/comment|aside/.test(b.s)));') },
];
