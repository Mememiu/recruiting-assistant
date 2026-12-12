'use strict';
const { beforeHonors } = require('./resume-boundary');

// Keep punctuation that changes meaning (C++, C#, date ranges and decimals).
const canonical = text => text.normalize('NFKC').replace(/[\s·•|｜]+/gu, '');
const controls = /^(?:简历编号|简历ID|已上传附件简历|附件简历(?:$|[:：])|向.{0,15}索要|获取联系方式|获取电话|意向沟通|立即沟通|简历评价|下载简历|作品展示|觉得.{0,12}还不错|打招呼|立即联系|收藏简历|举报简历|相似人才|推荐人才|更多简历|在线沟通)/i;
function cleanField(text) {
  const value = [];
  for (const line of text.split(/\r?\n/)) {
    if (controls.test(line.trim())) break;
    value.push(line);
  }
  return value.join('\n').trim();
}

// Join only adjacent screens. Require a long unique anchor or multiple matching
// lines near both edges. Never globally deduplicate a CV (jobs can repeat).
function stitch(texts) {
  const lines = [], joins = [];
  let lastSize = 0;
  for (const text of texts) {
    const next = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length) {
      const a = lines.map(canonical), b = next.map(canonical);
      let best, ambiguous = false;
      for (let i = a.length - Math.ceil(lastSize * .65); i < a.length; i++) {
        for (let j = 0; j < Math.min(3,b.length); j++) {
          let n = 0, score = 0;
          while (i+n < a.length && j+n < b.length && a[i+n] && a[i+n] === b[j+n]) {
            score += a[i+n++].length;
          }
          if (score < 8 || (n === 1 && score < 14)) continue;
          if (!best || score > best.score) { best = {i,j,n,score}; ambiguous = false; }
          else if (score === best.score && i-j !== best.i-best.j) ambiguous = true;
        }
      }
      if (!best || ambiguous) {
        joins.push({matched:0, review:true});
        lines.push(...next);
      } else {
        const {i,j,n} = best;
        const tail = lines.slice(i+n);
        const rest = next.slice(j+n);
        // Preserve divergent lines unless the last partial line is completed.
        let consumed = 0;
        while (consumed < tail.length && consumed < rest.length &&
          canonical(rest[consumed]).startsWith(canonical(tail[consumed]))) consumed++;
        joins.push({matched:n, review:consumed !== tail.length});
        lines.splice(i+n,consumed,...rest.slice(0,consumed));
        lines.push(...rest.slice(consumed));
      }
    } else lines.push(...next);
    lastSize = next.length;
  }
  return { text:lines.join('\n'), joins };
}

async function readFrames(frames, engines, issues) {
  const texts = [];
  let cutoff = false;
  let end = 0, failed = 0;
  for (const f of frames) {
    if (f.top > end + 2 || f.total !== frames[0].total) issues.add('画面覆盖不连续');
    end = f.top + f.height;
    let text;
    try { text = await engines.ocr(f.image); } catch {}
    if (typeof text !== 'string' || !text.trim()) {
      failed++;
      issues.add('部分画面识别失败');
      // Do not silently attribute a continuation after a gap to a preceding heading.
      break;
    } else {
      const kept = beforeHonors(text);
      texts.push(kept);
      if (kept !== text) { cutoff = true; break; }
    }
  }
  const reachedEnd = !!frames.at(-1).end && end >= frames[0].total - 2;
  if (!reachedEnd) issues.add('未确认末屏');
  const { text, joins } = stitch(texts);
  if (joins.some(j => j.review)) issues.add('跨屏衔接待核');
  return { text, cutoff, coverage:{ screens:frames.length, processed:texts.length + failed, reachedEnd, failed, joins } };
}

module.exports = { canonical, controls, cleanField, stitch, readFrames };
