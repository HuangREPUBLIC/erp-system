"use strict";
// 计算总入口：computeStyle(doc) 一次算出一个货号的数量、物料、决算。
// 浏览器里按 quantities → materials → costing → index 的顺序加载，都挂在 window.ERP_CALC。
(function () {
  const isNode = typeof require === "function" && typeof module !== "undefined";
  const Q = isNode ? require("./quantities") : globalThis.ERP_CALC;
  const M = isNode ? require("./materials") : globalThis.ERP_CALC;
  const C = isNode ? require("./costing") : globalThis.ERP_CALC;

  function computeStyle(doc) {
    const q = Q.computeQuantities(doc);
    const materials = M.computeMaterials(doc, q);
    const costing = C.computeCosting(doc, q, materials);
    return { ...q, materials, costing };
  }

  const blank = (v) => v === null || v === undefined || String(v).trim() === "";
  /**
   * 货号还没填的（页面标题旁「待填 N」、订单页货号列表、各步骤的数都从这来）：[{ step, label, p, m }]
   * p 是页面上那个输入框的 data-p（没有输入框的写 #元素id），m 是第几条物料（跳过去要先把它展开）。
   * 照纸质表：款式（货号、款式号、排产工厂）→ 颜色与数量（尺码、色组和颜色、正配配比、勾了的分数要有件数）
   * → 物料（至少一种面料；名称、单位、供应商、单耗，每行单价，面料每行颜色）
   */
  function todoList(doc, calc) {
    const out = [];
    const add = (step, label, p, m) => out.push({ step, label, p, m });
    if (blank(doc.artNo)) add("basic", "货号", "artNo");
    if (blank(doc.modelNo)) add("basic", "款式号", "modelNo");
    if (blank(doc.factory)) add("basic", "服装工厂", "factory");
    const sizes = doc.sizes || [], colors = doc.colors || [];
    if (!sizes.length) add("qty", "尺码", "#se-sizes");
    if (!colors.length) add("qty", "色组", "#se-ratio");
    colors.forEach((c, i) => { if (blank(c.name)) add("qty", `VAR.${c.idx} 颜色`, `colors.${i}.name`); });
    const used = (doc.packings || []).map((p, k) => ({ p, k })).filter((x) => x.p.used);
    if (!used.length) add("qty", "分数（勾用到的）", "#se-pk");
    const can = sizes.length && colors.length;
    if (can && !calc.perBox && used.some((x) => x.p.mode === "ratio")) add("qty", "正配配比", `colors.0.ratio.${sizes[0]}`);
    for (const { p, k } of used) {
      if (calc.packings[k].total > 0) continue;
      if (p.mode === "ratio") add("qty", `${p.name || "正配"} 目标件数`, `packings.${k}.target`);
      else if (can) add("qty", `${p.name || "非正配"} 数量`, `packings.${k}.qty.${colors[0].idx}.${sizes[0]}`);
    }
    const mats = doc.materials || [];
    if (!mats.some((m) => m.kind === "fabric")) add("mat", "面料", "#se-mat-fabric");
    mats.forEach((m, i) => {
      const labor = m.kind === "labor";
      const t = (what) => `${labor ? M.kindLabel(m) : m.name || m.label || M.KINDS[m.kind]} · ${what}`;
      if (!labor && blank(m.name) && blank(m.label)) add("mat", t("名称"), `materials.${i}.name`, i);
      if (blank(m.unit)) add("mat", t("单位"), `materials.${i}.unit`, i);
      if (!labor && blank(m.supplier)) add("mat", t("供应商"), `materials.${i}.supplier`, i); // 工费跟服装工厂走，款式里那项没填才算待填
      if (!labor && blank(m.netUse)) add("mat", t("单耗"), `materials.${i}.netUse`, i);
      m.lines.forEach((l, j) => {
        const v = l.colorIdx ? ` VAR.${l.colorIdx}` : "";
        if (m.kind === "fabric" && blank(l.color)) add("mat", t(`颜色${v}`), `materials.${i}.lines.${j}.color`, i);
        if (blank(l.price)) add("mat", t(`单价${v}`), `materials.${i}.lines.${j}.price`, i);
      });
    });
    return out;
  }

  const api = {
    computeStyle,
    todoList,
    KINDS: M.KINDS,
    BASIS: M.BASIS,
    MAX_COLORS: Q.MAX_COLORS,
    kindLabel: M.kindLabel,
    defaultLossRate: M.defaultLossRate,
    defaultConfirmUse: M.defaultConfirmUse,
    orderUseOf: M.orderUseOf,
    batchesOf: M.batchesOf,
    defaultRoundQty: M.defaultRoundQty,
    roundsToInt: M.roundsToInt,
    split: M.split,
    sizedName: M.sizedName,
    byBoxes: M.byBoxes,
    byLength: M.byLength,
    mustBySize: M.mustBySize,
    packByDefault: M.packByDefault,
    linePics: M.linePics,
  };
  if (isNode) module.exports = api;
  else Object.assign(globalThis.ERP_CALC, api);
})();
