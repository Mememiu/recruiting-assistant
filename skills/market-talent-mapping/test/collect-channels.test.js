'use strict';

const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { collect } = require('../scripts/collect-channels');
const { readRoles, versionInfo } = require('../../../workbench/lib/roles');
const { backtest } = require('../../../workbench/lib/sourcing-input');

const script = fs.readFileSync(path.resolve(__dirname, '../../../scripts/ego-browser/liepin.js'), 'utf8');
const filters = { mode: '普通搜索', match: '包含全部关键词', sort: '智能排序', active: ['不限'], hidden: ['隐藏已查看'] };
const pages = [['a', 'b'], ['b', 'c']];
async function simulate(options = {}) {
  const args = { keyword: '测试词', pages: 2, ...options.args };
  const output = [], calls = [];
  let number = 0, finished = false;
  const input = { value: '' };
  const nav = { offsetWidth: 10, querySelector(selector) {
    if (selector.includes('active')) return { textContent: String(options.stuck ? 1 : number) };
    if (selector.includes('next')) return { matches: () => false, querySelector: () => null };
    return null;
  } };
  const document = {
    body: { get innerText() {
      return options.wall || '普通搜索 包含全部关键词 智能排序 ' + (!number ? '' : options.empty ? '共有 0 份简历' : '共有 3 份简历');
    } },
    querySelector(sel) {
      if (sel.startsWith('input')) return input;
      if (sel.includes('pagination')) return number ? nav : null;
    },
    querySelectorAll(sel) {
      if (sel.includes('pagination')) return number ? [nav] : [];
      if (sel === 'label') return [{ innerText: '隐藏已查看', querySelector: () => true }];
      if (sel.includes('filter-item')) return [{ offsetWidth: 1, innerText: options.drift && number === 2 ? '变更' : '不限' }];
      if (sel.startsWith('li[') && number && !options.empty) {
        return pages[options.repeat ? 0 : number - 1].map((id) => ({
          dataset: { resumeidencode: id }, offsetWidth: 70,
          querySelector: (css) => css === '.work-item-compname' ? { title: '虚构公司' } : null,
        }));
      }
      return [];
    },
  };
  const page = {
    async goto(url) { assert.equal(url, 'https://lpt.liepin.com/search'); },
    async waitForSelector() {},
    async evaluate(fn, arg) { return fn(arg); },
    async fill(_, value) { input.value = value; },
    async click(sel) {
      calls.push(sel);
      if (sel === 'loc=role:button[name="搜索"]') number = 1;
      else if (sel.includes('pagination-next')) number++;
      else throw new Error('unexpected action');
      if (options.changed) input.value = '错误词';
    },
    async waitForFunction(fn, arg) { if (!fn(arg)) throw new Error('mock timeout'); },
  };
  await vm.runInNewContext('(async()=>{' + script + '})()', {
    taskSpace: async () => ({ page: () => page, finish: async ({ keep }) => { finished = !keep.length; } }),
    __ARGS__: args, document, location: { hostname: 'lpt.liepin.com', href: 'https://lpt.liepin.com/search' },
    console: { log: (v) => output.push(JSON.parse(v)) },
  });
  assert.ok(finished);
  assert.equal(output.length, 1);
  return { data: output[0], calls };
}

test('猎聘脚本仅执行搜索与翻页，核对筛选、稳定 ID 和跨页重叠', async () => {
  const { data, calls } = await simulate();
  assert.equal(calls.length, 2);
  assert.deepEqual(data.filters, filters);
  assert.deepEqual(data.pages.map((p) => p.cards.map((c) => c.platformId)), pages);
  assert.equal(data.pages[0].cards[0].company, '虚构公司');
  assert.equal(data.hits, 3);
});

test('仅登录检查不提交，登录失效和验证提示均停止', async () => {
  for (const [wall, state] of [['扫码登录', 'login-required'], ['安全验证', 'verification'], ['', 'ready']]) {
    const result = await simulate({ wall, args: { checkOnly: true } });
    assert.deepEqual(result.data, { state });
    assert.deepEqual(result.calls, []);
    if (wall) assert.equal((await simulate({ wall })).calls.length, 0);
  }
});

