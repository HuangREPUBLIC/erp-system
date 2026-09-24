"use strict";
// 货号第 3 步「物料」：按类别分组；一条物料只录一次，各色组只填不一样的（颜色、单价、领料数…）。
// 收起时一行摘要（名称、供应商、单耗、订料金额），点开就地编辑，右边的数字跟着实时算。

const KIND_ORDER = ["fabric", "sewing", "packing", "print", "labor"];
const BASIS_OPTS = [["color", "按色组"], ["all", "全部订单"], ["bag", "只算胶袋"], ["box", "只算纸盒"]];
// 新加一条物料时的默认值（跟原 Excel 各类物料的惯例一样）
const MAT_DEFAULTS = {
  fabric: { unit: "公斤", basis: "color", lossRate: 0.03, inBagCost: true, inBoxCost: true },
  sewing: { unit: "个", basis: "color", lossRate: 0.1, inBagCost: true, inBoxCost: true },
  packing: { unit: "个", basis: "all", lossRate: 0, netUse: 1, inBagCost: true, inBoxCost: true },
  print: { unit: "套", basis: "all", lossRate: 0, netUse: 1, inBagCost: true, inBoxCost: true },
  labor: { unit: "套", basis: "bag", lossRate: 0, netUse: 1, inBagCost: true, inBoxCost: false },
};

const emptyLine = (colorIdx) => ({ colorIdx, color: "", shade: "", price: null, bolts: null, picked: null, extraFee: null });

function newMaterial(kind, colors) {
  const base = {
    kind, purchaseNo: "", label: "", part: "", supplier: "", name: "", unit: "", width: null, gsm: null, netUse: null,
    lossRate: 0, confirmUse: null, basis: "all", inBagCost: false, inBoxCost: false, bySize: false, lines: [],
    ...MAT_DEFAULTS[kind],
  };
  base.lines = base.basis === "color" ? colors.map((c) => emptyLine(c.idx)) : [emptyLine(null)];
  return base;
}

const pctVal = (v) => (v === null || v === undefined ? "" : String(Math.round(v * 1e8) / 1e6));
const kindLabel = (m) => (m.kind === "labor" ? (m.basis === "box" ? "纸盒工费" : "胶袋工费") : ERP_CALC.KINDS[m.kind]);

function matSummaryHtml(m, i) {
  const se = state.se;
  const title = m.name || m.label || kindLabel(m);
  const use = m.netUse === null || m.netUse === undefined ? "单耗未填" : `单耗 ${fmtNum(m.netUse, 4)}${m.unit ? " " + m.unit : ""}`;
  const colors = m.basis === "color" ? `${m.lines.length} 色` : ERP_CALC.BASIS[m.basis];
  const est = m.kind === "fabric" && m.lines.some((l) => l.picked === null || l.picked === undefined);
  return `<div class="mat-sum" role="button" tabindex="0" aria-expanded="${se.openMat === i}" onclick="A.seMatOpen(${i})">
    <div class="row-main"><div class="mat-name">${esc(title)}${est ? `<span class="est">领料未填</span>` : ""}</div>
      <div class="mat-meta">${esc([m.label && m.name ? m.label : "", m.supplier, use, colors].filter(Boolean).join(" · "))}</div></div>
    <div class="mat-amt"><b data-x="mat.${i}.orderAmount" data-f="money">${money(se.extra.mat[i].orderAmount)}</b><span>订料金额</span></div>
    <span class="chev">${se.openMat === i ? "⌃" : "›"}</span></div>`;
}

