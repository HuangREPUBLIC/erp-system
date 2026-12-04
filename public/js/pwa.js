"use strict";
// 装到手机主屏 / 安装到电脑（能直接装的弹浏览器自己的安装框，不能的给步骤），以及前端发新版本时提示刷新。

window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; });
window.addEventListener("appinstalled", () => { deferredInstall = null; toast(isMobileDevice() ? "已添加到手机主屏" : "已安装到电脑"); });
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
    if (isStandalone()) return toast("已经是从桌面图标打开的了");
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
    const mobile = isMobileDevice();
    // iPad 现在报的是 Mac 的 UA，靠触摸点认
    const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const chromium = /Chrome|Chromium|Edg\//.test(ua);
    let steps;
    if (/MicroMessenger/i.test(ua)) {
      steps = ["点右上角 ··· 菜单", "选「在浏览器打开」", "再按浏览器的「添加到主屏幕」"];
    } else if (ios) {
      steps = ["点底部中间的分享按钮（方框加向上箭头）", "在菜单里找到「添加到主屏幕」", "右上角点「添加」"];
    } else if (mobile) {
      steps = ["点浏览器右上角 ⋮ 菜单", "选「安装应用」或「添加到主屏幕」", "确认，桌面就出现图标了"];
    } else if (chromium) {
      steps = ["点地址栏右边的「安装」小图标（电脑屏幕加向下箭头）", "没看到的话，点浏览器右上角的菜单，找「安装 ERP」", "装好后从桌面或开始菜单直接打开"];
    } else if (/Safari/.test(ua)) {
      steps = ["点屏幕最上面菜单栏的「文件」", "选「添加到程序坞」", "之后从程序坞直接打开"];
    } else {
      steps = ["用 Chrome 或 Edge 浏览器打开本系统", "点地址栏右边的「安装」小图标", "装好后从桌面或开始菜单直接打开"];
    }
    modal({ title: mobile ? "装到手机主屏" : "安装到电脑", cancelOnly: true, cancelText: "知道了",
      html: `<ol style="margin:0;padding-left:1.3em;line-height:1.9">${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` });
  },
});
