"use strict";
// 看款式图：全屏深色底；← → 或两边的按钮切换，Esc、点图外面的空白关；
// 点图放大到原图大小（拖动或滚动看细节，再点一下缩回）；有几张图时底部一排缩略图，点了直接跳。
// 手机上左右划换图，返回键关；列表里点头像照样进货号。

const imgUrl = (id) => `/api/images/${encodeURIComponent(id)}`;
const thumbUrl = (id) => `${imgUrl(id)}/thumb`;

const vw = { el: null, ids: [], i: 0, title: "", back: null, drag: null, moved: false };
const vwOpen = () => !!(vw.el && vw.el.isConnected);

/** 货号列表左边的头像：有款式图显示第一张（电脑上点它看大图），没有就是图标 */
function styleAvatarHtml(s) {
  const ids = s.imageIds || [];
  if (!ids.length) return `<span class="row-ic st-ic">${icon("style")}</span>`;
  const title = [s.artNo, modelText(s)].filter(Boolean).join(" ");
  return `<button type="button" class="row-ic st-ic st-thumb" data-imgs="${esc(ids.join(" "))}" data-title="${esc(title)}"
    onclick="A.rowImages(event)" aria-label="看 ${esc(s.artNo)} 的款式图"><img src="${esc(thumbUrl(ids[0]))}" alt="" loading="lazy" decoding="async"></button>`;
}

function openViewer(ids, start, title) {
  if (!ids || !ids.length) return;
  const n = ids.length;
  Object.assign(vw, { ids, title: title || "款式图", back: document.activeElement, drag: null, moved: false });
  if (!vw.el) {
    vw.el = document.createElement("div");
    vw.el.className = "viewer";
    vw.el.setAttribute("role", "dialog");
    vw.el.setAttribute("aria-modal", "true");
    vw.el.addEventListener("click", vwClick);
    vw.el.addEventListener("pointerdown", vwDown);
    vw.el.addEventListener("pointermove", vwMove);
    vw.el.addEventListener("pointerup", vwUp);
    vw.el.addEventListener("pointercancel", vwUp);
  }
  vw.el.setAttribute("aria-label", vw.title);
  vw.el.innerHTML = `<div class="vw-top"><span class="vw-title">${esc(vw.title)}</span><span class="vw-count" aria-live="polite"></span>
      <button type="button" class="vw-btn vw-close" data-act="close" aria-label="关闭" title="关闭（Esc）">${icon("close")}</button></div>
    <div class="vw-stage" data-act="stage"><img class="vw-img" alt="" draggable="false"></div>
    ${n > 1 ? `<button type="button" class="vw-btn vw-nav vw-prev" data-act="prev" aria-label="上一张" title="上一张（←）">${icon("chevron")}</button>
      <button type="button" class="vw-btn vw-nav vw-next" data-act="next" aria-label="下一张" title="下一张（→）">${icon("chevron")}</button>
      <div class="vw-strip">${ids.map((id, k) => `<button type="button" class="vw-th" data-k="${k}" aria-label="第 ${k + 1} 张">
        <img src="${esc(thumbUrl(id))}" alt=""></button>`).join("")}</div>` : ""}`;
  document.body.appendChild(vw.el);
  document.documentElement.classList.add("vw-lock");
  vwShow(Math.min(Math.max(start || 0, 0), n - 1));
  vw.el.querySelector(".vw-close").focus();
  syncOverlayHistory(); // 手机返回键先关图
}

function closeViewer() {
  if (!vwOpen()) return;
  vw.el.remove();
  syncOverlayHistory();
  vw.drag = null;
  document.documentElement.classList.remove("vw-lock");
  if (vw.back && vw.back.isConnected) vw.back.focus();
}

function vwShow(i) {
  const n = vw.ids.length;
  vw.i = (i + n) % n;
  vwZoom(false);
  const img = vw.el.querySelector(".vw-img");
  img.classList.remove("can-zoom");
  img.onload = () => img.classList.toggle("can-zoom", vwCanZoom(img));
  img.src = imgUrl(vw.ids[vw.i]);
  img.alt = `${vw.title} 第 ${vw.i + 1} 张`;
  vw.el.querySelector(".vw-count").textContent = n > 1 ? `${vw.i + 1} / ${n}` : "";
  vw.el.querySelectorAll(".vw-th").forEach((b, k) => {
    b.classList.toggle("on", k === vw.i);
    b.setAttribute("aria-current", String(k === vw.i));
  });
  // 前后两张先拉下来，切换时不用等
  if (n > 1) for (const d of [1, -1]) new Image().src = imgUrl(vw.ids[(vw.i + d + n) % n]);
}

/** 原图比屏幕上显示的大才放大（放大 = 原图大小） */
const vwCanZoom = (img) => img.naturalWidth > img.clientWidth + 1 || img.naturalHeight > img.clientHeight + 1;

/** px、py：点在图上的位置（0~1），放大后把那一点挪到屏幕中间 */
function vwZoom(on, px, py) {
  const stage = vw.el.querySelector(".vw-stage");
  stage.classList.toggle("zoomed", on);
  if (!on) return;
  const img = stage.querySelector(".vw-img");
  stage.scrollLeft = px * img.naturalWidth - stage.clientWidth / 2;
  stage.scrollTop = py * img.naturalHeight - stage.clientHeight / 2;
}

