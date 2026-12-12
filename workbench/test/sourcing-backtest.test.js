'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readRoles, versionInfo } = require('../lib/roles');
const { receive } = require('../lib/handoffs');
const { backtest } = require('../lib/sourcing-input');
const { display } = require('../../skills/recruit-import/scripts/backtest');

const ledger = '02-sourcing/dedup-ledger.csv';
const header = '序号,姓名,应聘岗位,状态\n';
const cli = path.resolve(__dirname, '../../skills/recruit-import/scripts/backtest.js');
const base = { roleId: 'TEST1', version: 'v1', asOf: '2026-01-01', scope: '测试两个平台', complete: true, items: [] };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-replay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, data) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };
  const context = [
    '## 三、规则', '### TEST1 甲', '甲规则', '### TEST2 乙', '乙规则',
    '## 四、岗位', '|甲|A|已开放|01-jd/a.md|01-jd/_internal/a.md|TEST1|A01|v1|',
    '|乙|B|待确认|01-jd/b.md|01-jd/_internal/b.md|TEST2|B01|v2|',
  ].join('\n');
  write('CONTEXT.md', context);
  write(ledger, header);
  const registry = readRoles(root);
  for (const role of registry.roles) {
    write(role.jd, 'JD');
    write(role.internal, 'notes');
    versionInfo(root, context, role, true);
  }
  const runs = ['a', 'b', 'c'].map((runId, i) => ({
    runId, keyword: '词' + runId, filters: '测试条件', channel: 'search',
    platform: i === 2 ? '猎聘' : 'BOSS直聘', viewed: 2, hits: 18,
  }));
  const items = [
    ['a', '10', 'private-1', 'ready'], ['a', '20', 'private-2', 'ready'],
    ['b', '10', 'private-1', 'ready'], ['b', '30', 'private-3', 'miss'],
    ['c', '20', 'private-4', 'qualified'], ['c', '50', 'private-1', 'ready'],
  ].map(([runId, platformId, verifiedPersonId, outcome]) => ({ runId, platformId, verifiedPersonId, outcome }));
  const packet = { roleId: 'A01', batchId: 'test-run', type: 'leads', version: 'v1',
    source: '模拟来源', date: '2026-01-02', runs, items };
  const compute = (patch = {}, baseline = base) => backtest(root, '甲', [write('batch.json', { ...packet, ...patch })],
    baseline ? { baseline: write('base.json', baseline) } : {});
  return { root, registry, write, compute, packet, runs, items };
}

test('跨词和跨平台命中保留全部来源，同号不同平台不误合并，同岗历史状态不改', (t) => {
  const { write, compute, root } = setup(t);
  const old = header + '1,私有名称,TEST1,已约谈\n2,私有名称,TEST2,已回复\n';
  write(ledger, old);
  const report = compute({}, { ...base, items: [{ ledgerId: '1', verifiedPersonId: 'private-2' }] });
  const { totals, runs, people, comparisons } = report.analysis;
  assert.deepEqual(totals, { viewed: 6, recorded: 6, identities: 4, repeats: 2, prior: 1, review: 0, ready: 2, newReady: 1 });
  assert.equal(people.find((p) => p.refs.includes('test-run#1')).refs.length, 3);
  assert.equal(people.find((p) => p.refs.includes('test-run#2')).history[0].status, '已约谈');
  assert.deepEqual(runs.map((m) => m.newReady), [1, 0, 0]);
  assert.equal(runs[0].newRate, 0.5);
  assert.equal(runs[2].qualified, 2);
  assert.equal(runs[1].miss, 1);
  assert.deepEqual(comparisons[0].runs.map((r) => r.keyword), ['词a', '词b']);
  assert.doesNotMatch(JSON.stringify(report) + display(report), /private-|私有名称/);
  assert.equal(fs.readFileSync(path.join(root, ledger), 'utf8'), old);
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
});

test('空台账、缺少明细、跨平台缺少统一标识、身份不清时不推算新增', (t) => {
  const { compute, items, write } = setup(t);
  assert.equal(compute({}, null).analysis.totals.newReady, null);
  assert.equal(compute({ items: items.slice(1) }).analysis.totals.newReady, null);
  delete items[4].verifiedPersonId;
  const partial = compute().analysis;
  assert.equal(partial.totals.identities, 4);
  assert.equal(partial.totals.newReady, null);
  assert.match(partial.reasons.join(''), /跨平台/);
  write(ledger, header + '1,姓名,甲,待核\n');
  assert.match(compute().analysis.reasons.join(''), /身份/);
});

