# 人机协同寻访

每次只给 AI 分配一个平台。分工具有工作区范围，适用于同一仓库的各岗位。另一个平台归 HR 或暂停。AI 不打开另一平台，不检查其登录态，不尝试备用通道。只有用户指定分工时才设置或切换。设置分工本身不授权寻源、初筛或对外操作。

## 选择分工

| 用户意图 | 本地命令 |
|---|---|
| 看当前状态 | `node scripts/ego-browser/platform.js status` |
| AI 用 BOSS，HR 用猎聘 | `node scripts/ego-browser/platform.js set BOSS直聘 hr` |
| AI 用猎聘，HR 用 BOSS | `node scripts/ego-browser/platform.js set 猎聘 hr` |
| AI 用猎聘，BOSS 暂停 | `node scripts/ego-browser/platform.js set 猎聘 paused` |
| AI 用 BOSS，猎聘暂停 | `node scripts/ego-browser/platform.js set BOSS直聘 paused` |
| 解除分工，关闭 AI 入口 | `node scripts/ego-browser/platform.js set off` |

状态在本机 `runtime/platform-assignment.json`，持续到切换或关闭。未分配时，仓库的 ego-browser 包装器拒绝所有平台操作。包装器执行期间不能切换。切换前先等当前任务结束，后续步骤重新检查分工。仅使用仓库入口，不绕过入口直接驱动浏览器。此限制不影响 HR 自己打开网页。

## HR 手动交接

以 HR 负责猎聘为例，用 `node skills/recruit-import/scripts/backtest.js <岗位> --template --manual 猎聘` 生成空白交接 JSON。填写后保存在本地私有目录。每个批次一个岗位、一个版本、一个实际平台，批次号唯一。HR 交接使用 `operator: "hr"`。保留已联系状态和已知平台 ID。只有链接或本地简历时用 profileUrl 或 resumeRef 记录引用，不自动访问、打开或推断身份。未确认结果保留 pending，缺失稳定标识留空。

同岗历史和经人工核实的统一编号见[回测规则](../../recruit-import/references/backtest.md)。只接收资料时可用 recruit-import 预览。暂存和签收需单独决定。

## 运行或回放

- 计划沿用[列表格式](dual-channels.md)，增加顶层 `aiPlatform`（BOSS直聘或猎聘）和 `other`（hr 或 paused）。requests 只写 AI 一侧。实页计划和本地分工必须一致。
- 演练不设置真实分工。给模拟计划和模拟 HR 文件均加 `simulation: true`，只在模拟计划中保留 mock。命令为 `node skills/market-talent-mapping/scripts/collect-channels.js <岗位> ai-plan.json --simulation --manual hr.json`。可重复指定 --manual。历史双平台模拟请求仅用于离线回归。
- 已获实页取数授权时，用对应实页计划和 --live。HR 资料从本地读取。只取 AI 侧时不传 --manual。需要保留 AI 批次才用 --packet，原 HR 文件独立保留。
- 两边分时工作时，直接用 `node skills/recruit-import/scripts/backtest.js <岗位> hr.json ai.json` 离线合并，无需再次取数。模拟文件加 --simulation。可按需传 --baseline、--history 或 --json。
- 同人保留所有来源。operator 区分 ai、hr、other 和未标来源的 unknown。人机重叠、已联系、历史命中和身份疑点列入暂缓接触。协同报告不执行消息发送，也不改变台账。接触前单独核对最新人工跟进情况。
- 分来源人数有交集，不能相加当作总人数。首次新增贡献按日期、同日按输入顺序计算，联合命令同日先列 HR 批次。没有精确时间时不据此比较人员绩效。
