import {test} from "node:test";
import assert from "node:assert/strict";
import {presentation,sourceJob,publicTitle,wechatLink} from "../../tools/reader-lab/cloud/presentation.mjs";

test("no text, only topics, controls and short notes never become full summaries",()=>{
  assert.equal(presentation("笔记",["笔记"]).state,"unresolved");
  assert.equal(presentation("测试标题",["正文很短"]).brief,null);
  const item=presentation("这是合成视频笔记",[],["#摄影","#摄影","#测试","@联系","https://example.test"],"media");
  assert.deepEqual(item,{state:"media",title:"这是合成视频笔记",brief:null,labels:["摄影","测试"],chars:0});
  for(const title of ["登录","请打开小红书查看","内容不可见","扫码登录 - 小红书".slice(2),
                      "https://example.org","a".repeat(24),"张三@张三"])assert.equal(publicTitle(title),"");
});
test("bounded, extractive Chinese text and locally tokenized tags",()=>{
  const rows=["扫码添加联系方式 13800000000","往期回顾，扫码关注公众号。",
    "水稻育种团队对照了两组气温数据，发现叶面积有明显变化。",
    "实验从五月开始，一共进行了三次观测。",
    "水稻育种要根据气温调整，不能照抄上一季的日期。",
    "更多信息 https://example.test/track", "水稻的叶片出现了新变化。", "水稻育种的数据需要继续跟踪。"];
  const got=presentation("水稻育种的观察记录",rows,["#水稻","#实验"]);
  assert.deepEqual(got,presentation("水稻育种的观察记录",rows,["#水稻","#实验"]));
  assert.equal(got.state,"ready");assert.ok(got.labels.length<=5);
  assert.ok(got.labels.includes("水稻"));assert.ok(got.brief);
  assert.ok(got.brief.split(" ").every(t=>rows.includes(t)));
  assert.doesNotMatch(got.brief,/https|扫码|手机|1380/);
  assert.ok([...got.brief].length<=Math.min(138,got.chars*0.48));
  const long=presentation("很长的测试文章",["📖中文长篇测试段落，内容包括天气预报".repeat(3200)]);
  assert.equal(long.state,"ready");assert.ok(long.brief?.endsWith("…"));assert.ok([...long.brief].length<=138);
});
test("valid direct source is pinned to a canonical note, never a different note or host",()=>{
  const id="a".repeat(24),canonical="https://www.xiaohongshu.com/explore/"+id;
  const job={site:"xhs",canonical,title:"相同的标题"};
  const signed=canonical+"?xsec_source=app_share&xsec_token=fixture";
  assert.equal(sourceJob({...job,direct:signed+"&marker=abc"}).url,signed);
  for(const bad of [signed.replace(id,"b".repeat(24)),signed.replace(".com",".com.invalid"),signed+"&xsec_token=2"])
    assert.equal(sourceJob({...job,direct:bad}).url,canonical);
  for(const bad of [signed,canonical.replace("www.","evil."),canonical+"/other",canonical.replace("https","http")])
    assert.throws(()=>sourceJob({...job,canonical:bad}));
  assert.equal(sourceJob({...job,title:id}).lookup,id);
});
test("strict WeChat article identity, messages cannot expand destinations",()=>{
  const url="https://mp.weixin.qq.com/s/"+"T".repeat(22);
  const query="https://mp.weixin.qq.com/s?__biz=AA%3D%3D&mid=123&idx=1";
  const signed=query+"&sn="+"f".repeat(32);
  const job={site:"wx",canonical:query};
  assert.equal(wechatLink({...job,direct:signed+"&from=timeline"}),signed);
  assert.equal(wechatLink({...job,direct:signed.replace("idx=1","idx=2")}),query);
  assert.equal(wechatLink({...job,canonical:url,direct:signed}),url);
  for(const bad of [url+"?p=1",url+"#section",url.replace(".com",".com.invalid"),query+"&idx=2",query.replace("https://","https://a@")])
    assert.throws(()=>wechatLink({...job,canonical:bad}));
});
