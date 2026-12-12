#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readRoles, versionInfo, scopedRules } = require('../../../workbench/lib/roles');
const { scanHandoffs, receive } = require('../../../workbench/lib/handoffs');

const usage = '从招聘仓库根目录运行 roles.js list | show <岗位> | template <岗位> | snapshot <岗位> | inbox | preview <文件> | stage <文件> | ack <暂存文件> [旧报告核定资料版]';
function run(root, [action, argument, ...extra]) {
  if (action === '--help') return usage;
  const registry = readRoles(root);
  if (registry.contextMissing) throw new Error('当前目录缺少 CONTEXT.md');
  if (extra.length && (action !== 'ack' || extra.length !== 1)) throw new Error(usage);
  if (action === 'inbox' && !argument) return scanHandoffs(root, registry);
  if (action === 'list' && !argument) {
    return registry.roles.map((role) => ({ ...role, state: role.id ? versionInfo(root, registry.context, role) : '待补编号' }));
  }
  if (!argument) throw new Error(usage);
  if (['preview', 'stage', 'ack'].includes(action)) {
    return receive(root, registry, path.resolve(root, argument), action, extra[0]);
  }
  if (!['show', 'snapshot', 'template'].includes(action)) throw new Error(usage);
  const role = registry.resolve(argument);
  if (!role?.id) throw new Error('找不到已编号的岗位');
  const state = versionInfo(root, registry.context, role, action === 'snapshot');
  if (action === 'template') {
    if (state !== '已核对') throw new Error(state);
    // Only share a role reference. The source must supply its actual data before staging.
    return { batchId: '', roleId: role.id, version: role.version, source: '', date: '', type: '', items: [] };
  }
  const dir = path.join(root, '01-jd', '_versions', role.id);
  const history = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort() : [];
  return { ...role, state, history, rules: scopedRules(registry.context, role),
    batches: scanHandoffs(root, registry).batches.filter((batch) => batch.roleId === role.id) };
}

try {
  const result = run(process.cwd(), process.argv.slice(2));
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
