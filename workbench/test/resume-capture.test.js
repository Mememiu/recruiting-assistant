'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { capture, extract, summary, sections } = require('../lib/resume-capture');
const { readRoles, versionInfo } = require('../lib/roles');
const { assign, guard } = require('../../scripts/ego-browser/platform');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'resume-pilot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  fs.mkdirSync(path.join(root, '01-jd/_internal'), { recursive: true });
  write('CONTEXT.md', '## 三、规则\n### DEMO 甲\n示例\n## 四、岗位\n|甲|A|已开放|01-jd/a.md|01-jd/_internal/a.md|DEMO|Alias|v1|');
  write('01-jd/a.md','test');
  write('01-jd/_internal/a.md','notes');
  const registry = readRoles(root);
  versionInfo(root,registry.context,registry.roles[0],true);
  return root;
}

const dom = { work: '模拟公司', projects: '模拟项目', education: '模拟学校' };
const target = { roleId:'DEMO', version:'v1', platform:'猎聘', platformId:'private-id' };

test('模拟不启动浏览器，摘要不包含原文、图像或标识，附件受限只读在线字段', async (t) => {
  const root = setup(t);
  const result = await capture(root,'Alias',{ ...target, simulation:true, aiPlatform:'猎聘',
    mock:{ ...target, dom, restricted:true, rendering:'dom', image:'mock' } },
    { simulation:true }, () => assert.fail('browser'));
  assert.deepEqual(result.attempts,[{source:'dom',added:3}]);
  assert.equal(result.attachmentRestricted,true);
  assert.doesNotMatch(JSON.stringify(summary(result)),/private-id|模拟公司|mock/);
  assert.ok(!fs.existsSync(path.join(root,'runtime')));
  assert.ok(!fs.existsSync(path.join(root,'02-sourcing')));
});

test('仅补缺，DOM 优先，重复字段冲突和图片来源标为待核', async () => {
  const order = [];
  const r = await extract({ dom:{work:'甲'},ax:'工作经历\n乙\n教育经历\n丙',image:'fake' },{
    ocr:()=>{order.push('ocr');throw Error('offline');},
    vision:(_, missing)=>{order.push('vision');assert.deepEqual(missing,['projects']);return { projects:'丁' };}
  });
  assert.deepEqual(order,['ocr','vision']);
  assert.equal(r.fields.work.value,'甲');
  assert.equal(r.fields.education.source,'ax');
  assert.equal(r.fields.projects.source,'vision');
  assert.match(r.issues.join(''),/来源冲突/);
  assert.equal(r.state,'人工复核');
});

test('OCR 成功后不调用视觉模型，截断和未识别的文字不会变成初筛结论', async () => {
  let calls = 0;
  const result = await extract({ dom:'', image:'fake', clipped:true },{
    ocr:()=> '工作经历\n示例甲\n教育经历\n学校乙\n项目经验\n项目丙',
    vision:()=>{ calls++; },
  });
  assert.equal(calls,0);
  assert.equal(result.fields.work.source,'ocr');
  assert.equal(result.state,'人工复核');
  assert.deepEqual(result.missing,[]);
  const empty = await extract({ dom:'', image:'fake' },{ ocr:()=>'', vision:()=>({}) });
  assert.equal(empty.fields.education,null);
  assert.equal(empty.missing.length,3);
  assert.equal(empty.state,'人工复核');
  assert.ok(!('outcome' in empty));
});

test('权限、附件与导航边界不可通过识别降级绕过',async()=>{
  await assert.rejects(extract({blocked:true},{}),/受限/);
  const r = await extract({dom:'工作经历\n模拟\n已上传附件简历\n不得并入',restricted:true,image:'fake'}, {});
  assert.deepEqual(r.attempts,[{source:'dom',added:1}]);
  assert.equal(r.fields.work.value,'模拟');
  assert.deepEqual(sections('个人优势\n示例\n立即沟通\n导航'),{summary:'示例'});
});

