# 读取器实验环境

新增的[内容获取与解析实验](./acquisition/README.md)把入口识别、获准的本机可见页面、正文核对、候选程序、反例、封存和历史记录放在同一条流程里。下文的公开页面基准作为独立回归组继续保留。

实验目标是让编码智能体自行设计新的正文识别方法。线上 Fetcher 保持原样。本目录既没有替换生产读取器的入口，也不会定时调用模型。

设计参考 Jiayi Weng 的 [Learning Beyond Gradients](https://trinkle23897.github.io/learning-beyond-gradients/)、[Atari57 任务指令](https://github.com/Trinkle23897/learning-beyond-gradients/blob/main/atari/atari57/atari57_prompt_template.txt)和[ImageNet 的实验方法](https://github.com/Trinkle23897/beating-neural-nets/blob/main/prompts/imagenet/6.3/revised/explore-policy/SKILL.md)。HL 负责从逐例反馈中提出和修改算法。HS 保存观察、运行程序、记录决策、比较结果和重放反例。在这个实现中，两次模型请求之间的反馈和候选代码均有留档，实验环境不提供网页搜索工具。

## 能力和边界

- [页面观察](./frames.mjs)给出可见文本块、父级关系、结构属性、来源和访问状态。移除脚本、隐藏节点、链接目标等信息。只允许有固定指纹的公开页面和合成输入。它对静态 DOM 做保守清理，不计算整套浏览器样式。真实收藏只带入失效类型计数，原始 HTML、账户和分享链接不进入实验。
- [研究协议](./protocol.mjs)要求提出 5 种不同假说，给出会产生不同判断的输入和放弃依据。模型用 JavaScript 写完整的 `function read(p)`，可以自行实现树遍历、分组、打分、状态判断和冲突处理。模型还会选择探针，不可提供标准答案。
- 返回 `{action:"read",take:[0,2]}` 表示选择第 0 和第 2 个完整片段。片段必须属于当前观察且按顺序出现。正文不能由候选自由输出。`render` 只可请求一次已经提供的第二份快照，不能发起实际浏览器操作。遇到验证、登录、失效或访问受限，代码只能返回相应的下一步建议或停止。
- [隔离执行](./sandbox.mjs)为每个输入创建独立的 QuickJS WebAssembly 运行时。没有宿主函数、文件、网络或凭据。每份堆上限 10 MiB，栈上限 384 KiB，另设中断次数、CPU 耗时和墙钟超时限制。云端还使用无网络、非 root、只读根文件系统的短时容器，关闭所有 Linux capabilities。生产处理请求的进程不会加载候选代码。
- [模型调用](./broker.mjs)只在现有 writer 内执行受信的调用程序。固定 DeepSeek 官方地址和 `deepseek-flash`，每次输出最多 1,800 token。与生产共用滚动 24 小时 12 次的配额，单次实验最多两次请求。发送前预扣，按实验编号和阶段缓存。已预扣但未完成的请求不会自动重新发送。
- [回放与评分](./evaluate.mjs)同时测独立读取和补充读取。补充读取保留已有合格正文，只尝试补全开放且无正文的输入。记录新修复、退步、未修复、错误截取、误取正文及程序错误。真实访问受限记录只评下一步判断，不能靠正确拒绝增加正文成功数。
- [结构对照](./views.mjs)仅在原始程序全部未通过开发评测时启用。逐步移除无关界面、区分多篇文章、去除整组副本、按祖先归并。每个模型程序与一个中性选择器做相同的变换。结果显式区分模型原稿、输入适配版本、对照和删减版本。
- 先按开发集冻结一个候选，才打开合成留出集和固定公开回归页。资格要求包含真实的开发反馈、无退步、无错误截取和可复现。程序缺失反馈、公开页面有误取、执行结果不可复现时均需停止。即使合格也仅供人工复核。固定的公开回归页已参与调试，不能当作从未见过的新样本。

## 离线复测

需要 Node 24.11.1 以上。此工具使用独立的 npm 锁文件。以下命令在本目录执行。

```bash
npm ci --ignore-scripts
npm run build
npm test
```

创建一个权限为 0700 的实验目录。准备以下只读输入。

- `index.cjs` 来自已验证的 `9dffe2894afb00f4` 发布包的 `image/index.cjs`。启动前会比对 SHA-256。
- `platform-cases.jsonl` 使用[原公开测试清单](../../docs/benchmarks/2026-12-30-chinese-reader/platform-cases.jsonl)。将其中固定版本的 19 个公开 HTML 按顺序保存为 `public-html/0.html` 至 `public-html/18.html`。逐文件检查指纹。
- `signals.json` 只含 `wxVerify`、`xhsLogin`、`xhsUnavailable` 三项非负计数。对应从已去重的输入中统计的访问状态。无需提供原文。
- 有完整输入时，用 `FIXTURE_DIR=/绝对路径/实验目录 npm test` 运行含整轮模拟的测试。离线模型测试使用占位程序，不产生任何真实调用。

自行编写的参考读取器可以直接离线复测。把参数替换为已准备的独立目录和唯一的 16 位十六进制实验编号。

```bash
node dist/lab.cjs reference "$DIR" "$ID"
node dist/lab.cjs replay "$DIR" "$ID"
```

处理模型程序时始终通过[断网容器脚本](./container-run.sh)。实验记录包括 `frozen.json`、`verdict.json`、`summary.json`，同时保留原回复、修订时实际收到的反馈内容及校验值。输出代码是不受信的数据，不要在宿主 Node、生产 Fetcher、浏览器或 Shell 中直接运行。

## 管理员操作

部署使用单独实验目录 `/opt/attention-production/experiments/<id>`，记录位于 `/var/lib/attention-production/experiments/<id>`。使用 [package.py](./package.py) 生成只含白名单文件的实验包。独立核对清单和包摘要后再解包。每次执行前确认目录归管理员所有，镜像与上级生产版本一致。

| 入口 | 作用 | DeepSeek 消耗 |
|---|---|---|
| `reference ID` | 按相同条件跑参考方案，建立控制组 | 0 |
| `model ID` | 初稿、开发回放、反馈修订、封存及重放 | 最多 2 次，需明确授权 |
| `recover 新ID 原ID` | 从原实验回执恢复，检查相同输入和调用指纹，不重发 | 0 |
| `replay ID` | 对冻结程序比较逐例结果 | 0 |
| `check ID` | 核验版本、资源、运行服务和配额 | 0 |

一次性实验容器结束后自动退出，不占常驻计算资源。执行新的付费实验需要新的编号和明确授权。恢复也不会把没有发出的反馈标记为已发送。
