'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readRoles, versionInfo, rowsOf } = require('./roles');
const { scanHandoffs, forAnalysis } = require('./handoffs');
const { parseCSV } = require('./ledger');
const { clean, platformKey, evaluate } = require('./sourcing-backtest');

function assert(ok, msg) {
  if (!ok) throw new Error(msg);
}

function csv(file, columns) {
  const [head, ...body] = parseCSV(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  assert(head && head.length === new Set(head).size && columns.every((key) => head.includes(key))
    && body.every((row) => row.length === head.length), 'CSV 列不完整或重复');
  return body.map((row) => Object.fromEntries(head.map((key, i) => [key, row[i].trim()])));
}

function count(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  assert(Number.isSafeInteger(value) && value >= 0, '计数应为非负整数或留空');
  return value;
}

function summary(row) {
  const hits = count(row.hits), viewed = count(row.viewed), details = count(row.details);
  const qualified = count(row.qualified), reportedNew = count(row.reportedNew);
  assert(clean(row.keyword), '缺少搜索词');
  assert(!(hits != null && viewed > hits) && !(viewed != null && (details > viewed || qualified > viewed || reportedNew > viewed))
    && !(qualified != null && reportedNew > qualified), '汇总数字互相矛盾');
  return { date: clean(row.date), platform: platformKey(row.platform), keyword: clean(row.keyword),
    filters: clean(row.filters), hits, viewed, details, qualified, reportedNew, newReady: null };
}

// CSV exports have no reliable role/version binding or person-level keys.
// Their reported figures remain separate from the recomputed metrics.
function summaryCSV(file) {
  return csv(file, ['日期', '平台', '实际搜索词', '筛选条件', '命中数', '查看数', '符合初筛数', '去重后新增可初聊人数'])
    .map((r) => summary({ date: r.日期, platform: r.平台, keyword: r.实际搜索词, filters: r.筛选条件,
      hits: r.命中数, viewed: r.查看数, qualified: r.符合初筛数, reportedNew: r.去重后新增可初聊人数 }));
}

function legacyReport(file, batch) {
  const text = fs.readFileSync(file, 'utf8');
  assert(createHash('sha256').update(text).digest('hex') === batch.hash, '读取期间旧报告发生变化');
  const table = text.match(/^\|\s*搜索词\s*\|\s*命中\s*\|\s*卡片\s*\/\s*详情\s*\|.*(?:\r?\n\|.*)+/m);
  const samples = text.match(/原抽样\s*(\d+)\s*张卡片、\s*(\d+)\s*位去重人选、\s*(\d+)\s*份详情/);
  const rows = table ? rowsOf(table[0]).slice(1).map(([keyword, hits, pair]) => {
    const match = pair?.match(/^(\d+)\s*\/\s*(\d+)$/);
    assert(match, '旧报告查看数或详情数异常');
    return summary({ date: batch.date, platform: batch.source.includes('猎聘') ? '猎聘' : batch.source,
      keyword, hits, viewed: match[1], details: match[2] });
  }) : [];
  const sample = samples ? { cards: +samples[1], distinct: +samples[2], details: +samples[3] } : null;
  if (sample && rows.length) {
    assert(sample.cards === rows.reduce((n, r) => n + r.viewed, 0) && sample.distinct <= sample.cards
      && sample.details === rows.reduce((n, r) => n + r.details, 0), '旧报告抽样总数不一致');
  }
  return { rows, sample };
}

function packetRuns(batch, data) {
  assert(Array.isArray(data.runs) && data.runs.length, '逐人回测需提供 runs 搜索记录');
  const operator = data.operator ?? 'unknown';
  assert(['ai', 'hr', 'unknown', 'other'].includes(operator), '无效的寻访来源');
  const index = new Map();
  for (const run of data.runs) {
    assert(run && typeof run === 'object' && !('roleId' in run) && !('version' in run), '入口的岗位和版本应统一由批次指定');
    const id = run?.runId;
    assert(typeof id === 'string' && /^[\w-]+$/.test(id) && !index.has(id), 'runId 无效或重复');
    assert(run.operator === undefined || run.operator === operator, '入口来源冲突');
    const channel = clean(run.channel);
    assert(['search', 'recommend', 'inbox', 'referral', 'other'].includes(channel)
      && (channel !== 'search' || clean(run.keyword)), '缺少有效入口或实际搜索词');
    const hits = count(run.hits), viewed = count(run.viewed), details = count(run.details);
    assert(viewed != null && (details == null || details <= viewed), '查看数缺失或计数矛盾');
    index.set(id, {
      operator, key: batch.batchId + '/' + id, date: batch.date, platform: platformKey(run.platform),
      channel, keyword: channel === 'search' ? clean(run.keyword) : null,
      filters: clean(run.filters), hits, viewed, details, gap: clean(run.gap), records: [],
    });
  }
  data.items.forEach((item, i) => {
    assert(item.operator === undefined || item.operator === operator, '记录来源冲突');
    assert(item.contacted === undefined || typeof item.contacted === 'boolean', '联系标记须为布尔值');
    const run = index.get(item.runId);
    assert(run && (!item.platform || platformKey(item.platform) === run.platform)
      && (!item.keyword || clean(item.keyword) === run.keyword)
      && (!item.channel || item.channel === run.channel), '记录与搜索入口不符');
    run.records.push({ ...item, ref: batch.batchId + '#' + (i + 1) });
    assert(run.records.length <= run.viewed, '明细超过查看数');
  });
  for (const run of index.values()) {
    const ids = run.records.map((r) => r.platformId).filter(Boolean);
    const duplicates = ids.length - new Set(ids).size;
    assert(run.hits == null || run.viewed - duplicates <= run.hits, '查看数与命中数矛盾');
  }
  return [...index.values()];
}

function readHistory(root, registry, role, options, start) {
  const history = [];
  const coverage = { confirmed: false, ledger: options.simulation ? '模拟隔离' : '未找到', ledgerRows: 0, priorRows: 0 };
  let baseline;
  const links = new Map();
  if (options.baseline) {
    try { baseline = JSON.parse(fs.readFileSync(path.resolve(root, options.baseline), 'utf8')); }
    catch { throw new Error('无法读取基线 JSON'); }
    assert(typeof baseline?.roleId === 'string' && registry.resolve(baseline.roleId) === role && baseline.version === role.version, '基线岗位或版本不匹配');
    assert((baseline.simulation ?? false) === !!options.simulation, '模拟基线与实际资料不能混用');
    assert(baseline.links === undefined || (Array.isArray(baseline.links)
      && baseline.links.every((link) => link && typeof link === 'object'
        && (!('roleId' in link) || (typeof link.roleId === 'string' && registry.resolve(link.roleId) === role)))), '人工关联未按岗位隔离');
    assert(Array.isArray(baseline.items) && clean(baseline.scope), '缺少历史覆盖范围或明细');
    const date = baseline.asOf;
    assert(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().slice(0, 10) === date && start && date <= start, '基线日期无效或晚于首批数据');
    assert(baseline.complete === true || baseline.complete === false, '基线需声明历史是否完整');
    coverage.scope = clean(baseline.scope);
    coverage.asOf = date;
    coverage.confirmed = baseline.complete === true;
    baseline.items.forEach((item, i) => {
      assert(item && typeof item === 'object' && !Array.isArray(item)
        && (!('roleId' in item) || (typeof item.roleId === 'string' && registry.resolve(item.roleId) === role)), '历史记录岗位不匹配');
      assert(!item.platformId || clean(item.platform), '历史平台标识缺少平台名');
      if (item.ledgerId != null) {
        assert(clean(item.ledgerId) && !links.has(item.ledgerId), '台账关联序号无效或重复');
        links.set(item.ledgerId, item);
      } else history.push({ ...item, ref: 'history#' + (i + 1), status: undefined });
    });
    coverage.priorRows = history.length;
  }
  const ledger = path.join(root, '02-sourcing', 'dedup-ledger.csv');
  if (!options.simulation && fs.existsSync(ledger)) {
    const entries = csv(ledger, ['序号', '应聘岗位', '姓名', '状态']);
    coverage.ledger = '只读';
    const ids = new Set();
    entries.forEach((row, i) => {
      const registered = registry.resolve(row.应聘岗位);
      if (!registered) coverage.confirmed = false;
      if (registered !== role) return;
      const id = row.序号;
      assert(id && !ids.has(id), '同岗台账序号重复或缺失');
      ids.add(id);
      const link = links.get(id);
      if (link) links.delete(id);
      const platform = row.平台 || link?.platform;
      assert(!row.平台候选人ID || row.平台, '台账稳定标识缺少平台');
      assert(!(link?.platform && row.平台 && platformKey(link.platform) !== platformKey(row.平台))
        && !(link?.platformId && row.平台候选人ID && link.platformId !== row.平台候选人ID)
        && !(link?.verifiedPersonId && row.统一候选人编号 && link.verifiedPersonId !== row.统一候选人编号), '台账与基线身份冲突');
      history.push({ ref: 'ledger#' + (i + 1), name: row.姓名, status: row.状态, platform,
        platformId: row.平台候选人ID || link?.platformId, verifiedPersonId: row.统一候选人编号 || link?.verifiedPersonId });
      coverage.ledgerRows++;
    });
  }
  if (!options.simulation && coverage.ledger === '未找到') coverage.confirmed = false;
  assert(!links.size, '基线引用的同岗台账序号不存在');
  return { history, coverage, verifiedLinks: baseline?.links };
}

function backtest(root, label, files = [], options = {}) {
  const registry = readRoles(root);
  const role = registry.resolve(label);
  assert(role?.id, '请指定已登记的岗位');
  assert(versionInfo(root, registry.context, role) === '已核对', '请先核对当前岗位资料版');
  const warnings = [], sources = [], summaries = [], runs = [];
  const seen = new Map();
  let incomplete = false;
  const packets = [...(options.manualPackets || []), ...(options.packet ? [options.packet] : [])];
  if (!packets.length && !files.length) {
    assert(!options.simulation, '模拟模式须指定模拟文件');
    const inbox = scanHandoffs(root, registry);
    warnings.push(...inbox.warnings);
    incomplete = inbox.warnings.length > 0;
    files = inbox.batches.filter((b) => b.roleId === role.id && !b.acknowledged && b.type !== 'materials').map((b) => b.file);
  }
  const inputs = [...new Set(files.map((f) => path.resolve(root, f)))].map((file) => [file]);
  for (const packet of packets) inputs.push([path.join(root, 'runtime', 'collected.json'), JSON.stringify(packet)]);
  for (const [input, raw] of inputs) {
    if (/\.csv$/i.test(input)) {
      assert(!options.simulation, 'CSV 无模拟标志，仅支持单独汇总预览');
      summaries.push({ kind: 'CSV', version: null, rows: summaryCSV(input) });
      warnings.push('CSV 无岗位和版本绑定，需人工核对归属。仅展示来源方汇总。');
      continue;
    }
    const { batch, data } = forAnalysis(root, registry, input, raw);
    assert(batch.roleId === role.id, '交接岗位与所选岗位不一致');
    assert((data?.simulation ?? false) === !!options.simulation, '模拟批次与实际资料不能混用');
    if (seen.has(batch.batchId)) {
      assert(seen.get(batch.batchId) === batch.hash, '同号批次内容不同');
      continue;
    }
    seen.set(batch.batchId, batch.hash);
    sources.push({ operator: data?.operator ?? 'unknown', batchId: batch.batchId, source: batch.source, date: batch.date, acknowledged: batch.acknowledged });
    if (!data) {
      summaries.push({ kind: '旧报告', batchId: batch.batchId, version: batch.version, leads: batch.count, ...legacyReport(input, batch) });
      warnings.push(...batch.issues, '旧报告仅复核汇总，不推算可初聊或跨轮新增。');
      continue;
    }
    assert(!batch.issues.length, batch.issues.join('，'));
    if (batch.type === 'keywords') {
      if (data.items.some((item) => !clean(item.platform))) {
        warnings.push('关键词计划未标平台，无法回测。请提供已执行的记录。');
        continue;
      }
      summaries.push({ kind: '关键词汇总', batchId: batch.batchId, version: batch.version,
        rows: data.items.map((item) => summary({ ...item, date: batch.date })) });
    } else {
      assert(batch.type === 'leads', '仅支持线索与关键词批次');
      runs.push(...packetRuns(batch, data));
    }
  }
  runs.sort((a, b) => a.date.localeCompare(b.date));
  const { history, coverage, verifiedLinks } = readHistory(root, registry, role, options, runs[0]?.date);
  // Past packets are observations only. They cannot certify full coverage or carry verdicts into this run.
  for (const file of options.history || []) {
    const { batch, data } = forAnalysis(root, registry, path.resolve(root, file));
    assert(batch.roleId === role.id && data && batch.type === 'leads' && !batch.issues.length,
      '历史批次岗位、版本或类型不符');
    assert((data.simulation ?? false) === !!options.simulation, '模拟历史与实际资料不能混用');
    assert(runs.length && batch.date <= runs[0].date, '历史批次晚于首批数据');
    assert(!seen.has(batch.batchId), '历史批次与已选批次重复');
    seen.set(batch.batchId, batch.hash);
    for (const run of packetRuns(batch, data)) {
      if (run.records.length !== run.viewed) incomplete = true;
      for (const row of run.records) {
        history.push({ ...row, platform: run.platform, status: undefined });
        coverage.priorRows++;
      }
    }
  }
  if (incomplete) coverage.confirmed = false;
  return { roleId: role.id, version: role.version, simulation: !!options.simulation,
    sources, summaries, warnings, analysis: runs.length ? evaluate(runs, history, coverage, verifiedLinks) : null, coverage };
}

module.exports = { backtest };