test('平台分工与身份校验先于取数，错误岗位、版本、返回标识均拒绝',async(t)=>{
  const root = setup(t);
  const plan = {...target,simulation:false};
  const routes = [];
  const run = (patch={})=>capture(root,'甲',{ ...plan,...patch },{ live:true }, (route,args)=>{
    routes.push(route);
    assert.equal(args.job,'甲');
    return {...target,dom};
  });
  await assert.rejects(run(),/接管/);
  assign(root,'BOSS直聘');
  assert.throws(()=>guard(root,'resume-liepin'),/隔离/);
  await assert.rejects(run(),/接管/);
  assign(root,'猎聘');
  await assert.rejects(run({version:'v2'}),/版本/);
  await assert.rejects(run({platformId:'a/b'}),/稳定/);
  await assert.rejects(run({simulation:true}),/模式/);
  assert.equal(routes.length,0);
  await assert.rejects(run({platformId:'different'}),/核实/);
  await run();
  assert.deepEqual(routes,['resume-liepin','resume-liepin']);
});

test('两个浏览器适配器在模拟页面定位同一目标，正文只读且关闭任务空间',async()=>{
  const script=fs.readFileSync(path.resolve(__dirname,'../../scripts/ego-browser/resume.js'),'utf8');
  for(const boss of [false,true]){
    let closed=false, clicked=0, out;
    const url = new URL('https://lpt.liepin.com/cvview/showresumedetail?resIdEncode=fake');
    const canvas = {offsetWidth:300,toDataURL:()=> 'data:image/png;base64,FAKE'};
    const body = { innerText:boss?'':'在线简历\n意向沟通\n求职意向\n模拟岗位\n工作经历\n模拟公司\n教育经历\n模拟学校\n项目经历\n模拟项目\n语言能力\n模拟外语\n获取电话\n普通话\n已上传附件简历\n简历编号\n隐私',
      querySelectorAll:(q)=>q==='canvas' && boss?[canvas]:[],
      querySelector:q=>({'.xpath-work-experience':{innerText:dom.work},'.xpath-project-experience-wrap':{innerText:dom.projects},'.xpath-education-experience-wrap':{innerText:dom.education}}[q]),
      offsetWidth:400, getBoundingClientRect:()=>({left:0,top:0,width:300,height:400}) };
    const frameBody={...body,querySelector:q=>q==='iframe'?{contentDocument:{body,querySelector:()=>canvas}}:null};
    const name={offsetWidth:1,closest:()=>null,click:()=>clicked++};
    const card={getAttribute:()=> 'fake',querySelector:q=>q==='.name'?name:null};
    const d={ body,querySelector:q=>q.includes('dropmenu')?{innerText:'甲'}:q.includes('resume-detail')?frameBody:null,querySelectorAll:()=>[card,card] };
    const document={body,querySelector:q=>boss?{contentDocument:d,getBoundingClientRect:body.getBoundingClientRect}:body};
    const page={goto:async()=>{},waitForTimeout:async()=>{},waitForSelector:async()=>{},evaluate:async(fn,arg)=>fn(arg),waitForFunction:async(fn,arg)=>assert.ok(fn(arg)),cdp:async()=>{throw Error('AX unavailable');}};
    await vm.runInNewContext('(async()=>{'+script+'})()',{
      __ARGS__:{route:boss?'resume-boss':'resume-liepin',job:'甲',platformId:'fake'},
      document,location:url,URL,innerWidth:1000,innerHeight:800,scrollX:0,scrollY:0,
      taskSpace:async()=>({page:()=>page,finish:async()=>{closed=true;}}),console:{log:v=>{out=JSON.parse(v);}},
    });
    assert.equal(closed,true);
    assert.equal(clicked,boss?1:0);
    assert.equal(out.rendering,boss?'canvas':'dom');
    if(boss) assert.equal(out.image,'FAKE');
    else {
      assert.equal(out.dom.work,dom.work);
      const r=await extract(out,{},'languages');
      assert.equal(r.fields.intention.value,'模拟岗位');
      assert.equal(r.fields.languages.value,'模拟外语\n普通话');
      assert.equal(r.consistency.languages,'一致');
      assert.doesNotMatch(JSON.stringify(r),/意向沟通|获取电话|隐私/);
    }
  }
});

const {beforeHonors}=require('../lib/resume-boundary');
const {Ledger}=require('../lib/ledger');
const {stitch}=require('../lib/resume-quality');
const frames=['a','b','c'].map((image,i)=>({image,top:i*70,height:100,total:240,end:i===2}));

