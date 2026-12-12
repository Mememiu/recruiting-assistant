# BOSS 与猎聘列表取数、查重和回测

仓库根目录下的 `skills/market-talent-mapping/scripts/collect-channels.js` 供两个平台共用。只做指定的列表任务。猎聘曾验证普通搜索与前两页，协同机制目前只做模拟验证。未读、简历详情、沟通、初筛和台账写入均不在此命令范围。

先按[人机协同分工](collaboration.md)核对 AI 负责的平台。人工或暂停平台连登录检查也不执行。HR 手动结果仅通过本地文件接收。默认未分配，实页命令关闭。模拟不改变分工。

## 本地演练

把下面的模拟计划保存在单独的本地文件中。编号和版本换成本地已登记的岗位。不要将真实数据放入演练文件。

```json
{
  "roleId":"DEMO01", "version":"v1", "batchId":"dual-demo-001",
  "simulation":true, "date":"2026-01-01",
  "requests":[
    {"platform":"猎聘","channel":"search","keyword":"示例词","pages":1,
     "expectedFilters":{"match":"包含全部关键词","sort":"智能排序"},
     "mock":{"state":"ready","keyword":"示例词","hits":4,
      "filters":{"mode":"普通搜索","match":"包含全部关键词","sort":"智能排序","active":["不限"],"hidden":["隐藏已查看"]},
      "pages":[{"page":1,"cards":[{"platformId":"LP1","verifiedPersonId":"SIM1","outcome":"ready"}]}]}},
    {"platform":"BOSS直聘","channel":"search","keyword":"示例词",
     "mock":{"keyword":"示例词","cards":[{"geekId":"B1","verifiedPersonId":"SIM1","outcome":"ready"}]}}
  ]
}
```

```sh
node skills/market-talent-mapping/scripts/collect-channels.js DEMO01 demo.json --simulation
```

只有显式选择一种模式并且与计划一致才会执行。演练输入中的 `mock` 是平台响应，演练不启动浏览器、不读正式台账。上例应得到 2 条记录、1 个身份组、1 条重复。未提供历史基线，新增留空。

## 授权后的实页列表

只在用户要求实页操作时使用。用新计划，逐项列出获准的入口和搜索词，核对岗位开放状态、当前版本和批次号。不要直接把演练文件转为实页计划。

- 猎聘只查登录与普通搜索入口可用性可用 `sh scripts/ego-browser/run.sh liepin '{"checkOnly":true}'`。会访问招聘端搜索页，不提交关键词。`ready` 表示识别到搜索入口，其他状态包括待登录、需验证和无法识别。
- 正式计划需填 `simulation: false`，不包含 mock。日期按实际取数的上海日期生成。执行命令为 `node skills/market-talent-mapping/scripts/collect-channels.js <岗位编号> <计划文件> --live`。不会自行追加关键词、推荐或其他平台。
- 猎聘 `search` 走普通搜索。每个词指定 `keyword`，`pages` 默认为 1。核对搜索框、包含全部关键词、智能排序、可见选中项和已勾选隐藏项。用 `expectedFilters` 指定要精确核对的字段，字段名见示例。只核对，不自动改筛选。未显示的条件不能视为已验证。页码、整页 ID 集合、筛选或总数异常时停止。部分跨页重叠保留给查重。
- BOSS `search` 读取一个关键词的当前页。`recommend` 不填关键词，自动使用登记的完整岗位名，任何岗位偏差均停止。BOSS 未可靠提取的筛选条件留空，避免误做同条件排名。
- 登录失效、人工验证、旧结果、筛选不一致或缺少可验证的翻页入口时停止，整批不输出成功结果。不得用其他入口替代。排查后再按原授权范围操作。遇到明确零结果可以输出空批次。

## 统一输出

默认只打印回测摘要。加入 `--json` 取得不含候选人原始 ID 的分析和来源行号。需要保留本地逐人资料时，选用 `--packet` 输出完整交接 JSON，选择受保护的新文件路径保存。两类输出互斥。不自动暂存、签收或更新台账。

- `runs` 记录平台、入口、搜索词、已核实筛选条件、页数、命中量和卡片数。`items` 通过 runId 指向入口，保留页码、页内序号、稳定标识和可见结构化字段。未能核实的字段留空。卡片数是获取的记录数，不代表打开简历或人工查看。
- 两个平台的真实列表统一标记 pending，不采纳平台自带的资格推断。还未标结果时不能把零条已标记理解为零位合适人选。只有模拟数据可预置结果和统一编号。
- `--history` 可多次指定往轮明细，`--baseline` 可传同岗覆盖范围与 HR 已确认的身份关联。平台内按稳定 ID 合并，跨平台须有已核对的统一编号。缺失标识、同名和冲突进入待核。每个入口和每次命中都可追溯。
- 后续用 `node skills/recruit-import/scripts/backtest.js <岗位> <交接文件>` 直接回放。模拟文件需加 `--simulation`。已有标签另行核实后再回测，详见[第二阶段规则](../../recruit-import/references/backtest.md)。
