'use strict';

// One observation per viewed card. No inference from resumes, names or platform status.
function clean(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function platformKey(value) {
  const label = clean(value).normalize('NFKC').toUpperCase().replace(/\s+/g, '');
  if (['BOSS', 'BOSS直聘', 'BOSSZHIPIN'].includes(label)) return 'BOSS直聘';
  if (['LIEPIN', '猎聘'].includes(label)) return '猎聘';
  if (!label) throw new Error('缺少平台');
  return label;
}

function identifier(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !value.trim() || /[\s*＊]/u.test(value.trim())
    || /^(?:null|undefined|未知|待核|[-—]+|n\/a)$/i.test(value.trim())) throw new Error('身份标识必须是未打码的稳定字符串');
  return value.trim();
}

function identity(item, platform) {
  const id = identifier(item.platformId);
  return {
    platform, local: id ? JSON.stringify([platform, id]) : '',
    person: identifier(item.verifiedPersonId),
    name: clean(item.name).normalize('NFKC').toLowerCase().replace(/\s+/g, ''),
  };
}

// Link the same platform ID across search, recommendations and handoffs first.
// A local ID bound to two verified people is quarantined, never used as a bridge.
function cluster(rows, links) {
  const bindings = new Map();
  for (const row of [...links, ...rows]) {
    if (!row.local || !row.person) continue;
    if (!bindings.has(row.local)) bindings.set(row.local, new Set());
    bindings.get(row.local).add(row.person);
  }
  const conflicting = new Set();
  for (const ids of bindings.values()) if (ids.size > 1) for (const id of ids) conflicting.add(id);
  const groups = new Map();
  const names = new Map();
  for (const row of rows) {
    const ids = bindings.get(row.local);
    const person = ids?.size === 1 ? [...ids][0] : row.person;
    const conflict = ids?.size > 1 || conflicting.has(person);
    const key = conflict ? Symbol() : person ? 'person:' + person : row.local || Symbol();
    if (!groups.has(key)) groups.set(key, { person, rows: [], issues: new Set() });
    const group = groups.get(key);
    group.rows.push(row);
    if (conflict) group.issues.add('身份绑定冲突');
    if (!person && !row.local) group.issues.add('缺少稳定标识');
    if (row.name) {
      if (!names.has(row.name)) names.set(row.name, new Set());
      names.get(row.name).add(group);
    }
  }
  for (const same of names.values()) {
    if (same.size > 1 && [...same].some((group) => !group.person)) {
      for (const group of same) group.issues.add('同名或打码名待核');
    }
  }
  return [...groups.values()];
}

const ratio = (n, total) => n == null || !total ? null : Number((n / total).toFixed(4));

