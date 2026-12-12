'use strict';

// One workspace assignment, shared by legacy adapters and the multi-source collector.
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

const platforms = ['BOSS直聘', '猎聘'];
const routes = new Map([['resume-boss', 'BOSS直聘'], ['resume-liepin', '猎聘'], ['liepin', '猎聘'], ...['search','recommend','unread','greet'].map((s) => [s, 'BOSS直聘'])]);
const file = (root) => path.join(root, 'runtime', 'platform-assignment.json');

function split(ai, other = 'hr') {
  if (!platforms.includes(ai) || !['hr','paused'].includes(other)) throw new Error('请指定 BOSS直聘 或 猎聘，以及 hr 或 paused');
  const second = platforms.find((p) => p !== ai);
  return { ai, hr: other === 'hr' ? second : null, paused: other === 'paused' ? second : null };
}

function status(root) {
  if (!fs.existsSync(file(root))) return { ai: null, hr: null, paused: null };
  const saved = JSON.parse(fs.readFileSync(file(root), 'utf8'));
  const value = split(saved.ai, saved.hr ? 'hr' : 'paused');
  if (value.hr !== saved.hr || value.paused !== saved.paused) throw new Error('平台分工配置冲突');
  return value;
}

function guard(root, script) {
  const value = status(root);
  if (!value.ai || routes.get(script) !== value.ai) throw new Error('平台隔离：此入口未分配给 AI');
  return value;
}

// Hold the same lock while changing ownership and throughout a browser action.
function locked(root, fn) {
  const lock = file(root) + '.lock';
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('已有平台操作进行中，不能并发执行或切换分工');
    throw error;
  }
  try { return fn(); } finally { fs.rmdirSync(lock); }
}

function assign(root, ai, other) {
  return locked(root, () => save(root, ai, other));
}

function save(root, ai, other) {
  const value = ai === 'off' ? null : split(ai, other);
  const target = file(root);
  if (value) {
    const temp = target + '.' + randomUUID();
    fs.writeFileSync(temp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, target);
  } else if (fs.existsSync(target)) fs.unlinkSync(target);
  return status(root);
}

if (require.main === module) {
  const root = path.resolve(__dirname, '../..');
  const [action, arg, other, ...extra] = process.argv.slice(2);
  try {
    if (action === 'guard' && arg && !other) guard(root, arg);
    else if (action === 'run' && arg && !other) locked(root, () => {
      guard(root, arg);
      const command = process.platform === 'win32' ? ['sh', '-c', 'exec ego-browser nodejs'] : ['ego-browser', 'nodejs'];
      const child = require('node:child_process').spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 1;
    });
    else if (action === 'status' && !arg) console.log(JSON.stringify(status(root)));
    else if (action === 'set' && arg && !extra.length) console.log(JSON.stringify(assign(root, arg, other)));
    else throw new Error('platform.js status | set <BOSS直聘|猎聘> [hr|paused] | set off');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { split, status, guard, assign };
