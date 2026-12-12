# 渠道能力、数据字段与统计脚本

## 双平台与单平台入口

猎聘、双平台或取数后直接查重回测用[统一命令](dual-channels.md)。以下保留 BOSS 原始 Mapping 格式。

## BOSS 单平台列表取数

从仓库根目录运行。此命令会访问 BOSS，用于已授权的取数任务。岗位名应与 BOSS 推荐页的岗位标签完全一致。

```sh
mkdir -p runtime/mapping
node skills/market-talent-mapping/scripts/collect-lists.js '岗位名' '关键词一' '关键词二' > runtime/mapping/lists.json
```

| 渠道 | 读取范围 | 输出 |
|---|---|---|
| 常规搜索 | 每个关键词当前页面可见卡片 | 打码名、详情字段、列表摘要 |
| 按岗推荐 | 核对选中指定岗位后的可见卡片 | 岗位对应的卡片详情、薪资、意向、经历和优势 |
| 在线简历 | [单份采集入口](../../resume-review/references/capture.md)，需另行授权 | 列表命令不会打开在线简历 |

输出为 `{ job, batches }`。每批包含 `channel`、`requested`、`status` 和 `samples`。每条样本保留 `detail`、`summary` 和可见的 `experience`、`expectation`，并提取公司、期望城市、年龄、年限、学历和薪资等字段。缺失或无法明确识别时留空（`null`）。期望城市不能当成现居城市。

- 有平台 ID 时在批次内按 ID 去重；没有 ID 时只合并内容一致的卡片。不同关键词、搜索和推荐的批次分别保留，统计时不能把总行数当作去重后人数。
- `no-visible-samples` 指当次未读取到可见样本。分析时单独标注，不把它当成市场供给为零。
- 登录失效、页面报错、搜索关键词或推荐岗位核对失败时命令返回非零状态。只有各批次均返回后才会输出整份 JSON，使用前先核对命令退出状态。
- 这是列表抽样。目标公司、相关度和地域统计保留样本量以及字段缺失量，完整履历和实际可招性仍待验证。

## 每候选人数据 schema

落一个 mapping 专用 CSV（`02-sourcing/market-mapping-<日期>.csv`，与寻源台账 dedup-ledger 分开、不污染），表头：

```
姓名,岗位,公司,Tier,城市,年龄,年限,学历,薪资,命脉信号,代表项目/背景,作品/案例,AI应用,可招性,来源,rid/备注
```

- **Tier**：按你自己的对标企业地图标 S/A/B（地图在 `01-jd/_internal/<role>.md` 的目标公司锚点区，没有就先补）。
- **可招性**：现居办公城市=可直招；临近城市=需 relocate、阻力小；异地=需 relocate/猎头。
- 打码名保持打码；同岗多个同姓加后缀（`张**(后端)`）避免键碰撞。

## 统计脚本模式

不必背，按需现写。核心片段（用现有 raw 文件离线算，避免重复取数）：

**tier 正则**（公司名匹配，**从你的目标公司锚点生成**，下面只是格式示例）：
```python
S = re.compile(r'〔第一梯队公司A〕|〔公司B〕', re.I)   # 最想挖的
A = re.compile(r'〔第二梯队…〕', re.I)                # 对口大厂
B = re.compile(r'〔相邻行业…〕', re.I)                # 可迁移
```

**薪资中位（K/月）**：解析 `"14-18K·16薪"` → 取区间中点 16；`"面议"/年薪级` 剔除，异常值在叙述里注明不计入中位。
```python
def sal_mid(s):
    m = re.search(r'(\d+)\s*-\s*(\d+)\s*[Kk]', s or '')
    if m: return (int(m.group(1))+int(m.group(2)))/2
    m = re.search(r'(\d+)\s*[Kk]', s or ''); return int(m.group(1)) if m else None
```

**关联度过滤**：按岗位对 `current_title`/`title` 做正则，只统计相关岗。
**跨批次去重**：只有明确能核对为同一平台 ID 时才合并。
**每岗输出**：n、薪资中位/区间、年龄中位、年限中位、本科+率、本地/临近/异地计数、Tier 命中(S/A/B)、代表样本清单（tier 优先）。
