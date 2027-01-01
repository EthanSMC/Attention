import { describe, expect, it } from "vitest";
import { localDecision, presentCard, readCard } from "./owner-card";

const visible = {
  state: "ready", site: "xhs", chars: 80, title: "一则合成笔记",
  brief: "晴天也要记录叶片的生长变化。", tags: ["植物", "生长"],
};

describe("owner-bound reader presentation", () => {
  it("keeps a brief in the correct source only and suppresses suspended content", () => {
    expect(presentCard(visible, "xiaohongshu")).toMatchObject({
      title: visible.title, summary: visible.brief, tags: visible.tags,
      reading: {status: "ready", characters: 80}, summaryStatus: "ready",
    });
    expect(presentCard(visible, "wechat_official_article")).toEqual({});
    expect(presentCard(visible, "xiaohongshu", true)).toEqual({});
    expect(localDecision(undefined)).toBeUndefined();
    expect(localDecision(visible)).toEqual({enrichment_action: "reuse_summary", public_read_url: null, summary_status: "ready"});
  });

  it.each(["pending", "reading", "verification", "blocked", "needs_login", "failed", "unresolved", "media"])(
    "never delegates the source to an agent during %s", (state) => {
      const value={site:"wx",state,chars:0,tags:[]};
      expect(localDecision(value)).toMatchObject({enrichment_action:"none",public_read_url:null});
      expect(readCard({...value,brief:"不应该显示"})).toBeNull();
      expect(readCard({...value,chars:1})).toBeNull();
    });

  it("keeps topic-only media separate from a body", () => {
    const value={site:"xhs",state:"media",chars:0,tags:["胶片"],title:"合成视频"};
    expect(presentCard(value,"xiaohongshu")).toMatchObject({
      summary:null, summaryStatus:"unavailable", tags:["胶片"], reading:{status:"media",characters:0},
    });
  });

  it("rejects overlong, extraneous or link-bearing inputs and counts Unicode code points", () => {
    expect(readCard({...visible,brief:"📖".repeat(120),chars:400})).not.toBeNull();
    for(const extra of [
      {brief:"字".repeat(79)}, {title:"https://example.test/"}, {tags:["xsec_token=fixture"]},
      {tags:Array(6).fill("字")}, {lease:"unexpected"}, {chars:0}, {site:"other"},
    ])expect(readCard({...visible,...extra})).toBeNull();
  });
});
