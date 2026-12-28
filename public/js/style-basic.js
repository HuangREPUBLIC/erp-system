"use strict";
// 货号第 1 步「款式」：10 个字段（电脑 5 列 × 2 行，手机 2 列），款式图（最多 6 张，导出时放成本表、印绣花明细、排产明细）。
// 录过的值都能下拉挑。图片：手机拍照 / 选图，电脑拖进来或直接粘贴；先在本机缩小转成 JPEG 再传。

/** 输入框共用属性：数据路径、类型、改动处理（中文输入法组字时不处理） */
const seAttr = (path, type = "text") => `data-p="${esc(path)}" data-t="${type}" oninput="A.seIn(this)"`;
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

const MAX_IMAGES = 6; // 款式图、每条物料的图，都是最多 6 张
/** 款式图放大要看清细节；物料图一条能放 6 张，压小一点，一张不超过 100 KB */
const STYLE_IMG = { side: 1600, q: 0.85, max: Infinity };
const MAT_IMG = { side: 800, q: 0.8, max: 100 * 1024 };
const THUMB_SIDE = 240; // 小图短边

/** 款式图（mid 空着），或者某条物料的图 */
const imgsOf = (se, mid) => (mid ? se.matImages[mid] : se.images) || [];
const setImgs = (se, mid, list) => { if (mid) se.matImages[mid] = list; else se.images = list; };
const imgWhat = (mid) => (mid ? "物料图" : "款式图");

/** 一张图一格（点开看大图、右上角删），正在传的占着位，没满 6 张最后一格是「添加图片」 */
function imgTilesHtml(mid = "") {
  const se = state.se, list = imgsOf(se, mid), busy = se.imgBusy[mid] || 0, m = esc(mid);
  const src = mid ? thumbUrl : imgUrl; // 款式图格子大：小图短边才 240，放大会糊，用原图
  // 图跟色组一样多：导出时按先后一个色组一张，标出这张是哪个色组的
  const lines = mid ? (se.doc.materials.find((x) => x.id === mid) || { lines: [] }).lines : [];
  const varTag = (j) => (lines.length > 1 && list.length === lines.length ? `<span class="img-var">VAR.${lines[j].colorIdx}</span>` : "");
  return list.map((im, j) => `<div class="img-tile">${varTag(j)}
        <button type="button" class="img-view" onclick="A.seImgView('${esc(im.id)}','${m}')" aria-label="看大图"><img src="${src(im.id)}" alt="${imgWhat(mid)}" loading="lazy" draggable="false"></button>
        <button type="button" class="img-del" onclick="A.seImgDel('${esc(im.id)}','${m}')" aria-label="删除这张图" title="删除">${icon("close")}</button></div>`).join("")
    + `<div class="img-tile img-busy" aria-label="上传中"><span class="sk"></span></div>`.repeat(busy)
    + (list.length + busy < MAX_IMAGES ? `<label class="img-add" tabindex="0" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}">${icon("plus")}<span>添加图片</span>
        <input type="file" accept="image/*" multiple hidden onchange="A.seImgPick(this,'${m}')"></label>` : "");
}

function imagesHtml() {
  const n = state.se.images.length;
  return `<section class="group" id="se-imgs"><div class="group-title">款式图${n ? ` · ${n}` : ""}</div>
    <div class="card card-pad"><div class="img-grid">${imgTilesHtml()}</div></div></section>`;
}
/** 带鱼屏左边那列款式图 */
const sideImgsHtml = () => state.se.images.map((im) =>
  `<button type="button" class="img-view" onclick="A.seImgView('${esc(im.id)}','')" aria-label="看大图"><img src="${imgUrl(im.id)}" alt="款式图" draggable="false"></button>`).join("");
/** 只重画图那一块：整页重画会打断正在填的格子 */
function repaintImages(mid) {
  const box = $(mid ? `mat-imgs-${mid}` : "se-imgs");
  if (box) box.outerHTML = mid ? matPicHtml(mid) : imagesHtml();
  const col = !mid && document.querySelector(".st-side");
  if (col) col.innerHTML = sideImgsHtml();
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
 * 手机照片动辄好几 MB：缩到最长边 side、转成 JPEG 再传，还超过 max 就再压狠一点；宽高一起报给服务器（导出时按原比例摆）；
 * 顺手做一张短边 240 的小图（列表头像、缩略条用）
 */
async function compressImage(file, { side, q, max }) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject({ error: "这张图打不开，换成 JPG 或 PNG 再试" });
      im.src = url;
    });
    const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const big = drawWhite(img, width, height);
    const ts = Math.min(1, THUMB_SIDE / Math.min(width, height));
    const small = drawWhite(big, Math.max(1, Math.round(width * ts)), Math.max(1, Math.round(height * ts)));
    let blob = await canvasJpeg(big, q);
    while (blob.size > max && q > 0.5) blob = await canvasJpeg(big, q -= 0.1);
    return { blob, width, height, thumb: await canvasJpeg(small, 0.8) };
  } finally { URL.revokeObjectURL(url); }
}

