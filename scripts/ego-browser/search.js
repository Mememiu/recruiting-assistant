// 常规搜索（姓名打码的储备池）。等价 boss-cli: boss search <关键词>
// 参数: {"keyword":"langgraph"}
// mapping: true 时保留完整列表摘要并检查提交结果。
const args = __ARGS__;
const keyword = (args.keyword || "").trim();
if (!keyword) { console.log(JSON.stringify({ error: "缺少 keyword 参数" })); process.exit(1); }

const task = await taskSpace("recruit-search");
try {
  const page = task.page("p1");
  await page.goto("https://www.zhipin.com/web/chat/search", { timeout: 30000 });
  await page.waitForLoadState("load");
  await page.waitForSelector('iframe[name="searchFrame"]', { timeout: 15000 }).catch(() => {});

  // Mapping 用页面输入动作提交，旧调用沿用原有的输入事件。
  const mapping = Boolean(args.mapping);
  if (mapping) {
    // The first list render can remount the input and clear a query typed too early.
    await page.waitForFunction(() => {
      const doc = document.querySelector('iframe[name="searchFrame"]')?.contentDocument;
      const initialListReady = doc?.querySelector(".geek-info-card")
        || doc?.body?.innerText.includes("根据热门词为您检索到以下牛人");
      return Boolean(doc?.querySelector("input.search-input") && initialListReady);
    }, undefined, { timeout: 12000 }).catch(() => {});
  }
  const searchState = await page.evaluate(({ keyword, mapping }) => {
    const doc = document.querySelector('iframe[name="searchFrame"]')?.contentDocument;
    const input = doc?.querySelector(".search-input");
    if (!input) return null;
    const previousKeyword = input.value.trim();
    const previousCards = mapping
      ? Array.from(doc.querySelectorAll(".geek-info-card"), (card) => card.textContent)
      : [];
    if (!mapping) {
      input.value = keyword;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
    }
    return { previousKeyword, previousCards };
  }, { keyword, mapping });
  if (mapping) {
    if (!searchState) throw new Error("找不到常规搜索输入框");
    const inputSelector = "loc=css:input.search-input";
    await page.fill(inputSelector, keyword);
    await page.waitForFunction((expected) => {
      const doc = document.querySelector('iframe[name="searchFrame"]')?.contentDocument;
      return doc?.querySelector("input.search-input")?.value.trim() === expected;
    }, keyword, { timeout: 3000 });
    await page.press(inputSelector, "Enter");
    await page.waitForFunction(({ searchState, keyword }) => {
      const doc = document.querySelector('iframe[name="searchFrame"]')?.contentDocument;
      const cards = Array.from(doc?.querySelectorAll(".geek-info-card") ?? [], (card) => card.textContent);
      const defaultResults = doc?.body?.innerText.includes("根据热门词为您检索到以下牛人");
      return !defaultResults && doc?.querySelector("input.search-input")?.value.trim() === keyword
        && cards.length > 0 && (searchState.previousKeyword === keyword
          || JSON.stringify(cards) !== JSON.stringify(searchState.previousCards));
    }, { searchState, keyword }, { timeout: 10000 }).catch(() => {});
  } else {
    await page.waitForTimeout(2500);
  }

  const data = await page.evaluate(({ mapping, searchState, keyword }) => {
    const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
    const frame = document.querySelector('iframe[name="searchFrame"]');
    const doc = frame?.contentDocument;
    if (!doc) return { error: "搜索 iframe 不可访问", url: location.href };
    const cards = Array.from(doc.querySelectorAll(".geek-info-card"));
    if (mapping && doc.body?.innerText.includes("根据热门词为您检索到以下牛人")) {
      return { error: "搜索页仍显示默认热门词结果" };
    }
    if (mapping && searchState.previousKeyword !== keyword && cards.length
        && JSON.stringify(cards.map((card) => card.textContent)) === JSON.stringify(searchState.previousCards)) {
      return { error: "搜索结果仍显示上一批卡片" };
    }
    const resultKeyword = norm(doc.querySelector("input.search-input")?.value);
    if (mapping && resultKeyword !== keyword) {
      return { error: `搜索关键词未核对通过（页面输入框${resultKeyword ? "显示其他内容" : "已清空"}，可见卡片 ${cards.length} 张）` };
    }
    return {
      url: location.href,
      keyword: resultKeyword,
      empty: !cards.length && /暂无符合|没有找到符合|未找到符合|暂无搜索结果/.test(doc.body?.innerText || ""),
      cards: cards.map((item) => ({
        geekId: item.getAttribute("data-geekid") || item.querySelector("[data-geekid]")?.getAttribute("data-geekid") || "",
        name: norm(item.querySelector(".name-label")?.textContent),
        detail: norm(item.querySelector(".info-detail")?.textContent),
        text: mapping ? norm(item.textContent) : norm(item.textContent).slice(0, 300),
      })).filter((x) => x.name || x.text),
    };
  }, { mapping, searchState, keyword });

  console.log(JSON.stringify({ spaceId: task.spaceId, ...data }, null, 2));
} catch (error) {
  if (!args.mapping) throw error;
  console.log(JSON.stringify({ error: error.message }));
} finally {
  await task.finish({ keep: [] });
}
