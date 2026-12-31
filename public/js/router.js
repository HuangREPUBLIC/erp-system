"use strict";
// 路由与返回键：每页记一条历史，弹窗多垫一条，手机返回键先关弹窗；go() 切页。

const VIEW_SET = {
  home: 1, contract: 1, style: 1, pos: 1, po: 1, packings: 1, stock: 1, inbound: 1, receipt: 1, outbound: 1, outslip: 1, mine: 1, users: 1,
  colors: 1, fabrics: 1, trims: 1, factories: 1,
};
// 手机左上角「‹ 返回」回到哪：基础信息几页的入口在「我的」里（电脑上在侧边栏）；
// 采购合同、采购入库、采购出库、库存管理是每个季节自己的（id = 季节），回到季节；一张采购合同回到采购合同，一张单的入库回到采购入库
const SUB_VIEWS = {
  contract: "home", style: "contract", pos: "contract", po: "pos", inbound: "contract", outbound: "contract", stock: "contract", receipt: "inbound", outslip: "outbound",
  packings: "mine", users: "mine", colors: "mine", fabrics: "mine", trims: "mine", factories: "mine",
};
const NEEDS_ID = { contract: 1, style: 1, pos: 1, po: 1, receipt: 1, inbound: 1, outbound: 1, outslip: 1 };

// history.back() 是异步的，紧跟着的历史操作要排到它完成之后，H.exec 负责排队
const H = {
  pending: 0, queue: [],
  exec(fn) { if (H.pending) H.queue.push(fn); else fn(); },
  back() {
    H.pending++; history.back();
    clearTimeout(H._t);
    H._t = setTimeout(() => { if (H.pending) { H.pending = 0; const q = H.queue; H.queue = []; q.forEach((f) => f()); } }, 1000);
  },
};
const routeUrl = (v, id) => v === "home" ? "/" : "/" + v + (id ? "/" + encodeURIComponent(id) : "");
function parseLocation() {
  const parts = location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  let id = null;
  try { id = parts[1] ? decodeURIComponent(parts[1]) : null; } catch (e) { }
  const v = parts[0] || "home";
  if (!VIEW_SET[v]) return { v: "home", id: null };
  if (NEEDS_ID[v] && !id) return { v: "home", id: null };
  return { v, id };
}
/** 某页的上级页和上级的 id（货号页回到它所在的订单） */
function parentOf(v) {
  const p = SUB_VIEWS[v];
  if (!p) return null;
  // 库存汇总（没有 id：电脑侧边栏单独一项、手机底部「库存」）是顶层页，不是下级页
  if (v === "stock") return route.id ? { v: "contract", id: route.id } : null;
  if (v === "inbound" || v === "outbound" || v === "pos") return { v: "contract", id: route.id };
  if (v === "outslip") return { v: "outbound", id: outRoute().cid };
  if (v === "receipt") {
    const cid = state.rc && state.rc.order && state.rc.order.contractId;
    return cid ? { v: "inbound", id: cid } : { v: "home", id: null };
  }
  if (v === "style" || v === "po") {
    const cid = v === "style" ? state.se && state.se.doc && state.se.doc.contractId : state.po && state.po.order && state.po.order.contractId;
    return cid ? { v: p, id: cid } : { v: "home", id: null };
  }
  return { v: p, id: null };
}

const overlayOpen = () => !!modalState || vwOpen();
function syncOverlayHistory() {
  if (!history.pushState) return;
  H.exec(() => {
    const st = history.state || {};
    if (overlayOpen() && !st.overlay) history.pushState(Object.assign({}, st, { overlay: 1 }), "");
    else if (!overlayOpen() && st.overlay) H.back();
  });
}
window.addEventListener("popstate", (e) => {
  if (H.pending) {
    H.pending--;
    if (!H.pending) { const q = H.queue; H.queue = []; q.forEach((f) => f()); }
    return;
  }
  if (overlayOpen()) { modalState = null; closeViewer(); renderModal(); return; }
  if (!me()) return;
  const st = e.state && e.state.v ? e.state : parseLocation();
  go(st.v, st.id, { fromPop: true, y: st.y });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalState) { A.modalCancel(); e.preventDefault(); }
});

function go(v, id, opt) {
  const o = opt || {};
  if (!VIEW_SET[v]) { v = "home"; id = null; }
  id = id || null;
  const same = route.v === v && route.id === id, y = window.scrollY;
  // 离开货号页、采购订单页：没存上的修改马上存一次（货号本机也有备份，存失败不会丢）
  if (route.v === "style" && !same) A.seLeave();
  if (route.v === "po" && !same) A.poLeave();
  if (route.v === "receipt" && !same) A.rcOut();
  if (route.v === "outslip" && !same) A.outLeave();
  route = { v, id };
  userMenuOpen = false;
  if (!same) mEditing = !!o.edit;
  modalState = null; renderModal();
  if (!o.fromPop && history.pushState) {
    const url = routeUrl(v, id);
    H.exec(() => {
      const cur = history.state || {}, depth = cur.depth || 0;
      if (same || o.replace) history.replaceState({ v, id, depth }, "", url);
      else {
        history.replaceState(Object.assign({}, cur, { y }), "");
        history.pushState({ v, id, depth: depth + 1 }, "", url);
      }
    });
  }
  render(); window.scrollTo(0, 0);
  const at = route; // 拿的时候又换了页就不管了；这页已经在填的单不动
  loadView(v).then(() => {
    if (route !== at) return;
    const wait = document.querySelector("main [aria-busy]"); // 骨架屏换成内容：淡入，不是跳出来
    slipFormRender();
    if (wait) (document.querySelector(".split-r") || document.querySelector("main")).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: EASE });
    if (o.y) window.scrollTo(0, o.y);
  })
    .catch((e) => { if (route !== at) return; slipFormRender(); toast((e && e.error) || "加载失败"); });
}

Object.assign(A, {
  // 左上角「‹ 返回」：有上一页就真的后退（跟手机返回键一样），直接打开的深链接就去逻辑上的上级页
  navBack() {
    const st = history.state || {};
    const p = parentOf(route.v) || { v: "home", id: null };
    if ((st.depth || 0) > 0 && !H.pending) history.back();
    else go(p.v, p.id, { replace: true });
  },
});
