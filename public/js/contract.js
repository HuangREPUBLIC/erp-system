"use strict";
// 合同详情：抬头信息、货号列表、采购合同、分数方案、导入 / 导出整个合同 / 删除。

LOADERS.contract = async () => {
  if (state.se && (state.se.dirty || state.se.saving)) await seFlush();
  if (state.po && (state.po.dirty || state.po.saving)) await poFlush();
  const [detail, po] = await Promise.all([api("GET", `/contracts/${route.id}`), api("GET", `/contracts/${route.id}/purchase-orders`)]);
  state.contract = { ...detail, po };
};

const PACK_LABEL = { bag: "胶袋", box: "纸盒" };
const MODE_LABEL = { ratio: "正配", free: "非正配" };

function contractHeadHtml(c, styleCount) {
  const kv = (k, v) => v ? `<div><div class="kv-k">${k}</div><div class="kv-v">${esc(v)}</div></div>` : "";
  return `<section class="group"><div class="card card-pad">
    <div class="ct-head"><div style="flex:1;min-width:0">
      <div class="kv-k">合同号</div><div class="ct-no">${esc(c.contractNo)}</div></div>
      <button class="act-btn" onclick="A.editContract()">${icon("edit")}修改</button></div>
    <div class="kv-grid">${kv("客户", c.customer)}${kv("业务员", c.salesperson)}${kv("货号", `${styleCount} 个`)}
      ${kv("最近改动", fmtAgo(c.updatedAt))}${c.remark ? `<div style="grid-column:1/-1">${kv("备注", c.remark)}</div>` : ""}</div>
  </div></section>`;
}

function contractStylesHtml(styles) {
  const body = styles.length ? styles.map((s) => `<div class="row-item tap" role="button" tabindex="0" onclick="go('style','${s.id}')">
      <span class="row-ic">${icon("style")}</span>
      <div class="row-main"><div class="row-label">${esc(s.artNo)} <span class="muted">${esc(modelText(s))}</span></div>
        <div class="row-sub">${esc(s.colorNames.join(" / ") || "还没填颜色")} · ${fmtInt(s.total)} 件 · ${fmtInt(s.boxes)} 箱</div></div>
      <span class="row-value">胶袋 <b>${unitMoney(s.bagCost)}</b><br>纸盒 ${unitMoney(s.boxCost)}</span><span class="chev">›</span></div>`).join("")
    : emptyHtml("这个合同还没有货号", "style",
      `<div style="display:flex;gap:8px"><button class="btn" onclick="A.newStyle()">新增货号</button>
       <button class="btn ghost" onclick="A.importStart(true)">导入 Excel</button></div>`);
  return `<section class="group"><div class="group-title">货号 · ${styles.length}<span class="right">
    <button class="link-btn" onclick="A.newStyle()">＋ 新增货号</button></span></div><div class="card">${body}</div></section>`;
}

/** 采购合同：一张可以包含多个货号的物料（面料厂一张单） */
function contractOrdersHtml(po) {
  const list = po.orders;
  const body = list.length ? list.map((o) => `<div class="row-item tap" role="button" tabindex="0" onclick="go('po','${o.id}')">
      <span class="row-ic">${icon("cart")}</span>
      <div class="row-main"><div class="row-label">${esc(o.poNo)} <span class="muted">${esc(o.supplier)}</span></div>
        <div class="row-sub">${o.lineCount} 条物料${o.delivery ? ` · 交期 ${esc(o.delivery)}` : ""}</div></div>
      <span class="row-value">${o.units.length === 1 ? `<b>${fmtNum(o.qty, 1)}</b> ${esc(o.units[0])}<br>` : ""}${money(o.amount)}</span><span class="chev">›</span></div>`).join("")
    : emptyHtml("还没有采购合同", "cart", `<button class="btn" onclick="A.newPurchaseOrder()">新建采购合同</button>`);
  return `<section class="group"><div class="group-title">采购合同 · ${list.length}<span class="right">
    <button class="link-btn" onclick="A.newPurchaseOrder()">＋ 新建采购合同</button></span></div><div class="card">${body}</div></section>`;
}

function contractPackingsHtml(packings) {
  return `<section class="group"><div class="group-title">分数方案 · ${packings.length} 种<span class="right">
    <button class="link-btn" onclick="A.editPackings()">修改</button></span></div>
    <div class="card pk-list">${packings.map((p, i) => `<div class="row-item">
      <div class="row-main"><div class="row-label">分数（${i + 1}）${esc(p.name)}</div></div>
      <span class="tag grey">${PACK_LABEL[p.pack]}</span><span class="tag ${p.mode === "ratio" ? "" : "warn"}">${MODE_LABEL[p.mode]}</span>
    </div>`).join("")}</div>
    </section>`;
}

