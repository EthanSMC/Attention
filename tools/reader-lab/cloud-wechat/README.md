# 公众号云端读取实验

这是独立的研究目录。它不接正式收藏流量，不读取已保存的个人浏览器配置，也不会启动定时任务。正式服务继续使用已有的 Mac 读取端。一次实验结束时销毁云端临时浏览器和本机显示通道。

## 组成

- `scope.py` 依据上一轮私有样本清单，核验当前所有者、收藏与公开卡片的一致性，在内存中重建 4 条原收藏和测试表去重后的 5 个入口。只用已经核验的公开卡片 ID 在固定的正式站请求原文跳转，不信任返回的内部主机名。输入不进入命令行和模型。
- `research.mjs`、`broker.mjs` 负责初稿和反馈修订。单次授权指定最多 4 个不同的名额，发送前预扣，中断后不自动补发。只接受限定枚举和数字的观察，上一版代码来自有摘要校验的模型回执。模型返回的程序按不可信输入处理，截断的可选测试不补写。
- `cases.mjs`、`evaluate.mjs`、`offline.py` 定义与模型分开的裁判、开发反馈、反例与留出评测。先冻结再评测。每个候选在无网络、只读、普通用户容器中的隔离 QuickJS 运行。第二次执行核对完整文件，历史记录保持不变。
- `decide.mjs`、`decide.sh` 负责云端隔离的选路。只有当前核验通过的冻结程序能选择获准动作。程序只看到选项与状态，不能构造地址、控制浏览器或请求凭据。正文选行继续使用上一轮封存的独立读取器。
- `guest.sh`、`trial.py`、`observe.mjs`、`policy.mjs` 负责实际获取。只有经过核验的原文章才允许读取。只有专门授权的测试入口能向本人展示官方验证页。在这一步暂停自动访问。人工操作未确认、再遇验证、来源变化或登录限制时不继续。临时配置只在隔离内存中，SSH 显示转发只绑定本机回环地址。
- `fixtures.mjs` 离线重放已核对指纹的 12 份公开快照。把可见段落、浏览器绘制文本和独立读取结果对齐，只输出长度与布尔值。 `snapshot-worker.mjs` 在不接触页面的情况下验证结构选择是否完整，另计人工介入、依赖电脑、触发验证等反例。
- `edition.py` 是无网络的发布方数据适配实验。处理已获准的 RSS 全文、Atom 内联正文或授权发布接口返回的内容。先核对来源，再核对原文章身份。需要独立摘要校验值，或者两份分别授权、可互相印证的发布方全文。输入摘要只能由可信来源提供，不能接受投稿人自行声明的凭据。没有接入任意网址抓取或第三方中转。

## 离线复测

从 `tools/reader-lab` 执行。使用现有锁文件对应的依赖、Node 24.11.1 以上和本机已有的 `node:24.11.1-bookworm-slim` 镜像。将归档的 `replay` 复制到单独的受限临时目录，只在临时副本中重放。无需模型密钥。

```bash
set -eu
umask 077
work=$(mktemp -d)
cp -R ../../output/reader-tests/2026-12-31/cloud-wechat-hl/replay "$work/session"
node_modules/.bin/esbuild cloud-wechat/evaluate.mjs --bundle --platform=node --target=node24 --format=cjs --outfile="$work/evaluate.cjs"
chmod 0444 "$work/evaluate.cjs"
for group in access proof; do
  for phase in feedback freeze test; do
    python3 -B cloud-wechat/offline.py "$work/session" "$group" "$phase"
  done
done
node --test cloud-wechat/*.test.mjs
python3 -B -m unittest discover -s cloud-wechat -q
```

没有匿名可用的正文时，不要把验证页、标题、摘要或已存卡片算作服务端成功。人工帮助过的入口单列。未访问的入口保留为未知。一次模型实验不改变生产配额，候选即使通过所有离线测试也不会自行切入生产。

## 范围

此次的临时额度已经关闭，云端实验目录已清理。重新评测真实页面时需核对实际获得的访问范围。不得从历史回执恢复浏览器登录态或把一次验证复用为长期授权。不要重试受阻链接来制造样本，也不要用相似标题替代已核实的原文。
