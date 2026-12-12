# 招聘平台操作范围（ego-browser 版）

> 下表为 BOSS 日常操作。猎聘仅接入招聘端普通搜索列表。猎聘或双平台取数请用[双平台列表命令](../../market-talent-mapping/references/dual-channels.md)，不调用 `liepin-cli`。不要把 BOSS 未读、沟通或推荐命令用于猎聘。
> **本版用 ego-browser 驱动本机正在运行的 ego lite 浏览器，不依赖 boss-cli。**
> 原 boss-cli 版说明见 `channels.boss-cli.md.bak`（保留备查，勿按它执行）。

先按[人机协同分工](../../market-talent-mapping/references/collaboration.md)核对 AI 负责的平台。人工或暂停平台连登录检查也不执行。HR 手动结果仅通过本地文件接收。默认未分配，实页命令关闭。模拟不改变分工。

## 为什么换成 ego-browser

boss-cli 在本机无法驱动 ego lite：ego lite 的浏览器引擎是动态库，没有独立 Chromium 可执行文件；外部进程 spawn 新实例会因 GPU 沙箱冲突崩溃；运行中的主实例又没有开放标准 CDP 端口。ego-browser 走的是它与 ego lite 主实例的私有连接，能直接复用你日常的浏览器和登录态——已实测可正常读取 BOSS 页面。

## 命令（包装器 `scripts/ego-browser/run.sh`）

在包含 `CONTEXT.md` 的招聘仓库根目录运行以下命令，参数写成 JSON 对象（也可以传 `{}`）：

| 目的 | 命令 | 输出 |
|---|---|---|
| 查未读/会话列表 | `sh scripts/ego-browser/run.sh unread '{"unreadOnly":true}'` | JSON：`items[{name,job,time,message,unreadCount}]` |
| 查全部会话 | `sh scripts/ego-browser/run.sh unread '{"unreadOnly":false}'` | 同上，含所有会话 |
| 推荐池列表 | `sh scripts/ego-browser/run.sh recommend '{"job":"产品经理"}'` | JSON：`cards[{name,salary,baseInfo,advantage,canGreet,...}]` |
| 推荐池列表（全部岗位） | `sh scripts/ego-browser/run.sh recommend '{}'` | 同上 |
| 常规搜索 | `sh scripts/ego-browser/run.sh search '{"keyword":"langgraph"}'` | JSON：`cards[{name,detail,text}]`（姓名打码） |
| 推荐池打招呼 | `sh scripts/ego-browser/run.sh greet '{"name":"张三","job":"产品经理"}'` | JSON：`{kind,message}`，kind=clicked 才算成功 |

- 命令示例用单引号包住 JSON。包装器会校验参数，并将其作为数据传给脚本。
- 输出是 JSON，直接读字段，不要当纯文本解析。
- 这些脚本会创建/结束自己的 TaskSpace（`finish({keep:[]})`），不会留下僵尸页面。

## 关键行为与坑（实测）

- **登录态**：ego-browser 用的是你 ego lite 的现有 profile。首次用前请确认已在 ego lite 里登录 BOSS 招聘方账号（打开 `https://www.zhipin.com/web/chat/index` 能看到会话列表即算登录）。脚本输出 `loginRequired:true` 时说明未登录，停下来让用户登录。
- **推荐池需要先发布职位**：若 `recommend` 返回空 cards 且页面文本含"您需要先发布职位"，说明账号没有发布中的职位——这不是脚本故障。停下来让用户去 BOSS 发布职位，或跳过推荐池只做会话处理。
- **推荐池在 iframe 里**：`iframe[name="recommendFrame"]`，脚本用 `contentDocument` 穿透（同源）。若 BOSS 改成跨域 iframe，`contentDocument` 会拿不到，到时候改用 `page.cdp` 的 frame session。
- **字段选择器**（来自 boss-cli 0.6.6 源码，2026-12-08 实测核对）：
  - 会话项：`.geek-item` → `.geek-name` / `.source-job` / `.time` / `.push-text` / `.badge-count`
  - 推荐卡片：`.candidate-card-wrap, .card-list .card-item, .geek-list .geek-card`
  - 打招呼按钮：`.button-chat-wrap .btn.btn-greet`（有 `disabled` class 或 `disabled` 属性表示已打过）
- **打招呼不可撤回**：`greet` 输出 `kind:clicked` 才算发出。发出后必须立即回填台账「最后打招呼时间」为当天日期，否则会重复骚扰。同岗同人当天只打一次。
- **付费弹层**：打招呼后若撞到 VIP 付费弹层，记下来继续处理其他人，收工一并报告。脚本目前不自动关弹层——若弹层挡住后续操作，需在 ego lite 里手动关掉。
- **风控 / 验证码**：遇到页面出现 403 / verify / security-check，立即停，不硬闯，报告用户。
- **有头模式**：ego lite 本身是有界面的真实浏览器，默认即满足 BOSS 的反无头要求。**不要**试图把它切成无头。
- **平台改版高频**：选择器失效是常态。脚本报空或字段缺失时，先用 `ego-browser nodejs` 打开对应页面、`page.snapshot()` 看真实结构，再改脚本选择器，别硬猜。

## 尚未实现（按需补）

boss-cli 有以下命令，ego-browser 版暂未封装，遇到需求时按 `channels.boss-cli.md.bak` 里的语义补脚本：

- `boss chat <姓名>` / `boss action resume` — 打开会话/索要简历
- `boss preview <姓名>` — 在线简历预览（每日次数有限）
- `boss deep-search [--core ...] [--match]` — 深度搜索
- `boss positions` / `boss jd <名称>` — 职位核对

补充脚本时复用 `run.sh` 的 `__ARGS__` 占位符机制，DOM 逻辑用 `page.evaluate((arg)=>{...}, arg)` 函数形式（不要用模板字符串，正则转义会出错）。

## 调试技巧

```bash
# 看某页真实 DOM 结构
export PATH="$HOME/.local/bin:$PATH"
ego-browser nodejs <<'EOF'
const task = await taskSpace("调试");
const page = task.page("p1");
await page.goto("https://www.zhipin.com/web/chat/index", { timeout: 30000 });
await page.waitForLoadState("load");
console.log((await page.snapshot()).slice(0, 2000));
await task.finish({ keep: [] });
EOF
```
