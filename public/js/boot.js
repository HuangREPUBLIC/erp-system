"use strict";
// 启动：把 go / A 暴露给 onclick，恢复登录态，落到 URL 对应的页面。必须最后加载。

window.go = go; window.A = A;
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

(async function boot() {
  const target = parseLocation();
  if (history.replaceState) history.replaceState({ v: target.v, id: target.id, depth: 0 }, "", routeUrl(target.v, target.id));
  if (state.token) {
    showWelcome = true; route = target; render();
    const p = api("GET", "/me").then((r) => {
      state.me = r.user;
      return Promise.all([loadView(target.v).catch((e) => toast((e && e.error) || "加载失败")), loadNav()]);
    })
      .catch((e) => { if (state.token) bootError = (e && e.error) || "连接服务器失败"; });
    await Promise.all([p, new Promise((r) => setTimeout(r, 900))]);
    if (!state.token) { bootTarget = target.v === "home" ? null : target; route = { v: "home", id: null }; }
  } else if (target.v !== "home") bootTarget = target;
  showWelcome = false;
  render();
})();
