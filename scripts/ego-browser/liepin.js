// 招聘端普通搜索，只读列表。不会点击候选人、简历链接或沟通按钮。
const args = __ARGS__;
const keyword = String(args.keyword || '').trim().replace(/\s+/g, ' ');
const pages = args.pages ?? 1;
const input = 'input[placeholder^="搜职位/公司/行业"]';
const card = 'li[data-resumeidencode]';
const pager = '.ant-lpt-pagination, .ant-pagination, [role="navigation"][aria-label*="分页"]';
const next = '.ant-lpt-pagination-next, .ant-pagination-next, [aria-label="下一页"], [title="下一页"]';
const selectors = { input, card, pager, next };
const task = await taskSpace('recruit-liepin-search');
try {
  const page = task.page('p1');
  const read = async () => page.evaluate(({ input, card, pager, next }) => {
    const clean = (v) => (v || '').replace(/\s+/g, ' ').trim();
    const raw = document.body?.innerText || '';
    const field = document.querySelector(input);
    if (/安全验证|请完成验证|拖动滑块|人机验证|访问过于频繁|操作过于频繁/.test(raw)) return { state: 'verification' };
    if (/\/(login|signin)(?:[/?#]|$)/i.test(location.href) || /扫码登录|请先登录|登录后查看/.test(raw)) return { state: 'login-required' };
    if (location.hostname !== 'lpt.liepin.com' || !field || !raw.includes('普通搜索')) return { state: 'unknown' };
    const visible = (e) => e.offsetWidth > 0 || e.offsetHeight > 0;
    const controls = [...document.querySelectorAll('label')].filter((label) =>
      label.querySelector('input:checked') && /^隐藏/.test(clean(label.innerText || label.textContent)));
    const hidden = [...new Set(controls.map((label) => clean(label.innerText || label.textContent)))].sort();
    const active = [...document.querySelectorAll('.search-page-filter-item-active')].filter(visible)
      .map((e) => clean(e.innerText)).filter(Boolean).sort();
    const filters = {
      mode: '普通搜索', match: raw.includes('包含全部关键词') ? '包含全部关键词' : null,
      sort: raw.includes('智能排序') ? '智能排序' : null, active, hidden,
    };
    const total = raw.match(/共有\s*([\d,]+)\s*份简历/);
    const hits = total ? Number(total[1].replaceAll(',', '')) : null;
    const nav = [...document.querySelectorAll(pager)].find(visible);
    const current = nav?.querySelector('.ant-lpt-pagination-item-active, .ant-pagination-item-active, [aria-current="page"]');
    const button = nav?.querySelector(next);
    const cards = [...document.querySelectorAll(card)].filter(visible).map((el) => {
      const text = (css) => {
        const node = el.querySelector(css);
        return clean(node?.title || node?.innerText);
      };
      return {
        platformId: el.dataset.resumeidencode,
        company: text('.work-item-compname'), position: text('.work-item-extra > span[title]:first-child'),
        education: text('.personal-detail-edulevel'), location: text('.personal-detail-dq'),
        expectation: text('.personal-expect-content'),
      };
    });
    return {
      state: 'ready', keyword: clean(field.value), filters, hits, cards,
      empty: !cards.length && (hits === 0 || /没有找到符合|暂无符合|未找到符合|没有符合|暂无搜索结果/.test(raw)),
      pageNo: current ? Number(current.textContent.trim()) : null,
      hasNext: !!button && !button.matches('[aria-disabled="true"], [disabled], [class*="disabled"]')
        && !button.querySelector('button:disabled'),
    };
  }, selectors);
  const check = (state) => {
    if (state.state !== 'ready') throw new Error('猎聘登录或访问状态未通过 · ' + state.state);
  };
  const signature = (state) => JSON.stringify(state.cards.map((c) => c.platformId).sort());
  async function collect() {
    if (!args.checkOnly && (!keyword || !Number.isSafeInteger(pages) || pages < 1)) throw new Error('关键词或页数无效');
    await page.goto('https://lpt.liepin.com/search', { timeout: 30000 });
    await page.waitForSelector(input, { timeout: 12000 }).catch(() => {});
    const initial = await read();
    if (args.checkOnly) return { state: initial.state };
    check(initial);
    if (!initial.filters.match) throw new Error('猎聘未确认包含全部关键词');
    await page.fill(input, keyword);
    const before = await read();
    check(before);
    if (before.keyword !== keyword) throw new Error('猎聘关键词输入未生效');
    await page.click('loc=role:button[name="搜索"]', { label: '提交猎聘普通搜索' });
    const result = { state: 'ready', keyword, pages: [] };
    const seen = new Set([signature(initial)]);
    for (let n = 1; n <= pages; n++) {
      // Wait for a changed set, not just reordered cards or a changed page number.
      await page.waitForFunction(({ selectors, previous, n }) => {
        const raw = document.body?.innerText || '';
        if (/安全验证|人机验证|扫码登录|请先登录|访问过于频繁/.test(raw)) return true;
        const ids = [...document.querySelectorAll(selectors.card)].filter((e) => e.offsetWidth || e.offsetHeight)
          .map((el) => el.dataset.resumeidencode).sort();
        if (!ids.length) return /共有\s*0\s*份简历|没有找到符合|暂无符合|未找到符合|没有符合|暂无搜索结果/.test(raw);
        if (previous.includes(JSON.stringify(ids))) return false;
        const active = document.querySelector(selectors.pager)?.querySelector('.ant-lpt-pagination-item-active, .ant-pagination-item-active, [aria-current="page"]');
        return (n === 1 && !active) || Number(active?.textContent.trim()) === n;
      }, { selectors, previous: [...seen], n }, { timeout: 12000 });
      let state = await read();
      check(state);
      if (!state.empty && state.filters.hidden.length === 0) {
        await page.click('text="隐藏"', { label: '核对猎聘隐藏条件' });
        await page.waitForFunction(() => [...document.querySelectorAll('label')].some((e) =>
          e.innerText?.trim() === '隐藏已查看' && e.offsetWidth), undefined, { timeout: 4000 });
        state = await read();
        check(state);
        await page.press(input, 'Escape');
      }
      if (state.keyword !== keyword || (state.pageNo ?? 1) !== n) throw new Error('猎聘关键词或页码未核对通过');
      if (state.empty && state.hits > 0) throw new Error('空结果与总数冲突');
      if (state.empty && n > 1) throw new Error('猎聘后续页未返回卡片');
      const { mode, match, sort, hidden } = state.filters;
      if (!mode || !match || (!state.empty && (!sort || !hidden.length))) throw new Error('猎聘排序或隐藏条件未确认');
      if (n === 1) {
        result.filters = state.filters;
        result.hits = state.empty ? 0 : state.hits;
      } else if (JSON.stringify(result.filters) !== JSON.stringify(state.filters) || result.hits !== state.hits) {
        throw new Error('猎聘翻页后筛选条件或总数变化');
      }
      if (args.expectedFilters && Object.entries(args.expectedFilters).some(([key, value]) =>
        JSON.stringify(state.filters[key]) !== JSON.stringify(value))) throw new Error('猎聘筛选条件与计划不符');
      if (!state.empty && (!state.cards.length || seen.has(signature(state)) || state.hits === 0)) {
        throw new Error('猎聘列表未刷新或无法确认空结果');
      }
      seen.add(signature(state));
      result.pages.push({ page: n, cards: state.cards });
      if (state.empty || n === pages) break;
      if (!state.hasNext) {
        if (state.hits != null && new Set(result.pages.flatMap((p) => p.cards.map((c) => c.platformId))).size >= state.hits) break;
        throw new Error('未能确认猎聘下一页入口');
      }
      // Only a control inside the pagination bar is eligible for a click.
      const target = pager.split(', ').flatMap((nav) => next.split(', ').map((button) => nav + ' ' + button)).join(', ');
      await page.click(target, { label: '读取猎聘下一页' });
    }
    return result;
  }
  console.log(JSON.stringify(await collect()));
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
} finally {
  await task.finish({ keep: [] });
}
