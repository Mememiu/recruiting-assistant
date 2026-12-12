'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const runnerPath = path.resolve(__dirname, '../../../scripts/ego-browser/run.sh');
const clean = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const field = (source, pattern) => source.match(pattern)?.[1] || null;

function parseBrowserOutput(stdout, stderr) {
  // ego-browser may put console.log on stderr. Each script emits one JSON object.
  for (const stream of [stdout, stderr]) {
    const start = stream.indexOf('{');
    const end = stream.lastIndexOf('}');
    if (start < 0 || end < start) continue;
    try {
      return JSON.parse(stream.slice(start, end + 1));
    } catch {
      // Ignore diagnostic text and try the other stream.
    }
  }
  throw new Error('未收到有效的 ego-browser 列表结果');
}

function runBrowser(channel, args) {
  const result = spawnSync('sh', [runnerPath, channel, JSON.stringify(args)], {
    encoding: 'utf8',
    maxBuffer: (channel === 'resume-boss' ? 40 : 4) * 1024 * 1024,
  });
  if (result.error) throw new Error('无法启动 ego-browser 包装器', { cause: result.error });
  if (result.status !== 0) throw new Error(`ego-browser 执行失败（${result.signal || result.status}）`);
  return parseBrowserOutput(result.stdout, result.stderr);
}

function toSample(card, channel) {
  const detail = clean(channel === 'search' ? card.detail : card.baseInfo);
  const summary = clean(channel === 'search' ? card.text : card.advantage);
  const expectation = clean(card.expect);
  const company = field(summary, /(?:^|[\s|｜；;])(?:当前公司|现公司|公司)\s*[:：]\s*([^|｜；;]+?)(?=\s+(?:期望|院校|学历|职位)\s*[:：]|[|｜；;]|$)/u);
  return {
    name: clean(card.name) || null,
    platformId: clean(card.geekId) || null,
    company: clean(card.company) || clean(company) || null,
    expectedCity: clean(card.expectedCity) || field(expectation || summary, /期望(?:城市\s*[:：]?\s*|\s*[:：]\s*)([^\s|｜·、/；;]+)/u),
    age: field(detail, /(?:^|\D)(\d{2})\s*岁/u),
    experienceYears: field(detail, /(?:^|[^\d.])(\d{1,2}(?:\.\d+)?\s*(?:[-–—~至]\s*\d{1,2}\s*)?年(?:\s*(?:以上|以内))?|经验不限|应届(?:生)?)/u),
    education: field(detail, /(博士|硕士|本科|大专|专科|高中|中专)/u),
    salary: clean(card.salary) || field(detail, /((?:\d+(?:\.\d+)?\s*[-–—~至]\s*)?\d+(?:\.\d+)?\s*[Kk](?:\s*[·x×]\s*\d+\s*薪)?|面议)/u),
    experience: clean(card.experience) || null,
    expectation: expectation || null,
    detail: detail || null,
    summary: summary || null,
  };
}

function normalizeBatch(data, channel, requested) {
  if (!data || data.error || data.loginWall || data.loginRequired) {
    throw new Error(data?.error || '招聘平台登录态不可用');
  }
  const actual = clean(channel === 'search' ? data.keyword : data.selectedJob);
  if (actual !== requested) throw new Error(channel === 'search' ? '搜索关键词未核对通过' : '推荐池未确认选中指定岗位');
  if (!Array.isArray(data.cards)) throw new Error('列表结果缺少卡片数组');

  const seen = new Set();
  const samples = [];
  for (const card of data.cards) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) throw new Error('列表卡片格式异常');
    const sample = toSample(card, channel);
    if (!sample.name && !sample.platformId && !sample.summary) continue;
    // Display names can collide. Without an ID, only remove identical cards inside this batch.
    const key = sample.platformId ? `id:${sample.platformId}` : JSON.stringify(sample);
    if (seen.has(key)) continue;
    seen.add(key);
    samples.push(sample);
  }
  return {
    channel,
    requested,
    status: samples.length ? 'samples' : 'no-visible-samples',
    samples,
  };
}

async function collectLists({ job, keywords }, run = runBrowser) {
  const role = clean(job);
  const queries = [...new Set(keywords.map(clean).filter(Boolean))];
  if (!role || !queries.length) throw new Error('请提供岗位名和至少一个搜索关键词');
  const batches = [];
  for (const keyword of queries) {
    batches.push(normalizeBatch(await run('search', { keyword, mapping: true }), 'search', keyword));
    if (run === runBrowser) await sleep(3500);
  }
  batches.push(normalizeBatch(await run('recommend', { job: role, exactJob: true }), 'recommend', role));
  return { job: role, batches };
}

if (require.main === module) {
  const [job, ...keywords] = process.argv.slice(2);
  if (job === '--help' || !job || !keywords.length) {
    const output = job === '--help' ? process.stdout : process.stderr;
    output.write("用法：node skills/market-talent-mapping/scripts/collect-lists.js '岗位名' '关键词' ['更多关键词']\n");
    process.exitCode = job === '--help' ? 0 : 2;
  } else {
    collectLists({ job, keywords })
      .then((result) => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
      .catch((error) => {
        process.stderr.write(`Mapping 列表取数失败：${error.message}\n`);
        process.exitCode = 1;
      });
  }
}

module.exports = { collectLists, parseBrowserOutput, runBrowser, toSample };
