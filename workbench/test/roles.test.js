'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readRoles, parseRoles, versionInfo } = require('../lib/roles');
const { readLocalStandards } = require('../lib/resume-review');
const { scanHandoffs, receive } = require('../lib/handoffs');
const { scan, toText } = require('../lib/today-scan');

const ledger = 'mock.csv';
const context = [
  '## 三、规则', '### DEMO01 甲', '甲的规则', '### DEMO02 乙', '乙的规则',
  '## 四、岗位', '| 岗位 | 优先级 | 状态 | 对外 JD | 对内笔记 | 岗位编号 | 别名 | 资料版 |',
  '|甲|A|已开放|01-jd/a.md（v2）|01-jd/_internal/a.md|DEMO01|Alpha|1.0|',
  '|乙|待确认|开放待确认|01-jd/b.md|01-jd/_internal/b.md|DEMO02|B02、Beta|2.0|',
].join('\n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-pilot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  write('CONTEXT.md', context);
  for (const name of ['a', 'b']) {
    write('01-jd/' + name + '.md', 'jd ' + name);
    write('01-jd/_internal/' + name + '.md', 'notes ' + name);
  }
  write(ledger, '应聘岗位,状态\nAlpha,待初筛\nB02,待初筛\n');
  const reg = readRoles(root);
  for (const role of reg.roles) versionInfo(root, reg.context, role, true);
  const packet = { roleId: 'B02', batchId: 'demo-001', source: '演示 Space', type: 'keywords',
    version: '2.0', date: '2026-01-01', items: [{ keyword: '私有示例' }] };
  return { root, write, reg, packet };
}

test('编号、别名和标题精确匹配，按岗读取规则与内参，重复或未知身份不回退', (t) => {
  const { root, reg } = fixture(t);
  assert.equal(reg.resolve('alpha'), reg.resolve('甲'));
  assert.equal(reg.resolve('B02'), reg.resolve('demo02'));
  assert.equal(reg.resolve('Bet'), undefined);
  assert.deepEqual(readLocalStandards(root, 'Beta'), { context: '## 三、初筛硬规则\n乙的规则', notes: 'notes b', name: '乙' });
  assert.throws(() => readLocalStandards(root, '未知'), /编号/);
  assert.throws(() => parseRoles(context.replace('Beta', 'alpha')), /重复/);
  assert.throws(() => parseRoles(context.replaceAll('DEMO02', 'DEMO01')), /重复/);
  assert.equal(parseRoles('## 四、旧格式\n|甲|A|已开放|01-jd/a.md（v2）|01-jd/_internal/a.md|').roles[0].jd, '01-jd/a.md');
});

test('同版不可覆盖，内容变化只影响本岗，升版后旧版仍可查', (t) => {
  const { root, reg, write } = fixture(t);
  const a = reg.resolve('甲');
  write(a.internal, 'changed');
  assert.equal(versionInfo(root, context, a), '内容变化待升版');
  assert.equal(versionInfo(root, context, reg.resolve('乙')), '已核对');
  assert.throws(() => versionInfo(root, context, a, true), /冲突/);
  assert.throws(() => readLocalStandards(root, '甲'), /升版/);
  assert.ok(!scan(root, ledger).actions.some((action) => action.role === '甲'));
  write('CONTEXT.md', context.replace('|1.0|', '|1.1|'));
  const cli = path.resolve(__dirname, '../../skills/recruit-import/scripts/roles.js');
  const run = (action) => JSON.parse(execFileSync(process.execPath, [cli, action, 'alpha'], { cwd: root }));
  assert.equal(run('show').state, '待存档');
  assert.deepEqual(run('snapshot').history, ['1.0.json', '1.1.json']);
  assert.equal(run('show').state, '已核对');
  assert.deepEqual(run('template'), {
    roleId: 'DEMO01', version: '1.1', date: '', source: '', batchId: '', type: '', items: [],
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '01-jd/_versions/DEMO01/1.0.json'))).notes, 'notes a');
});

test('预览无写入，暂存去重，签收仅写回执，驾驶舱不混算台账和待交接', (t) => {
  const { root, reg, write, packet } = fixture(t);
  const src = write('source.json', packet);
  const before = fs.readFileSync(path.join(root, ledger));
  assert.equal(receive(root, reg, src, 'preview').roleId, 'DEMO02');
  assert.equal(fs.existsSync(path.join(root, 'runtime')), false);
  assert.throws(() => receive(root, reg, src, 'ack'), /暂存/);
  const staged = receive(root, reg, src, 'stage');
  assert.ok(staged.created);
  write('source.json', JSON.stringify(Object.fromEntries(Object.entries(packet).reverse()), null, 4));
  assert.equal(receive(root, reg, src, 'stage').created, false);
  const card = scan(root, ledger);
  assert.equal(card.totals.total, 2);
  assert.equal(card.roleCards.find((r) => r.name === '乙').total, 1);
  assert.deepEqual(card.actions.filter((a) => a.role === '乙').map((a) => a.kind), ['handoff']);
  assert.doesNotMatch(JSON.stringify(card), /私有示例/);
  assert.match(toText(card), /1 项资料/);
  const target = path.join(root, staged.file);
  assert.ok(receive(root, reg, target, 'ack').acknowledged);
  assert.ok(receive(root, reg, target, 'ack').acknowledged);
  assert.ok(!scan(root, ledger).actions.some((a) => a.kind === 'handoff'));
  assert.throws(() => receive(root, reg, write('alt.json', { ...packet, source: '变化' }), 'stage'), /不同内容/);
  write(staged.file, { ...packet, source: '变化' });
  assert.match(scanHandoffs(root, reg).warnings[0], /签收记录冲突/);
  assert.deepEqual(fs.readFileSync(path.join(root, ledger)), before);
});

test('拦截跨岗、跨版、未知编号、非法日期与目录穿越', (t) => {
  const { root, reg, write, packet } = fixture(t);
  for (const [patch, error] of [
    [{ items: [{ roleId: 'Alpha' }] }, /岗位不一致/], [{ roleId: 'none' }, /未登记/],
    [{ version: '1.0' }, /资料版本不一致/], [{ items: [{ version: '1.0' }] }, /记录版本不一致/],
    [{ batchId: '../other' }, /批次号/], [{ date: '2026-02-30' }, /日期/],
  ]) {
    assert.throws(() => receive(root, reg, write('test.json', { ...packet, ...patch }), 'stage'), error);
  }
  assert.equal(fs.existsSync(path.join(root, 'runtime')), false);
});

test('旧报告仅计线索表，坏批次隔离，旧报告必须明确核定版本才能签收', (t) => {
  const { root, reg, write } = fixture(t);
  const file = write('runtime/reports/demo-handoff.md', [
    '# r-a 待接收 · DEMO02 / B02 模拟来源', '2026-01-01，演示',
    '| 线索 | 备注 |', '|---|---|', '| A | 示例 |', '| B | 示例 |', '',
    '| 关键词 | 数量 |', '|---|---|', '| 其他 | 10 |',
  ].join('\n'));
  write('runtime/handoffs/bad.json', 'invalid');
  const result = scanHandoffs(root, reg);
  assert.equal(result.batches[0].count, 2);
  assert.equal(result.warnings.length, 1);
  assert.throws(() => receive(root, reg, file, 'ack'), /未标/);
  assert.throws(() => receive(root, reg, file, 'ack', '1.0'), /版本不一致/);
  assert.ok(receive(root, reg, file, 'ack', '2.0').acknowledged);
  assert.equal(scanHandoffs(root, reg).batches[0].version, '2.0');
});
