// 查未读会话列表。等价 boss-cli: boss list --unread
// 输出：结构化 JSON，含 items 数组 {index,name,job,time,message,unreadCount}
const args = __ARGS__;
const unreadOnly = args.unreadOnly !== false;

const task = await taskSpace("recruit-unread");
const page = task.page("p1");
await page.goto("https://www.zhipin.com/web/chat/index", { timeout: 30000 });
await page.waitForLoadState("load");
await page.waitForSelector(".geek-item", { timeout: 15000 }).catch(() => {});

const data = await page.evaluate(() => {
  const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
  return {
    url: location.href,
    loginWall: !!document.querySelector(".login-box, .login-wrap"),
    items: Array.from(document.querySelectorAll(".geek-item")).map((el) => {
      const badge = el.querySelector(".badge-count");
      let unreadCount = 0;
      if (badge) {
        const digits = norm(badge.textContent).replace(/\D/g, "");
        if (digits) unreadCount = parseInt(digits, 10) || 0;
      }
      return {
        name: norm(el.querySelector(".geek-name")?.textContent),
        job: norm(el.querySelector(".source-job")?.textContent),
        time: norm(el.querySelector(".time")?.textContent),
        message: norm(el.querySelector(".push-text")?.textContent),
        unreadCount,
      };
    }).filter((x) => x.name),
  };
});

const items = unreadOnly ? data.items.filter((x) => x.unreadCount > 0) : data.items;
console.log(JSON.stringify({
  spaceId: task.spaceId,
  loginRequired: data.loginWall || /\/web\/user\//.test(data.url),
  url: data.url,
  total: data.items.length,
  unread: data.items.filter((x) => x.unreadCount > 0).length,
  items: items.map((x, i) => ({ index: i + 1, ...x })),
}, null, 2));
await task.finish({ keep: [] });
