"use strict";
// 货号第 1 步「款式」：货号、款式号、类别、工厂、板师、面料成分（唛头表用）。

/** 输入框共用属性：数据路径、类型、改动处理（中文输入法组字时不处理） */
const seAttr = (path, type = "text") => `data-p="${path}" data-t="${type}" oninput="A.seIn(this)" ${type === "text" ? IME_ATTRS : ""}`;
/** 数字输入框：用 text + inputmode，免得浏览器的 number 框把「0.」这种没打完的数吞掉 */
const numAttr = (path, type = "num") => `inputmode="decimal" autocomplete="off" ${seAttr(path, type)}`;
const vOf = (v) => (v === null || v === undefined ? "" : esc(v));

function vStyleBasic() {
  const d = state.se.doc;
  const f = (label, key, ph = "", req = false) => `<label class="field"><span>${label}${req ? `<b class="req">*</b>` : ""}</span>
    <input class="in" value="${vOf(d[key])}" placeholder="${esc(ph)}" autocomplete="off" ${seAttr(key)}></label>`;
  return `<section class="group"><div class="card">
      <div class="field-row">${f("货号", "artNo", "FA10130", true)}${f("款式号", "modelNo", "BEAR")}</div>
      <div class="field-row">${f("款式", "modelName", "LL - int")}${f("类别", "category", "EXTRA服装-女成人普码")}</div>
      <div class="field-row">${f("面料描述", "fabricDesc", "CVC棉毛")}${f("排产工厂", "factory", "惠民惠锦")}</div>
      <div class="field-row">${f("板师", "patternMaker")}${f("面料成分（唛头表用）", "composition", "80%COTONE 20%POLIESTERE")}</div>
    </div>
    <div class="hint">改完不用点保存，停一下就自动存了。数据很多可以分几天录，首页「接着录」能直接回到这里。</div></section>`;
}
