# Attention 生产上线验收

> 这是 22 时 40 分首次切换的历史记录。此后已完成本机 MCP 的生产授权并接入 DeepSeek，详见[后续 HL + HS 实测](../2026-12-30-hl-hs/REPORT.md)。

2026 年 12 月 30 日，北京时间。生产地址为 [Attention](https://attention.noveltystudio.cn/)，新接入的客户端使用 [MCP 入口](https://attention.noveltystudio.cn/mcp)。

**22 时 39 分切换完成，22 时 40 分独立复核通过。** 正式站继续使用原 PostgreSQL 数据库，未迁移、清空或回填历史记录。匿名浏览器可见原有 7 条公开收藏。正式解析器已启用，三个来源的首轮候选都在后台对照。旧站首页和发现页转向新站，旧登录及客户端接口继续按原域名工作。

## 线上实测

| 核对项 | 结果 |
|---|---|
| DNS 和 HTTPS | 两台权威服务器返回相同 A 记录。正常解析和指定 ECS 地址两条路径均通过 TLS 验证。HTTP 保留路径和查询参数跳转 HTTPS |
| 正式站 | 首页经 307 到达发现页并返回 200。发现页、登录页、Agent 接入指引、健康接口正常 |
| 旧站 | 首页、发现页返回 302。新旧站各自的 OAuth 签发者、授权地址、MCP 和 Runtime 资源地址匹配。未登录请求均返回 401 并指向对应站点的授权文档 |
| 旧客户端 | 两个域名下载的 CLI 0.3.21 都通过清单校验，能力描述相同。没有改动本机既有账号和登录状态 |
| 数据 | 两次切换前分别做了备份、校验和检查，并在断网的 PostgreSQL 17 临时容器中实际还原。业务库仍有 39 条迁移记录，止于 0038 |
| 服务 | 正式 Web、兼容 Web、Fetcher、Learner 均健康。正式 Worker 运行，旧 Worker 已停，两个 Worker 均使用 unless-stopped。学习进程无外网访问权限 |
| 证书 | Let's Encrypt 证书有效至 2027 年 3 月 30 日。复用已有 Certbot 定时器，增加仅匹配此证书的[重载脚本](../../../scripts/hl/renew-nginx.sh)。22 时 52 分模拟续期通过，确认 Nginx 成功重载并再次通过公网检查 |

首次切换时，代理接收重载信号后仍短暂返回旧证书。验收失败，旧站恢复。回退状态曾提示需要人工核对，逐项比对了新旧代理配置、备份和 Worker，确认旧站可用、仅旧 Worker 工作。修订后的[发布脚本](../../../deploy/production/promote.sh)会等待正确的证书、健康响应和旧站跳转，持续错误仍会中止。复试先核对应用文件与已预检的镜像完全相同，再次备份和还原后才切换。[离线时序测试](../../../scripts/hl/check-cutover.sh)覆盖证书延迟、持续失败、错误跳转和回退的返回值。

本机 Codex 仍配置旧 MCP 地址。CLI 检出已保存的 OAuth 配置，但运行时实际列工具返回 `notLoggedIn`，工具数为 0。服务器接口可达和本机账号已成功鉴权是两项独立检查。未发起代登录，也没有使用私人微信、小红书账号或向用户发送消息。

## 三类来源

生产端使用[三条固定公开样本](../../../scripts/hl/check-platforms.mjs)，只向内部 Fetcher 请求解析，未添加收藏、调用摘要模型或保存文章。结果为一次抽样。

| 来源 | 线上结果 | 首轮候选 | 有效对照 |
|---|---|---:|---:|
| 微信公众号 | 要求验证。停止读取，正文长度 0 | 14 | 0 |
| 小红书 | 目标返回找不到内容。停止读取，正文长度 0，无法据此判断作者是否删除笔记 | 14 | 0 |
| 通用网页中的中文长文 | [气候变化白皮书](https://www.gov.cn/zhengce/2021-10/27/content_5646697.htm)保留 11,817 个 UTF-16 单位，5 个预定信息点均命中，省略处有标识 | 12 | 1 |

激活前还对 [Python 概览](https://www.python.org/about/)和[中文类教程](https://docs.python.org/zh-cn/3/tutorial/classes.html)做了实测，分别命中 4/4 和 3/3 个检查点。分类器会把平台验证页和错误页排除在训练之外。新规则尚未接管线上输出。唯一一次有效对照来自上述站点验收长文，不能当成真实用户效果的统计结论。

[此前的可见正文样本](../2026-12-30-chinese-reader/REPORT.md)中，8 个公众号页面和 6 个小红书页面均能提取正文。其余 5 个离线页面没有足够可见证据。该结果说明已取得的网页可以处理，不能保证线上匿名访问一定能取得正文。没有启用个人浏览器、验证码处理、图片 OCR 或付费外部提案模型。

## HL 的一次真实迭代

依据 Jiayi Weng 的 [Learning Beyond Gradients](https://trinkle23897.github.io/learning-beyond-gradients/)，把观察、规则执行、失败反馈、代码修改和回归测试串起来。这里的线上程序只组合审核过的动作，编码智能体在开发侧修改执行器、测试或提出受限 JSON 规则。服务不接受任意程序，也不能自行提高内容访问权限。

第一次回放发现，新选段平均缩短原有片段的两端，会挤掉原先已经命中的线索。我修改了[选段执行器](../../../apps/fetcher/src/hl/program.ts)，优先从有余量的边界取出预算，保留已有证据。无法安全腾出空间时不应用候选。旧算法的失败形态已加入[回归套件](../../../apps/fetcher/src/hl/engine.test.ts)。

对同一批 11 个中文网页，每页只取一份输入供两个版本比较。[逐页记录](./replay-same.jsonl)含输入指纹、未命中编号与计数，不含原文。两列均为候选的离线模拟结果。

| 指标 | 修正前 | 修正后 |
|---|---:|---:|
| 命中预先指定的信息点 | 51/55 | 51/55 |
| 新找到的模式线索 | 10 | 10 |
| 被挤掉的已有模式线索 | 7 | 0 |
| 发生挤占的页面 | 4 | 0 |
| 丢失的原有指定信息点 | 0 | 0 |

模式线索是定义、更正、条件、小节或数值附近的片段，不能直接折算成摘要准确率。仍遗漏的是 Kubernetes 服务文档的 ExternalName 类型说明，以及长篇规划的水利基础设施、农业生产能力、污染防治三个小节。旧版只读开头命中 39/55，改为分段后命中 51/55，详见[长文对照](../2026-12-30-chinese-reader/REPORT.md)。本轮 HL 的直接改进是减少选段损失。

## 验收范围与复测

- 在生产基线的独立副本与 PostgreSQL 17.6 上，37 个相关测试文件共 539 项通过。包括平台正文、长文、HL、Worker、收藏、权限和数据库集成。另通过 5 个相关模块的类型检查。
- [独立演练](./rehearsal.jsonl)使用临时 SQLite 和合成 HTML，三组均采用正式阈值。先观察 24 个不同样本，再按 10% 随机分桶，累计 12 次实际试用后才允许切换。通过进程重开、超时自动回退、重新提案及人工回退。每次运行的分桶次数会不同。演练没有写入生产学习库。
- 正式站的验收为匿名读取与服务器内部健康检查。没有登录用户的私人账号、发信或发起付费任务。旧数据没有批量重解析。

在安装好项目依赖的工作区运行。前两条仅在本机执行。第三条会访问固定的 11 个公开网页，最后两条只读检查正式站和兼容站。

```bash
bash scripts/hl/check-cutover.sh
pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/rehearse.ts
pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/replay-public.ts
python3 scripts/hl/check-public.py
python3 scripts/hl/check-public.py --origin
```

[公开回放](../../../scripts/hl/replay-public.ts)支持 `--previous` 指定可信旧版本的 `program.ts`，用 `--program` 指定受约束的 JSON 候选。此次网络回放使用进程内 `--dns 223.5.5.5`，系统 DNS 未修改。输入内容可能随网站更新而变化。

要复现表中的双版本比较，可在本次版本的项目根目录执行以下命令。[旧执行器差异](./previous-executor.patch)只写入临时文件。补丁还原后的 SHA-256 为 `72ba74d98d9b15aa79085e666842c021c65ad25088b65d4e3bc37a847690f5dd`。

```bash
(
  set -eu
  scratch=$(mktemp -d "$PWD/apps/fetcher/.comparison.XXXXXXXX")
  trap 'rm -f "$scratch/previous.ts" && rmdir "$scratch"' EXIT
  patch -s -o "$scratch/previous.ts" apps/fetcher/src/hl/program.ts \
    < docs/benchmarks/2026-12-30-hl-production/previous-executor.patch
  pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/replay-public.ts \
    --previous "$scratch/previous.ts"
)
```

## 发布基线

| 项目 | 标识 |
|---|---|
| 旧站源码 | `c0628d25e9fc573310e216304bf0a37c17ac780e` |
| 正式发布清单 | `e60cd8f248b6937f` |
| 正式源包 SHA-256 | `806aaa3d0979830e1eed63e880ee9d753a83cb6e046cb1f3e13bcbe298baacc5` |
| 正式切换前备份 | `before-20261230T143945Z.dump`，保留在原服务器受限目录，未复制到本机 |

本机的 `output/production/` 保留不含数据库、运行环境文件和凭据的发布源码、旧源码基线与校验清单。已用旧基线和工作区的发布清单重新组装，与正式源包逐项比对，含清单在内的 761 个文件内容全部相同。工作区仍包含开发分支的其他改动，生产包仅使用比对过的文件。没有将这些改动提交至远端仓库。[日常检查与恢复说明](../../reader-hl-operations.md)列出管理命令和回退边界。
