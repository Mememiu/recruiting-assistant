// One explicitly selected online resume. The shell wrapper injects the guarded route.
const args = __ARGS__;
const boss = args.route === 'resume-boss';
if ((!boss && args.route !== 'resume-liepin') || !/^[\w=-]{1,256}$/.test(args.platformId || '') || !args.job) throw Error('目标无效');
const task = await taskSpace('recruit-resume-read');
try {
  const page = task.page('p1');
  const frame = 'iframe[name="recommendFrame"]';
  const selector = boss ? '.dialog-wrap.active .resume-detail-wrap' : '.xpath-resume-body';
  if (boss) {
    await page.goto('https://www.zhipin.com/web/chat/recommend');
    await page.waitForSelector('.card-item .name, .candidate-card-wrap .name', { timeout: 12000 });
    await page.evaluate(({ frame, job, platformId }) => {
      const d = document.querySelector(frame)?.contentDocument;
      const title = d?.querySelector('.job-selecter-wrap .ui-dropmenu-label')?.innerText.trim().split(/\s+_\s+/)[0];
      if (!d || title !== job || d.querySelector('.dialog-wrap.active')) throw Error('岗位未核实');
      const matches = [...d.querySelectorAll('.candidate-card-wrap, .card-list .card-item, .geek-list .geek-card')]
        .filter((e) => {
          const inner = e.querySelector('.card-inner') || e;
          return (inner.getAttribute('data-geekid') || inner.getAttribute('data-geek')) === platformId;
        });
      // Nested wrappers share one name element. Separate cards with the same ID are ambiguous.
      const targets = [...new Set(matches.map(e => e.querySelector('.name')).filter(e => e?.offsetWidth))];
      const target = targets.length === 1 && targets[0];
      if (!target || !target.offsetWidth || target.closest('button,a,.button-chat-wrap')) throw Error('身份未确认');
      target.click();
    }, { frame, job: args.job, platformId: args.platformId });
  } else {
    await page.goto('https://lpt.liepin.com/cvview/showresumedetail?resIdEncode=' + encodeURIComponent(args.platformId));
  }
  await page.waitForFunction(({ boss, frame, selector }) => {
    const d = boss ? document.querySelector(frame)?.contentDocument : document;
    const root = d?.querySelector(selector);
    const doc = root?.querySelector('iframe')?.contentDocument;
    return !!root?.offsetWidth && (root.innerText.trim().length > 20 || doc?.body?.innerText.trim().length > 20 || !!doc?.querySelector('canvas'));
  }, { boss, frame, selector }, { timeout: 12000 });
  if (!boss) {
    const expandable = await page.evaluate(() => {
      const button = document.querySelector('.xpath-resume-body button.xpath-resume-highlights-btn');
      return button?.innerText.trim() === '展开' && button.offsetWidth > 0;
    });
    if (expandable) {
      await page.click('.xpath-resume-body button.xpath-resume-highlights-btn', { label: '展开在线简历亮点' });
      await page.waitForFunction(() => document.querySelector('.xpath-resume-body button.xpath-resume-highlights-btn')?.innerText.trim() !== '展开', null, {timeout:2500}).catch(()=>{});
      await page.waitForTimeout(400);
    }
  }
  if (boss) await page.waitForTimeout(600);
  const snapshot = await page.evaluate(({ boss, frame, selector, platformId }) => {
    const outer = boss && document.querySelector(frame);
    const d = boss ? outer?.contentDocument : document;
    const wrapper = d?.querySelector(selector);
    if (!wrapper || !wrapper.offsetWidth || /安全验证|扫码登录|确认支付|无查看权限/.test(d.body.innerText)) throw Error('页面受限');
    if (!boss && (location.hostname !== 'lpt.liepin.com' || new URL(location.href).searchParams.get('resIdEncode') !== platformId)) throw Error('身份变化');
    const nested = wrapper.querySelector('iframe');
    const root = nested ? nested.contentDocument?.body : wrapper;
    if (!root) throw Error('正文不可用');
    const canvas = [...root.querySelectorAll('canvas')].find((c) => c.offsetWidth > 200);
    const part = (css) => root.querySelector(css)?.innerText?.trim();
    const dom = boss ? root.innerText : {
      work: part('.xpath-work-experience'), projects: part('.xpath-project-experience-wrap'),
      education: part('.xpath-education-experience-wrap'), summary: part('.xpath-resume-highlights-wrapper'),
    };
    const restricted = root.querySelector('.xpath-no-authorization-wrap-gray');
    const clipped = !!canvas || !!root.querySelector('button.xpath-resume-highlights-btn')?.innerText.includes('展开')
      || [...root.querySelectorAll('*')].some((el) => el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 5
        && getComputedStyle(el).overflowY === 'hidden' && el.innerText?.length > 40);
    // Read only the online body. Do not click, OCR or transcribe attachment and purchase controls.
    let image;
    if (canvas && !restricted) {
      try { image = canvas.toDataURL('image/png').split(',')[1]; } catch {}
    }
    const box = wrapper.getBoundingClientRect();
    const parent = outer && outer.getBoundingClientRect();
    const x = box.left + (parent?.left || 0);
    const y = box.top + (parent?.top || 0);
    const clip = !restricted && box.width && box.height && box.height < 12000 && x >= 0 && y >= 0
      && (!boss || (x + box.width <= innerWidth && y + box.height <= innerHeight))
      ? { x: x + scrollX, y: y + scrollY, width: box.width, height: box.height, scale: 1 } : null;
    // Keep the visible online body as an independent reference. Toolbar actions
    // may occur before or between sections. Only attachment/footer blocks end it.
    const clean = text => text.split(/\r?\n/).map(l=>l.trim()).filter(l=>l &&
      !/^(意向沟通|获取电话|立即沟通|下载简历|收藏简历|打招呼|展开|收起)$/.test(l)).join('\n');
    const lines = boss ? [] : root.innerText.split(/\r?\n/).map(l=>l.trim());
    const labels = {求职意向:'intention',求职期望:'intention',期望职位:'intention',
      技能标签:'skills',专业技能:'skills',技能特长:'skills',语言能力:'languages',语言技能:'languages'};
    const stop = /^(?:求职意向|求职期望|期望职位|技能标签|专业技能|技能特长|语言能力|语言技能|工作经历|项目经历|教育经历|所获荣誉|资格证书|附件简历|简历编号|已上传附件简历|简历评价|培训经历|附加信息|其他信息)[：:]?$/;
    let footer = lines.findIndex(l=>/^(附件简历|已上传附件简历|简历评价|向TA索要附件简历|简历编号)(?:[：:].*)?$/.test(l));
    const nodes = boss ? [] : [...root.querySelectorAll('h2,h3,h4,span,div,strong,p,label')].filter(e=>
      !e.children.length && e.offsetWidth && !e.closest('button,.xpath-no-authorization-wrap-gray'));
    // Prefer the actual attachment heading with its action block, never a prose prefix.
    const attachment = nodes.find(e=>e.innerText.trim()==='附件简历' &&
      /已上传附件简历|向TA索要|下载附件/.test(e.parentElement?.parentElement?.innerText || ''));
    if (attachment && root.ownerDocument?.createRange) {
      const range = root.ownerDocument.createRange();
      range.selectNodeContents(root);
      range.setEndBefore(attachment);
      let remaining = (range.toString().match(/附件简历/g)||[]).length;
      const index = lines.findIndex(l=>l.includes('附件简历') && --remaining < 0 && l==='附件简历');
      if (index >= 0) footer = index;
    }
    const online = footer < 0 ? lines : lines.slice(0,footer);
    const raw = clean(online.join('\n'));
    const targeted = {};
    const scoped = {};
    const headers = new Set(nodes.filter(n=>n.closest('[class*="header--"]')).map(n=>n.innerText.trim()));
    if (!boss) {
      if (dom.summary) dom.summary = clean(dom.summary);
      for (const node of nodes) {
        const title = node.innerText.trim();
        const key = labels[title.replace(/[：:]$/,'')];
        if (!Object.hasOwn(labels,title.replace(/[：:]$/,'')) || !online.includes(title)) continue;
        const section = node.closest('[class*="contentWrap--"]');
        if (section && root.contains(section)) {
          const [heading,...body] = clean(section.innerText).split('\n');
          if (heading===title && body.length && raw.includes(body.join('\n'))) {
            scoped[key]=dom[key]=body.join('\n');
            continue;
          }
        }
        for (let box=node.parentElement; box && box!==root; box=box.parentElement) {
          const block=clean(box.innerText).split('\n');
          if (block[0]!==title || block.length<2) continue;
          const end=block.findIndex((l,i)=>i>0 && stop.test(l));
          const value=block.slice(1,end<0?undefined:end).join('\n');
          if (value && raw.includes(value)) dom[key]=value;
          break;
        }
      }
      // Independent second pass from the visible heading to the next section.
      for (let i=0;i<online.length;i++) {
        const label=online[i].replace(/[：:]$/,'');
        if (!Object.hasOwn(labels,label)) continue;
        const key=labels[label];
        let end=i+1;
        while(end<online.length && !stop.test(online[end]) && !headers.has(online[end])) end++;
        const value=clean(online.slice(i+1,end).join('\n'));
        if (!scoped[key] && value && value!==dom[key]) targeted[key]=value;
      }
    }
    return { dom, raw, targeted, scoped, visibleText: online.join('\n'),
      loading: !!root.querySelector('[aria-busy="true"],.ant-spin-spinning,.ant-lpt-spin-spinning'),
      nested: !!nested, restricted: !!restricted, rendering: canvas ? 'canvas' : 'dom', clipped, image, clip };
  }, { boss, frame, selector, platformId: args.platformId });
  if (!boss && !snapshot.loading && !snapshot.clipped && snapshot.dom.work && snapshot.dom.education &&
    !/^(工作经历|教育经历|暂无|未填写)$/.test(snapshot.dom.work) &&
    !/^(工作经历|教育经历|暂无|未填写)$/.test(snapshot.dom.education)) {
    snapshot.absent = !snapshot.dom.projects && !/^(客户项目经历|客户项目经验|项目经历|项目经验)/m.test(snapshot.raw) ? ['projects'] : [];
  }
  if (boss && snapshot.image && snapshot.rendering === 'canvas' && snapshot.nested) {
    const frames = [];
    let size = 0;
    for (let step = 0; step < 24; step++) {
      const tile = await page.evaluate(async ({ frame, selector, job, step }) => {
        const d = document.querySelector(frame)?.contentDocument;
        const wrap = d?.querySelector(selector);
        const iframe = wrap?.querySelector('iframe');
        const doc = iframe?.contentDocument;
        if (!doc || d.querySelector('.job-selecter-wrap .ui-dropmenu-label')?.innerText.trim().split(/\s+_\s+/)[0] !== job
          || /安全验证|扫码登录|确认支付|无查看权限/.test(d.body.innerText)) throw Error('目标变化');
        let canvas = [...doc.body.querySelectorAll('canvas')].find(c => c.offsetWidth > 200);
        let pane = iframe.parentElement;
        while (pane && pane !== d.body && !(pane.scrollHeight > pane.clientHeight + 2 &&
          /auto|scroll/.test(d.defaultView.getComputedStyle(pane).overflowY))) pane = pane.parentElement;
        if (!canvas || !pane || pane === d.body || pane.clientHeight < 100) return null;
        const height = Math.min(pane.clientHeight, canvas.offsetHeight);
        const total = pane.scrollHeight;
        const top = step ? Math.min(total - pane.clientHeight, pane.scrollTop + Math.floor(height * .72)) : 0;
        pane.scrollTo({ top, behavior: "instant" });
        await new Promise(resolve => setTimeout(resolve, 410));
        canvas = [...doc.body.querySelectorAll('canvas')].find(c => c.offsetWidth > 200);
        if (iframe.contentDocument !== doc || !canvas?.isConnected || Math.abs(canvas.getBoundingClientRect().top - top) > 2 || !wrap.offsetWidth ||
          d.querySelector(selector) !== wrap || pane.scrollHeight !== total || Math.abs(top - pane.scrollTop) > 2) return null;
        let image;
        try { image = canvas.toDataURL('image/png').split(',')[1]; } catch { return null; }
        return { top: pane.scrollTop, height, total, image, end: pane.scrollTop + height >= total - 2 };
      }, { frame, selector, job: args.job, step });
      const prev = frames.at(-1);
      if (!tile?.image || (size += tile.image.length) > 30000000 ||
        (prev && (tile.top <= prev.top || tile.total !== prev.total || tile.top > prev.top + prev.height || prev.image === tile.image))) break;
      frames.push(tile);
      if (tile.end) break;
    }
    if (frames.length) {
      snapshot.frames = frames;
      delete snapshot.image;
      snapshot.clipped = !frames.at(-1).end;
    }
  }
  const blocks = (snapshot.raw || '').split('\n').map(v => v.trim()).filter(Boolean);
  const label = /^(求职意向|期望职位|求职期望|语言能力|语言技能|技能标签|专业技能|基本信息|个人信息|工作经历|教育经历|项目经历)[：:]?$/;
  const unparsed = blocks.some((line,i) => label.test(line) &&
    (!blocks[i+1] || label.test(blocks[i+1]) || /^(暂无|未填写)$/.test(blocks[i+1])));
  const complete = !boss && !snapshot.loading && !unparsed && ['work','projects','education'].every((key) => {
    if (snapshot.absent?.includes(key)) return true;
    const value = snapshot.dom[key];
    return value && !/^(工作经历|教育经历|项目经历|暂无|未填写)$/.test(value);
  });
  if (!complete && !snapshot.restricted && !snapshot.frames && !snapshot.loading) {
    // Limit AX traversal to the exact resume subtree, never the surrounding candidate list.
    try {
      let { root } = await page.cdp('DOM.getDocument', { depth: 0 });
      async function find(doc, css) {
        const { nodeId } = await page.cdp('DOM.querySelector', { nodeId: doc.nodeId, selector: css });
        return (await page.cdp('DOM.describeNode', { nodeId, depth: 1 })).node;
      }
      if (boss) root = (await find(root, frame)).contentDocument;
      let body = await find(root, selector);
      if (snapshot.nested) body = await find((await find(body, 'iframe')).contentDocument, 'body');
      const { nodes } = await page.cdp('Accessibility.queryAXTree', { backendNodeId: body.backendNodeId });
      snapshot.ax = nodes.filter((n) => !n.ignored && n.role?.value === 'StaticText').map((n) => n.name?.value).join('\n');
    } catch { snapshot.ax = ''; }
    if (!snapshot.image && snapshot.clip) {
      try {
        snapshot.image = (await page.cdp('Page.captureScreenshot', {
          format: 'png', clip: snapshot.clip, captureBeyondViewport: true,
        })).data;
      } catch {}
    }
  }
  delete snapshot.clip;
  console.log(JSON.stringify({ ...snapshot, platform: boss ? 'BOSS直聘' : '猎聘', platformId: args.platformId }));
} catch {
  console.log(JSON.stringify({ error: '在线简历不可用或无法安全确认目标' }));
} finally {
  await task.finish({ keep: [] });
}
