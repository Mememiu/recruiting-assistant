'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { collectLists, parseBrowserOutput } = require('../scripts/collect-lists');

test('two read-only channels preserve provenance and normalize visible fields', async () => {
  const searchCard = {
    name: '林**',
    detail: '31岁 3-5年 本科 20-30K·14薪',
    text: '公司：示例甲 ｜ 期望城市：深圳',
  };
  const calls = [];
  const result = await collectLists({ job: ' 示例岗位 ', keywords: ['销售', '销售', '渠道'] }, (channel, args) => {
    calls.push([channel, args]);
    if (args.keyword === '销售') {
      return {
        keyword: args.keyword,
        cards: [searchCard, { ...searchCard }, { ...searchCard, text: '公司：示例乙' }],
      };
    }
    if (args.keyword === '渠道') return { keyword: args.keyword, cards: [] };
    return {
      selectedJob: args.job,
      cards: [
        { name: '模拟候选人', geekId: 'fixture-1', salary: '面议', baseInfo: '应届生 / 硕士' },
        { name: '模拟候选人', geekId: 'fixture-1', salary: '面议' },
      ],
    };
  });

  assert.deepEqual(calls, [
    ['search', { keyword: '销售', mapping: true }],
    ['search', { keyword: '渠道', mapping: true }],
    ['recommend', { job: '示例岗位', exactJob: true }],
  ]);
  const [search, empty, recommended] = result.batches;
  assert.equal(search.samples.length, 2);
  assert.deepEqual(search.samples.map((card) => card.company), ['示例甲', '示例乙']);
  const sample = search.samples[0];
  assert.deepEqual(
    [sample.name, sample.expectedCity, sample.age, sample.experienceYears, sample.education, sample.salary],
    ['林**', '深圳', '31', '3-5年', '本科', '20-30K·14薪'],
  );
  assert.equal(empty.status, 'no-visible-samples');
  assert.equal(recommended.samples.length, 1);
  assert.equal(recommended.samples[0].company, null);
  assert.equal(recommended.samples[0].experienceYears, '应届生');
});

test('rejects a fallback recommendation and stops before further calls on a search error', async () => {
  const request = { job: '示例岗位', keywords: ['销售'] };
  await assert.rejects(collectLists(request, (channel, args) => channel === 'search'
    ? { keyword: args.keyword, cards: [] }
    : { selectedJob: '默认岗位', cards: [] }), /未确认选中指定岗位/);

  const calls = [];
  await assert.rejects(collectLists(request, (channel) => {
    calls.push(channel);
    return { loginRequired: true };
  }), /登录态不可用/);
  assert.deepEqual(calls, ['search']);
});

test('parses ego-browser JSON on either output stream', () => {
  assert.deepEqual(parseBrowserOutput('', '\n{\n  "cards": []\n}\n'), { cards: [] });
  assert.deepEqual(parseBrowserOutput('{"cards":[]}', 'notice'), { cards: [] });
  assert.throws(() => parseBrowserOutput('invalid', 'notice'), /未收到有效/);
});

function fixtureCard(name) {
  return {
    textContent: name,
    querySelector: (selector) => selector === '.name' ? { textContent: name } : null,
    querySelectorAll: () => [],
    getAttribute: () => null,
  };
}

async function mockRecommendation({ jobs, reloadCards }) {
  const scriptPath = path.resolve(__dirname, '../../../scripts/ego-browser/recommend.js');
  const source = fs.readFileSync(scriptPath, 'utf8').replace('__ARGS__', '{ job: "示例岗位", exactJob: true }');
  const label = { textContent: '默认岗位', click() {} };
  let cards = [fixtureCard('默认候选人')];
  const output = [];
  const selections = [];
  let closed = false;
  const frameDoc = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector.includes(".job-item.curr") ? [] : cards,
  };
  const document = {
    querySelector(selector) {
      if (selector.includes('iframe')) return { contentDocument: frameDoc };
      if (selector.includes('ui-dropmenu-label')) return label;
      return null;
    },
    querySelectorAll() {
      return jobs.map((name) => ({
        textContent: name,
        querySelector: () => null,
        click() {
          selections.push(name);
          label.textContent = name;
          if (reloadCards) cards = [fixtureCard('目标候选人')];
        },
      }));
    },
  };
  const page = {
    async goto() {},
    async waitForLoadState() {},
    async waitForSelector() {},
    async evaluate(fn, arg) { return fn(arg); },
    async waitForFunction(fn, arg) {
      if (!fn(arg)) throw new Error('mock timeout');
    },
  };
  const task = {
    page: () => page,
    async finish({ keep }) { closed = keep.length === 0; },
  };
  await vm.runInNewContext(`(async () => { ${source} })()`, {
    document,
    location: { href: 'https://example.invalid/recommend' },
    taskSpace: async () => task,
    console: { log: (text) => output.push(JSON.parse(text)) },
  });
  assert.equal(closed, true);
  return { data: output[0], selections };
}

