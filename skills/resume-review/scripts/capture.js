#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const fs = require('node:fs');
const { capture, summary } = require('../../../workbench/lib/resume-capture');

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    simulation: { type: 'boolean' }, live: { type: 'boolean' }, full: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const usage = 'capture.js <岗位> <单人计划.json> (--simulation | --live) [--full]';
  if (values.help) return console.log(usage);
  if (positionals.length !== 2) throw Error(usage);
  let plan;
  try { plan = JSON.parse(fs.readFileSync(positionals[1], 'utf8')); }
  catch { throw Error('无法读取单人计划'); }
  const result = await capture(process.cwd(), positionals[0], plan, values);
  console.log(JSON.stringify(values.full ? result : summary(result), null, 2));
}
main().catch((err) => { console.error(err.message); process.exitCode = 1; });
