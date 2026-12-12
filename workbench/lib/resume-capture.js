'use strict';
const { beforeHonors } = require('./resume-boundary');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readRoles, versionInfo } = require('./roles');
const { guard, status } = require('../../scripts/ego-browser/platform');
const { runBrowser } = require('../../skills/market-talent-mapping/scripts/collect-lists');
const { recognizeResume } = require('./runner');

const { canonical, controls, cleanField, readFrames } = require('./resume-quality');
const headings = {
  basic: ['个人信息','基本信息'], summary: ['个人优势','自我评价','简历亮点','个人简介'],
  intention: ['求职意向','求职期望','期望职位'], work: ['工作经历','工作经验','工作履历'],
  projects: ['项目经历','项目经验','客户项目经历','客户项目经验'], education: ['教育经历','教育背景','学习经历'],
  skills: ['技能特长','专业技能','技能标签'], languages: ['语言能力','语言技能'],
};
const required = ['work','education','projects'];
const names = new Map(Object.entries(headings).flatMap(([key, labels]) => labels.map((label) => [label, key])));

const profileFields = { customerProjects: ['work','projects'], languages: ['languages'] };

function sections(text) {
  const result = {};
  let active;
  for (const line of beforeHonors(String(text || '')).split(/\r?\n/).map((v) => v.trim()).filter(Boolean)) {
    const label = line.replace(/\s+/g, '').replace(/[：:]$/, '');
    const inline = line.match(/^([^：:]{2,14})[：:]\s*(.+)$/);
    if (inline && names.has(inline[1].replace(/\s/g,''))) {
      active = names.get(inline[1].replace(/\s/g,''));
      (result[active] ??= []).push(inline[2]);
    } else if (names.has(label)) active = names.get(label);
    else if (controls.test(line) || /^(?:资格证书|证书资质|培训经历|在校经历|社团经历|附加信息|其他信息)$/.test(line)) active = undefined;
    else if (active) (result[active] ??= []).push(line);
  }
  return Object.fromEntries(Object.entries(result).map(([k,v]) => [k,v.join('\n')]));
}

