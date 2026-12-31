from dataclasses import replace
import json
import unittest
import edition as d

article="https://mp.weixin.qq.com/s/"+"p"*22
other=article.replace("p"*22,"q"*22)
body="这是一篇合成的研究样本。\n地块之间留出足够的对照区域。"
markup="<p>"+body.replace("\n","</p><p>")+"</p>"

def fixture(kind,content=markup,identity=article,duplicate=False):
    if kind=="rss":
        row="<item><title>相同标题</title><link>"+identity+"</link><description>摘要</description>"+(
            "<c:encoded><![CDATA["+content+"]]></c:encoded>" if content else "")+"</item>"
        text='<rss xmlns:c="http://purl.org/rss/1.0/modules/content/"><channel>'+row*(1+duplicate)+"</channel></rss>"
    elif kind=="atom":
        row='<entry><title>相同标题</title><link href="'+identity+'"/><summary>摘要</summary>'+(
            '<content type="html"><![CDATA['+content+']]></content>' if content else "")+"</entry>"
        text='<feed xmlns="http://www.w3.org/2005/Atom">'+row*(1+duplicate)+"</feed>"
    else:
        row={"title":"相同标题","digest":"摘要","url":identity,"content":content}
        text=json.dumps({"news_item":[row]*(1+duplicate)})
    return text.encode()
def prepare(kind):
    return d.Proof(article,"https://api.weixin.qq.com" if kind=="issuer" else "https://publisher.invalid",
       kind,d.body_id(body),True,2000,issued=kind=="issuer")
def check(kind,data=None,url=None,**kwargs):
    p=replace(prepare(kind),**kwargs)
    return d.verify(data or fixture(kind),url or p.transport_origin+"/publication",p,1000,lambda x:list(map(len,x)))

class Editions(unittest.TestCase):
    def test_bound_data(self):
        for k in ("rss","atom","issuer"):
            self.assertEqual(check(k),list(map(len,body.splitlines())))
    def test_false_friends(self):
        for k in ("rss","atom","issuer"):
            for p in [fixture(k,identity=other),fixture(k,duplicate=True),fixture(k,content=None),
                fixture(k,content="<p>这是一篇合成的研究样本。</p>"),fixture(k,content="<p>请完成验证</p>"),
                fixture(k,content="<script>danger</script>"+markup),
                fixture(k,content="<span style='display:none'>private</span>"+markup)]:
                with self.assertRaises(d.Refused):check(k,p)
    def test_missing_grants_and_trust(self):
        for k in ("rss","atom","issuer"):
            for x in [dict(digest=""),dict(granted=False),dict(expires=1000),dict(current_gate=True),
                dict(public=False),dict(url="https://publisher.invalid.evil/feed"),dict(url="https://a@publisher.invalid/feed")]:
                with self.assertRaises(d.Refused):check(k,**x)
        with self.assertRaises(d.Refused):check("issuer",issued=False)
    def test_no_remote_content(self):
        with self.assertRaises(d.Refused):check("rss",b"<!DOCTYPE test>"+fixture("rss"))
        with self.assertRaises(d.Refused):check("atom",fixture("atom").replace(b"<content ",b'<content src="https://other.invalid/" '))
        with self.assertRaises(d.Refused):check("issuer",b'{"news_item":[],"news_item":[]}')
        with self.assertRaises(d.Refused):check("atom",b"A"*(d.LIMIT+1))
    def test_new_issue_no_cached_digest(self):
        def grant(kind,**changes):
            p=replace(prepare(kind),digest="",**changes)
            return fixture(kind),p.transport_origin+"/document",p
        first=grant("rss");second=grant("issuer")
        def consume(lines):return [len(d.compact(s)) for s in lines]
        self.assertEqual(d.corroborate(first,second,1000,consume),consume(body.splitlines()))
        for alt in [grant("atom"),grant("issuer",issued=False),grant("issuer",canonical=other),
          grant("issuer",current_gate=True),grant("issuer",expires=500),grant("issuer",granted=False),
          (fixture("issuer",markup.replace("地块","地点")),*second[1:])]:
            with self.assertRaises(d.Refused):d.corroborate(first,alt,1000,consume)
        for kind in ("rss","atom","issuer"):
            with self.assertRaises(d.Refused):check(kind, data=b"not valid")
if __name__=="__main__":unittest.main()