test('browser adapter selects only the exact job and reads its refreshed sample', async () => {
  const result = await mockRecommendation({ jobs: ['示例岗位助理 _ 深圳 10-15K', '示例岗位 _ 深圳 20-30K'], reloadCards: true });
  assert.deepEqual(result.selections, ['示例岗位 _ 深圳 20-30K']);
  assert.equal(result.data.selectedJob, '示例岗位');
  assert.equal(result.data.cards[0].name, '目标候选人');
});

test('browser adapter rejects partial job names and old cards after a switch', async () => {
  const partial = await mockRecommendation({ jobs: ['示例岗位助理'], reloadCards: true });
  assert.deepEqual(partial.selections, []);
  assert.match(partial.data.error, /完全匹配/);

  const ambiguous = await mockRecommendation({ jobs: ['示例岗位', '示例岗位'], reloadCards: true });
  assert.deepEqual(ambiguous.selections, []);
  assert.match(ambiguous.data.error, /同名岗位/);

  const stale = await mockRecommendation({ jobs: ['示例岗位'], reloadCards: false });
  assert.match(stale.data.error, /切换岗位前/);
});

test('search adapter submits the keyword, reads the new cards, and closes its space', async () => {
  const scriptPath = path.resolve(__dirname, '../../../scripts/ego-browser/search.js');
  const source = fs.readFileSync(scriptPath, 'utf8').replace('__ARGS__', '{ keyword: "模拟关键词", mapping: true }');
  const input = { value: '旧搜索' };
  const resultText = '模拟卡片'.repeat(100);
  let cards = [fixtureCard('旧卡片')];
  let closed = false;
  const frameDoc = {
    querySelector(selector) {
      if (selector.endsWith('.search-input')) return input;
      return selector === '.geek-info-card' ? cards[0] : null;
    },
    querySelectorAll: () => cards,
  };
  const page = {
    async goto() {},
    async waitForLoadState() {},
    async waitForSelector() {},
    async fill(selector, text) {
      assert.equal(selector, 'loc=css:input.search-input');
      input.value = text;
    },
    async press(selector, key) {
      assert.equal(selector, 'loc=css:input.search-input');
      assert.equal(key, 'Enter');
      cards = [fixtureCard(resultText)];
    },
    async evaluate(fn, arg) { return fn(arg); },
    async waitForFunction(fn, arg) { assert.equal(fn(arg), true); },
  };
  const output = [];
  await vm.runInNewContext(`(async () => { ${source} })()`, {
    document: { querySelector: () => ({ contentDocument: frameDoc }) },
    location: { href: 'https://example.invalid/search' },
    taskSpace: async () => ({
      page: () => page,
      async finish({ keep }) { closed = keep.length === 0; },
    }),
    console: { log: (text) => output.push(JSON.parse(text)) },
  });
  assert.equal(closed, true);
  assert.equal(output[0].keyword, '模拟关键词');
  assert.equal(output[0].cards[0].text, resultText);
});

test('CLI and wrapper read fake ego-browser output end to end', () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapping-test-'));
  try {
    const binDir = path.join(dir, '.local', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'ego-browser'), String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(0, 'utf8');
const assignment = source.split('\n').find((line) => line.startsWith('const args = '));
const args = vm.runInNewContext(assignment + ' args');
if (args.mapping && args.keyword === '模拟关键词' && source.includes('recruit-search')) {
  process.stderr.write(JSON.stringify({ keyword: args.keyword, cards: [{ name: '某**', detail: '本科 15K' }] }));
} else if (args.exactJob && args.job === '模拟岗位' && source.includes('recruit-recommend')) {
  process.stdout.write(JSON.stringify({ selectedJob: args.job, cards: [] }));
} else {
  process.exitCode = 8;
}
`, { mode: 0o700 });
    const copy = path.join(dir, '.local', 'repo');
    const scripts = path.join(copy, 'skills/market-talent-mapping/scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.cpSync(path.resolve(__dirname, '../../../scripts/ego-browser'), path.join(copy, 'scripts/ego-browser'), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../scripts/collect-lists.js'), path.join(scripts, 'collect-lists.js'));
    require('../../../scripts/ego-browser/platform').assign(copy, 'BOSS直聘');
    const result = spawnSync(process.execPath, [
      path.join(scripts, 'collect-lists.js'), '模拟岗位', '模拟关键词',
    ], { env: { ...process.env, HOME: dir, TMPDIR: dir }, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    const { batches } = JSON.parse(result.stdout);
    assert.equal(batches[0].samples[0].salary, '15K');
    assert.equal(batches[1].status, 'no-visible-samples');
    assert.deepEqual(fs.readdirSync(dir), ['.local']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
