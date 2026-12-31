# Attention 生产解析与 HL + HS 运维

## 内容获取与读取器研究

新一轮[内容获取实验](../tools/reader-lab/acquisition/README.md)把链接入口、来源识别、可见页面、正文核验、反例、版本和记忆作为 HS 的组成部分。HL 可编写新的获取路径程序、正文读取器、状态检测器和测试。用户在设备上批准的观察、生产公开读取和脱敏回放分开计分。遇到本机已有登录状态，也不把账号内容转交给云端程序。

该实验独立于下方现有生产策略。模型回复只能交给隔离执行器，不能复制进 Fetcher 或浏览器执行。实验不会自动发布程序。单轮要重新研究新数据时，使用有授权的写入端和同一个 24 小时调用账本，按分组和步骤预扣。已有回执的复跑不需要模型密钥。

[当前解析器上线实测](./benchmarks/2026-12-30-hl-hs/REPORT.md)记录了 DeepSeek V4.1 Flash 的真实调用和三组候选。HS 管理证据、执行、回放、实验记录和版本。HL 由 DeepSeek 编写受限程序与合成回归用例，观察结果后再修订。此处的模型用于改进解析规则，文章摘要的 Worker 配置独立。

外部入口是 [Attention](https://attention.noveltystudio.cn/)，客户端使用 [MCP](https://attention.noveltystudio.cn/mcp)。旧域名的网页首页和发现页转向新站。已有 OAuth 客户端继续使用原域名的 issuer、resource、登录和刷新端点。切换到新域名的客户端应在新地址完成登录，不要复制旧凭据。

[首次发布验收](./benchmarks/2026-12-30-hl-production/REPORT.md)包含实际切换版本、证书续期、备份还原、平台限制、对照结果和本机登录状态。可从其他机器运行 `python3 scripts/hl/check-public.py`。加 `--origin` 可用已核对的 ECS 地址直连，仍验证域名和证书。

## 线上处理边界

- Web 和 Worker 通过内部 Fetcher 的 `/v1/read` 读取内容。请求先验证来源、权限、正文和拦截页。平台登录、验证码、404、图片无文字及网络故障只计入分类统计。候选规则无权扩展访问范围。
- 程序只能调整已通过审核的中文长文选段，或者去掉两个平台的固定页尾控件。主机名、权限、凭据、网络策略、提取器源码和判分器不接受在线改写。超长正文维持 12,000 个 UTF-16 单位上限，跨段仍标明省略。
- 公众号、小红书和通用网页各自维护活动版本、候选版本、上一版、反馈和实验记录。学习库位于 `attention-production-reader-9dffe2894afb00f4` 卷中，独立于业务数据库，旧卷 `attention-production-reader-v1` 保留供回退。每类最多保留 18 份位置样本、16 个合成测试、16 个退回程序和 64 次决策。位置样本只含长度档、信号类别和取整位置。去重使用仅驻内存的加盐摘要，进程重启后会重新去重。
- learner 无网络、无账号密钥。它通过 Unix 套接字连接独立的 writer。只有 writer 能读专用 API 密钥，模型和地址固定为 `deepseek-flash` 和 [DeepSeek 官方接口](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。网关只接受结构化信号、历史策略、计数及合成测试。它没有业务数据库、学习库或公网监听端口。模型不得修改站点、访问权限、评分标准或发布阈值。
- 评测用开发样本选择候选，再单独检查保留样本。每轮列出修好、变差和未修好的编号。已知正确项不能变坏。数据不足时保持现状。程序出现新遗漏时先退回再暂停，管理员复盘后才能恢复。
- 线上的“改善”指按规则找回线索或去掉已知控件，不等于人工确认文章质量。每次发布前仍要核对有标签的公开样本。真实用户的文章、URL、分享参数、登录状态和凭据不写入 HL 库。

| 阶段 | 用户得到的版本 | 进入下一阶段的条件 |
|---|---|---|
| shadow | 当前版本 | 至少 24 个不同且存在改进机会的输入，至少 3 个正向结果，没有已识别的退步 |
| canary | 约 10% 符合条件的输入试用候选，其余保持当前版本 | 至少 12 个不同的试用输入，至少 3 个正向结果，无退步 |
| stable | 通过验证的版本 | 至少 16 个有新缺口的输入，常规模型轮次距上次尝试至少 24 小时 |
| paused | 上一个安全版本或基础版本 | 人工确认原因后恢复 |

按分钟检查训练条件。3 倍最低样本仍不足 3 次改善时暂停。候选挤掉已识别的重要线索、计算超过 50 毫秒时保护当前请求。存储异常使用基础结果。拒绝访问、普通短文和重复输入不会被拿去凑晋级样本。

新候选不继承旧候选的比较次数。正式环境还会校验当前候选与通过评测的版本指纹。正常每轮调用两次模型。全站滚动 24 小时最多 12 次，单次最多 1,800 个输出 token。网关与学习器独立预扣，失败也记账。看实际支出上限用 `agent-status` 中的 `gateway.used`，它还包含隔离预检。鉴权失败、超时和非法结果不替换当前策略，失败后自动重试的冷却时间至少 6 小时。

## 查状态及处置

在目标 ECS 的管理员终端操作。以下命令不打印密钥。不要对外开放 4100 或挂载 Docker 控制套接字给应用。使用 `docker ps` 核对项目标签后再操作。

```bash
docker ps --filter label=com.docker.compose.project=attention-production --format '{{.Names}} {{.Image}} {{.Status}}'
docker exec attention-production-learner-1 node /app/hl.cjs status
docker exec attention-production-learner-1 node /app/hl.cjs agent-status
docker exec attention-production-learner-1 node /app/hl.cjs history generic_web
```

- 按来源替换最后的参数，可取 `generic_web`、`wechat_official_article`、`xiaohongshu`。
- `pause` 撤下尚未晋级的候选，冻结当前版本。`rollback` 有候选时先撤候选，无候选时回退已生效的策略。`resume` 才会允许下一轮实验。`train` 仅能在 idle 或 stable 时执行，不能跳过验收。
- `propose` 从标准输入接收严格 JSON 数组，最多 8 条。可用指令为 correction、condition、definition、section、measurement、wxFooter、noteFooter。context 允许 96、160、240，picks 为 1 至 4。未知字段、任意脚本和重复指令会被拒绝。
- 管理员示例为 `docker exec attention-production-learner-1 node /app/hl.cjs rollback generic_web`。不要将线上私有正文作为命令行参数。

## 一轮规则改进

1. [编码控制器](../apps/fetcher/src/hl/coding-round.ts)提取遗漏信号、已有规则及历史失败。模型返回候选代码和测试。开发集给出原来有而新方案丢掉的项目、尚未修复的项目和新增命中。第二次请求只带允许的结构化反馈。模型不能看到留出评测的答案。
2. [策略解释器](../apps/fetcher/src/hl/policy-code.ts)支持条件、区域、数量、选段预算和打分表达式。程序最多六条指令，最多补四个片段。`trim` 只对对应平台、句末、完整控件组合生效。超范围、未知或任意脚本被拒绝。
3. [评测器](../apps/fetcher/src/hl/laboratory.ts)要求在已知开发集上有增益且无退步，新测试必须能复现旧版错误并在新版通过。检查已有测试和 11 个公开网页的位置，再删减无效步骤。最后只给选中的程序一次留出评测。合成测试与真实用户反馈分开统计。
4. 通过后写入受限代码、合成测试、每次模型调用的 token 数与结果摘要指纹。只更新候选。真实流量达到门槛后才可能自动试用和晋级。若发生新遗漏，先保护原结果再暂停。
5. 对仅在开发阶段淘汰的记录，可使用[复盘程序](../scripts/hl/refine.ts)。它先检查删减指令是否足够。明确加上 `--allow-rewrite` 才允许追加一次模型修订，仍占用全局额度。已过留出测试或因留出退步被拒绝的记录不能通过此入口重新挑选。

## 人工复盘与开发

1. 对照 `status` 和 `history`，分开看来源访问失败和正文遗漏。先查 `outcomes`，再看 `faults`、`progress` 及上轮 `trials` 里的 `fixed`、`broken`、`missed`。验证页和无正文页面不参与策略晋级。
2. 编码智能体根据缺口先构造能独立复现的最小测试。固定判分依据，再比较不同顺序、预算以及删减后的简单程序。至少保留一个未参与挑选的检查集。涉及新动作或 DOM 选择器时需要代码测试和新发布。
3. 已有动作可以用 `scripts/hl/replay-public.ts --program 文件路径` 离线复核单条 JSON 策略。通过 `pnpm --filter @attention/fetcher exec tsx ../../scripts/hl/rehearse.ts` 可在临时库中实测完整流程。两项均不读写正式学习库。
4. 需要人工提交时，只把候选数组通过标准输入交给 `docker exec -i attention-production-learner-1 node /app/hl.cjs propose generic_web`。它能参加旧版搜索对照，不能绕过生产版本指纹校验。手动调用 `agent-run` 会计费，并可能替换正在对照的候选。它不能覆盖暂停或试用中的版本。
5. 对照通过后再检查试用成功数、实际发放数和回退历史。若有退步，记录原因并扩大回归集。不要靠重复线上请求推进阶段。

## 当前解析器验收与单独回退

在服务器核对 `/var/lib/attention-production/current-reader` 后执行以下命令。Web 和 Worker 一直使用原发布版本，解析器有独立版本号。

```bash
reader=$(cat /var/lib/attention-production/current-reader)
cd "/opt/attention-production/readers/$reader"
bash promote.sh verify
```

整个解析服务需要恢复到首次发布时，先记录当前读数、备份新学习卷，再在上面的目录运行 `bash promote.sh rollback`。它停止 writer 与新版 learner，恢复原解析器和旧学习卷，再验证网站。新卷会保留。此操作不会回滚业务数据。单一来源出错时优先使用前面的策略回退。后续部署务必同时带上[解析器 Compose 覆盖配置](../deploy/hl/compose.yaml)，避免只用整站清单重建而丢失新版服务。

本机密钥位置为 `~/.config/attention/deepseek.env`，保留 0600 权限。服务器由 writer 单独只读挂载专用目录，密钥不写入镜像、应用包或命令参数。首次安装使用[本机密封](../scripts/hl/seal-credential.py)和[服务器接收](../scripts/hl/credential-admin.py)。如需轮换，先在提供商侧确认新凭据，通过受保护的管理员通道替换专用文件，再检查网关、实测一次并撤销旧凭据。不要输出凭据。

## 首次整站切换与恢复

[组装工具](../deploy/production/assemble.py)只接受已核对的旧站源文件，对旧版 0.3.21、锁文件和基础提取器做指纹校验。生产包按清单叠加本轮变化，不包含专用浏览器实验分支的第 39 号迁移。应用连接原 PostgreSQL 17.6 实例和原有内部网络，保留旧数据库名及环境文件位置。生产项目不管理数据卷、迁移或数据库角色。严禁对旧项目使用 `down -v`。

[发布脚本](../deploy/production/promote.sh)面向本次首次升级，含 prepare、http、activate、verify、rollback 五个入口。发布目录为 `/opt/attention-production/releases/<release>`。激活前核实 DNS 和访问标记，签发证书，创建备份并在无网络的 PostgreSQL 17 容器中还原。切换时先停旧 Worker，再起新 Worker，替换两个站点的代理并复测。重要检查失败时自动尝试回退，原站的 Web 与 Fetcher 仍可用。手工回退会停止生产 Worker、启动旧 Worker 并还原旧代理，数据库保持原样。新域名回退时仅网页入口重定向，API 返回 503，避免跨域转送凭据。

仅在确认当前版本后执行：

```bash
release=$(cat /var/lib/attention-production/current)
cd "/opt/attention-production/releases/$release"
bash deploy/production/promote.sh verify
```

私有日志在 `/var/lib/attention-production`，备份在 `/data/attention-production/backups`。不要把登录信息、原始环境文件、用户 URL 或数据库内容发到群里。以后升级应从当前生产源包建立版本基线，勿从本地开发分支直接覆盖线上。

证书由原有 `certbot.timer` 续期。[Nginx 重载脚本](../scripts/hl/renew-nginx.sh)安装在 `/etc/letsencrypt/renewal-hooks/deploy/attention-production-nginx`。更换主机时一并恢复该文件，核对属主及执行权限。可按 [Certbot 使用指南](https://eff-certbot.readthedocs.io/en/stable/using.html)运行 `certbot renew -n --cert-name attention.noveltystudio.cn --dry-run --run-deploy-hooks`，检查重载时间和正式 HTTPS 入口。首次切换阶段保留了旧 Web 和 Fetcher 以便恢复。仅在需要撤销整个站点切换且核对了当前版本与备份时，才使用 `bash deploy/production/promote.sh rollback`。单个来源策略退步使用上面的学习器命令。

本机输入窗口源码位于 [key-entry](../scripts/hl/key-entry/Access.swift)。macOS 可在该目录用 `swiftc -swift-version 6 Access.swift -o AttentionKey` 构建。生成的可执行文件和密钥不得提交。
