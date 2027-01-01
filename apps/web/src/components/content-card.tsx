import {
  publicCollectorLabel,
  type PublicContent,
} from "../lib/attention";
import { ArrowUpRightIcon } from "./icons";
import { ContentReportControl } from "./content-report-control";
import { EnrichmentBadge } from "./signal-elements";
import { SourceLogo } from "./source-logo";

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "short",
  day: "numeric",
  timeZone: "Asia/Shanghai",
});

const collectedFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  timeZone: "Asia/Shanghai",
});

function Summary({ content }: { content: PublicContent }) {
  const note = content.reading;
  if (note?.status === "media") {
    return <p>作者没有附独立的文字说明，图片或视频请在原笔记中查看。</p>;
  }
  if (note?.status === "ready") {
    return <p>{content.summary || "已核对作者文字，可打开原文查看。"}</p>;
  }
  if (note && !content.summary) {
    const messages = {
      pending: "收藏已保存，正在等待读取原文。",
      reading: "正在核对原文，稍后刷新即可查看。",
      needs_login: "来源网站需要重新登录，已暂停自动读取。",
      verification: "来源网站需要验证，已暂停自动读取。",
      blocked: "来源网站暂时限制访问，已暂停自动读取。",
      unresolved: "未能核对原文，请使用原始分享链接。",
      failed: "未取得完整文字，请查看原文。",
    };
    return <p className="summary-placeholder">{messages[note.status]}</p>;
  }
  if (content.summaryStatus === "processing") {
    return <p className="summary-placeholder">摘要仍在补全，原文已可查看。</p>;
  }

  if (content.summaryStatus === "unavailable" || !content.summary) {
    return <p className="summary-placeholder">当前没有可用的 AI 摘要，请查看原文。</p>;
  }

  return <p>{content.summary}</p>;
}

export function ContentCardBody({
  collectedAt,
  content,
  linkMode = "direct",
}: {
  collectedAt: string;
  content: PublicContent;
  linkMode?: "direct" | "parent";
}) {
  return (
    <div className="content-card__body">
      <SourceLogo source={content.source} />
      <div className="content-card__source-line">
        {content.author ? <span>{content.author}</span> : null}
        {content.publishedAt ? (
          <time dateTime={content.publishedAt}>
            {dateFormatter.format(
              new Date(`${content.publishedAt}T00:00:00+08:00`),
            )}
          </time>
        ) : null}
        <time dateTime={collectedAt}>
          {collectedFormatter.format(new Date(collectedAt))} 收藏
        </time>
      </div>
      <h2>{content.title}</h2>
      <section aria-label={content.reading ? "原文解析" : "AI 生成摘要"} className="ai-summary">
        <div className="ai-summary__label">
          {content.reading?.status === "ready" ? (
            <span className="status-label status-label--ready">
              {content.summary ? "原文要点" : "已读正文"} · {content.reading.characters} 字
            </span>
          ) : content.reading?.status === "media" ? (
            <span className="status-label status-label--unavailable">图片或视频</span>
          ) : content.reading && !content.summary ? (
            <span className="status-label status-label--processing">原文解析</span>
          ) : <EnrichmentBadge status={content.summaryStatus} />}
        </div>
        <Summary content={content} />
      </section>
      {content.outboundHref && linkMode === "direct" ? (
        <a
          className="text-link text-link--primary"
          href={content.outboundHref}
          rel="noopener noreferrer"
          target="_blank"
        >
          查看原文
          <ArrowUpRightIcon />
        </a>
      ) : content.outboundHref ? (
        <span className="text-link text-link--primary">
          查看原文
          <ArrowUpRightIcon />
        </span>
      ) : (
        <span className="outbound-unavailable">原文当前不可访问</span>
      )}
    </div>
  );
}

export function ContentTagStrip({
  showCapability = true,
  tags,
  title,
}: {
  showCapability?: boolean;
  tags: string[];
  title: string;
}) {
  if (tags.length === 0) return null;

  return (
    <div className="tag-strip">
      <ul aria-label={`${title} 的标签`} className="tag-list">
        {tags.map((tag) => (
          <li className="tag-link" key={tag}>
            #{tag}
          </li>
        ))}
      </ul>
      {showCapability ? (
        <span className="tag-capability" title="接入会员权益后可按标签筛选">
          会员筛选
        </span>
      ) : null}
    </div>
  );
}

export function PublicContentCard({
  content,
  display = "card",
}: {
  content: PublicContent;
  display?: "card" | "list";
}) {
  const cardBody = (
    <ContentCardBody
      collectedAt={content.firstPublicAt}
      content={content}
      linkMode="parent"
    />
  );

  return (
    <article className={`content-card content-card--${display}`}>
      {content.outboundHref ? (
        <a
          aria-label={`查看原文：${content.title}（在新标签页打开）`}
          className="content-card__primary-link"
          href={content.outboundHref}
          rel="noopener noreferrer"
          target="_blank"
        >
          {cardBody}
        </a>
      ) : (
        <div className="content-card__primary-link">{cardBody}</div>
      )}

      <footer className="content-card__footer">
        <ContentTagStrip tags={content.tags} title={content.title} />

        <div className="content-card__attribution">
          <div aria-label="公开收藏者" className="filter-stack">
            <div aria-hidden="true" className="filter-stack__avatars">
              {content.filters.slice(0, 3).map((filter, index) => (
                <span
                  className="filter-avatar"
                  key={`${filter.attentionId ?? filter.displayName}-${index}`}
                  title={filter.displayName}
                >
                  {filter.initials}
                </span>
              ))}
            </div>
            <span>
              由 {content.filters[0] ? publicCollectorLabel(content.filters[0]) : "Filter"}
              {content.filters.length > 1 ? ` 等 ${content.filters.length} 人` : ""} 收藏
            </span>
          </div>
        </div>
        <ContentReportControl publicContentId={content.id} />
      </footer>
    </article>
  );
}
