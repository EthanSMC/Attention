# Attention 的 HL + HS 上线验收

2026 年 12 月 30 日，北京时间。正式站 [Attention](https://attention.noveltystudio.cn/) 与 [MCP](https://attention.noveltystudio.cn/mcp) 均已验证。本机 Codex 完成新域名 OAuth 授权，发现 16 个工具，实际调用 `attention_get_my_account` 成功。验收没有创建或修改用户收藏。

**DeepSeek V4.1 Flash 已在生产完成真实的策略编写和修订。** 23 时 50 分核对时，公众号、小红书和通用网页各有一个候选版本。[运行中的解析器](./serving.json)与[发布的策略](./policies.json)指纹一致。三组正式输出仍用基线，候选新一轮的有效对照数、试用数都是 0。没有用测试请求填充线上晋级计数。

## 举个具体例子

初轮小红书策略多选了片段，因此会挤掉原先读到的信息。系统拒绝了这一轮的 6 个提案。复盘时从模型写出的代码中删掉两条指令，留下两条选段规则和一条受限的页尾处理规则。后者仅在已识别出特定界面控件、前面是完整句子且保留至少 32 个字符时生效。删减后的候选通过了单独保留的检查，才进入后台对照。

中文长文的问题不同。模型最初写的条件要求同一区域内出现多次遗漏，导致一些遗漏根本触发不了规则。第三次调用让模型看完错误后再写一版。随后复盘程序简化了区域和数量的触发条件。最后保留的代码是 `when any all 1 take 1 width 96 score 2*edge-1*last`。它在原选段外再找一处遗漏，按位置打分，最多额外选择一个片段。总长度仍受 12,000 个 UTF-16 单位的限制。此次复盘没有降低验收或发布门槛。

## 哪些工作由模型完成

参照 Jiayi Weng 的 [Learning Beyond Gradients](https://trinkle23897.github.io/learning-beyond-gradients/)，把持续维护程序的过程与实际执行的系统分开。

| 部分 | 在线职责 | 实现 |
|---|---|---|
| HL，启发式学习 | 读取缺口类型、位置、旧程序和失败计数，编写有条件、范围、片段预算和计分表达式的新程序及合成测试，再根据评测修订 | [模型请求](../../../apps/fetcher/src/hl/writer.ts)和[两轮控制器](../../../apps/fetcher/src/hl/coding-round.ts) |
| HS，启发式系统 | 表示文章状态、执行代码、比较版本、积累反例、去重、持久化记录和回退 | [指令解释器](../../../apps/fetcher/src/hl/policy-code.ts)、[执行与发布](../../../apps/fetcher/src/hl/engine.ts)、[记忆与记录](../../../apps/fetcher/src/hl/store.ts) |
| 独立评测 | 根据固定标准判断模型给出的测试能否复现旧版缺陷、是否修复、是否牺牲旧能力。开发集通过才做留出评测 | [评测器](../../../apps/fetcher/src/hl/laboratory.ts)和[公开信息点检查](../../../apps/fetcher/src/hl/landmarks.ts) |
| 本次人工触发的补充复盘 | 对两个尚未进入留出评测的失败组，先删减多余规则，必要时追加一次模型修订 | [复盘程序](../../../scripts/hl/refine.ts) |

常驻学习服务自动进行初稿、评测、修订和候选筛选。本次补充复盘由管理员单独发起。模型只能写受限程序和合成测试。它没有 Shell、任意 JavaScript、文件访问或修改评分器的权限。DOM 识别、网络准入、登录和验证码处理仍由固定代码把关。普通阅读不需要逐篇调用 DeepSeek，摘要 Worker 的模型配置也没有随本次改动改变。

## 真实模型运行记录

[官方的模型与价格表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)在接入时把 `deepseek-flash` 映射到 DeepSeek V4.1 Flash。接口固定为 `https://api.deepseek.com/chat/completions`，关闭思考模式，使用 JSON 输出，单次输出最多 1,800 token。没有使用其他提供商或本地模型替代。

| 来源 | 模型写出的提案数 | 最终来源 | 开发检查修复 | 留出检查修复 / 新增失败 / 仍遗漏 |
|---|---:|---|---:|---:|
| 公众号 | 6 | [自动初稿和修订](./rounds/9dffe2894afb00f4-wechat_official_article.json)，评测器删去 1 条冗余指令 | 13 | 13 / 0 / 5 |
| 小红书 | 6 | [初轮未通过](./rounds/9dffe2894afb00f4-xiaohongshu.json)，[删减后通过](./rounds/9dffe2894afb00f4-xiaohongshu-review.json) | 15 | 15 / 0 / 3 |
| 中文长文所在的通用网页组 | 9 | [初轮未通过](./rounds/9dffe2894afb00f4-generic_web.json)，[追加修订后简化条件](./rounds/9dffe2894afb00f4-generic_web-review.json) | 8 | 7 / 0 / 10 |

这些数字统计合成样本和位置回放中的检查项。各组单独评测，不能解释为成功读取的真实文章数。留出检查没有向模型透露。模型自己新增的测试只用来阻止退步，不能给自己的方案加开发分。

- [网关记录](./rounds/9dffe2894afb00f4-status-review.json)显示总计 10 次请求。生产用 7 次，另有 [2 次成功隔离预检](./rounds/9dffe2894afb00f4-real.json)和 1 次中断的预检。全站按滚动 24 小时最多 12 次计数。网关在发送前记账，重启不会清零。
- 中断的原因是一次性命令没有等异步调用结束就关闭了临时库。修复后，加入了跨进程测试，重做预检并确认决策已落库。没有把中断请求当作成功，也没有恢复它的额度。
- 9 份完整回执记录输入 15,457 token、输出 2,804 token，共 27 个模型提案。其中 6 个仅用于隔离预检，生产评测 21 个。中断请求没有完整用量，实际扣费以服务商账单为准。
- 用户正文、用户 URL、登录状态、画像和密钥都不进入提示词。只有独立网关可读模型密钥。它不挂载业务数据库或学习库。学习器关闭网络，使用 Unix 套接字提交结构化请求。没有新增公网端口。

## 上线后复测

[同一批 11 篇中文长文](./shipped.jsonl)，每篇只抓取一次，让三份最终候选共用输入。这里把不同来源的选段程序都用于中文长文压力测试，线上仍按实际来源选择程序。

| 测试对象 | 命中指定信息点 | 补回模式线索 | 挤掉已有线索 |
|---|---:|---:|---:|
| 原有搜索候选 | 51/55 | 10 | 0 |
| 公众号候选 | 51/55 | 19 | 0 |
| 小红书候选 | 51/55 | 16 | 0 |
| 通用网页候选 | 51/55 | 13 | 0 |

“模式线索”是更正、条件、定义、小节或数值周围的短片段。命中并不等同于完整读懂文章。仍未覆盖的 4 个指定信息点与[首次验收](../2026-12-30-hl-production/REPORT.md)相同。[开发阶段的负例](./paired.jsonl)展示了为什么不能只追求补回线索数。一个更激进的程序补回 23 处，却把已有指定信息点降低到了 50/55。

[19 个固定平台页面](./platforms.jsonl)核对了输入文件指纹。8 份公众号和 6 份小红书可见正文与基线相同。4 份隐藏公众号页面仍需正常渲染，1 份小红书页面证据不足。此前的线上匿名样本中，公众号要求验证，小红书返回找不到内容。模型不能把这些访问限制当作可训练的正文缺失，也不能代替用户登录。

[独立演练](./verified.jsonl)使用正式候选与临时 SQLite，逐一核对代码来源、候选指纹和上线门槛。每组通过 24 次独立后台比较，按 10% 分桶完成 12 次实际试用，再验证重放程序进入稳定状态。每次重跑分桶次数会变化。此处的稳定状态只存在于临时库。上线时 Web、兼容入口、Worker、Fetcher、Learner 和 Writer 六个生产服务都在运行，重启次数为 0。

本机负载很高时，重复演练中一笔选段耗时 62.55 毫秒，按设计触发了 50 毫秒的暂停保护。保留相同限制后，23 时 57 分在 ECS 使用同版 Node 24.11.1、单核低优先级和独立内存库复测三次，[三个来源共九次演练](./server-rehearsal.jsonl)全部通过，规则计算单次最高 4.42 毫秒。测量只覆盖合成输入的规则计算，不包含网络抓取、模型等待或真实业务并发。没有更改生产样本计数或额外调用模型。

## 版本与复现

- 应用版本 `e60cd8f248b6937f`，解析服务版本 `9dffe2894afb00f4`。原 PostgreSQL、角色和业务数据保持不变。升级时复制旧学习状态到单独卷，旧卷仍可回退。
- 在独立 PostgreSQL 17.6 上完成 38 个测试文件，555 项通过。Node 24 容器验证了升级、保留三个学习组、缺少密钥时零调用、未授权状态接口返回 401、旧卷能重新打开。普通解析和直连 ECS 的 HTTPS、OAuth、MCP、Runtime、CLI 校验均通过。
- 打包、升级及回退入口分别是[覆盖包生成器](../../../deploy/hl/package.py)、[发布脚本](../../../deploy/hl/promote.sh)和[操作说明](../../reader-hl-operations.md)。源包和校验清单保留在本机 `output/production/`。没有向远端仓库推送工作区改动。

在安装好依赖的项目根目录可执行以下命令。第一条通过归档回执和正式策略离线核验，不花模型额度。第二条会读取公开网页。第三条只检查站点。重新验证平台文件使用[固定来源清单](../2026-12-30-chinese-reader/platform-cases.jsonl)列出的公开 HTML，按从 0 开始的行号保存为 `0.html` 至 `18.html`，再用[平台回放脚本](../../../scripts/hl/replay-platforms.ts)核验文件指纹。

```bash
report="$PWD/docs/benchmarks/2026-12-30-hl-hs"
NODE_ENV=test pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/check-production-evidence.ts "$report" 9dffe2894afb00f4
pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/replay-public.ts --policies "$report/policies.json"
python3 scripts/hl/check-public.py
```