test('客户项目 三屏覆盖、相邻重叠去重、跨屏保留工作内容，截止后不补采',async()=>{
  const text={a:'工作经历\n甲公司客户续单及业务跟踪\n客户维护和年度计划',
    b:'甲公司客户续单及业务跟踪\n客户维护和年度计划\n项目经历\n模拟重点客户续单项目记录及实施情况',
    c:'模拟重点客户续单项目记录及实施情况\n教育经历\n甲大学\n所 获 荣 誉\n尾部不入账\n技能标签\n隐藏'};
  const r=await extract({frames,rendering:'canvas'},{ocr:i=>text[i]});
  assert.equal(r.coverage.reachedEnd,true);
  assert.deepEqual(r.coverage.joins.map(j=>j.matched),[2,1]);
  assert.equal(r.fields.education.value,'甲大学');
  assert.equal(r.fields.work.value.split('\n').length,2);
  assert.ok(r.cutoff);
  assert.doesNotMatch(JSON.stringify(r),/尾部|隐藏/);
});

test('跨屏不确定、识别失败与覆盖不足均显式标注',async()=>{
  assert.equal(stitch(['前文','后文']).joins[0].review,true);
  const r=await extract({frames:frames.slice(0,2),clipped:true},{ocr:i=>i==='a'?'工作经历\n示例':''});
  assert.equal(r.coverage.failed,1);
  assert.equal(r.coverage.reachedEnd,false);
  assert.equal(r.quality.education,'覆盖不全');
  assert.equal(r.state,'人工复核');
});

test('模拟外语技术支持：无项目区段不触发 OCR，清理编号与沟通控件',async()=>{
  const r=await extract({rendering:'dom',absent:['projects'],dom:{work:'技术支持',education:'甲大学'},
    raw:'语言能力\n模拟外语\n普通话\n简历编号\n12345\n获取电话\n意向沟通',image:'mock'}, {});
  assert.equal(r.fields.languages.value,'模拟外语\n普通话');
  assert.equal(r.quality.projects,'页面未展示');
  assert.deepEqual(r.attempts,[{source:'dom',added:3}]);
  assert.doesNotMatch(JSON.stringify(r),/12345|获取电话/);
});

test('教育分隔符差异不报冲突，加载中不判缺失或进行图像补采',async()=>{
  const r=await extract({dom:{education:'甲大学\n工学'},ax:'教育经历\n甲大学 · 工学\n工作经历\n模拟公司\n项目经历\n示例'}, {});
  assert.deepEqual(r.issues,[]);
  const pending=await extract({loading:true,dom:{},absent:['projects'],image:'mock'}, {});
  assert.equal(pending.quality.projects,'加载未完成');
  assert.equal(pending.attempts.length,1);
});

test('所获荣誉截止覆盖 DOM 独立节点、可访问性树、OCR 和后续屏',async()=>{
  const raw='工作经历\n甲\n## 所获荣誉\n未入账\n教育经历\n尾部';
  for (const sample of [{raw,dom:{work:'甲',education:'尾部'},ax:raw,image:'mock'},
    {ax:raw, image:'mock'}, {image:'mock'}, {frames}]) {
    const r=await extract(sample,{ocr:()=>raw,vision:()=>({education:'不应补回'})});
    assert.ok(r.cutoff);
    assert.equal(r.fields.work.value,'甲');
    assert.equal(r.fields.education,null);
    assert.ok(!r.attempts.some(a=>a.source==='vision'));
    if(sample.frames) assert.equal(r.coverage.processed,1);
  }
  assert.equal(beforeHonors('说明个人所获荣誉情况'),'说明个人所获荣誉情况');
  assert.equal(beforeHonors('正文\n【所获荣誉】后文'),'正文');
});