/** 加款式图，或者给一条物料（mid）加图：一张张压好再传 */
async function seUploadImages(files, mid = "") {
  const se = state.se, what = imgWhat(mid);
  const imgs = [...files].filter((f) => /^image\//.test(f.type));
  if (!imgs.length) return toast("只能传图片");
  const room = MAX_IMAGES - imgsOf(se, mid).length - (se.imgBusy[mid] || 0);
  if (room <= 0) return toast(`${what}最多 ${MAX_IMAGES} 张`);
  if (imgs.length > room) toast(`${what}最多 ${MAX_IMAGES} 张，只传了前 ${room} 张`);
  const list = imgs.slice(0, room);
  const busy = (n) => { se.imgBusy[mid] = (se.imgBusy[mid] || 0) + n; if (state.se && state.se.id === se.id) repaintImages(mid); };
  busy(list.length);
  let left = list.length;
  try {
    if (mid && !(await seFlush())) return toast((se.err && se.err.msg) || "还没保存上，先保存再加图"); // 新加的物料服务器上还没有，先存上
    for (const f of list) {
      try {
        const { blob, width, height, thumb } = await compressImage(f, mid ? MAT_IMG : STYLE_IMG);
        const form = new FormData();
        form.append("file", blob, "image.jpg");
        form.append("thumb", thumb, "thumb.jpg");
        form.append("width", String(width));
        form.append("height", String(height));
        const { image } = await apiForm(`/styles/${se.id}${mid ? `/materials/${encodeURIComponent(mid)}` : ""}/images`, form);
        const cur = state.se && state.se.id === se.id ? state.se : se; // 传着的时候点了保存，会重新拉一份
        if (!imgsOf(cur, mid).some((x) => x.id === image.id)) setImgs(cur, mid, [...imgsOf(cur, mid), image]);
      } catch (e) {
        toast((e && e.error) || "图片没传上");
      }
      left--;
      busy(-1);
    }
  } finally { if (left) busy(-left); }
}

/** 拖进来、粘贴的图加到哪儿：第 1 步是款式图，物料那步是展开的那条物料；别的地方不接 */
function imgTarget() {
  const se = state.se;
  if (route.v !== "style" || !se || !se.doc) return null;
  if (se.step === "basic") return { mid: "", box: $("se-imgs") };
  const m = se.step === "mat" ? se.doc.materials[se.openMat] : null;
  return m ? { mid: m.id, box: $(`mat-imgs-${m.id}`) } : null;
}
/** 拖到了别的物料那一行上：不接，免得加错物料 */
const otherCard = (e, t) => { const card = t.mid && e.target.closest && e.target.closest(".mat-card"); return !!card && !card.contains(t.box); };
const dragHasFiles = (e) => !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files"));
// 电脑上把图片拖到页面任意地方、或者截图后直接 Ctrl+V，都当成加图
window.addEventListener("dragover", (e) => {
  const t = imgTarget();
  if (!t || !dragHasFiles(e)) return;
  e.preventDefault();
  if (t.box) t.box.classList.toggle("drop", !modalState && !otherCard(e, t));
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget) return;
  document.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop"));
});
window.addEventListener("drop", (e) => {
  const t = imgTarget();
  if (!t || !dragHasFiles(e)) return;
  e.preventDefault();
  if (t.box) t.box.classList.remove("drop");
  if (!modalState && !otherCard(e, t)) seUploadImages(e.dataTransfer.files, t.mid);
});
document.addEventListener("paste", (e) => {
  const t = imgTarget();
  if (!t || modalState || !e.clipboardData) return;
  // 从 Excel 复制的格子又有字又有图：正在填格子就是要贴字
  if (e.target.closest && e.target.closest("input, textarea") && e.clipboardData.types.includes("text/plain")) return;
  const files = [...e.clipboardData.files].filter((f) => /^image\//.test(f.type));
  if (!files.length) return;
  e.preventDefault();
  seUploadImages(files, t.mid);
});

Object.assign(A, {
  seImgPick(input, mid) {
    const files = [...input.files];
    input.value = "";
    if (files.length) seUploadImages(files, mid);
  },
  seImgView(id, mid) {
    const se = state.se, ids = imgsOf(se, mid).map((x) => x.id);
    const title = mid ? matTitle(se.doc.materials.find((m) => m.id === mid)) : [se.doc.artNo, modelText(se.doc)].filter(Boolean).join(" ");
    openViewer(ids, ids.indexOf(id), title);
  },
  seImgDel(id, mid) {
    const se = state.se, what = imgWhat(mid);
    modal({
      title: `删除这张${what}？`, danger: true, okText: "删除",
      html: `<img class="img-big sm" src="${imgUrl(id)}" alt="${what}">`,
      onOk: async () => {
        await api("DELETE", `/styles/${se.id}/images/${encodeURIComponent(id)}`);
        setImgs(se, mid, imgsOf(se, mid).filter((x) => x.id !== id));
        if (state.se === se) repaintImages(mid);
      },
    });
  },
});
