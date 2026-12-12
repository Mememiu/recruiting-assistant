// 推荐池按姓名打招呼。等价 boss-cli: boss greet <姓名> --job <岗位>
// 参数: {"name":"张三","job":"产品经理"}
// ⚠️ 对外不可逆动作：发出后不可撤回。同岗同人当天只打一次（调用方须先查台账）。
const args = __ARGS__;
const name = (args.name || "").trim();
const job = (args.job || "").trim();
if (!name) { console.log(JSON.stringify({ error: "缺少 name 参数" })); process.exit(1); }

const task = await taskSpace("recruit-greet");
const page = task.page("p1");
await page.goto("https://www.zhipin.com/web/chat/recommend", { timeout: 30000 });
await page.waitForLoadState("load");
await page.waitForSelector('iframe[name="recommendFrame"]', { timeout: 15000 }).catch(() => {});

if (job) {
  await page.evaluate((targetJob) => {
    const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
    const host = document.querySelector(".job-selecter-wrap .ui-dropmenu-label");
    if (host) host.click();
    const rows = Array.from(document.querySelectorAll(".job-selecter-options .job-list .job-item"));
    const target = rows.find((el) => {
      const label = norm(el.querySelector(".label")?.textContent || el.textContent);
      return label === targetJob || label.includes(targetJob);
    });
    if (target) target.click();
  }, job);
  await page.waitForTimeout(1500);
}

const result = await page.evaluate((targetName) => {
  const norm = (v) => (v ?? "").replace(/\s+/g, " ").trim();
  const frame = document.querySelector('iframe[name="recommendFrame"]');
  const doc = frame?.contentDocument;
  if (!doc) return { kind: "no_frame" };
  const cardSel = ".candidate-card-wrap, .card-list .card-item, .geek-list .geek-card";
  const cards = Array.from(doc.querySelectorAll(cardSel));
  if (!cards.length) return { kind: "empty" };
  const target = cards.find((item) => {
    const n = norm(item.querySelector(".name-wrap .name")?.textContent) || norm(item.querySelector(".name")?.textContent);
    return n === targetName || n.includes(targetName);
  });
  if (!target) return { kind: "not_found", visible: cards.slice(0, 20).map((i) => norm(i.querySelector(".name")?.textContent)) };
  const btn = target.querySelector(".button-chat-wrap .btn.btn-greet");
  if (!(btn instanceof HTMLElement)) return { kind: "no_btn" };
  const cls = btn.className ?? "";
  if (/disabled|forbid|ban/i.test(cls) || btn.getAttribute("disabled") !== null) return { kind: "disabled" };
  btn.scrollIntoView({ block: "center", inline: "nearest" });
  btn.click();
  const inner = target.querySelector(".card-inner") || target;
  return { kind: "clicked", name: targetName, geekId: inner?.getAttribute("data-geekid") || "" };
}, name);

const messages = {
  no_frame: "推荐 iframe 不可访问——确认已在 ego lite 登录 BOSS 招聘方账号",
  empty: "推荐列表为空，无法打招呼",
  not_found: "未在推荐列表中找到 " + name + "（可见: " + (result.visible || []).join(", ") + "）",
  no_btn: "候选人 " + name + " 缺少打招呼按钮",
  disabled: "候选人 " + name + " 已打过招呼或按钮不可用",
  clicked: "已对 " + name + " 点击打招呼。请回填台账「最后打招呼时间」为当天日期。",
};
console.log(JSON.stringify({ spaceId: task.spaceId, name, job, ...result, message: messages[result.kind] || "未知结果" }, null, 2));
await task.finish({ keep: [] });
