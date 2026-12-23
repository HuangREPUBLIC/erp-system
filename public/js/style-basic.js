"use strict";
// 货号第 1 步「款式」：10 个字段（电脑 5 列 × 2 行，手机 2 列），款式图（最多 6 张，导出时放成本表、印绣花明细、排产明细）。
// 录过的值都能下拉挑。图片：手机拍照 / 选图，电脑拖进来或直接粘贴；先在本机缩小转成 JPEG 再传。

/** 输入框共用属性：数据路径、类型、改动处理（中文输入法组字时不处理） */
const seAttr = (path, type = "text") => `data-p="${esc(path)}" data-t="${type}" oninput="A.seIn(this)" ${type === "text" ? IME_ATTRS : ""}`;
/** 数字输入框：用 text + inputmode，免得浏览器的 number 框把「0.」这种没打完的数吞掉 */
const numAttr = (path, type = "num") => `inputmode="decimal" autocomplete="off" ${seAttr(path, type)}`;
const vOf = (v) => (v === null || v === undefined ? "" : esc(v));
/** 单价、附加费用：至少两位小数（40 → 40.00，0.025 照旧）；fix2 改完离开时把框里的也补成两位 */
const to2 = (v) => (v === null || v === undefined || v === "" || !isFinite(v) ? vOf(v)
  : Number(v).toFixed(Math.min(4, Math.max(2, (String(v).split(".")[1] || "").length))));
const FIX2 = `onchange="if(this.value.trim()&&isFinite(this.value))this.value=to2(this.value.trim())"`;

function vStyleBasic() {
  const d = state.se.doc;
  // 货号、款式号每个货号不一样，不给下拉；其余录过的值都能挑
  const f = (label, key, ph = "", req = false, dl = true) => `<label class="field"><span>${label}${req ? `<b class="req">*</b>` : ""}</span>
    <input class="in" value="${vOf(d[key])}" placeholder="${esc(ph)}" autocomplete="off" ${dl && !req ? dlAttr(key) : ""} ${seAttr(key)}></label>`;
  return `<section class="group"><div class="card basic-card">
      ${f("货号", "artNo", "FA10130", true)}${f("款式号", "modelNo", "BEAR", false, false)}${f("款式", "modelName", "LL - int")}${f("类别", "category", "EXTRA服装-女成人普码")}${f("服装工厂", "factory", "惠民惠锦")}
      ${f("面料描述", "fabricDesc", "CVC棉毛")}${f("面料成分（实际）", "compositionReal")}${f("面料成分（唛头）", "composition", "80%COTONE 20%POLIESTERE")}${f("业务员", "salesperson")}${f("板师", "patternMaker")}
    </div>
    </section>
    ${imagesHtml()}`;
}

const MAX_STYLE_IMAGES = 6;
const IMG_MAX_SIDE = 1600;
const THUMB_SIDE = 240; // 小图短边

function imagesHtml() {
  const se = state.se, list = se.images || [];
  const room = list.length + (se.imgBusy || 0) < MAX_STYLE_IMAGES;
  const src = isDesk() ? imgUrl : thumbUrl; // 电脑上格子大：小图短边才 240，放大会糊，用原图
  return `<section class="group" id="se-imgs"><div class="group-title">款式图${list.length ? ` · ${list.length}` : ""}</div>
    <div class="card card-pad"><div class="img-grid">
      ${list.map((im) => `<div class="img-tile">
        <button type="button" class="img-view" onclick="A.seImgView('${esc(im.id)}')" aria-label="看大图"><img src="${src(im.id)}" alt="款式图" loading="lazy"></button>
        <button type="button" class="img-del" onclick="A.seImgDel('${esc(im.id)}')" aria-label="删除这张图" title="删除">${icon("close")}</button></div>`).join("")}
      ${Array.from({ length: se.imgBusy || 0 }, () => `<div class="img-tile img-busy" aria-label="上传中"><span class="sk"></span></div>`).join("")}
      ${room ? `<label class="img-add" tabindex="0" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}">${icon("plus")}<span>添加图片</span>
        <input type="file" accept="image/*" multiple hidden onchange="A.seImgPick(this)"></label>` : ""}
    </div></div></section>`;
}
function repaintImages() {
  const box = $("se-imgs");
  if (box && route.v === "style" && state.se && state.se.step === "basic") box.outerHTML = imagesHtml();
}

