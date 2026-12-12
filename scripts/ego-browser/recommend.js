// 读推荐池列表。等价 boss-cli: boss recommend <岗位关键字>
// 参数: {"job":"产品经理"}  job 可选，用于在推荐页选择岗位分组
// 输出: 结构化 JSON 候选人数组
const args = __ARGS__;
const job = (args.job || "").trim();

const task = await taskSpace("recruit-recommend");
try {
  const page = task.page("p1");
  await page.goto("https://www.zhipin.com/web/chat/recommend", { timeout: 30000 });
  await page.waitForLoadState("load");
  await page.waitForSelector('iframe[name="recommendFrame"]', { timeout: 15000 }).catch(() => {});

  // Mapping 要求岗位完全匹配，并复核页面实际选中的岗位与卡片。
  let selection = null;
  if (job) {
    if (args.exactJob) {
      await page.waitForFunction(() => {
        const doc = document.querySelector('iframe[name="recommendFrame"]')?.contentDocument;
        const selector = ".job-selecter-wrap .ui-dropmenu-label";
        return Boolean(doc && (doc.querySelector(selector) ?? document.querySelector(selector)));
      }, undefined, { timeout: 12000 }).catch(() => {});
    }
    selection = await page.evaluate(({ job, exactJob }) => {
      const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
      const frame = document.querySelector('iframe[name="recommendFrame"]');
      const doc = frame?.contentDocument;
      const selector = ".job-selecter-wrap .ui-dropmenu-label";
      const scope = doc?.querySelector(selector) ? doc : document;
      const host = scope.querySelector(selector);
      const previousCards = Array.from(doc?.querySelectorAll(".candidate-card-wrap, .card-list .card-item, .geek-list .geek-card") ?? [], (card) => card.textContent);
      const selectedTitle = norm(host?.textContent).split(/\s+_\s+/, 1)[0];
      if (selectedTitle !== job && host) host.click();
      const rows = Array.from(scope.querySelectorAll(".job-selecter-options .job-list .job-item"));
      const matches = rows.filter((row) => {
        const label = norm(row.querySelector(".label")?.textContent || row.textContent);
        const title = label.split(/\s+_\s+/, 1)[0];
        return title === job || (!exactJob && label.includes(job));
      });
      if (exactJob && matches.length > 1) throw new Error("推荐池出现多个同名岗位");
      if (selectedTitle === job) return { found: true, changed: false, previousCards };
      const target = matches[0];
      if (target) target.click();
      return { found: Boolean(target), changed: Boolean(target), previousCards };
    }, { job, exactJob: Boolean(args.exactJob) });
    if (args.exactJob && !selection.found) throw new Error("推荐池找不到完全匹配的岗位");
    if (args.exactJob) {
      await page.waitForFunction(({ job, changed, previousCards }) => {
        const doc = document.querySelector('iframe[name="recommendFrame"]')?.contentDocument;
        const selector = ".job-selecter-wrap .ui-dropmenu-label";
        const label = doc?.querySelector(selector) ?? document.querySelector(selector);
        const cards = Array.from(doc?.querySelectorAll(".candidate-card-wrap, .card-list .card-item, .geek-list .geek-card") ?? [], (card) => card.textContent);
        const selectedTitle = label?.textContent.replace(/\s+/g, " ").trim().split(/\s+_\s+/, 1)[0];
      return selectedTitle === job
          && cards.length > 0 && (!changed || JSON.stringify(cards) !== JSON.stringify(previousCards));
      }, { job, changed: selection.changed, previousCards: selection.previousCards }, { timeout: 10000 }).catch(() => {});
    } else if (selection.changed) {
      await page.waitForTimeout(1500);
    }
  }

  const data = await page.evaluate(({ job, exactJob, selection }) => {
    const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
    const frame = document.querySelector('iframe[name="recommendFrame"]');
    const doc = frame?.contentDocument;
    if (!doc) return { error: "推荐 iframe 不可访问", url: location.href, loginWall: !!document.querySelector("[class*='login']") };
    const cardSel = ".candidate-card-wrap, .card-list .card-item, .geek-list .geek-card";
    const cards = Array.from(doc.querySelectorAll(cardSel));
    const seen = new Set();
    const labelSelector = ".job-selecter-wrap .ui-dropmenu-label";
    const selectedJobLabel = norm((doc.querySelector(labelSelector) ?? document.querySelector(labelSelector))?.textContent);
    const selectedJob = selectedJobLabel.split(/\s+_\s+/, 1)[0];
    const activeLabels = [...doc.querySelectorAll(".job-selecter-wrap .job-item.curr .label")].map((item) => norm(item.textContent));
    if (exactJob && (selectedJob !== job || (activeLabels.length && (activeLabels.length !== 1 || activeLabels[0] !== selectedJobLabel)))) {
      return { error: "推荐池未确认选中指定岗位" };
    }
    if (exactJob && selection?.changed && cards.length
        && JSON.stringify(cards.map((card) => card.textContent)) === JSON.stringify(selection.previousCards)) {
      return { error: "推荐池仍显示切换岗位前的卡片" };
    }
    return {
      url: location.href,
      empty: !cards.length && /暂无符合|暂无推荐|没有合适/.test(doc.body?.innerText || ""),
      selectedJob: exactJob ? selectedJob : selectedJobLabel,
      cards: cards.map((item) => {
        const inner = item.querySelector(".card-inner") || item;
        const greetBtn = item.querySelector(".button-chat-wrap .btn.btn-greet");
        const cls = greetBtn?.className ?? "";
        return {
          geekId: inner?.getAttribute("data-geekid") ?? inner?.getAttribute("data-geek") ?? "",
          name: norm(item.querySelector(".name-wrap .name")?.textContent) || norm(item.querySelector(".name")?.textContent),
          salary: norm(item.querySelector(".salary-wrap span")?.textContent),
          baseInfo: Array.from(item.querySelectorAll(".base-info span")).map((el) => norm(el.textContent)).filter(Boolean).join(" / "),
          expect: norm(item.querySelector(".expect-wrap .content")?.textContent) || norm(item.querySelector(".expect-wrap .join-text-wrap")?.textContent),
          experience: norm(item.querySelector(".experience-wrap .join-text-wrap")?.textContent),
          advantage: norm(item.querySelector(".geek-desc .content")?.textContent),
          canGreet: !!greetBtn && !/disabled|forbid|ban/i.test(cls) && greetBtn.getAttribute("disabled") === null,
          hasHistoryChat: !!item.querySelector(".tooltip-wrap.chat-history .icon-chat-history"),
        };
      }).filter((x) => {
        if (!x.name || (x.geekId && seen.has(x.geekId))) return false;
        if (x.geekId) seen.add(x.geekId);
        return true;
      }),
    };
  }, { job, exactJob: Boolean(args.exactJob), selection });

  console.log(JSON.stringify({ spaceId: task.spaceId, ...data }, null, 2));
} catch (error) {
  if (!args.exactJob) throw error;
  console.log(JSON.stringify({ error: error.message }));
} finally {
  await task.finish({ keep: [] });
}