function matLineHtml(m, i, j) {
  const l = m.lines[j];
  const p = `materials.${i}.lines.${j}`;
  const fabric = m.kind === "fabric";
  const f = (label, key, attrs, ph = "") => `<label><span>${label}</span><input class="in" value="${vOf(l[key])}" placeholder="${esc(ph)}" ${attrs}></label>`;
  return `<div class="mat-grid">
      ${f("颜色", "color", seAttr(`${p}.color`), fabric ? "341#奶茶" : "")}
      ${fabric ? f("色系", "shade", seAttr(`${p}.shade`), "中 / 浅") : ""}
      ${f("单价", "price", numAttr(`${p}.price`), "0")}
      ${fabric ? f("实发匹数", "bolts", numAttr(`${p}.bolts`)) : ""}
      ${m.kind === "labor" ? "" : `<label><span>领料数</span><input class="in" value="${vOf(l.picked)}" data-ph="${p}.picked" data-f="n3"
        placeholder="默认 ${fmtNum(state.se.calc.materials[i].lines[j].picked)}" ${numAttr(`${p}.picked`)}></label>`}
      ${f("附加费用", "extraFee", numAttr(`${p}.extraFee`), "0")}
    </div>
    <div class="mat-calc">
      <span>订单 <b data-c="${p}.order" data-f="int"></b></span><span>出运 <b data-c="${p}.ship" data-f="int"></b></span>
      <span>订料数 <b data-c="${p}.orderMat"></b></span><span>用料数 <b data-c="${p}.useMat"></b></span>
      <span>订料金额 <b data-c="${p}.orderAmount" data-f="money"></b></span><span>领料金额 <b data-c="${p}.pickAmount" data-f="money"></b></span>
      ${m.kind === "labor" ? "" : `<span>余欠 <b data-c="${p}.surplus"></b></span>`}
    </div>`;
}

