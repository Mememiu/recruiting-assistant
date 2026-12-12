// ego-browser 招聘脚本公共片段。
// 注意：ego-browser nodejs 脚本不继承 shell 环境变量，也不用 require 相对路径模块；
// 这里的代码是约定，实际脚本把这段逻辑内联进去，避免模块加载问题。

// 参数从 /tmp/recruit-ego-args-<uid>.json 读取（由 run.sh 写入）。
// 脚本内用绝对路径，因为脚本不在 shell 的 cwd 运行。

// BOSS 常量（来自 boss-cli 源码）
// - 会话列表: https://www.zhipin.com/web/chat/index
// - 推荐池:   https://www.zhipin.com/web/chat/recommend
// - 推荐 iframe: iframe[name="recommendFrame"]
// - 卡片根选择器: .candidate-card-wrap, .card-list .card-item, .geek-list .geek-card
// - 未读列表项: .geek-item（.geek-name / .source-job / .time / .push-text / .badge-count）

// 未登录判断：URL 跳转到 /web/user/ 或页面中无数据且出现登录入口。