test('同名与打码名只提醒，缺失标识不参与合并，人工绑定冲突与相反结论隔离', (t) => {
  const { compute, items } = setup(t);
  items[0].name = items[4].name = '甲**';
  delete items[4].verifiedPersonId;
  delete items[4].platformId;
  const a = compute().analysis;
  assert.equal(a.totals.identities, 4);
  assert.equal(a.totals.review, 2);
  assert.equal(a.totals.newReady, null);
  assert.match(a.people[0].issues.join(''), /同名/);
  items[2].outcome = 'miss';
  assert.match(compute().analysis.reasons.join(''), /结果冲突/);
  items[2].verifiedPersonId = 'other';
  assert.match(JSON.stringify(compute().analysis.people), /身份绑定冲突/);
});

test('平台 ID 在各入口传递人工绑定，推荐页参与去重，不占用关键词对照位', (t) => {
  const { compute, runs, items } = setup(t);
  delete items[2].verifiedPersonId;
  runs[1].platform = 'boss';
  runs[1].channel = 'recommend';
  delete runs[1].keyword;
  const a = compute().analysis;
  assert.equal(a.people[0].refs.length, 3);
  assert.equal(a.runs[1].keyword, null);
  assert.equal(a.comparisons.length, 0);
  assert.equal(a.totals.newReady, 2);
  runs[1].channel = 'search';
  runs[1].keyword = '新词';
  runs[1].filters = '另一城市';
  assert.equal(compute().analysis.comparisons.length, 0);
});

test('重复明细归一次，缺结果与零样本不制造成功率', (t) => {
  const { compute, runs, items } = setup(t);
  items[1] = { ...items[0] };
  runs.push({ ...runs[0], runId: 'zero', keyword: '空词', viewed: 0, hits: 0 });
  const a = compute().analysis;
  assert.equal(a.runs[0].duplicates, 1);
  assert.equal(a.runs[0].ready, 1);
  assert.equal(a.runs[3].readyRate, null);
  delete items[2].outcome;
  assert.equal(compute().analysis.totals.newReady, null);
});

test('跨岗、跨版、计数矛盾、基线引用错误和未来基线都拦截', (t) => {
  const { compute, runs, items } = setup(t);
  assert.throws(() => compute({ roleId: 'TEST2' }), /岗位/);
  assert.throws(() => compute({ version: 'v0' }), /版本/);
  assert.throws(() => compute({ items: [{ ...items[0], roleId: '乙' }] }), /岗位/);
  assert.throws(() => compute({ runs: [...runs, runs[0]] }), /重复/);
  assert.throws(() => compute({}, { ...base, asOf: '2026-01-03' }), /日期/);
  assert.throws(() => compute({}, { ...base, items: [{ ledgerId: '2' }] }), /序号/);
  assert.throws(() => compute({}, { ...base, roleId: 'TEST2' }), /基线岗位/);
  runs[1].hits = 1;
  assert.throws(() => compute(), /矛盾/);
});

test('往轮标识可查重，历史标签不作为本轮判断，批次重放幂等', (t) => {
  const { root, write, packet } = setup(t);
  const past = { ...packet, batchId: 'old', date: base.asOf,
    runs: [{ ...packet.runs[0], viewed: 1 }], items: [{ ...packet.items[0], outcome: 'miss' }] };
  const file = write('current.json', packet);
  const copy = write('copy.json', packet);
  const options = { history: [write('old.json', past)], baseline: write('baseline.json', base) };
  const a = backtest(root, 'A01', [file, copy], options).analysis;
  assert.equal(a.totals.viewed, 6);
  assert.equal(a.totals.prior, 1);
  assert.equal(a.totals.ready, 2);
  assert.equal(a.totals.newReady, 1);
  write('copy.json', { ...packet, source: '冲突' });
  assert.throws(() => backtest(root, '甲', [file, copy]), /同号/);
  assert.throws(() => backtest(root, '甲', [file], { history: [file] }), /重复/);
});