async function localOcr(base64) {
  if (typeof base64 !== 'string' || base64.length > 24000000 || !base64.startsWith('iVBORw0KGgo')) throw new Error('无效图像');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-capture-'));
  try {
    const file = path.join(dir, 'capture.png');
    fs.writeFileSync(file, Buffer.from(base64, 'base64'), { mode: 0o600 });
    const result = await recognizeResume(file);
    if (!result.ok) throw new Error('本地 OCR 不可用');
    return result.text;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Optional operator-configured local image model. Never take executable paths from a packet.
function localVision(image, missing) {
  const executable = process.env.RA_LOCAL_VISION;
  if (!executable || !path.isAbsolute(executable)) throw new Error('未配置本地视觉模型');
  return JSON.parse(execFileSync(executable, [], {
    input: JSON.stringify({ png: image, fields: missing, task: '只转录所获荣誉标题之前的可见原文，标题和后文排除，缺失留空，不评估' }),
    timeout: 60000, encoding: 'utf8', stdio: ['pipe','pipe','ignore'],
  }));
}

async function extract(snapshot, engines, profile) {
  if (snapshot.blocked) throw new Error('页面受限，停止采集');
  const fields = Object.fromEntries(Object.keys(headings).map((k) => [k, null]));
  const issues = new Set(), attempts = [];
  const absent = new Set(!snapshot.clipped && !snapshot.loading && snapshot.rendering === 'dom'
    ? (snapshot.absent || []).filter(k => k === 'projects') : []);
  const expected = new Set(required);
  const missing = () => [...expected].filter((k) => !fields[k] && !absent.has(k));
  let coverage, cutoff = false;
  function bounded(text) {
    const kept = beforeHonors(text);
    if (kept !== text) cutoff = true;
    return kept;
  }
  if (snapshot.loading) issues.add('页面加载未完成');
  if (snapshot.clipped) issues.add('正文可能截断');
  function merge(source, raw) {
    const values = typeof raw === 'string' ? sections(bounded(raw)) : raw;
    let added = 0;
    for (const k of Object.keys(fields)) {
      const value = typeof values?.[k] === 'string' ? cleanField(bounded(values[k])) : '';
      if (!value || /^(暂无|未知|未填写|无|[-—]+)$/.test(value) || names.has(value.replace(/\s+/g,'').replace(/[：:]$/, ''))) continue;
      if (fields[k]) {
        if (canonical(fields[k].value) !== canonical(value)) {
          issues.add(headings[k][0] + '来源冲突');
          fields[k].review = true;
        }
        continue;
      }
      fields[k] = { value, source, review: ['ocr','vision'].includes(source) };
      added++;
    }
    attempts.push({ source, added });
  }
  const visible = bounded(snapshot.visibleText);
  const raw = bounded(snapshot.raw);
  const reference = visible ?? raw;
  const shown = new Set();
  const online = (reference || '').split('\n').filter(line =>
    !/^(意向沟通|获取电话|立即沟通|下载简历|收藏简历|打招呼|展开|收起)$/.test(line.trim())).join('\n');
  const pageValues = sections(online);
  for (const line of (reference || '').split(/\r?\n/)) {
    const key = names.get(line.split(/[：:]/,1)[0].replace(/\s/g,''));
    if (key) shown.add(key);
  }
  for (const key of shown) {
    expected.add(key);
    absent.delete(key);
  }
  // Structured DOM selectors may point below the boundary. Use only values
  // verifiably contained in the allowed prefix, then parse the prefix itself.
  const dom = typeof snapshot.dom === 'string' ? sections(bounded(snapshot.dom)) : { ...snapshot.dom };
  if (cutoff && typeof reference === 'string') {
    for (const [k,v] of Object.entries(dom)) {
      if (typeof v !== 'string' || !canonical(reference).includes(canonical(beforeHonors(v)))) delete dom[k];
    }
  }
  const recovered = [];
  for (const k of ['languages','skills','intention']) {
    if (snapshot.scoped?.[k]) continue;
    const text = snapshot.targeted?.[k];
    if (!shown.has(k) || !text || typeof text !== 'string' || !pageValues[k] || snapshot.loading) continue;
    const value = cleanField(beforeHonors(text));
    if (!value || canonical(value)!==canonical(pageValues[k]) || !canonical(online).includes(canonical(value))) continue;
    if (!dom[k] || (canonical(value).includes(canonical(dom[k])) && canonical(value)!==canonical(dom[k]))) {
      dom[k]=value;
      recovered.push(k);
    }
  }
  for (const [k,v] of Object.entries(sections(cutoff ? online : raw))) if (!dom[k]) dom[k] = v;
  merge('dom', dom);
  if (recovered.length) attempts.push({source:'dom-retry',fields:recovered});
  const allow = !cutoff && !snapshot.loading && !snapshot.restricted;
  if (missing().length && allow && !snapshot.frames && snapshot.ax) merge('ax', snapshot.ax);
  if (allow && !cutoff && snapshot.frames?.length) {
    const batch = await readFrames(snapshot.frames, engines, issues);
    coverage = batch.coverage;
    merge('ocr', batch.text);
    if (batch.cutoff) cutoff = true;
    if (!cutoff && !coverage.failed && missing().length && engines.vision) {
      const wanted = missing();
      const parts = {};
      let unavailable = false;
      for (const f of snapshot.frames) {
        try {
          const result = await engines.vision(f.image, wanted);
          for (const key of wanted) if (typeof result?.[key] === 'string' && result[key].trim())
            (parts[key] ??= new Set()).add(result[key].trim());
        } catch { unavailable = true; break; }
      }
      if (Object.keys(parts).length) merge('vision', Object.fromEntries(Object.entries(parts).map(([k,v]) => [k,[...v].join('\n')])));
      if (unavailable) attempts.push({ source:'vision', unavailable:true });
    }
  } else if (allow) for (const source of ['ocr','vision']) {
    if (cutoff || !missing().length || !snapshot.image || snapshot.restricted) break;
    try { merge(source, await engines[source](snapshot.image, missing())); }
    catch { attempts.push({ source, unavailable: true }); }
  }
  const consistency = {};
  for (const k of Object.keys(fields)) {
    const f = fields[k];
    if (!f && shown.has(k)) {
      consistency[k] = '页面有区段但未提取';
      issues.add(headings[k][0] + '页面有区段但未提取');
    } else if (f && typeof visible === 'string' && snapshot.rendering === 'dom') {
      const value = canonical(f.value);
      const matches = (!snapshot.scoped?.[k] || canonical(snapshot.scoped[k])===value) && canonical(online).includes(value) &&
        (!pageValues[k] || value.includes(canonical(pageValues[k])));
      consistency[k] = matches ? '一致' : '与页面不一致';
      if (!matches) {
        f.review = true;
        issues.add(headings[k][0] + '与页面不一致');
      }
    }
  }
  for (const k of missing().filter(k => !shown.has(k))) issues.add(headings[k][0] + '未采集');
  if (Object.values(fields).some((f) => ['ocr','vision'].includes(f?.source))) issues.add('图像识别内容待核');
  if (!Object.values(fields).some(Boolean)) issues.add('无可核验正文');
  if (coverage?.failed) issues.add('识别中断后停止补采');
  const quality = Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,
    v ? (v.review ? '已提取待核' : '已提取') : snapshot.loading ? '加载未完成' :
    shown.has(k) ? '页面有区段但未提取' : absent.has(k) ? '页面未展示' : cutoff ? '截止前未确认' : snapshot.clipped || coverage?.failed ? '覆盖不全' : '未能确认']));
  const keyFields = {};
  for (const k of Object.hasOwn(profileFields,profile) ? profileFields[profile] : []) {
    keyFields[k] = quality[k];
    if (!fields[k]) issues.add('岗位关键字段' + headings[k][0] + '：' + quality[k]);
  }
  if (profile === 'customerProjects') {
    // A generic project section is not evidence of a customer project.
    const customer = [fields.projects, fields.work].filter(f => f &&
      /(?:客户|客戶|甲方|大客).{0,24}项目|项目.{0,24}(?:客户|甲方)|客户项目经历|客户项目经验/.test(f.value));
    const titled = /^(?:客户项目经历|客户项目经验)[：:]?/m.test(reference || '') && fields.projects;
    keyFields.customerProjects = titled ? quality.projects : customer.length
      ? (customer.some(f => f.review) ? '已提取待核' : '有文本线索') : '未能确认';
    if (keyFields.customerProjects === '未能确认') issues.add('客户项目区段待核');
  }
  return { fields, quality, consistency, keyFields, coverage, cutoff, attachmentRestricted: !!snapshot.restricted, attempts, missing: missing(), issues: [...issues],
    state: issues.size ? '人工复核' : '核心区段已提取', rendering: snapshot.rendering };
}

