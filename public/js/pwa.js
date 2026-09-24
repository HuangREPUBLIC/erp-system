"use strict";
// 装到手机主屏（安装引导），以及前端发新版本时提示刷新。

window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; });
window.addEventListener("appinstalled", () => { deferredInstall = null; toast("已添加到手机主屏"); });
// 前端发了新版本：Service Worker 一接管就提示刷新（不自动刷，免得打断正在录的数据）
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    toast("有新版本可用", true, { label: "刷新", fn: () => { reloading = true; location.reload(); } });
  });
}

Object.assign(A, {
  async install() {
    if (isStandalone()) return toast("已经是从主屏打开的了");
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) { }
      deferredInstall = null;
      return;
    }
    A.installGuide();
  },
  installGuide() {
    const ua = navigator.userAgent || "";
    let steps;
    if (/MicroMessenger/i.test(ua)) {
      steps = ["点右上角 ··· 菜单", "选「在浏览器打开」", "再按浏览器的「添加到主屏幕」"];
    } else if (/iPhone|iPad|iPod/i.test(ua)) {
      steps = ["点底部中间的分享按钮（方框加向上箭头）", "在菜单里找到「添加到主屏幕」", "右上角点「添加」"];
    } else {
      steps = ["点浏览器右上角 ⋮ 菜单", "选「安装应用」或「添加到主屏幕」", "确认，桌面就出现图标了"];
    }
    modal({ title: "装到手机主屏", cancelOnly: true, cancelText: "知道了",
      html: `<ol style="margin:0;padding-left:1.3em;line-height:1.9">${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` });
  },
});