function vContract() {
  const d = state.contract;
  if (!d || d.contract.id !== route.id) return skeletonHtml(4);
  return `${contractHeadHtml(d.contract, d.styles.length)}
    ${contractStylesHtml(d.styles)}
    ${contractOrdersHtml(d.po)}
    ${contractPackingsHtml(d.packings)}
    <section class="group"><div class="card">
      <div class="row-item tap" role="button" tabindex="0" onclick="A.exportContract()"><span class="row-ic">${icon("download")}</span>
        <div class="row-main"><div class="row-label">导出整个合同</div><div class="row-sub">总表 + 每个货号的面料表、订单表、唛头表 + 采购合同</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.importStart(true)"><span class="row-ic">${icon("upload")}</span>
        <div class="row-main"><div class="row-label">导入 Excel 到这个合同</div><div class="row-sub">读老表的「物料明细总表」，已有的货号会跳过</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.importTemplate()"><span class="row-ic">${icon("download")}</span>
        <div class="row-main"><div class="row-label">下载导入模板</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.deleteContract()"><span class="row-ic" style="background:var(--bad-soft);color:var(--bad-ink)">${icon("trash")}</span>
        <div class="row-main"><div class="row-label" style="color:var(--bad-ink)">删除合同</div>
          <div class="row-sub">${d.styles.length ? "合同里还有货号，只有管理员能删" : "空合同可以直接删"}</div></div></div>
    </div></section>`;
}

Object.assign(A, {
  editContract() {
    const c = state.contract.contract;
    modal({
      title: "修改合同",
      html: mField("ec-no", "合同号", c.contractNo) + mField("ec-customer", "客户", c.customer)
        + mField("ec-sales", "业务员", c.salesperson)
        + `<label class="m-field"><span>备注</span><textarea class="in" id="ec-remark">${esc(c.remark)}</textarea></label>`,
      okText: "保存",
      onOk: () => act(() => api("PATCH", `/contracts/${c.id}`, {
        contractNo: val("ec-no"), customer: val("ec-customer"), salesperson: val("ec-sales"), remark: val("ec-remark"),
      }), "已保存"),
    });
  },

  newStyle() {
    modal({
      title: "新增货号",
      html: mField("ns-art", "货号（必填）", "", `placeholder="比如 FA10130"`) + mField("ns-model", "款式号", "", `placeholder="比如 BEAR"`),
      okText: "新增",
      onOk: async () => {
        const r = await api("POST", `/contracts/${state.contract.contract.id}/styles`, { artNo: val("ns-art"), modelNo: val("ns-model") });
        go("style", r.style.id);
        return false;
      },
    });
  },

  /** 新建采购合同：先选供应商（这个合同里还有物料没进采购合同的排前面），那个供应商没采购的物料自动勾上 */
  newPurchaseOrder() {
    const d = state.contract;
    const sups = d.po.suppliers;
    modal({
      title: "新建采购合同",
      html: `${sups.length ? `<div class="sup-chips">${sups.map((s, i) => `<button type="button" class="chip" onclick="A.npPick(${i})">${esc(s.supplier)}${s.open ? `<span class="seg-n">${s.open}</span>` : ""}</button>`).join("")}</div>` : ""}
        ${mField("np-sup", "面料厂 / 供应商", sups.length && sups[0].open ? sups[0].supplier : "", `placeholder="比如 惠民晨瑶" ${dlAttr("supplier")}`)}
        ${mField("np-no", "订单编号", d.po.nextNo, `placeholder="比如 ML026"`)}`,
      okText: "新建",
      onOk: async () => {
        const r = await api("POST", `/contracts/${d.contract.id}/purchase-orders`, { supplier: val("np-sup"), poNo: val("np-no") });
        go("po", r.order.id);
        return false;
      },
    });
  },
  npPick(i) { $("np-sup").value = state.contract.po.suppliers[i].supplier; },

  exportContract() {
    return guard("export-contract", () => exportFile(`/contracts/${state.contract.contract.id}/export`));
  },

  deleteContract() {
    const d = state.contract;
    modal({
      title: `删除合同 ${d.contract.contractNo}？`,
      body: d.styles.length ? `里面的 ${d.styles.length} 个货号会一起删掉，删了找不回来。` : "删了找不回来。",
      danger: true, okText: "删除",
      onOk: async () => {
        await api("DELETE", `/contracts/${d.contract.id}`);
        toast("已删除");
        go("home", null, { replace: true });
        return false;
      },
    });
  },
});
