#!/usr/bin/env node
'use strict';

// Stage 3: a read-only list plan, projected to the existing recruit-import contract.
const fs = require('node:fs');
const path = require('node:path');
const { guard, split, status } = require('../../../scripts/ego-browser/platform');
const { forAnalysis } = require('../../../workbench/lib/handoffs');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { readRoles, versionInfo } = require('../../../workbench/lib/roles');
const { clean, platformKey } = require('../../../workbench/lib/sourcing-backtest');
const { backtest } = require('../../../workbench/lib/sourcing-input');
const { display } = require('../../recruit-import/scripts/backtest');
const { runBrowser, toSample } = require('./collect-lists');

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function requestFor(spec, role, simulation) {
  check(spec && typeof spec === 'object' && !('roleId' in spec) && !('version' in spec) && !('job' in spec),
    '入口统一使用计划岗位，不能覆盖');
  check(simulation ? !!spec.mock : !('mock' in spec), '模拟与实页输入不能混用');
  const platform = platformKey(spec.platform);
  const liepin = platform === '猎聘';
  const channel = spec.channel;
  const keyword = clean(spec.keyword);
  const pages = spec.pages ?? 1;
  check(liepin || platform === 'BOSS直聘', '不支持的平台');
  check(channel === 'search' ? keyword : !liepin && channel === 'recommend' && !keyword, '不支持的入口或关键词');
  check(Number.isSafeInteger(pages) && pages >= 1 && (liepin || pages === 1), '仅猎聘搜索支持多页');
  if (spec.expectedFilters !== undefined) {
    check(liepin && spec.expectedFilters && typeof spec.expectedFilters === 'object'
      && Object.keys(spec.expectedFilters).every((k) => ['mode','match','sort','active','hidden'].includes(k)), '无效的筛选核对计划');
  }
  const args = liepin ? { keyword, pages, expectedFilters: spec.expectedFilters }
    : channel === 'search' ? { keyword, mapping: true } : { job: role.name, exactJob: true };
  return { platform, channel, keyword, pages, script: liepin ? 'liepin' : channel, args, mock: spec.mock };
}

function normalize(req, data, runId, simulation) {
  const { platform, channel, args, keyword } = req;
  const liepin = platform === '猎聘';
  check(data && !data.loginWall && !data.loginRequired && !data.error, data?.error || '登录态不可用');
  if (channel === 'search') check(clean(data.keyword) === keyword, '未核对到计划搜索词');
  else check(clean(data.selectedJob) === args.job, 'BOSS 实选岗位与计划不符');
  const pages = liepin ? data.pages : [{ page: 1, cards: data.cards }];
  let filters = '';
  if (liepin) {
    check(data.state === 'ready', '猎聘未确认登录态');
    check(Array.isArray(pages) && pages.length && pages.length <= req.pages, '猎聘缺少有效分页');
    const f = data.filters;
    check(f?.mode === '普通搜索' && f.match === '包含全部关键词' && Array.isArray(f.hidden)
      && Array.isArray(f.active), '猎聘搜索条件不完整');
    check(Object.entries(args.expectedFilters || {}).every(([k, v]) => isDeepStrictEqual(f[k], v)), '筛选条件与计划不符');
    if (data.hits !== 0) check(f.sort === '智能排序' && f.hidden.length, '猎聘排序或隐藏条件未核实');
    filters = [f.mode, f.match, f.sort, ...f.active, ...f.hidden].filter(Boolean).join(' · ');
  }
  const items = [];
  const signatures = new Set();
  for (const [i, page] of pages.entries()) {
    check(page?.page === i + 1 && Array.isArray(page.cards), '页码不连续或卡片缺失');
    check(page.cards.length || (pages.length === 1 && (data.hits === 0 || (data.hits == null && data.empty === true))), '页面为空但无明确零结果');
    check(page.cards.every((c) => c && typeof c === 'object' && !Array.isArray(c)), '卡片格式无效');
    const signature = JSON.stringify(page.cards.map((c) => clean(c.platformId)).sort());
    check(!signatures.has(signature), '出现重复页');
    signatures.add(signature);
    for (const [j, card] of page.cards.entries()) {
      const sample = liepin ? card : toSample(card, channel);
      const platformId = clean(sample.platformId) || null;
      if (liepin) check(platformId, '猎聘卡片缺少稳定 ID');
      const item = {
        runId, page: page.page, rank: j + 1, platformId, name: clean(sample.name) || null,
        company: clean(sample.company) || null, position: clean(sample.position) || null,
        location: clean(sample.location) || null, expectedCity: clean(sample.expectedCity) || null,
        education: clean(sample.education) || null, salary: clean(sample.salary) || null,
        experienceYears: clean(sample.experienceYears) || null, expectation: clean(sample.expectation) || null,
        outcome: 'pending',
      };
      // Live list cards cannot assert a verdict or bind IDs across employers' platforms.
      if (simulation) {
        item.outcome = card.outcome ?? 'pending';
        item.verifiedPersonId = card.verifiedPersonId ?? null;
      }
      items.push(item);
    }
  }
  if (items.length) check(!data.empty && data.hits !== 0, '列表与命中数不符');
  if (pages.length < req.pages) {
    check(data.hits === new Set(items.map((r) => r.platformId)).size, '翻页提前结束，未覆盖计划范围');
  }
  return { run: { runId, platform, channel, keyword: keyword || null, filters, pages: pages.length,
    hits: items.length ? data.hits ?? null : 0, viewed: items.length }, items };
}

