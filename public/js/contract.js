"use strict";
// 订单详情：抬头信息（季节、客户、业务员、最近改动）、货号列表、采购订单、导入 / 导出整个订单 / 删除。

LOADERS.contract = async () => {
  if (state.se && (state.se.dirty || state.se.saving)) await seFlush();
  if (state.po && (state.po.dirty || state.po.saving)) await poFlush();
  const [detail, po] = await Promise.all([
    api("GET", `/contracts/${route.id}`), api("GET", `/contracts/${route.id}/purchase-orders`), loadNav(), refreshLookups(),
  ]);
  state.contract = { ...detail, po };
};

function contractHeadHtml(c, styleCount) {
  const kv = (k, v) => v ? `<div><div class="kv-k">${k}</div><div class="kv-v">${esc(v)}</div></div>` : "";
  return `<section class="group"><div class="card card-pad">
    <div class="ct-head"><div style="flex:1;min-width:0">
      <div class="kv-k">季节</div><div class="ct-no">${esc(c.contractNo)}</div></div>
      <button class="act-btn" onclick="A.editContract()">${icon("edit")}修改</button></div>
    <div class="kv-grid">${kv("客户", c.customer)}${kv("业务员", c.salesperson)}${kv("货号", `${styleCount} 个`)}
      ${kv("最近改动", [c.updatedByName, fmtAgo(c.updatedAt)].filter(Boolean).join(" · "))}</div>
  </div></section>`;
}

function contractStylesHtml(styles) {
  const body = styles.length ? styles.map((s) => `<div class="row-item tap" role="button" tabindex="0" onclick="go('style','${s.id}')">
      ${styleAvatarHtml(s)}
      <div class="row-main"><div class="row-label">${esc(s.artNo)} <span class="muted">${esc(modelText(s))}</span></div>
        <div class="row-sub">${esc(s.colorNames.join(" / ") || "还没填颜色")} · ${fmtInt(s.total)} 件 · ${fmtInt(s.boxes)} 箱</div></div>
      <span class="row-value">胶袋 <b>${unitMoney(s.bagCost)}</b><br>纸盒 ${unitMoney(s.boxCost)}</span><span class="chev">›</span></div>`).join("")
    : emptyHtml("这个订单还没有货号", "style",
      `<div style="display:flex;gap:8px"><button class="btn" onclick="A.newStyle()">新增货号</button>
       <button class="btn ghost" onclick="A.importStart(true)">导入 Excel</button></div>`);
  return `<section class="group"><div class="group-title">货号 · ${styles.length}<span class="right">
    <button class="link-btn" onclick="A.newStyle()">＋ 新增货号</button></span></div><div class="card">${body}</div></section>`;
}

/** 采购订单：一张可以包含多个货号的物料（面料厂一张单） */
function contractOrdersHtml(po) {
  const list = po.orders;
  // 追加单紧跟在原单后面、往里缩一格；入库情况也列出来
  const body = list.length ? list.map((o) => `<div class="row-item tap${o.baseId ? " po-append" : ""}" role="button" tabindex="0" onclick="go('po','${o.id}')">
      <span class="row-ic">${icon("cart")}</span>
      <div class="row-main"><div class="row-label">${esc(o.poNo)} <span class="muted">${esc(o.supplier)}</span>${o.baseId ? `<span class="tag grey">追加</span>` : ""}
          ${o.frozen ? `<span class="tag warn">已锁</span>` : ""}${inboundStatusHtml(o.receipt)}</div>
        <div class="row-sub">${o.lineCount} 条物料${o.delivery ? ` · 交期 ${esc(o.delivery)}` : ""}</div></div>
      <span class="row-value">${o.units.length === 1 ? `<b>${fmtNum(o.qty, 1)}</b> ${esc(o.units[0])}<br>` : ""}${money(o.amount)}</span><span class="chev">›</span></div>`).join("")
    : emptyHtml("还没有采购订单", "cart", `<button class="btn" onclick="A.newPurchaseOrder()">新建采购订单</button>`);
  return `<section class="group"><div class="group-title">采购订单 · ${list.length}<span class="right">
    <button class="link-btn" onclick="A.newPurchaseOrder()">＋ 新建采购订单</button></span></div><div class="card">${body}</div></section>`;
}

function vContract() {
  const d = state.contract;
  if (!d || d.contract.id !== route.id) return skeletonHtml(4);
  return `${contractHeadHtml(d.contract, d.styles.length)}
    ${contractStylesHtml(d.styles)}
    ${contractOrdersHtml(d.po)}
    <section class="group"><div class="card">
      <div class="row-item tap" role="button" tabindex="0" onclick="A.exportContract()"><span class="row-ic">${icon("download")}</span>
        <div class="row-main"><div class="row-label">导出整个订单</div><div class="row-sub">总表 + 每个货号的面料表、订单表、唛头表 + 采购订单</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.importStart(true)"><span class="row-ic">${icon("upload")}</span>
        <div class="row-main"><div class="row-label">导入 Excel 到这个订单</div><div class="row-sub">读老表的「物料明细总表」，已有的货号会跳过</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.importTemplate()"><span class="row-ic">${icon("download")}</span>
        <div class="row-main"><div class="row-label">下载导入模板</div></div><span class="chev">›</span></div>
      <div class="row-item tap" role="button" tabindex="0" onclick="A.deleteContract()"><span class="row-ic" style="background:var(--bad-soft);color:var(--bad-ink)">${icon("trash")}</span>
        <div class="row-main"><div class="row-label" style="color:var(--bad-ink)">删除订单</div>
          <div class="row-sub">${d.styles.length ? "订单里还有货号，只有管理员能删" : "空订单可以直接删"}</div></div></div>
    </div></section>`;
}

Object.assign(A, {
  editContract() {
    const c = state.contract.contract;
    modal({
      title: "修改订单",
      html: mField("ec-no", "季节", c.contractNo) + mField("ec-customer", "客户", c.customer, dlAttr("customer"))
        + mField("ec-sales", "业务员", c.salesperson, dlAttr("salesperson")),
      okText: "保存",
      onOk: () => act(() => api("PATCH", `/contracts/${c.id}`, {
        contractNo: val("ec-no"), customer: val("ec-customer"), salesperson: val("ec-sales"),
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

  /** 新建采购订单：先选供应商（这个订单里还有物料没进采购订单的排前面），那个供应商没采购的物料自动勾上 */
  newPurchaseOrder() {
    const d = state.contract;
    const sups = d.po.suppliers;
    modal({
      title: "新建采购订单",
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
      title: `删除订单 ${d.contract.contractNo}？`,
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
