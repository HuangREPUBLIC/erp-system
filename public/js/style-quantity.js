"use strict";
// 货号第 2 步「颜色与数量」：勾尺码 → 色组和正配配比 → 各分数（正配填目标、非正配按色按码填）→ 加裁 → 汇总。

/** 尺码按码型分组：先选码型，再点尺码。选中的尺码可以跨码型，码型标签上显示选了几个 */
function sizeChipsHtml(d) {
  const groups = ERP_SIZES.SIZE_GROUPS;
  const cur = groups.find((g) => g.name === state.se.sizeGroup)
    || groups.find((g) => g.sizes.some((s) => d.sizes.includes(s))) || groups[0];
  const tabs = groups.map((g) => {
    const n = g.sizes.filter((s) => d.sizes.includes(s)).length;
    return `<button type="button" role="tab" class="${g === cur ? "on" : ""}" aria-selected="${g === cur}"
      onclick="A.seSizeGroup('${g.name}')">${g.name}${n ? `<span class="seg-n">${n}</span>` : ""}</button>`;
  }).join("");
  const chips = cur.sizes.map((s) => {
    const on = d.sizes.includes(s);
    return `<button type="button" class="chip ${on ? "on" : ""}" aria-pressed="${on}" onclick="A.seSize('${esc(s).replace(/\\/g, "\\\\")}')">${esc(s)}</button>`;
  }).join("");
  return `<section class="group"><div class="group-title">尺码</div>
    <div class="card"><div class="size-types"><span class="seg" role="tablist" aria-label="码型">${tabs}</span></div>
      <div class="chips">${chips}</div></div></section>`;
}

