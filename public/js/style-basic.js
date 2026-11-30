"use strict";
// 货号第 1 步「款式」：货号、款式号、类别、工厂、板师、面料成分（唛头表用）。录过的值都能下拉挑。

/** 输入框共用属性：数据路径、类型、改动处理（中文输入法组字时不处理） */
const seAttr = (path, type = "text") => `data-p="${esc(path)}" data-t="${type}" oninput="A.seIn(this)" ${type === "text" ? IME_ATTRS : ""}`;
/** 数字输入框：用 text + inputmode，免得浏览器的 number 框把「0.」这种没打完的数吞掉 */
const numAttr = (path, type = "num") => `inputmode="decimal" autocomplete="off" ${seAttr(path, type)}`;
const vOf = (v) => (v === null || v === undefined ? "" : esc(v));

function vStyleBasic() {
  const d = state.se.doc;
  // 货号、款式号每个货号不一样，不给下拉；其余录过的值都能挑
  const f = (label, key, ph = "", req = false, dl = true) => `<label class="field"><span>${label}${req ? `<b class="req">*</b>` : ""}</span>
    <input class="in" value="${vOf(d[key])}" placeholder="${esc(ph)}" autocomplete="off" ${dl && !req ? dlAttr(key) : ""} ${seAttr(key)}></label>`;
  return `<section class="group"><div class="card">
      <div class="field-row">${f("货号", "artNo", "FA10130", true)}${f("款式号", "modelNo", "BEAR", false, false)}</div>
      <div class="field-row">${f("款式", "modelName", "LL - int")}${f("类别", "category", "EXTRA服装-女成人普码")}</div>
      <div class="field-row">${f("面料描述", "fabricDesc", "CVC棉毛")}${f("排产工厂", "factory", "惠民惠锦")}</div>
      <div class="field-row">${f("板师", "patternMaker")}${f("面料成分（唛头表用）", "composition", "80%COTONE 20%POLIESTERE")}</div>
    </div>
    </section>`;
}
