"use strict";
// 全局状态：state 存页面数据，route 是当前页面；A 是所有 onclick 处理函数的汇总（各功能文件用 Object.assign(A, {…}) 往里加）。
// ERP 前端（无构建的原生 JS PWA）：go(view,id) 切页，LOADERS.xxx 拉数据，vXxx() 返回 HTML，A.xxx 处理点击。
// 权限由服务端校验，这里只管隐藏入口；token 存 localStorage，只有 401 或主动退出才清掉。

const A = {};
const TOKEN_KEY = "erp_token";

let state = {
  token: localStorage.getItem(TOKEN_KEY) || null,
  me: null,
  home: { recent: null, contracts: null, kw: "" },
  orders: null,          // 侧边栏「订单管理」下的全部订单
  contract: null,        // 订单详情 { contract, styles, po }
  se: null,              // 货号编辑（见 style-editor.js）
  po: null,              // 采购订单页（见 purchase-order.js）
  packings: null,        // 包装管理（所有订单共用的分数）
  lookups: null,         // 码型尺码、下拉提示（见 ui.js dlOpen）
  users: null,
};
let route = { v: "home", id: null };
let showWelcome = false;
let modalState = null;
let deferredInstall = null;   // 安卓/桌面 Chrome 的原生安装事件
let bootTarget = null;        // 没登录时从深链接进来的目标页，登录后直接去
let bootError = "";           // 启动时连不上服务器（不是登录失效），显示重试页而不是把人踢回登录

const isMobileDevice = () => /iPhone|iPad|iPod|Android|Mobile|HarmonyOS/i.test(navigator.userAgent || "")
  || (navigator.maxTouchPoints > 1 && window.matchMedia && window.matchMedia("(pointer:coarse)").matches);
const isStandalone = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)
  || window.navigator.standalone === true;