async function capture(root, label, plan, options, browser = runBrowser) {
  const registry = readRoles(root);
  const role = registry.resolve(label);
  if (!role?.id || registry.resolve(plan.roleId) !== role || role.version !== plan.version
    || versionInfo(root, registry.context, role) !== '已核对') throw new Error('岗位或版本未核对');
  const simulation = options.simulation === true;
  if (simulation === (options.live === true) || simulation !== plan.simulation) throw new Error('运行模式不一致');
  const platform = simulation ? plan.aiPlatform : status(root).ai;
  const route = platform === '猎聘' ? 'resume-liepin' : platform === 'BOSS直聘' ? 'resume-boss' : null;
  if (!route || plan.platform !== platform) throw new Error('非 AI 接管平台');
  const platformId = plan.platformId;
  if (typeof platformId !== 'string' || !/^[\w=-]{1,256}$/.test(platformId)) throw new Error('需指定单个稳定平台 ID');
  let snapshot;
  if (simulation) {
    snapshot = plan.mock;
    if (!snapshot || snapshot.platformId !== platformId || snapshot.platform !== platform) throw new Error('模拟身份不匹配');
  } else {
    if ('mock' in plan || 'aiPlatform' in plan || !/^(已开放|开放中|在招)/.test(role.status)) throw new Error('实页参数或岗位状态待核');
    guard(root, route);
    snapshot = await browser(route, { platformId, job: role.name });
    if (snapshot.error || snapshot.platformId !== platformId || snapshot.platform !== platform) throw new Error('在线简历未核实或页面受限');
  }
  const engines = simulation ? {
    ocr: snapshot.ocr === undefined ? localOcr : image => snapshot.frames ? snapshot.ocr[image] : snapshot.ocr,
    vision: () => snapshot.vision,
  } : { ocr: localOcr, vision: localVision };
  const file = path.join(root, '01-jd', '_internal', 'resume-profiles.json');
  const profiles = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const result = await extract(snapshot, engines, profiles[role.id]);
  return { roleId: role.id, version: role.version, platform, platformId, operator: 'ai', simulation, ...result };
}

function summary({ platformId, fields, ...meta }) {
  return { ...meta, fields: Object.fromEntries(Object.entries(fields).map(([k,f]) =>
    [k, f && { source: f.source, length: f.value.length, review: f.review }])) };
}

module.exports = { capture, extract, sections, summary, localOcr };
