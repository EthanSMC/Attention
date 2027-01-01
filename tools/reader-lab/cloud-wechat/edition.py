"""Offline adapters for publisher-supplied payloads. There is no HTTP client.
The trust assertion and any digest are issued OUTSIDE an untrusted feed.
For a previously unseen issue, a direct authenticated publisher response
can corroborate a separately obtained, authorized representation. A
self-declared token or URL in a feed never establishes that permission.
"""
from dataclasses import dataclass
from hashlib import sha256
from html.parser import HTMLParser
from xml.etree import ElementTree as ET
import json
import re
import unicodedata
from urllib.parse import urlsplit

ATOM="{http://www.w3.org/2005/Atom}"
ENCODED="{http://purl.org/rss/1.0/modules/content/}encoded"
ARTICLE=re.compile(r"https://mp\.weixin\.qq\.com/s/[A-Za-z0-9_-]{20,40}")
FORBIDDEN=re.compile(r"环境异常|请.{0,4}验证|付费阅读|阅读全文请|登录后查看|展开全文|read more|view full|…$|\.\.\.$",re.I)
LIMIT=1_000_000

class Refused(ValueError):
    pass

def ensure(value,reason):
    if not value:raise Refused(reason)

def compact(s):
    return re.sub(r"[\s\u200b\ufeff]+","",unicodedata.normalize("NFKC",s))

def body_id(s):
    return sha256(compact(s).encode()).hexdigest()

@dataclass(frozen=True)
class Proof:
    # Supplied from a separately authenticated mapping, never by the body.
    canonical: str
    transport_origin: str
    kind: str
    digest: str
    granted: bool
    expires: int
    issued: bool=False
    public: bool=True
    current_gate: bool=False

def unique(pairs):
    result={}
    for key,value in pairs:
        ensure(key not in result,"duplicate")
        result[key]=value
    return result

class Plain(HTMLParser):
    """Conservative text format. No execution, links, network or CSS engine."""
    allowed={"article","section","div","p","span","strong","b","i","em","li","ol","ul","br","h1","h2","h3","pre","code","blockquote","a"}
    block=allowed-{"span","a","b","strong","i","em","code"}
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts=[];self.stack=[]
    def handle_starttag(self,tag,attrs):
        ensure(tag in self.allowed and len(self.stack)<70,"unsafe_markup")
        ensure(all(k in ("href","title","lang","rel") for k,_ in attrs),"unsafe_attributes")
        if tag in self.block:self.parts.append("\n")
        if tag!="br":self.stack.append(tag)
    def handle_endtag(self,tag):
        if tag=="br":return
        ensure(self.stack and self.stack.pop()==tag,"unbalanced")
        if tag in self.block:self.parts.append("\n")
    def handle_data(self,s):self.parts.append(s)
    def handle_decl(self,t):raise Refused("doctype")
    def handle_pi(self,t):raise Refused("instruction")
    def handle_comment(self,t):raise Refused("hidden")
    def result(self):
        self.close()
        ensure(not self.stack,"unbalanced")
        return "".join(self.parts)

def article_body(payload,proof):
    if proof.kind=="issuer":
        ensure(proof.issued and proof.transport_origin=="https://api.weixin.qq.com","publisher_permission")
        data=json.loads(payload,object_pairs_hook=unique)
        ensure(type(data) is dict and not data.get("errcode") and type(data.get("news_item")) is list,"publisher_response")
        rows=[e.get("content") for e in data["news_item"] if type(e) is dict and e.get("url")==proof.canonical]
        ensure(len(rows)==1,"not_unique")
        ensure(isinstance(rows[0],str) and rows[0].strip(),"no_body")
        return "html",rows[0]
    ensure(proof.kind in ("rss","atom"),"unknown")
    doc=payload.decode("utf-8",errors="strict")
    ensure(not re.search(r"<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|[\x00]",doc,re.I),"declaration")
    tree=ET.fromstring(doc)
    ensure(sum(1 for _ in tree.iter())<13000,"budget")
    if proof.kind=="rss":
        ensure(tree.tag=="rss" and len(tree.findall("channel"))==1,"rss_root")
        rows=[n for n in tree.findall("./channel/item") if n.findtext("link","").strip()==proof.canonical]
        ensure(len(rows)==1 and len(rows[0].findall("link"))==1,"not_unique")
        bodies=rows[0].findall(ENCODED)
        mode="html"
    else:
        ensure(tree.tag==ATOM+"feed","atom_root")
        rows=[]
        for entry in tree.findall(ATOM+"entry"):
            refs=[n.get("href") for n in entry.findall(ATOM+"link") if n.get("rel","alternate")=="alternate"]
            if proof.canonical in refs:
                ensure(len(refs)==1,"not_unique");rows.append(entry)
        ensure(len(rows)==1,"not_unique")
        bodies=rows[0].findall(ATOM+"content")
        mode=bodies[0].get("type","text") if bodies else "none"
    ensure(len(bodies)==1 and bodies[0].get("src") is None and len(bodies[0])==0,"no_body")
    ensure(mode in ("html","text") and bool(bodies[0].text),"no_body")
    return mode,bodies[0].text

def parse_authorized(payload,transport,proof,now):
    ensure(isinstance(proof,Proof) and proof.granted is True and proof.public is True and
           proof.current_gate is False and proof.expires>now,"not_authorized")
    ensure(isinstance(payload,bytes) and 0<len(payload)<=LIMIT,"size")
    ensure(ARTICLE.fullmatch(proof.canonical),"not_an_article")
    u=urlsplit(transport)
    ensure(u.scheme=="https" and not u.username and not u.password and u.hostname and not u.port and
           not u.query and not u.fragment and "https://"+u.hostname==proof.transport_origin,"wrong_origin")
    try:mode,body=article_body(payload,proof)
    except (UnicodeError,ET.ParseError,RecursionError,json.JSONDecodeError,AttributeError) as e:
        raise Refused("unreadable_edition") from e
    if mode=="html":
        parser=Plain();parser.feed(body);body=parser.result()
    lines=[s.strip() for s in body.splitlines() if compact(s)]
    text="\n".join(lines)
    ensure(0<len(compact(text))<=80000 and not FORBIDDEN.search(text),"inconclusive")
    return lines

def verify(payload,transport,proof,now,consume):
    lines=parse_authorized(payload,transport,proof,now)
    ensure(re.fullmatch("[0-9a-f]{64}",proof.digest),"independent_proof_missing")
    ensure(body_id("\n".join(lines))==proof.digest,"independent_mismatch")
    # The callback is trusted. Only structure leaves it in the experiment.
    return consume(lines)

def corroborate(first,second,now,consume):
    """Two fresh, authorized publisher representations. No cached body or Mac.
    Each input is (raw bytes, final transport URL, trusted grant). The
    independent server adapters must supply the two distinct receipts.
    """
    a,b=first[2],second[2]
    ensure(isinstance(a,Proof) and isinstance(b,Proof) and a.canonical==b.canonical,"different_article")
    ensure(a.kind in ("rss","atom") and b.kind=="issuer" and b.issued and
           a.transport_origin!=b.transport_origin,"not_independent")
    feed=parse_authorized(*first,now)
    official=parse_authorized(*second,now)
    ensure([compact(s) for s in feed]==[compact(s) for s in official],"different_body")
    ensure(all(not v.digest or body_id("\n".join(official))==v.digest for v in (a,b)),"independent_mismatch")
    return consume(official)