async function collect(root, label, plan, options, browser = runBrowser) {
  const registry = readRoles(root);
  const role = registry.resolve(label);
  check(role?.id && typeof plan.roleId === 'string' && registry.resolve(plan.roleId) === role
    && role.version === plan.version && versionInfo(root, registry.context, role) === '已核对', '岗位或资料版未核对通过');
  const simulation = options.simulation === true;
  check(simulation !== (options.live === true) && plan.simulation === simulation, '必须显式选择 --simulation 或 --live 并与计划一致');
  check(simulation || /^(已开放|开放中|在招)/.test(role.status), '开放状态未确认，禁止实页取数');
  check(typeof plan.batchId === 'string' && /^[\w-]{1,120}$/.test(plan.batchId), '批次号无效');
  check(Array.isArray(plan.requests) && plan.requests.length, '缺少取数计划');
  const requests = plan.requests.map((r) => requestFor(r, role, simulation));
  const manual = options.manual || [];
  // Older mock plans may replay multiple platforms offline. No live fallback.
  const assignment = simulation
    ? (plan.aiPlatform ? split(platformKey(plan.aiPlatform), plan.other) : null)
    : status(root);
  if (!simulation || manual.length || assignment) {
    check(assignment?.ai && platformKey(plan.aiPlatform) === assignment.ai, '计划和 AI 平台分工不一致');
    check(!plan.other || isDeepStrictEqual(assignment, split(assignment.ai, plan.other)), '人工平台分工不一致');
    check(requests.every((req) => req.platform === assignment.ai), '平台隔离：计划包含非 AI 平台');
    check(!manual.length || assignment.hr, '另一平台暂停，不能接入人工批次');
  }
  // Freeze the checked local data before any browser work. Never navigate to supplied links.
  const manualPackets = manual.map((file) => {
    const { batch, data } = forAnalysis(root, registry, path.resolve(root, file));
    check(data?.operator === 'hr' && batch.type === 'leads' && batch.roleId === role.id && !batch.issues.length
      && batch.batchId !== plan.batchId && (data.simulation ?? false) === simulation, '人工交接来源、岗位、版本、模式或批次号不符');
    check(Array.isArray(data.runs) && data.runs.every((run) => platformKey(run.platform) === assignment.hr), '人工平台不符');
    return data;
  });
  if (manualPackets.length) backtest(root, role.id, [], { simulation, manualPackets });
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const packet = { batchId: plan.batchId, roleId: role.id, version: role.version, type: 'leads',
    simulation, operator: 'ai', date: simulation ? plan.date : date, source: simulation ? 'AI 模拟' : 'ego-browser 列表', runs: [], items: [] };
  for (const [i, req] of requests.entries()) {
    if (!simulation) check(isDeepStrictEqual(guard(root, req.script), assignment), '平台分工已变更');
    const data = simulation ? req.mock : await browser(req.script, req.args);
    const { run, items } = normalize(req, data, 'T' + (i + 1), simulation);
    packet.runs.push(run);
    packet.items.push(...items);
  }
  const report = backtest(root, role.id, [], { simulation, packet, manualPackets, baseline: options.baseline, history: options.history });
  return { packet, report };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    simulation: { type: 'boolean' }, live: { type: 'boolean' }, packet: { type: 'boolean' },
    manual: { type: 'string', multiple: true }, json: { type: 'boolean' }, baseline: { type: 'string' }, history: { type: 'string', multiple: true }, help: { type: 'boolean' },
  } });
  const usage = 'collect-channels.js <岗位> <计划.json> (--simulation | --live) [--manual 人工交接.json] [--history 历史.json] [--baseline 基线.json] [--json | --packet]';
  if (values.help) return console.log(usage);
  check(positionals.length === 2 && !(values.json && values.packet), usage);
  const [label, file] = positionals;
  let plan;
  try { plan = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('无法读取计划 JSON'); }
  const { packet, report } = await collect(process.cwd(), label, plan, values);
  if (values.packet) console.log(JSON.stringify(packet, null, 2));
  else if (values.json) console.log(JSON.stringify(report, null, 2));
  else console.log(display(report));
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { collect };
