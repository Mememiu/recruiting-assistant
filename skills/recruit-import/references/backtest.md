# 同岗跨渠道查重与关键词回测

从含 `CONTEXT.md` 的仓库根目录运行。仅访问本地文件，通过标准输出返回摘要。不会访问招聘平台、生成初筛结论、签收批次或回填台账。不要将招聘资料或回测结果提交到 Git。

## 选用命令

```sh
# 查看同岗待交接批次。已签收批次和其他本地文件需明确指定路径
node skills/recruit-import/scripts/backtest.js DEMO01

# 给来源 Space 生成逐人交接模板
node skills/recruit-import/scripts/backtest.js DEMO01 --template

# 明确选择本轮两个批次，按时间顺序列出。同日按传入顺序，再按 runs 数组顺序
node skills/recruit-import/scripts/backtest.js DEMO01 first.json second.json --history previous.json --baseline coverage.json

# 查看模拟结果与逐条来源映射
node skills/recruit-import/scripts/backtest.js DEMO01 demo.json --simulation --baseline demo-base.json --json
```

- 先核对同岗编号、别名和资料版。两个版本采用不同口径时，不在同一回测中比较。旧报告只展示原汇总。保留原文件和回执。
- `--history` 可重复指定同岗、同资料版的往轮明细，只提取身份，不沿用其结果标签。已签收不等于历史覆盖完整。不要把同个批次同时列为本轮和往轮。
- `--baseline` 只接受 HR 核对过的本地基线。缺少基线仍可看本轮重复和明确的历史命中。禁止仅凭空台账、平台隐藏设置或交接方自报新增，断言某人是新增。
- `--simulation` 要求所有明细和基线都带 `"simulation": true`，跳过正式台账。模拟文件放在临时目录或 `runtime/backtest-pilot/`，不要放进交接收件箱。模拟结果不作为正式关键词或岗位结论。
- `--json` 输出完整指标、同条件对照和去重依据。用 `people[].refs` 对照原批次的第几条记录，从 1 起算。台账引用按数据行计数，不含表头。只对外展示不含个人信息的汇总。

## 明细输入

沿用 recruit-import 的 `leads` 格式。一张实际查看的卡片一条记录，同一个人出现在多个词下要分别保留。每个入口有独立的 `runId`。以下均为模拟数据。

```json
{
  "simulation": true, "batchId": "demo-02", "roleId": "DEMO01", "version": "v1",
  "date": "2026-01-02", "source": "模拟研究 Space", "type": "leads",
  "runs": [
    {"runId":"T1","platform":"BOSS直聘","channel":"search","keyword":"示例词","filters":"模拟条件 A","hits":10,"viewed":2},
    {"runId":"T2","platform":"猎聘","channel":"search","keyword":"示例词二","filters":"模拟条件 A","hits":12,"viewed":1}
  ],
  "items": [
    {"runId":"T1","platformId":"b1","outcome":"ready"},
    {"runId":"T1","platformId":"b2","verifiedPersonId":"demo-y","outcome":"miss"},
    {"runId":"T2","platformId":"l1","outcome":"ready"}
  ]
}
```

- `channel` 可用 `search`、`recommend`、`inbox`、`referral`、`other`。只有搜索才带实际关键词。筛选条件应写明地区、过滤项、排序、采样范围等。总命中量未知填 null。可用 `details` 和 `gap` 记录详情数和共性误命中原因，勿放个人信息。
- `platformId` 是该平台稳定候选人 ID 字符串，不能使用排名或打码名。`verifiedPersonId` 是经人工核实可跨平台复用的内部编号。二者都不使用手机号、邮箱等联系方式。姓名可选，仅用于同名提醒。
- `outcome` 只抄录已有结果。`ready` 已明确符合且可初聊，`qualified` 已符合但未确认可初聊，`miss` 已标误命中，`pending` 尚未确认。未填按 pending。单项材料核验、平台可沟通、打开详情均不代表符合或可初聊。

## 历史覆盖和人工关联

以下基线与上例配套。两平台的两个 ID 已核实为同一人。此次共 3 条记录，2 个身份组，1 人可初聊且在模拟历史范围内新增。

```json
{
  "simulation": true, "roleId":"DEMO01", "version":"v1",
  "asOf":"2026-01-01", "scope":"模拟前一轮，两平台均已核对", "complete":true,
  "items": [],
  "links": [
    {"platform":"BOSS直聘","platformId":"b1","verifiedPersonId":"demo-x"},
    {"platform":"猎聘","platformId":"l1","verifiedPersonId":"demo-x"}
  ]
}
```

- `scope` 记录已核对的平台、轮次和资料来源。`asOf` 填历史覆盖截止日期，不晚于本轮起点。仅在 HR 确认覆盖至首批前且包含所有相关历史时填 `complete: true`。有缺口用 false。基线只对声明范围负责。
- `items` 填历史身份，如 `{"platform":"猎聘","platformId":"l8","verifiedPersonId":"demo-z"}`。可用字符串 `ledgerId` 引用同岗台账唯一序号，给旧台账临时补关联。台账已有「平台」「平台候选人ID」「统一候选人编号」时直接读取，无需改表。只读保留已有状态。
- `links` 仅表示 HR 已核对身份，可给原批次补充映射，不计为历史接触。同平台同 ID 跨入口合并。不同平台 ID 即使相同也分开，跨平台合并须统一编号。没有稳定 ID、同名无法确认、绑定冲突或结果相反的记录留待核。

## 怎么读结果

1. 查看数按记录，符合、误命中和可初聊按入口内去重后的身份组。可初聊包含在符合中。身份组包含待核组，不能直接当作已确认的独立人数。待核组与未标结果可能重叠。跨平台关联不全时，保留各入口内已知标记，合计只计身份已核的可初聊组。
2. 独有可初聊表示本轮只在这个入口出现。首次贡献按首次已有可初聊标记的入口分配，重复来源仍可追溯。新增可初聊再扣除历史命中，同一个人只计一次。搜索顺序会影响首次贡献，复测时可交换顺序。
3. 同岗、同版、同日、同平台、筛选条件和实际查看数都相同且记录齐全的搜索才对照。推荐和未读独立列示。新增率为该入口新增可初聊数除以查看数。样本很小时仅建议复测。
4. 身份、历史覆盖、明细或已有结果不全时，核定新增留空。不要把空值填成 0。有本轮可初聊数时可看暂定表现。原报告的公布数字、搜索单 CSV 导出及 `keywords` 汇总单列，不能和逐条数据相加。导出 CSV 无编号和版本，需另行确认岗位归属。
5. 回测结果仅供 HR 核对。需要正式更新关键词迭代表时，另行确认并按岗位资料升版流程处理。
