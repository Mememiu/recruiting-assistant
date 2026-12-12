'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function section(md, heading) {
  const lines = String(md || '').split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return '';
  const end = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

function rowsOf(text) {
  const lines = text.split(/\r?\n/);
  const table = lines.filter((line) => /^\s*\|/.test(line) && !/^\s*\|[\s|:-]+$/.test(line))
    .map((line) => line.trim().slice(1).replace(/\|$/, '').split('|')
      .map((cell) => cell.replace(/[*`]/g, '').trim()));
  if (table.length) return table;
  return lines.map((line) => line.match(/^\s*[-*]\s*([^：:]+)[：:]\s*(.+)$/))
    .filter(Boolean).map((match) => [match[1].replace(/[*`]/g, '').trim(), match[2].trim()]);
}

const keyOf = (value) => String(value || '').trim().toUpperCase();
const docPath = (value) => value?.match(/^(.+?\.md)(?:\s*[（(].*)?$/)?.[1] || '';

function parseRoles(context) {
  const roles = [];
  const index = new Map();
  for (const row of rowsOf(section(context, /^##\s*四、/))) {
    const [name, priority = '', status = '', jd, internal, id = '', aliases = '', version = ''] = row;
    if (!name || /^(?:（|待梳理|岗位$)/.test(name)) continue;
    const role = {
      name, priority, status, jd: docPath(jd), internal: docPath(internal),
      id: keyOf(id), aliases: aliases.split(/[,，、]/).map((v) => v.trim()).filter(Boolean), version,
    };
    if (id && (!/^[A-Z0-9][A-Z0-9_-]*$/i.test(id) || !/^[\w-][\w.-]*$/.test(version))) {
      throw new Error('岗位编号或资料版本格式有误：' + name);
    }
    for (const label of [role.id, role.name, ...role.aliases].filter(Boolean)) {
      const key = keyOf(label);
      if (index.has(key) && index.get(key) !== role) throw new Error('岗位编号、名称或别名重复：' + label);
      index.set(key, role);
    }
    roles.push(role);
  }
  return { roles, resolve: (value) => index.get(keyOf(value)) };
}

function readRoles(root) {
  const file = path.join(root, 'CONTEXT.md');
  const contextMissing = !fs.existsSync(file);
  const context = contextMissing ? '' : fs.readFileSync(file, 'utf8');
  return { ...parseRoles(context), context, contextMissing };
}

function scopedRules(context, role) {
  const rules = section(context, /^##\s*三、/);
  const groups = rules.split(/^###\s+/m);
  if (groups.length === 1 && !role?.id) return rules;
  if (!role?.id) throw new Error('请先指定已登记的岗位编号');
  const matches = groups.slice(1).filter((group) => keyOf(group.split(/\s+/)[0]) === role.id);
  if (matches.length !== 1) throw new Error(role.id + ' 的岗位规则缺失或重复');
  return matches[0].split('\n').slice(1).join('\n').trim();
}

function readDocument(root, relative, directory) {
  if (!relative || path.isAbsolute(relative)) return null;
  const file = path.resolve(root, relative);
  const base = path.resolve(root, directory) + path.sep;
  if (!file.startsWith(base) || !file.endsWith('.md') || !fs.existsSync(file)) return null;
  if (!fs.realpathSync(file).startsWith(fs.realpathSync(path.resolve(root, directory)) + path.sep)) return null;
  return fs.readFileSync(file, 'utf8');
}

// Publish an immutable local file without overwriting another writer's version.
function publish(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, '.' + randomUUID());
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    fs.linkSync(temp, file);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (fs.readFileSync(file, 'utf8') !== text) throw new Error('同一编号的内容有冲突，请核对或另建版本：' + path.basename(file));
    return false;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function versionInfo(root, context, role, save = false) {
  const file = path.join(root, '01-jd', '_versions', role.id, role.version + '.json');
  const jd = readDocument(root, role.jd, '01-jd');
  const notes = readDocument(root, role.internal, '01-jd/_internal');
  if (!jd || !notes) throw new Error(role.id + ' 缺少 JD 或岗位内参');
  const rules = scopedRules(context, role);
  if (!rules) throw new Error(role.id + ' 的规则为空');
  const content = JSON.stringify({ id: role.id, name: role.name, version: role.version, rules, jd, notes }, null, 2) + '\n';
  if (save) publish(file, content);
  if (!fs.existsSync(file)) return '待存档';
  return fs.readFileSync(file, 'utf8') === content ? '已核对' : '内容变化待升版';
}

module.exports = { section, rowsOf, readRoles, parseRoles, scopedRules, readDocument, publish, versionInfo };