test('临时台账仅截断新写内容，历史单元格不回改',t=>{
  const root=setup(t);
  fs.writeFileSync(path.join(root,'fake.csv'),'序号,姓名,备注,AI建议\n1,甲,"旧值\n所获荣誉\n历史",\n');
  const ledger=new Ledger({dataHome:root,ledger:'fake.csv',backupDir:'tmp'});
  const {header,rows}=ledger.read();
  rows[0][3]='新摘要\n所获荣誉：奖项\n后文';
  rows.push(['2','乙','背景 所获荣誉 后文','摘要\n所 获 荣 誉\n尾部']);
  ledger.write(header,rows);
  assert.deepEqual(ledger.read().rows,[['1','甲','旧值\n所获荣誉\n历史','新摘要'],['2','乙','背景','摘要']]);
});

test('模拟外语岗位：页面显示却漏采，受限不补，允许时可用 AX 补齐',async()=>{
  const visibleText='工作经历\n模拟公司\n教育经历\n模拟学校\n项目经历\n模拟项目\n语言能力\n模拟外语\n普通话';
  const sample={rendering:'dom',dom,raw:'',visibleText,ax:visibleText};
  const r=await extract({...sample,restricted:true},{},'languages');
  assert.equal(r.keyFields.languages,'页面有区段但未提取');
  assert.equal(r.state,'人工复核');
  assert.equal(r.attempts.length,1);
  const fixed=await extract(sample,{},'languages');
  assert.equal(fixed.fields.languages.source,'ax');
  assert.equal(fixed.consistency.languages,'一致');
  const partial=await extract({...sample,raw:'语言能力\n模拟外语'},{},'languages');
  assert.equal(partial.consistency.languages,'与页面不一致');
  assert.equal(partial.keyFields.languages,'已提取待核');
});

test('岗位独立检查，未展示语言不启动 OCR，普通项目不能代替客户项目',async()=>{
  const sample={dom,rendering:'dom',image:'fake'};
  const ko=await extract(sample,{},'languages');
  assert.equal(ko.keyFields.languages,'未能确认');
  assert.equal(ko.attempts.length,1);
  assert.equal(ko.state,'人工复核');
  const kam=await extract(sample,{},'customerProjects');
  assert.equal(kam.keyFields.customerProjects,'未能确认');
  assert.equal(kam.keyFields.languages,undefined);
  const ok=await extract({dom:{...dom,projects:'模拟客户项目交付'}},{},'customerProjects');
  assert.equal(ok.keyFields.customerProjects,'有文本线索');
});

test('所获荣誉后的语言字段不作为漏采目标',async()=>{
  const raw='工作经历\n甲\n所获荣誉\n语言能力\n尾部';
  const r=await extract({rendering:'dom',raw,visibleText:raw,dom:{languages:'尾部'},ax:raw},{},'languages');
  assert.equal(r.keyFields.languages,'截止前未确认');
  assert.equal(r.consistency.languages,undefined);
  assert.doesNotMatch(JSON.stringify(r),/尾部/);
});

test('3.5.2 独立语言区块不被包含附加信息的二次结果覆盖',async()=>{
  const languages='模拟甲语\n模拟乙语\n普通话';
  const raw='语言能力\n'+languages+'\n附加信息\n无关文字';
  const r=await extract({raw,visibleText:raw,rendering:'dom',dom:{languages},scoped:{languages},
    targeted:{languages:languages+'\n附加信息\n无关文字'}},{},'languages');
  assert.equal(r.fields.languages.value,languages);
  assert.equal(r.consistency.languages,'一致');
  assert.doesNotMatch(JSON.stringify(r),/无关文字/);
});

test('3.5.2 只从可见区段补读缺失或截短字段，保留附件简历开头的正文',async()=>{
  const visibleText='工作经历\n附件简历中提到模拟设备\n求职意向\n模拟岗位\n语言能力\n模拟甲语\n模拟乙语';
  const r=await extract({visibleText,rendering:'dom',dom:{languages:'模拟甲语',work:'附件简历中提到模拟设备'},
    targeted:{intention:'模拟岗位',languages:'模拟甲语\n模拟乙语',skills:'区段之外'}},{},'languages');
  assert.deepEqual(r.attempts[1],{source:'dom-retry',fields:['languages','intention']});
  assert.equal(r.fields.work.value,'附件简历中提到模拟设备');
  assert.equal(r.fields.skills,null);
  assert.equal(r.fields.languages.value,'模拟甲语\n模拟乙语');
});
