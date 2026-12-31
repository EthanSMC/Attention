import {
  identifyGenericWeb,
  identifyWechatOfficialArticle,
  identifyXiaohongshu,
} from "@attention/collector";
import { describe, expect, it } from "vitest";

import {
  enrichmentResponseFields,
  selectCandidateOutboundUrl,
} from "./collection-service";

describe("collection enrichment response", () => {
  it.each(["unavailable", "failed"] as const)(
    "does not offer terminal %s Content for local enrichment",
    (summaryStatus) => {
      expect(
        enrichmentResponseFields(
          {
            aiSummary: null,
            communityModerationStatus: "clear",
            contentStatus: "active",
            publicSafetyStatus: "allowed",
            summaryStatus,
            takedownStatus: "none",
          },
          "https://example.com/terminal",
        ),
      ).toEqual({
        enrichment_action: "none",
        public_read_url: null,
        summary_status: "unavailable",
      });
    },
  );
});

describe("collection candidate outbound URL", () => {
  it("keeps the public article sn for navigation only", () => {
    const stable = "https://mp.weixin.qq.com/s?__biz=Fixture%3D&mid=123&idx=1";
    const link = stable + "&sn=" + "a".repeat(32);
    const identity = identifyWechatOfficialArticle(link)!;
    expect(identity.normalizedUrl).toBe(stable);
    expect(selectCandidateOutboundUrl(identity, link + "&scene=2&from=timeline#heading")).toBe(link);
  });

  it("keeps Xiaohongshu access parameters while identity remains query-free", () => {
    const observedUrl =
      "https://www.xiaohongshu.com/discovery/item/64abcdef1234" +
      "?app_platform=ios&shareRedId=tracking" +
      "&xsec_source=app_share&xsec_token=public-access-token#tracking";
    const identity = identifyXiaohongshu(observedUrl);

    expect(identity).not.toBeNull();
    expect(identity?.normalizedUrl).toBe(
      "https://www.xiaohongshu.com/explore/64abcdef1234",
    );
    expect(selectCandidateOutboundUrl(identity!, observedUrl)).toBe(
      "https://www.xiaohongshu.com/explore/64abcdef1234" +
        "?xsec_source=app_share&xsec_token=public-access-token",
    );
  });

  it("uses normalized identity for generic websites", () => {
    const observedUrl = "https://Example.com/article?utm_source=share";
    const identity = identifyGenericWeb(observedUrl);

    expect(identity).not.toBeNull();
    expect(selectCandidateOutboundUrl(identity!, observedUrl)).toBe(
      identity?.normalizedUrl,
    );
  });
});
