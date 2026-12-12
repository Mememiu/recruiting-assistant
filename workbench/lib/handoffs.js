'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { rowsOf, publish, versionInfo } = require('./roles');

const digest = (text) => createHash('sha256').update(text).digest('hex');
const inbox = (root) => path.join(root, 'runtime', 'handoffs');

function readPacket(file, raw = fs.readFileSync(file, 'utf8')) {
  if (file.endsWith('-handoff.md')) {
    // Original Space reports contain a leads table followed by keyword totals.
    const header = raw.match(/^# r-a 待接收\s*·\s*([\w-]+)(?:\s*\/\s*([\w-]+))?\s+(.+)$/m);
    const table = raw.match(/^\|\s*线索\s*\|.*(?:\r?\n\|.*)+/m);
    const date = raw.match(/^(\d{4}-\d{2}-\d{2})[，,]/m)?.[1];
    if (!header || !table || !date) throw new Error('旧版交接报告缺少岗位、日期或线索表');
    const rows = rowsOf(table[0]);
    if (rows.length < 2 || rows.some((row) => row.length !== rows[0].length)) {
      throw new Error('旧版交接线索表为空或列数不一致');
    }
    const count = rows.length - 1;
    return { batchId: path.basename(file, '.md'), roleId: header[1], alias: header[2],
      source: header[3].trim(), date, type: 'leads', version: null, count, hash: digest(raw) };
  }

  if (!file.endsWith('.json')) throw new Error('交接文件须为 JSON 或旧版 -handoff.md');
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('交接 JSON 格式无效'); }
  for (const key of ['batchId', 'roleId', 'source', 'date', 'type', 'version']) {
    if (typeof data?.[key] !== 'string' || !data[key].trim() || /[\r\n]/.test(data[key])) {
      throw new Error('交接缺少有效字段 ' + key);
    }
  }
  if (!/^[\w-]{1,120}$/.test(data.batchId)) throw new Error('批次号仅支持字母、数字、下划线和短横线');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !Number.isFinite(Date.parse(data.date))
    || new Date(data.date).toISOString().slice(0, 10) !== data.date) throw new Error('交接日期无效');
  if (!['materials', 'keywords', 'leads'].includes(data.type)) throw new Error('未知交接类型');
  const zeroSearch = data.type === 'leads' && Array.isArray(data.runs) && data.runs.length
    && data.runs.every((run) => run?.viewed === 0 && run?.hits === 0);
  if (!Array.isArray(data.items) || (!data.items.length && !zeroSearch)
    || data.items.some((item) => !item || typeof item !== 'object' || Array.isArray(item) || !Object.keys(item).length)) {
    throw new Error('交接 items 应包含非空记录');
  }
  const { batchId, roleId, source, date, type, version, items } = data;
  // Ignore whitespace and object key order, but preserve the order of records.
  const content = JSON.stringify(data, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  }, 2) + '\n';
  return { batchId, roleId, source, date, type, version, count: items.length, hash: digest(content), content, items };
}

function inspect(root, registry, file, confirmedVersion, raw) {
  const packet = readPacket(file, raw);
  const { content, items, alias, ...summary } = packet;
  const role = registry.resolve(packet.roleId);
  if (!role?.id) throw new Error('交接岗位未登记或缺少编号');
  if ((alias && registry.resolve(alias) !== role)
    || items?.some((item) => 'roleId' in item && (typeof item.roleId !== 'string' || registry.resolve(item.roleId) !== role))) {
    throw new Error('交接记录与批次岗位不一致');
  }
  const issues = [];
  const state = versionInfo(root, registry.context, role);
  if (state !== '已核对') issues.push(state);
  if (items?.some((item) => item.version != null && item.version !== packet.version)) issues.push('记录版本不一致');
  const target = path.join(inbox(root), packet.batchId + '.json');
  const receipt = path.join(inbox(root), 'receipts', packet.batchId + '.json');
  if (content && fs.existsSync(path.join(root, 'runtime', 'reports', packet.batchId + '.md'))) {
    throw new Error('批次号与已有 Markdown 报告冲突');
  }
  if (content && (raw !== undefined || path.resolve(file) !== target) && fs.existsSync(target) && readPacket(target).hash !== packet.hash) {
    throw new Error('同一批次号已有不同内容');
  }
  let acknowledged = false;
  if (fs.existsSync(receipt)) {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (saved.hash !== packet.hash || saved.roleId !== role.id) throw new Error('交接内容与签收记录冲突');
    acknowledged = true;
    if (!packet.version) summary.version = saved.version;
  }
  if (confirmedVersion !== undefined) {
    if (content || (summary.version && confirmedVersion !== summary.version)) throw new Error('仅可为无版本旧报告核定资料版');
    summary.version = confirmedVersion;
  }
  if (!summary.version) issues.push('原报告未标资料版本');
  else if (summary.version !== role.version) issues.push('资料版本不一致');
  return { ...summary, file: path.relative(root, file), roleId: role.id, currentVersion: role.version,
    issues, acknowledged, target, receipt, content };
}

function scanHandoffs(root, registry) {
  const batches = new Map();
  const warnings = [];
  const folders = [[path.join(root, 'runtime', 'reports'), '-handoff.md'], [inbox(root), '.json']];
  for (const [folder, suffix] of folders) {
    if (!fs.existsSync(folder)) continue;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
      try {
        const { content, receipt, target, ...batch } = inspect(root, registry, path.join(folder, entry.name));
        const existing = batches.get(batch.batchId);
        if (existing && existing.hash !== batch.hash) {
          existing.issues.push('同一批次号有不同内容');
          warnings.push(entry.name + ' 与已有批次冲突');
        } else batches.set(batch.batchId, batch);
      } catch (error) {
        warnings.push(entry.name + '：' + error.message);
      }
    }
  }
  return { batches: [...batches.values()], warnings };
}

function receive(root, registry, file, mode, confirmedVersion) {
  const { content, target, receipt, ...batch } = inspect(root, registry, file, mode === 'ack' ? confirmedVersion : undefined);
  const old = path.join(root, 'runtime', 'reports', batch.batchId + '.md');
  if (mode === 'preview') return batch;
  if (content && JSON.parse(content).simulation) throw new Error('模拟数据不能暂存或签收');
  if (batch.issues.length) throw new Error(batch.issues.join('，'));
  if (mode === 'stage') {
    if (!content) throw new Error('旧版报告已自动纳入预览');
    const created = publish(target, content);
    return { ...batch, file: path.relative(root, target), created };
  }
  const staged = content ? target : old;
  if (mode !== 'ack' || path.resolve(file) !== staged) throw new Error('只能签收已经暂存的批次');
  if (batch.acknowledged) return batch;
  publish(receipt, JSON.stringify({ hash: batch.hash, roleId: batch.roleId, version: batch.version }) + '\n');
  return { ...batch, acknowledged: true };
}

// Local analysis only. Use the exact payload checked by inspect, never reopen JSON by path.
function forAnalysis(root, registry, file, raw) {
  const { content, target, receipt, ...batch } = inspect(root, registry, file, undefined, raw);
  return { batch, data: content ? JSON.parse(content) : null };
}

module.exports = { scanHandoffs, receive, forAnalysis };