function matBodyHtml(m, i) {
  const d = state.se.doc;
  const p = `materials.${i}`;
  const fabric = m.kind === "fabric";
  const sel = (label, key, opts) => `<label><span>${label}</span><select class="in" onchange="A.seMatSet(${i},'${key}',this.value)">
    ${opts.map(([v, t]) => `<option value="${v}" ${m[key] === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;
  const f = (label, key, attrs, ph = "", cls = "") => `<label class="${cls}"><span>${label}</span><input class="in" value="${vOf(m[key])}" placeholder="${esc(ph)}" ${attrs}></label>`;
  const flag = (key, label) => `<button type="button" class="flag ${m[key] ? "on" : ""}" aria-pressed="${!!m[key]}" onclick="A.seMatFlag(${i},'${key}')">${m[key] ? "✓ " : ""}${label}</button>`;
  const first = state.se.calc.materials[i].lines[0];

  let lines;
  if (m.basis === "color") {
    lines = d.colors.map((c) => {
      const j = m.lines.findIndex((l) => l.colorIdx === c.idx);
      return `<div class="mat-line ${j < 0 ? "off" : ""}"><div class="mat-line-head">VAR.${c.idx} <span class="muted">${esc(c.name || "")}</span>
          <button type="button" class="link-btn" style="margin-left:auto" onclick="A.seMatLine(${i},${c.idx})">${j < 0 ? "这个颜色也用" : "这个颜色不用"}</button></div>
        ${j < 0 ? "" : matLineHtml(m, i, j)}</div>`;
    }).join("") || `<div class="mat-line muted">先在「颜色与数量」里加色组</div>`;
  } else {
    lines = `<div class="mat-line"><div class="mat-line-head">${ERP_CALC.BASIS[m.basis]}</div>${matLineHtml(m, i, 0)}</div>`;
  }

  return `<div class="mat-body">
    <div class="mat-grid">
      ${sel("类别", "kind", KIND_ORDER.map((k) => [k, ERP_CALC.KINDS[k]]))}
      ${sel("按什么数量算", "basis", BASIS_OPTS)}
      ${f("名称", "name", seAttr(`${p}.name`), fabric ? "CVC棉毛195~205G" : "", "wide")}
      ${fabric ? "" : f("品类", "label", seAttr(`${p}.label`), "主标 / 纽扣 / 胶袋")}
      ${f(fabric ? "使用部位" : "部位 / 规格", "part", seAttr(`${p}.part`), fabric ? "上衣前片，后片…" : "")}
      ${f("供应商", "supplier", seAttr(`${p}.supplier`))}
      ${f("采购合同号", "purchaseNo", seAttr(`${p}.purchaseNo`))}
      ${f("单位", "unit", seAttr(`${p}.unit`), fabric ? "公斤" : "个")}
      ${fabric ? f("门幅（米）", "width", numAttr(`${p}.width`), "1.95") + f("克重（g/㎡）", "gsm", numAttr(`${p}.gsm`), "200") : ""}
      ${f(fabric ? "净单耗（米/件）" : "每件用量", "netUse", numAttr(`${p}.netUse`), fabric ? "0.73" : "1")}
      <label><span>损耗率（%）</span><input class="in" value="${pctVal(m.lossRate)}" placeholder="0" ${numAttr(`${p}.lossRate`, "pct")}></label>
      <label><span>确认单耗</span><input class="in" value="${vOf(m.confirmUse)}" data-ph="${p}.lines.0.confirmUse" data-f="n4"
        placeholder="默认 ${first ? fmtNum(first.confirmUse, 4) : ""}" ${numAttr(`${p}.confirmUse`)}></label>
      <label><span>订料单耗（自动算）</span><div class="in" style="background:transparent;border-style:dashed" data-c="${p}.lines.0.orderUse" data-f="n4">${first ? fmtNum(first.orderUse, 4) : "—"}</div></label>
    </div>
    <div class="mat-flags">
      ${["packing", "print", "labor"].includes(m.kind) ? flag("inBagCost", "计入胶袋决算") + flag("inBoxCost", "计入纸盒决算") : ""}
      ${m.kind === "sewing" && m.basis === "color" ? flag("bySize", "按尺码订货（主标、尺码标）") : ""}
    </div>
    <div class="mat-lines">${lines}</div>
    <div class="mat-acts">
      <button type="button" class="act-btn ghost" onclick="A.seMatMove(${i},-1)">${icon("up")}上移</button>
      <button type="button" class="act-btn ghost" onclick="A.seMatMove(${i},1)">${icon("down")}下移</button>
      <button type="button" class="act-btn ghost" onclick="A.seMatDup(${i})">${icon("copy")}再来一条一样的</button>
      <button type="button" class="act-btn danger" onclick="A.seMatRemove(${i})">${icon("trash")}删除</button>
    </div></div>`;
}

function vStyleMaterials() {
  const se = state.se, d = se.doc;
  const groups = KIND_ORDER.map((kind) => {
    const items = d.materials.map((m, i) => ({ m, i })).filter((x) => x.m.kind === kind);
    return `<section class="group mat-kind"><div class="group-title">${ERP_CALC.KINDS[kind]} · ${items.length} 条<span class="right">
        <button class="link-btn" onclick="A.seMatAdd('${kind}')">＋ 加一条</button></span></div>
      ${items.length ? `<div class="card">${items.map(({ m, i }) => `<div class="mat-card ${se.openMat === i ? "open" : ""}" id="mat-${i}">
          ${matSummaryHtml(m, i)}${se.openMat === i ? matBodyHtml(m, i) : ""}</div>`).join("")}</div>` : ""}</section>`;
  }).join("");
  return `${groups}
    <div class="btn-row" style="padding:0 0 10px"><button class="btn ghost" onclick="A.seMatImport()">${icon("copy")}从别的货号复制物料</button></div>
    <div class="hint" style="padding:0 4px">领料数不填时：面料、车缝辅料按订料数，包装、印花按用料数（跟原 Excel 一样）；面料领料数不填，成本会标「预估」。</div>`;
}

function refreshMaterials(i) {
  seTouch();
  render();
  if (i !== undefined) {
    const el = $("mat-" + i);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  }
}

Object.assign(A, {
  seMatOpen(i) {
    const se = state.se;
    se.openMat = se.openMat === i ? null : i;
    render();
  },

  seMatAdd(kind) {
    const d = state.se.doc;
    d.materials.push(newMaterial(kind, d.colors));
    state.se.openMat = d.materials.length - 1;
    refreshMaterials(state.se.openMat);
  },

  /** 改类别或数量依据：这两样会改变物料行的结构，要整页重画 */
  seMatSet(i, key, value) {
    const d = state.se.doc, m = d.materials[i];
    if (key === "basis" && value !== m.basis) {
      const tpl = m.lines[0] || emptyLine(null);
      m.lines = value === "color" ? d.colors.map((c) => ({ ...tpl, colorIdx: c.idx })) : [{ ...tpl, colorIdx: null }];
      if (value !== "color") m.bySize = false;
    }
    m[key] = value;
    refreshMaterials(i);
  },

  seMatFlag(i, key) {
    const m = state.se.doc.materials[i];
    m[key] = !m[key];
    refreshMaterials(i);
  },

  /** 某个颜色用不用这条物料 */
  seMatLine(i, colorIdx) {
    const m = state.se.doc.materials[i];
    const j = m.lines.findIndex((l) => l.colorIdx === colorIdx);
    if (j >= 0) m.lines.splice(j, 1);
    else {
      const tpl = m.lines[0] ? { ...m.lines[0], picked: null, bolts: null, extraFee: null } : emptyLine(colorIdx);
      m.lines.push({ ...tpl, colorIdx });
      m.lines.sort((a, b) => a.colorIdx - b.colorIdx);
    }
    refreshMaterials(i);
  },

  seMatMove(i, dir) {
    const list = state.se.doc.materials;
    const kind = list[i].kind;
    // 在同一类里上下移
    let j = i + dir;
    while (j >= 0 && j < list.length && list[j].kind !== kind) j += dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    state.se.openMat = j;
    refreshMaterials(j);
  },

  seMatDup(i) {
    const list = state.se.doc.materials;
    const copy = JSON.parse(JSON.stringify(list[i]));
    delete copy.id;
    copy.lines.forEach((l) => { l.picked = null; l.bolts = null; });
    list.splice(i + 1, 0, copy);
    state.se.openMat = i + 1;
    refreshMaterials(i + 1);
  },

  seMatRemove(i) {
    const m = state.se.doc.materials[i];
    modal({ title: `删除「${m.name || m.label || kindLabel(m)}」？`, danger: true, okText: "删除",
      onOk: () => {
        state.se.doc.materials.splice(i, 1);
        state.se.openMat = null;
        refreshMaterials();
      } });
  },

  /** 从同合同的另一个货号把物料整批复制过来（颜色按 VAR 编号对应） */
  async seMatImport() {
    const se = state.se;
    let list;
    try { list = (await api("GET", `/contracts/${se.doc.contractId}`)).styles.filter((s) => s.id !== se.id); }
    catch (e) { return toast((e && e.error) || "加载失败"); }
    if (!list.length) return toast("这个合同里没有别的货号");
    modal({
      title: "从哪个货号复制物料？",
      html: `<label class="m-field"><span>货号</span><select class="in" id="mi-src">${list.map((s) =>
        `<option value="${s.id}">${esc(s.artNo)} ${esc(s.modelNo || "")}</option>`).join("")}</select></label>
        <div class="hint" style="padding:8px 2px 0">物料会加在现有物料后面；颜色按 VAR.1、VAR.2 对应，领料数不复制。</div>`,
      okText: "复制",
      onOk: async () => {
        const src = (await api("GET", `/styles/${$("mi-src").value}`)).style;
        const d = se.doc;
        for (const m of src.materials) {
          const copy = { ...m, lines: [] };
          delete copy.id;
          if (m.basis === "color") {
            copy.lines = d.colors.map((c) => {
              const l = m.lines.find((x) => x.colorIdx === c.idx);
              return l ? { ...l, picked: null, bolts: null } : emptyLine(c.idx);
            });
          } else {
            copy.lines = [{ ...(m.lines[0] || emptyLine(null)), picked: null, bolts: null }];
          }
          d.materials.push(copy);
        }
        refreshMaterials();
        toast(`复制了 ${src.materials.length} 条物料`);
      },
    });
  },
});