function vwClick(e) {
  if (vw.moved) { vw.moved = false; return; } // 拖着看图，松手不算点
  const t = e.target;
  const stage = vw.el.querySelector(".vw-stage");
  const zoomed = stage.classList.contains("zoomed");
  const th = t.closest(".vw-th");
  if (th) return vwShow(Number(th.dataset.k));
  if (t.classList.contains("vw-img") && !zoomed) {
    if (!vwCanZoom(t)) return;
    const r = t.getBoundingClientRect();
    return vwZoom(true, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  }
  const act = t.closest("[data-act]");
  if (!act) return;
  const a = act.dataset.act;
  if (a === "close") closeViewer();
  else if (a === "prev") vwShow(vw.i - 1);
  else if (a === "next") vwShow(vw.i + 1);
  else if (a === "stage") zoomed ? vwZoom(false) : closeViewer();
}

/** 手机上划走这张、滑进下一张（d = 1 下一张、-1 上一张）；from = 手指已经拖到哪 */
async function vwSlide(d, from) {
  const img = vw.el.querySelector(".vw-img"), i = vw.i, w = img.parentNode.clientWidth;
  const run = (a, b, ms) => img.animate([{ transform: `translateX(${a}px)` }, { transform: `translateX(${b}px)` }], { duration: ms, easing: EASE, fill: "forwards" });
  img.style.transform = "";
  if (!d) { run(from, 0, 200).onfinish = (e) => e.target.cancel(); return; }
  const out = run(from, -d * w, 140);
  await out.finished.catch(() => {});
  if (vwOpen() && vw.el.contains(img) && vw.i === i) {
    vwShow(i + d);
    await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 300))]); // 等新图解出来，不然滑进来的还是旧的
    run(d * w, 0, 200).onfinish = (e) => e.target.cancel();
  }
  out.cancel();
}

// 放大后按住拖动看图；没放大时手指左右划换图
function vwDown(e) {
  const stage = e.target.closest(".vw-stage.zoomed");
  vw.moved = false;
  if (vw.swipe && vw.swipe.on && !calm()) vwSlide(0, vw.swipe.dx); // 划到一半第二根手指上来（要放大）：弹回去
  vw.swipe = !stage && e.pointerType !== "mouse" && vw.ids.length > 1 && e.isPrimary ? { x: e.clientX, y: e.clientY, t: e.timeStamp, dx: 0 } : null;
  if (!stage || e.button !== 0) return;
  vw.drag = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop, stage, s: rectScale(stage) };
  stage.setPointerCapture(e.pointerId);
  stage.classList.add("dragging");
}
function vwMove(e) {
  const d = vw.drag, s = vw.swipe;
  if (s) {
    const dx = e.clientX - s.x;
    if (!s.on && (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(e.clientY - s.y))) return;
    s.on = vw.moved = true;
    s.dx = dx;
    if (!calm()) vw.el.querySelector(".vw-img").style.transform = `translateX(${dx}px)`;
    return;
  }
  if (!d) return;
  const dx = e.clientX - d.x, dy = e.clientY - d.y;
  if (Math.abs(dx) + Math.abs(dy) > 4) vw.moved = true;
  // 鼠标移动跟量出来的位置是同一种像素，滚动是页面像素：调了字体大小时换算一下，图才跟着鼠标走
  d.stage.scrollLeft = d.left - dx / d.s;
  d.stage.scrollTop = d.top - dy / d.s;
}
function vwUp(e) {
  const s = vw.swipe;
  vw.swipe = null;
  if (s && s.on) {
    const far = Math.abs(s.dx), turn = e.type === "pointerup" && (far > 80 || (far > 20 && far / (e.timeStamp - s.t) > 0.3)); // 划得远，或者甩一下
    const d = turn ? (s.dx < 0 ? 1 : -1) : 0;
    if (!calm()) vwSlide(d, s.dx);
    else if (d) vwShow(vw.i + d);
  }
  if (!vw.drag) return;
  vw.drag.stage.classList.remove("dragging");
  vw.drag = null;
}

document.addEventListener("keydown", (e) => {
  if (!vwOpen()) return;
  const many = vw.ids.length > 1;
  if (e.key === "Escape") closeViewer();
  else if (e.key === "ArrowLeft" && many) vwShow(vw.i - 1);
  else if (e.key === "ArrowRight" && many) vwShow(vw.i + 1);
  else if (e.key === "Tab") {
    // 焦点留在看图里
    const f = [...vw.el.querySelectorAll("button")];
    const k = f.indexOf(document.activeElement);
    if (k !== -1 && (e.shiftKey ? k > 0 : k < f.length - 1)) return;
    (e.shiftKey ? f[f.length - 1] : f[0]).focus();
  } else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

Object.assign(A, {
  /** 列表头像：电脑上看大图；手机上不拦，照样进货号 */
  rowImages(e) {
    if (!isDesk()) return;
    e.stopPropagation();
    const b = e.currentTarget;
    openViewer(b.dataset.imgs.split(" "), 0, b.dataset.title);
  },
});