/** 画到 w×h 的白底画布上（PNG 透明的地方填白） */
function drawWhite(src, w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  return canvas;
}
const canvasJpeg = (canvas, q) => new Promise((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject({ error: "图片处理失败，换一张再试" })), "image/jpeg", q));

/**
 * 手机照片动辄好几 MB：缩到最长边 1600、转成 JPEG 再传，宽高一起报给服务器（导出时按原比例摆）；
 * 顺手做一张短边 240 的小图（列表头像、缩略条用）
 */
async function compressImage(file, maxSide = IMG_MAX_SIDE, q = 0.85) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject({ error: "这张图打不开，换成 JPG 或 PNG 再试" });
      im.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const big = drawWhite(img, width, height);
    const ts = Math.min(1, THUMB_SIDE / Math.min(width, height));
    const small = drawWhite(big, Math.max(1, Math.round(width * ts)), Math.max(1, Math.round(height * ts)));
    return { blob: await canvasJpeg(big, q), width, height, thumb: await canvasJpeg(small, 0.8) };
  } finally { URL.revokeObjectURL(url); }
}

async function seUploadImages(files) {
  const se = state.se;
  const imgs = [...files].filter((f) => /^image\//.test(f.type));
  if (!imgs.length) return toast("只能传图片");
  const room = MAX_STYLE_IMAGES - se.images.length - (se.imgBusy || 0);
  if (room <= 0) return toast(`款式图最多 ${MAX_STYLE_IMAGES} 张`);
  if (imgs.length > room) toast(`款式图最多 ${MAX_STYLE_IMAGES} 张，只传了前 ${room} 张`);
  for (const f of imgs.slice(0, room)) {
    se.imgBusy = (se.imgBusy || 0) + 1;
    repaintImages();
    try {
      const { blob, width, height, thumb } = await compressImage(f);
      const form = new FormData();
      form.append("file", blob, "style.jpg");
      form.append("thumb", thumb, "thumb.jpg");
      form.append("width", String(width));
      form.append("height", String(height));
      const r = await apiForm(`/styles/${se.id}/images`, form);
      se.images.push(r.image);
    } catch (e) {
      toast((e && e.error) || "图片没传上");
    } finally {
      se.imgBusy--;
      if (state.se === se) repaintImages();
    }
  }
}

const onBasicStep = () => route.v === "style" && state.se && state.se.doc && state.se.step === "basic";
const dragHasFiles = (e) => !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files"));
// 电脑上把图片拖到第 1 步页面任意地方、或者截图后直接 Ctrl+V，都当成加款式图
window.addEventListener("dragover", (e) => {
  if (!onBasicStep() || !dragHasFiles(e)) return;
  e.preventDefault();
  const box = $("se-imgs"); if (box) box.classList.add("drop");
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget) return;
  const box = $("se-imgs"); if (box) box.classList.remove("drop");
});
window.addEventListener("drop", (e) => {
  if (!onBasicStep() || !dragHasFiles(e)) return;
  e.preventDefault();
  const box = $("se-imgs"); if (box) box.classList.remove("drop");
  seUploadImages(e.dataTransfer.files);
});
document.addEventListener("paste", (e) => {
  if (!onBasicStep() || modalState || !e.clipboardData) return;
  const files = [...e.clipboardData.files].filter((f) => /^image\//.test(f.type));
  if (!files.length) return;
  e.preventDefault();
  seUploadImages(files);
});

Object.assign(A, {
  seImgPick(input) {
    const files = [...input.files];
    input.value = "";
    if (files.length) seUploadImages(files);
  },
  seImgView(id) {
    const se = state.se;
    if (isDesk()) {
      return openViewer(se.images.map((x) => x.id), se.images.findIndex((x) => x.id === id), [se.doc.artNo, modelText(se.doc)].filter(Boolean).join(" "));
    }
    modal({ title: "款式图", wide: true, cancelOnly: true, html: `<img class="img-big" src="${imgUrl(id)}" alt="款式图">` });
  },
  seImgDel(id) {
    const se = state.se;
    modal({
      title: "删除这张款式图？", danger: true, okText: "删除",
      html: `<img class="img-big sm" src="${imgUrl(id)}" alt="款式图">`,
      onOk: async () => {
        await api("DELETE", `/styles/${se.id}/images/${encodeURIComponent(id)}`);
        se.images = se.images.filter((x) => x.id !== id);
        if (state.se === se) repaintImages();
      },
    });
  },
});