function evaluate(runs, history, coverage, verifiedLinks = []) {
  const rows = history.map((item) => ({
    ...identity(item, item.platform ? platformKey(item.platform) : ''),
    prior: true, ref: item.ref, status: item.status,
  }));
  const metrics = runs.map(({ records, ...run }, index) => {
    const metric = { ...run, recorded: records.length, identities: 0, prior: 0, review: 0,
      qualified: 0, ready: 0, miss: 0, pending: 0, firstReady: 0, exclusiveReady: 0, newReady: null };
    for (const item of records) {
      const outcome = item.outcome ?? 'pending';
      if (!['ready', 'qualified', 'miss', 'pending'].includes(outcome)) throw new Error('不支持的既有结果标签');
      rows.push({ ...identity(item, run.platform), ref: item.ref, contacted: item.contacted === true, outcome, index });
    }
    return metric;
  });
  // Human-verified mappings can resolve an immutable packet without treating the
  // mapping itself as a past encounter.
  const links = verifiedLinks.map((item) => {
    const link = identity(item, platformKey(item.platform));
    if (!link.local || !link.person) throw new Error('人工关联缺少平台标识或统一编号');
    return link;
  });
  const groups = cluster(rows, links);
  const reasons = new Set();
  if (!coverage.confirmed) reasons.add('同岗历史覆盖未确认');
  if (runs.some((run) => run.records.length !== run.viewed)) reasons.add('缺少部分查看明细');
  const platforms = new Set(rows.map((row) => row.platform).filter(Boolean));
  // A history entry with only a global ID cannot be compared to an unlinked
  // local account, even if every named platform is the same.
  const separateKeys = groups.some((g) => g.person && !g.rows.some((r) => r.local));
  const linkage = platforms.size > 1 ? '缺少跨平台统一编号' : '本地标识和统一编号未关联';
  if (platforms.size > 1 || separateKeys) {
    for (const group of groups) {
      if (!group.person) {
        reasons.add(platforms.size > 1 ? '跨平台身份对应不全' : linkage);
        group.issues.add(linkage);
      }
    }
  }
  const people = [];
  let ready = 0, repeat = 0, matched = 0, review = 0;
  for (const group of groups) {
    const current = group.rows.filter((r) => !r.prior);
    const past = group.rows.filter((r) => r.prior);
    if (group.issues.size) reasons.add('存在身份待核记录');
    if (!current.length) continue;
    const results = new Set(current.map((r) => r.outcome));
    if (results.has('miss') && (results.has('ready') || results.has('qualified'))) {
      group.issues.add('既有结果冲突');
      reasons.add('存在结果冲突');
    }
    const uncertain = group.issues.size > 0;
    const unlinked = group.issues.size === 1 && group.issues.has(linkage);
    const ordered = new Map();
    for (const row of current) {
      if (!ordered.has(row.index)) ordered.set(row.index, new Set());
      ordered.get(row.index).add(row.outcome);
    }
    let first = null;
    for (const [i, labels] of ordered) {
      const m = metrics[i];
      m.identities++;
      if (past.length) m.prior++;
      if (uncertain) m.review++;
      if (uncertain && !unlinked) continue;
      if (labels.has('ready')) {
        m.ready++;
        if (!uncertain && first === null) { first = i; m.firstReady++; }
      }
      if (labels.has('ready') || labels.has('qualified')) m.qualified++;
      else if (labels.has('miss')) m.miss++;
      else m.pending++;
    }
    if (uncertain) review++;
    if (past.length) matched++;
    if (first !== null) {
      ready++;
      if (ordered.size === 1) metrics[first].exclusiveReady++;
    }
    repeat += current.length - 1;
    // Row references, never names, contact details, raw platform IDs or resume text.
    const operators = [...new Set(current.map((row) => runs[row.index].operator))];
    const overlap = operators.includes('hr') && operators.includes('ai');
    const contacted = current.some((row) => row.contacted);
    people.push({
      operators, overlap, contacted, hold: contacted || overlap || !!past.length || uncertain,
      refs: current.map((r) => r.ref), runs: [...ordered.keys()].map((i) => runs[i].key),
      history: past.map((p) => ({ ref: p.ref, status: p.status })),
      issues: [...group.issues], firstReady: first === null ? null : runs[first].key,
    });
  }
  if (metrics.some((m) => m.pending)) reasons.add('部分明细尚无既有结果');
  const known = !reasons.size && runs.length > 0;
  if (known) {
    const byKey = new Map(metrics.map((m) => [m.key, m]));
    for (const m of metrics) m.newReady = 0;
    for (const person of people) {
      if (person.firstReady && !person.history.length) byKey.get(person.firstReady).newReady++;
    }
  }

  const sets = new Map();
  for (const m of metrics) {
    m.duplicates = m.recorded - m.identities;
    m.readyRate = ratio(m.ready, m.viewed);
    m.newRate = ratio(m.newReady, m.viewed);
    if (m.recorded !== m.viewed || m.review || m.pending) {
      m.readyRate = null;
      m.advice = '补齐明细或复核标记';
    } else if (!m.viewed) m.advice = '无查看样本';
    else if (m.newReady > 0) m.advice = '有新增贡献，建议同条件复测';
    else if (m.ready) m.advice = known ? '已有或其他入口已贡献' : '有可初聊记录，新增待核';
    else if (m.qualified) m.advice = '已有符合记录，待核初聊意向';
    else m.advice = '检查误命中，调整后复测';
    if (!m.viewed || m.channel !== 'search' || !m.filters || m.readyRate == null) continue;
    const key = JSON.stringify([m.operator, m.date, m.platform, m.channel, m.filters, m.viewed]);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(m);
  }
  // Only aggregate comparable searches. Recommendation cards can contribute people, never a search word.
  const comparisons = [];
  for (const set of sets.values()) {
    if (new Set(set.map((m) => m.keyword)).size < 2) continue;
    const by = known ? 'newReady' : 'ready';
    const sorted = [...set].sort((a, b) => b[by] - a[by]);
    comparisons.push({ by, runs: sorted.map((m) => ({ key: m.key, keyword: m.keyword, count: m[by] })) });
  }
  return {
    reasons: [...reasons], runs: metrics, comparisons, people,
    collaboration: {
      overlap: people.filter((p) => p.overlap).length,
      contacted: people.filter((p) => p.contacted).length,
      hold: people.filter((p) => p.hold).length,
      byOperator: [...new Set(metrics.map((m) => m.operator))].map((operator) => {
        const subset = metrics.filter((m) => m.operator === operator);
        return { operator, recorded: subset.reduce((n, m) => n + m.recorded, 0),
          identities: people.filter((p) => p.operators.includes(operator)).length,
          newReady: known ? subset.reduce((n, m) => n + m.newReady, 0) : null };
      }),
    },
    totals: {
      viewed: runs.reduce((n, r) => n + r.viewed, 0), recorded: rows.length - history.length,
      identities: people.length, repeats: repeat, prior: matched, review, ready,
      newReady: known ? metrics.reduce((n, m) => n + m.newReady, 0) : null,
    },
  };
}

module.exports = { clean, platformKey, evaluate };