test('模拟模式独立运行，绝不读取损坏的正式台账或写入交接目录', (t) => {
  const { root, write, packet, registry } = setup(t);
  write(ledger, '不能被解析"');
  const file = write('mock.json', { ...packet, simulation: true });
  const baseline = write('mock-base.json', { ...base, simulation: true });
  const stdout = execFileSync(process.execPath, [cli, 'TEST1', file, '--simulation', '--baseline', baseline, '--json'], { cwd: root });
  assert.equal(JSON.parse(stdout).analysis.totals.newReady, 2);
  assert.throws(() => backtest(root, '甲', [file]), /模拟/);
  assert.throws(() => receive(root, registry, file, 'stage'), /模拟/);
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
});

test('历史汇总、旧报告和 CSV 保留缺失值，筛选单项不当作通过或新增', (t) => {
  const { root, write } = setup(t);
  const file = write('runtime/reports/demo-handoff.md', [
    '# r-a 待接收 · TEST1 / A01 猎聘记录', '2026-01-01，演示',
    '| 线索 | 备注 |', '|---|---|', '| 私有名称 | 缺资料 |', '',
    '| 搜索词 | 命中 | 卡片 / 详情 | 本轮词效 |', '|---|---|---|---|',
    '| 示例 | 22 | 10 / 2 | 待核 |', '', '原抽样 10 张卡片、9 位去重人选、2 份详情。',
  ].join('\n'));
  const report = backtest(root, '甲');
  assert.equal(report.summaries[0].sample.distinct, 9);
  assert.equal(report.summaries[0].rows[0].qualified, null);
  assert.equal(report.analysis, null);
  assert.doesNotMatch(JSON.stringify(report), /私有名称/);
  assert.throws(() => backtest(root, '乙', [file]), /岗位/);
  const csv = write('sample.csv', '\uFEFF日期,平台,实际搜索词,筛选条件,命中数,查看数,符合初筛数,去重后新增可初聊人数\n2026-01-01,BOSS,词,"a,b",,20,4,2\n');
  const row = backtest(root, '甲', [csv]).summaries[0].rows[0];
  assert.equal(row.hits, null);
  assert.equal(row.reportedNew, 2);
  assert.equal(row.newReady, null);
});

test('人工映射只关联身份，保留平台内统计且不产生虚假历史命中', (t) => {
  const { items, compute } = setup(t);
  const links = [];
  for (const item of items) {
    links.push({ platform: item.runId === 'c' ? '猎聘' : 'BOSS', platformId: item.platformId, verifiedPersonId: item.verifiedPersonId });
    delete item.verifiedPersonId;
  }
  const pending = compute().analysis;
  assert.equal(pending.totals.newReady, null);
  assert.equal(pending.runs[0].ready, 2);
  assert.ok(pending.totals.review > 0);
  const resolved = compute({}, { ...base, links }).analysis;
  assert.equal(resolved.totals.prior, 0);
  assert.equal(resolved.totals.newReady, 2);
  assert.equal(resolved.runs[0].exclusiveReady, 1);
  assert.equal(resolved.runs[1].exclusiveReady, 0);
  assert.throws(() => compute({}, { ...base, links: [{ ...links[0], roleId: 'B01' }] }), /岗位/);
});

test('只有内部编号的历史不能和孤立的平台编号直接判为不同人', (t) => {
  const { compute, runs } = setup(t);
  const result = compute({
    runs: [{ ...runs[0], viewed: 1 }],
    items: [{ runId: 'a', platformId: 'demo', outcome: 'ready' }],
  }, { ...base, items: [{ verifiedPersonId: 'private-1' }] });
  assert.equal(result.analysis.totals.newReady, null);
  assert.match(result.analysis.reasons.join(''), /未关联/);
});

test('同日切换查看量、日期或入口时分别展示，结果不跨组排名', (t) => {
  const { compute, runs, items, packet, write, root } = setup(t);
  const shorter = { ...runs[1], viewed: 1 };
  const first = { ...packet, runs: [runs[0], shorter], items: items.slice(0, 3) };
  assert.equal(compute(first).analysis.comparisons.length, 0);
  const next = { ...packet, date: '2026-01-03', batchId: 'next', runs: [runs[1]], items: items.slice(2, 4) };
  const result = backtest(root, '甲', [write('second.json', next), write('first.json', first)]);
  assert.equal(result.analysis.comparisons.length, 0);
  assert.equal(result.analysis.runs[0].date, '2026-01-02');
  assert.equal(result.analysis.runs[2].firstReady, 0);
});
