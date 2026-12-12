#!/usr/bin/env node
'use strict';

const { parseArgs } = require('node:util');
const { readRoles, versionInfo } = require('../../../workbench/lib/roles');
const { backtest } = require('../../../workbench/lib/sourcing-input');

const usage = 'node skills/recruit-import/scripts/backtest.js <岗位> [交接文件 ...] [--history 往轮交接.json] [--baseline 同岗历史.json] [--simulation] [--json] 或 <岗位> --template';

function template(root, label) {
  const registry = readRoles(root);
  const role = registry.resolve(label);
  if (!role?.id || versionInfo(root, registry.context, role) !== '已核对') throw new Error('请先核对岗位与资料版');
  return {
    roleId: role.id, version: role.version, type: 'leads', batchId: '', source: '', date: '',
    runs: [{ runId: 'T1', platform: '', channel: 'search', keyword: '', filters: '', hits: null, viewed: null }],
    items: [{ runId: 'T1', platformId: '', verifiedPersonId: '', outcome: 'pending' }],
  };
}
const number = (value) => value ?? '—';
const percent = (value) => value == null ? '—' : (value * 100).toFixed(1) + '%';

function display(result) {
  const { roleId, version, simulation, summaries, analysis, coverage } = result;
  const lines = [
    [simulation ? '模拟数据' : '本地只读', roleId, '资料版 ' + version, '未写台账'].join(' · '),
    '同岗历史 · ' + coverage.ledger + ' · 台账 ' + coverage.ledgerRows + ' 行 · 补充历史 ' + coverage.priorRows + ' 行',
  ];
  if (coverage.scope) lines.push('覆盖范围 · ' + coverage.asOf + ' · ' + coverage.scope);
  const labels = { ai: 'AI 寻访', hr: 'HR 手动', other: '其他', unknown: '来源未标' };
  for (const source of result.sources) {
    lines.push([labels[source.operator], source.batchId, source.source, source.date, source.acknowledged ? '已签收' : '未签收'].join(' · '));
  }
  for (const block of summaries) {
    lines.push('', block.kind + '（仅来源汇总） · 资料版 ' + (block.version || '未标注'));
    if (block.sample) {
      const { cards, distinct, details } = block.sample;
      lines.push('原报告抽样 ' + cards + ' 张 · 本轮去重 ' + distinct + ' 人 · 详情 ' + details + ' 份');
    }
    if (block.leads != null) lines.push('交接线索 ' + block.leads + ' 条');
    lines.push('平台 | 关键词 | 命中 | 查看 | 详情 | 符合 | 原表报新增 | 本次核定新增');
    for (const r of block.rows) {
      lines.push([r.platform, r.keyword, r.hits, r.viewed, r.details, r.qualified, r.reportedNew, r.newReady].map(number).join(' | '));
    }
  }
  if (analysis) {
    const { totals: t, runs, people, comparisons, reasons } = analysis;
    const c = analysis.collaboration;
    for (const row of c.byOperator) {
      lines.push(labels[row.operator] + ' · 记录 ' + row.recorded + ' · 身份组 ' + row.identities + ' · 首次贡献新增 ' + number(row.newReady));
    }
    lines.push('人机重叠 ' + c.overlap + ' · 已标联系 ' + c.contacted + ' · 暂缓重复接触 ' + c.hold);
    for (const p of people.filter((p) => p.overlap || p.contacted)) {
      lines.push([p.refs.join('、'), p.overlap ? '双方命中' : '', p.contacted ? '已联系' : '', '暂缓接触'].filter(Boolean).join(' · '));
    }
    lines.push('', '逐人记录 · 以下仅含明细批次',
      '查看 ' + t.viewed + ' · 明细 ' + t.recorded + ' · 身份组 ' + t.identities + ' · 重复记录 ' + t.repeats
      + ' · 命中历史 ' + t.prior + ' · 待核组 ' + t.review + ' · 身份已核的可初聊 ' + t.ready + ' · 新增可初聊 ' + number(t.newReady),
      '平台 | 词或入口 | 命中 | 查看 | 身份组 | 符合 | 误命中 | 未标结果 | 需复核 | 可初聊 | 独有 | 首次贡献 | 新增 | 新增/查看 | 建议');
    for (const m of runs) {
      lines.push([labels[m.operator] + ' · ' + m.platform, m.keyword || ({ recommend: '按岗推荐', inbox: '未读', referral: '内推', other: '其他' })[m.channel], m.hits, m.viewed, m.identities, m.qualified, m.miss,
        m.pending, m.review, m.ready, m.exclusiveReady, m.firstReady, m.newReady, percent(m.newRate), m.advice].map(number).join(' | '));
      lines.push('  ' + [m.key, m.date, m.filters || '筛选未记', m.gap].filter(Boolean).join(' · '));
    }
    for (const group of comparisons) {
      lines.push('同条件对照（' + (group.by === 'newReady' ? '新增可初聊' : '本轮可初聊') + '） · '
        + group.runs.map((run) => run.keyword + ' ' + run.count).join(' / '));
    }
    for (const p of people.filter((p) => p.issues.length)) {
      lines.push('待核 · ' + p.refs.join('、') + ' · ' + p.issues.join('、'));
    }
    for (const reason of reasons) lines.push('新增留空 · ' + reason);
  } else lines.push('无逐人回测数据。可初聊和核定新增留空。');
  for (const warning of result.warnings) lines.push('提示 · ' + warning);
  return lines.join('\n');
}

if (require.main === module) {
  try {
    const { positionals: [label, ...files], values } = parseArgs({ allowPositionals: true,
      options: { manual: { type: 'string' }, template: { type: 'boolean' }, history: { type: 'string', multiple: true }, baseline: { type: 'string' }, simulation: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' } } });
    if (values.help) console.log(usage);
    else if (values.template) {
      if (!label || files.length || values.baseline || values.history || values.simulation) throw new Error(usage);
      const packet = template(process.cwd(), label);
      if (values.manual) {
        const platform = require('../../../workbench/lib/sourcing-backtest').platformKey(values.manual);
        if (!['猎聘', 'BOSS直聘'].includes(platform)) throw new Error('人工平台仅支持 BOSS直聘 或 猎聘');
        packet.operator = 'hr';
        packet.source = 'HR 手动寻访';
        packet.runs[0].platform = platform;
        Object.assign(packet.items[0], { name: '', profileUrl: '', resumeRef: '', contacted: false });
      }
      console.log(JSON.stringify(packet, null, 2));
    } else {
      if (!label || values.manual) throw new Error(usage);
      const result = backtest(process.cwd(), label, files, values);
      console.log(values.json ? JSON.stringify(result, null, 2) : display(result));
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

module.exports = { display };