function ratioTableHtml(d) {
  if (!d.sizes.length) return "";
  const head = d.sizes.map((s) => `<th>${esc(s)}</th>`).join("");
  const rows = d.colors.map((c, i) => `<tr>
    <td><span class="var">VAR.${c.idx}</span><input class="in cin name-in" style="text-align:left" value="${vOf(c.name)}"
      placeholder="颜色，比如 BEIGE" ${seAttr(`colors.${i}.name`)}></td>
    ${d.sizes.map((s) => `<td><input class="in cin" value="${vOf(c.ratio[s])}" ${numAttr(`colors.${i}.ratio.${s}`)}></td>`).join("")}
    <td class="tot" data-c="colors.${i}.ratioTotal" data-f="int">${fmtInt(state.se.calc.colors[i].ratioTotal)}</td>
    <td><button type="button" class="icon-btn danger" aria-label="删除 VAR.${c.idx}" onclick="A.seColorRemove(${i})">${icon("trash")}</button></td></tr>`).join("");
  const foot = d.colors.length ? `<tfoot><tr><td>每箱合计</td>${d.sizes.map((s) =>
    `<td data-x="ratioSum.${s}" data-f="int">${fmtInt(state.se.extra.ratioSum[s])}</td>`).join("")}
    <td class="tot" data-c="perBox" data-f="int">${fmtInt(state.se.calc.perBox)}</td><td></td></tr></tfoot>` : "";
  return `<section class="group"><div class="group-title">色组与正配配比</div>
    <div class="card"><div class="qtbl-wrap"><table class="qtbl">
      <thead><tr><th>色组 / 颜色</th>${head}<th class="tot">小计</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${d.sizes.length + 3}" class="muted">还没有色组</td></tr>`}</tbody>${foot}</table></div>
      ${d.colors.length < ERP_CALC.MAX_COLORS ? `<div class="btn-row"><button type="button" class="btn ghost mini" onclick="A.seColorAdd()">＋ 加色组</button></div>` : ""}
    </div></section>`;
}

/** 一种分数的色组 × 尺码表：正配是按配比算出来的数（只读），非正配是手填的格子 */
function pkTableHtml(k, cell) {
  const se = state.se, d = se.doc, x = se.extra.pk[k];
  if (!d.sizes.length || !d.colors.length) return `<div class="hint" style="padding:0 14px 12px">先勾尺码、加色组</div>`;
  return `<div class="qtbl-wrap"><table class="qtbl">
    <thead><tr><th>色组</th>${d.sizes.map((s) => `<th>${esc(s)}</th>`).join("")}<th class="tot">合计</th></tr></thead>
    <tbody>${d.colors.map((col) => `<tr><td><span class="var">VAR.${col.idx}</span>${esc(col.name || "")}</td>
      ${d.sizes.map((s) => `<td>${cell(col.idx, s)}</td>`).join("")}
      <td class="tot" data-x="pk.${k}.row.${col.idx}" data-f="int">${fmtInt(x.row[col.idx])}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td>合计</td>${d.sizes.map((s) => `<td data-x="pk.${k}.col.${s}" data-f="int">${fmtInt(x.col[s])}</td>`).join("")}
      <td class="tot" data-c="packings.${k}.total" data-f="int">${fmtInt(se.calc.packings[k].total)}</td></tr></tfoot>
  </table></div>`;
}

function ratioPackingHtml(p, k) {
  const c = state.se.calc.packings[k];
  return `<div class="pk-card"><div class="pk-top"><div class="pk-name">${esc(p.name)}<span class="tag grey">${PACK_LABEL[p.pack]}</span></div>
    <label class="pk-line">目标 <input class="in" value="${vOf(p.target || "")}" placeholder="0" ${numAttr(`packings.${k}.target`)}> 件</label>
    <div class="pk-res">→ <b data-c="packings.${k}.boxes" data-f="int">${fmtInt(c.boxes)}</b> 箱 ·
      <b data-c="packings.${k}.total" data-f="int">${fmtInt(c.total)}</b> 件</div></div>
    ${pkTableHtml(k, (idx, s) => `<span data-c="packings.${k}.qty.${idx}.${s}" data-f="int">${fmtInt(c.qty[idx][s])}</span>`)}</div>`;
}

const freeOpen = (se, k) => !!se.openFree[k] || se.calc.packings[k].total > 0 && se.openFree[k] !== false;

function freePackingHtml(p, k) {
  const se = state.se, c = se.calc.packings[k];
  const open = freeOpen(se, k);
  return `<div class="pk-card">
    <div class="pk-free-head" role="button" tabindex="0" aria-expanded="${open}" onclick="A.seFreeToggle(${k})">
      <span class="pk-name">${esc(p.name)}<span class="tag grey">${PACK_LABEL[p.pack]}</span><span class="tag warn">非正配</span></span>
      <span class="muted"><span data-c="packings.${k}.total" data-f="int">${fmtInt(c.total)}</span> 件 ·
        <span data-c="packings.${k}.boxes" data-f="int">${fmtInt(c.boxes)}</span> 箱 ${open ? "收起" : "展开填数量"}</span></div>
    ${open ? pkTableHtml(k, (idx, s) => `<input class="in cin" value="${vOf(p.qty[idx] && p.qty[idx][s])}" ${numAttr(`packings.${k}.qty.${idx}.${s}`)}>`) : ""}</div>`;
}

function packingsHtml(d) {
  if (!d.packings.length) return "";
  return `<section class="group"><div class="group-title">分数</div>
    <div class="pk-grid">${d.packings.map((p, k) => p.mode === "ratio" ? ratioPackingHtml(p, k) : freePackingHtml(p, k)).join("")}</div></section>`;
}

function colorSummaryHtml(d) {
  if (!d.colors.length) return "";
  const c = state.se.calc;
  return `<section class="group"><div class="group-title">每色汇总与加裁</div><div class="card"><div class="qtbl-wrap"><table class="qtbl">
    <thead><tr><th>色组</th><th>裁剪数</th><th>加裁</th><th class="tot">出运数</th></tr></thead>
    <tbody>${d.colors.map((col, i) => `<tr><td><span class="var">VAR.${col.idx}</span>${esc(col.name || "")}</td>
      <td data-c="colors.${i}.order" data-f="int">${fmtInt(c.colors[i].order)}</td>
      <td><input class="in cin" value="${vOf(col.extraCut || "")}" placeholder="0" ${numAttr(`colors.${i}.extraCut`)}></td>
      <td class="tot" data-c="colors.${i}.ship" data-f="int">${fmtInt(c.colors[i].ship)}</td></tr>`).join("")}</tbody>
    </table></div></div></section>`;
}

function qtyStatsHtml() {
  const stat = (k, key, unit) => `<div class="stat"><div class="stat-k">${k}</div>
    <div class="stat-v"><span data-c="${key}" data-f="int">${fmtInt(getPath(state.se.calc, key))}</span><small>${unit}</small></div></div>`;
  return `<section class="group"><div class="stat-row">
    ${stat("每箱件数", "perBox", "件")}${stat("裁剪总数", "cut.total", "件")}${stat("总箱数", "totalBoxes", "箱")}${stat("出运数", "basis.all.ship", "件")}
  </div></section>`;
}

function vStyleQuantity() {
  const d = state.se.doc;
  return `${qtyStatsHtml()}${sizeChipsHtml(d)}${ratioTableHtml(d)}${packingsHtml(d)}${colorSummaryHtml(d)}`;
}

Object.assign(A, {
  seSize(size) {
    const d = state.se.doc;
    const on = d.sizes.includes(size);
    d.sizes = ERP_SIZES.sortSizes(on ? d.sizes.filter((s) => s !== size) : d.sizes.concat(size));
    seTouch();
    render();
  },

  seColorAdd() {
    const d = state.se.doc;
    if (d.colors.length >= ERP_CALC.MAX_COLORS) return toast(`色组最多 ${ERP_CALC.MAX_COLORS} 个`);
    const idx = d.colors.length + 1;
    d.colors.push({ idx, name: "", ratio: {}, extraCut: 0 });
    // 按色组算的物料给新色组补一行
    for (const m of d.materials) {
      if (m.basis === "color") m.lines.push(emptyLine(idx));
    }
    seTouch();
    render();
  },

  seColorRemove(i) {
    const d = state.se.doc;
    const c = d.colors[i];
    const remove = () => {
      const k = c.idx;
      d.colors.splice(i, 1);
      d.colors.forEach((x, n) => { x.idx = n + 1; });
      // 物料行、非正配数量里的色组编号跟着往前挪
      for (const m of d.materials) {
        m.lines = m.lines.filter((l) => l.colorIdx !== k).map((l) => (l.colorIdx > k ? { ...l, colorIdx: l.colorIdx - 1 } : l));
      }
      for (const p of d.packings) {
        const q = {};
        for (const [key, row] of Object.entries(p.qty || {})) {
          const n = Number(key);
          if (n < k) q[n] = row; else if (n > k) q[n - 1] = row;
        }
        p.qty = q;
      }
      seTouch();
      render();
    };
    const used = c.name || Object.keys(c.ratio).length;
    if (!used) return remove();
    modal({ title: `删除 VAR.${c.idx} ${c.name}？`, body: "这个颜色的配比、数量，以及各物料里这个颜色的那一行会一起删掉。",
      danger: true, okText: "删除", onOk: remove });
  },

  seFreeToggle(k) {
    const se = state.se;
    se.openFree[k] = !freeOpen(se, k);
    render();
  },

  seSizeGroup(name) {
    state.se.sizeGroup = name;
    render();
  },
});