test('拒收错误词、旧页、页码未变、筛选漂移和条件不匹配，明确零条可返回', async () => {
  for (const opts of [{ changed: true }, { repeat: true }, { stuck: true }, { drift: true }, { args: { expectedFilters: { active: ['指定项'] } } }]) {
    assert.ok((await simulate(opts)).data.error);
  }
  const { data, calls } = await simulate({ empty: true });
  assert.equal(data.hits, 0);
  assert.equal(calls.length, 1);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  fs.mkdirSync(path.join(root, '01-jd/_internal'), { recursive: true });
  write('CONTEXT.md', '## 三、规则\n### DEMO1 甲\n规则\n## 四、岗位\n|甲|A|已开放|01-jd/a.md|01-jd/_internal/a.md|DEMO1|Alias|v1|\n');
  write('01-jd/a.md', 'JD');
  write('01-jd/_internal/a.md', 'notes');
  const reg = readRoles(root);
  versionInfo(root, reg.context, reg.roles[0], true);
  const plan = { roleId: 'DEMO1', version: 'v1', batchId: 'sim-1', simulation: true, date: '2026-01-02',
    requests: [
      { channel: 'search', platform: '猎聘', keyword: '测试词', pages: 2, expectedFilters: filters },
      { channel: 'search', platform: 'BOSS', keyword: '示例', mock: { keyword: '示例', cards: [{ name: '虚构', geekId: 'x' }] } },
      { channel: 'recommend', platform: 'BOSS', mock: { selectedJob: '甲', cards: [{ name: '虚构', geekId: 'x' }] } },
    ] };
  return { root, write, plan };
}

test('双平台从浏览器模拟结果到同格式交接、回测与离线重放，无正式输出', async (t) => {
  const { root, plan, write } = fixture(t);
  plan.requests[0].mock = (await simulate()).data;
  for (const r of plan.requests) {
    const cards = r.mock.pages?.flatMap((p) => p.cards) || r.mock.cards;
    for (const c of cards) {
      c.verifiedPersonId = c.platformId || 'a';
      c.outcome = 'ready';
    }
  }
  write('base.json', JSON.stringify({ ...plan, asOf: '2026-01-01', scope: '模拟', items: [], complete: true }));
  const opts = { simulation: true, baseline: 'base.json' };
  const { packet, report } = await collect(root, 'Alias', plan, opts, () => assert.fail('不应启动浏览器'));
  assert.equal(packet.items.length, 6);
  assert.deepEqual(Object.keys(packet.items[0]), Object.keys(packet.items[5]));
  assert.equal(report.analysis.totals.identities, 3);
  assert.equal(report.analysis.totals.newReady, 3);
  assert.equal(report.analysis.runs[0].duplicates, 1);
  assert.doesNotMatch(JSON.stringify(report), /虚构/);
  write('packet.json', JSON.stringify(packet));
  assert.deepEqual(backtest(root, '甲', ['packet.json'], opts), report);
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
  assert.ok(!fs.existsSync(path.join(root, '02-sourcing')));
});

test('模式、岗位、版本、非法入口在任何浏览器动作前校验', async (t) => {
  const { root, plan } = fixture(t);
  let calls = 0;
  const run = (patch, opts = { simulation: true }) => collect(root, '甲', { ...plan, ...patch }, opts, () => { calls++; });
  await assert.rejects(run({}, {}), /显式/);
  await assert.rejects(run({}, { live: true }), /显式/);
  await assert.rejects(run({ version: 'v2' }), /版本|资料版/);
  await assert.rejects(run({ roleId: 'other' }), /岗位/);
  await assert.rejects(run({ simulation: false, requests: [{ platform: 'BOSS', channel: 'greet' }] }, { live: true }), /入口/);
  assert.equal(calls, 0);
});

test('模拟注入实页接口只发受限参数，列表字段不能授予结果或统一编号', async (t) => {
  const { root, plan } = fixture(t);
  const data = (await simulate()).data;
  data.pages[0].cards[0].outcome = 'ready';
  data.pages[0].cards[0].verifiedPersonId = 'untrusted';
  const responses = [data];
  plan.requests = [plan.requests[0]];
  plan.aiPlatform = '猎聘';
  require('../../../scripts/ego-browser/platform').assign(root, '猎聘');
  const calls = [];
  const stub = (name, args) => { calls.push([name, args]); return responses.shift(); };
  for (const r of plan.requests) delete r.mock;
  plan.simulation = false;
  const { packet, report } = await collect(root, '甲', plan, { live: true }, stub);
  assert.deepEqual(calls.map(([name]) => name), ['liepin']);
  assert.equal(calls[0][1].keyword, '测试词');
  assert.ok(packet.items.every((i) => i.outcome === 'pending' && !i.verifiedPersonId));
  assert.equal(report.analysis.totals.newReady, null);
});

test('全空批次只接受明确零命中且兼容回测，不容许错岗推荐', async (t) => {
  const { root, plan } = fixture(t);
  plan.requests[0].mock = (await simulate({ empty: true })).data;
  plan.requests[1].mock.cards = [];
  plan.requests[2].mock.cards = [];
  const run = () => collect(root, '甲', plan, { simulation: true });
  await assert.rejects(run(), /明确零结果/);
  plan.requests[1].mock.empty = plan.requests[2].mock.empty = true;
  plan.requests[2].mock.selectedJob = '甲助理';
  await assert.rejects(run(), /实选岗位/);
  plan.requests[2].mock.selectedJob = '甲';
  const { report } = await run();
  assert.equal(report.analysis.totals.viewed, 0);
});

const ownership = require('../../../scripts/ego-browser/platform');

test('分工默认关闭，旧入口、登录检查、暂停和并发切换同样隔离', (t) => {
  const { root } = fixture(t);
  assert.throws(() => ownership.guard(root, 'liepin'), /隔离/);
  ownership.assign(root, '猎聘');
  for (const action of ['search','recommend','unread','greet','unknown']) {
    assert.throws(() => ownership.guard(root, action), /隔离/);
  }
  assert.equal(ownership.guard(root, 'liepin').hr, 'BOSS直聘');
  ownership.assign(root, 'BOSS直聘', 'paused');
  assert.throws(() => ownership.guard(root, 'liepin'), /隔离/);
  assert.equal(ownership.guard(root, 'search').paused, '猎聘');
  const lock = path.join(root, 'runtime/platform-assignment.json.lock');
  fs.mkdirSync(lock);
  assert.throws(() => ownership.assign(root, '猎聘'), /切换/);
  fs.rmdirSync(lock);
  ownership.assign(root, 'off');
  assert.equal(ownership.status(root).ai, null);
});

test('人工平台混入任务末尾也要在首次操作前拒绝，切换分工后停止', async (t) => {
  const { root, plan } = fixture(t);
  plan.simulation = false;
  plan.aiPlatform = 'BOSS';
  ownership.assign(root, 'BOSS直聘');
  const [lp, search, rec] = plan.requests;
  const response = search.mock;
  plan.requests = [search, rec, lp];
  for (const r of plan.requests) delete r.mock;
  let calls = 0;
  const run = () => collect(root, '甲', plan, { live: true }, () => {
    calls++;
    ownership.assign(root, '猎聘');
    return response;
  });
  await assert.rejects(run(), /隔离/);
  assert.equal(calls, 0);
  plan.requests.pop();
  await assert.rejects(run(), /隔离|分工/);
  assert.equal(calls, 1);
});

test('HR 交接与 AI 命中同一人，去重保留来源、已联系和暂停提醒，重复投递不重复统计', async (t) => {
  const { root, plan, write } = fixture(t);
  plan.aiPlatform = 'BOSS';
  plan.requests = [plan.requests[1]];
  Object.assign(plan.requests[0].mock.cards[0], { verifiedPersonId: 'one', outcome: 'ready' });
  const manual = { simulation: true, operator: 'hr', source: '手工', roleId: 'DEMO1', batchId: 'hr1',
    version: 'v1', type: 'leads', date: plan.date,
    runs: [{ platform: '猎聘', runId: 'H1', channel: 'other', viewed: 1 }],
    items: [{ runId: 'H1', platformId: 'yy', verifiedPersonId: 'one', outcome: 'ready', contacted: true,
      resumeRef: 'private.pdf', profileUrl: 'https://example.invalid/test' }] };
  const run = (patch = {}) => {
    write('manual.json', JSON.stringify({ ...manual, ...patch }));
    return collect(root, 'Alias', plan, { simulation: true, manual: ['manual.json','manual.json'] },
      () => assert.fail('不应访问平台'));
  };
  const { report, packet } = await run();
  const { collaboration, totals, people } = report.analysis;
  assert.deepEqual([totals.recorded, totals.identities, collaboration.overlap, collaboration.contacted, collaboration.hold], [2,1,1,1,1]);
  assert.deepEqual(people[0].operators, ['hr','ai']);
  assert.doesNotMatch(JSON.stringify(report), /private.pdf|example.invalid/);
  assert.equal(packet.operator, 'ai');
  assert.equal(packet.items.length, 1);
  await assert.rejects(run({ operator: 'ai' }), /人工交接/);
  await assert.rejects(run({ simulation: false }), /人工交接/);
  await assert.rejects(run({ version: 'old' }), /人工交接/);
  await assert.rejects(run({ runs: [{ ...manual.runs[0], platform: 'BOSS' }] }), /人工平台/);
  await assert.rejects(run({ items: [{ ...manual.items[0], operator: 'ai' }] }), /来源冲突/);
  plan.other = 'paused';
  await assert.rejects(run(), /暂停/);
  assert.ok(!fs.existsSync(path.join(root, 'runtime')));
});
