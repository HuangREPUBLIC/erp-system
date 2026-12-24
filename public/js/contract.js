"use strict";
// 每个季节（一本账）的「订单信息」：抬头（季节、客户、款式数、总件数、较上季）、筛选、货号列表、导入 / 导出整个订单 / 删除；
// 和「采购合同」：筛选条 + 这季的采购合同一张表（合同在货号的物料卡片里建）。两页用同一份数据。

LOADERS.contract = async () => {
  const at = route;
  if (!state.cf || state.cf.id !== route.id) state.cf = { id: route.id, kw: "", salesperson: "", factory: "", category: "", sort: "" };
  if (state.se && (state.se.dirty || state.se.saving)) await seFlush();
  if (state.po && (state.po.dirty || state.po.saving)) await poFlush();
  if (route !== at) return;
  const [detail, po] = await Promise.all([
    api("GET", `/contracts/${route.id}`), api("GET", `/contracts/${route.id}/purchase-orders`), loadNav(), refreshLookups(),
  ]);
  if (route !== at) return;
  state.contract = { ...detail, po };
};
LOADERS.pos = LOADERS.contract;

function contractHeadHtml(d) {
  const c = d.contract, total = d.styles.reduce((t, s) => t + (s.total || 0), 0);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  return `<section class="group"><div class="card card-pad ct-card">
    <div class="ct-head"><div style="flex:1;min-width:0">
      <div class="kv-k">季节</div><div class="ct-no">${esc(c.contractNo)}</div></div>
      <button class="act-btn" onclick="A.editContract()">${icon("edit")}修改</button></div>
    <div class="kv-grid">${kv("客户", esc(c.customer || "—"))}${kv("款式", `${d.styles.length} 个`)}${kv("总件数", `${fmtInt(total)} 件`)}${
      kv("较上季", `<div id="ct-prev">${ctPrevHtml(d, total)}</div>`)}</div>
  </div></section>`;
}

/** 较上季 = 总件数 − 上季（找得到上一季用它的件数，找不到用手填的）；都没有是输入框，手填的旁边一支铅笔能改 */
function ctPrevHtml(d, total) {
  const prev = d.prev || null, base = prev ? prev.total : d.contract.prevTotal;
  if (base == null) return ctPrevInHtml("");
  const diff = total - base;
  return `<span class="ct-diff${diff > 0 ? " up" : diff < 0 ? " down" : ""}" title="上季${prev ? ` ${esc(prev.contractNo)}` : ""}订单 ${fmtInt(base)} 件">${
    diff > 0 ? "+" : diff < 0 ? "−" : ""}${fmtInt(Math.abs(diff))} 件</span>${prev ? "" : `<button type="button" class="icon-btn sm ct-prev-edit"
    aria-label="改上季件数" title="改上季件数" onclick="A.ctPrevEdit()">${icon("edit")}</button>`}`;
}
const ctPrevInHtml = (v) => `<input class="in ct-prev-in" inputmode="numeric" placeholder="上季件数" aria-label="上季件数" value="${esc(v)}"
  onchange="A.ctPrevSave(this.value)">`;

/** 货号筛选（只在前端筛）：状态在 state.cf，换季节清空 */
function cfShown(styles) {
  const f = state.cf, kw = f.kw.trim().toLowerCase();
  const list = styles.filter((s) => (!kw || [s.artNo, s.modelNo, s.modelName].some((x) => String(x || "").toLowerCase().includes(kw)))
    && (!f.salesperson || s.salesperson === f.salesperson) && (!f.factory || s.factory === f.factory) && (!f.category || s.category === f.category));
  return f.sort === "recent" ? list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : list;
}

function contractFilterHtml(styles) {
  const f = state.cf;
  const sel = (key, all, label) => {
    const vals = [...new Set(styles.map((s) => s[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh"));
    return `<select class="in${f[key] ? " on" : ""}" aria-label="按${label}筛选" onchange="A.cfSet('${key}', this)"><option value="">${all}</option>${
      vals.map((v) => `<option value="${esc(v)}"${f[key] === v ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
  };
  return `<section class="group"><div class="card"><div class="filters">
    <input class="in f-kw" type="search" enterkeyhint="search" autocomplete="off" placeholder="搜货号 / 款式号 / 款式" value="${esc(f.kw)}"
      oninput="A.cfKw(this.value)" ${IME_ATTRS}>
    <div class="f-chips">${sel("salesperson", "全部业务员", "业务员")}${sel("factory", "全部工厂", "工厂")}${sel("category", "全部类别", "类别")}
      <select class="in${f.sort ? " on" : ""}" aria-label="排序" onchange="A.cfSet('sort', this)">
        <option value="">按创建时间</option><option value="recent"${f.sort ? " selected" : ""}>按最近改动</option></select></div>
  </div></div></section>`;
}

/** 按工厂、供应商选中的货号 id（两个都没选 = null，就是全部） */
function exPicked() {
  const v = Object.fromEntries([...$("mask").querySelectorAll(".ex-by select")].map((x) => [x.dataset.k, x.value]));
  if (!v.factory && !v.supplier) return null;
  return new Set(state.contract.styles.filter((s) => (!v.factory || s.factory === v.factory)
    && (!v.supplier || (s.suppliers || []).includes(v.supplier))).map((s) => s.id));
}
/** 按工厂 / 供应商选的下拉选项 */
const exOpts = (t, list) => `<option value="">${t}</option>${fbOpts(list).map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("")}`;

/** 电脑上货号用卡片还是表格，记在本机（手机上一律卡片，就是原来的一行一个） */
let stView = "card";
try { stView = localStorage.getItem("erp_style_view") || "card"; } catch (e) { /* 无痕模式读不了，照默认 */ }

function contractStylesHtml(styles) {
  const shown = cfShown(styles), table = stView === "table" && isDesk() && shown.length;
  const del = (s) => `<button type="button" class="icon-btn sm danger" aria-label="删除货号 ${esc(s.artNo)}" title="删除" onclick="event.stopPropagation();A.deleteStyle('${s.id}')">${icon("trash")}</button>`;
  const ago = (s) => esc([s.updatedByName, fmtAgo(s.updatedAt)].filter(Boolean).join(" · "));
  const todo = (s) => (s.todo ? `<span class="tag warn">待填 ${s.todo}</span>` : "");
  const open = (s) => `onclick="go('style','${s.id}')" onkeydown="if(event.key==='Enter')go('style','${s.id}')" tabindex="0"`;
  const body = table ? `<div class="tbl-wrap"><table class="tbl st-tbl"><thead><tr><th></th><th>货号</th><th>款式</th><th>类别</th><th>业务员</th><th>工厂</th>
      <th class="r">件数</th><th>待填</th><th>最近改动</th><th></th></tr></thead><tbody>${shown.map((s) => `<tr class="tap-row" ${open(s)}>
      <td class="st-pic">${styleAvatarHtml(s)}</td><td><b>${esc(s.artNo)}</b></td><td>${esc(modelText(s) || "—")}</td><td>${esc(s.category || "—")}</td>
      <td>${esc(s.salesperson || "—")}</td><td>${esc(s.factory || "—")}</td><td class="r">${fmtInt(s.total)}</td><td>${todo(s) || "—"}</td>
      <td class="muted">${ago(s) || "—"}</td><td>${del(s)}</td></tr>`).join("")}</tbody></table></div>`
    : shown.length ? shown.map((s) => `<div class="row-item tap" role="button" ${open(s)}>
      ${styleAvatarHtml(s)}
      <div class="row-main"><div class="row-label">${esc(s.artNo)} <span class="muted">${esc(modelText(s))}</span>${todo(s) ? ` ${todo(s)}` : ""}</div>
        <div class="row-sub">${esc([s.salesperson, s.factory, `${fmtInt(s.total)} 件`].filter(Boolean).join(" · "))}</div></div>
      <span class="row-value">${ago(s)}</span>${del(s)}</div>`).join("")
    : styles.length ? emptyHtml("没有符合条件的货号", "search") : emptyHtml("这个订单还没有货号", "style",
      `<div style="display:flex;gap:8px"><button class="btn" onclick="A.newStyle()">新增货号</button>
       <button class="btn ghost" onclick="A.importStart(true)">导入 Excel</button></div>`);
  const toggle = `<span class="seg st-view" role="group" aria-label="货号显示方式">${[["card", "卡片"], ["table", "表格"]].map(([v, t]) =>
    `<button type="button" class="${stView === v ? "on" : ""}" aria-pressed="${stView === v}" onclick="A.stView('${v}')">${t}</button>`).join("")}</span>`;
  return `<div class="group-title">货号 · ${shown.length === styles.length ? styles.length : `${shown.length} / ${styles.length}`}<span class="right">
    ${toggle}<button class="link-btn" onclick="A.newStyle()">＋ 新增货号</button></span></div>
    <div class="card${table || !shown.length ? "" : " st-cards"}">${body}</div>`;
}


/** 采购合同页：筛选条 + 这季的采购合同（追加单紧跟在原单后面），入库情况也列出来 */
function vPos() {
  const d = state.contract;
  if (!d || d.contract.id !== route.id) return skeletonHtml(4);
  const all = d.po.orders;
  fbState("pos", route.id, ["sp", "cat", "factory", "status"], () => { const b = $("pos-list"); if (b) b.innerHTML = posListHtml(); });
  return `<section class="group"><div class="card">${filterBarHtml("pos", "搜合同号 / 供应商", [
      spSel(all), ["cat", "全部类别", "类别", Object.entries(ERP_CALC.KINDS).filter(([k]) => all.some((o) => (o.kinds || []).includes(k)))],
      ["factory", "全部供应商", "供应商", fbOpts(all.map((o) => o.supplier))],
      ["status", "全部状态", "状态", [["none", "未入库"], ["in", "已入库"], ["lock", "已锁"]]],
    ])}</div></section><div id="pos-list">${posListHtml()}</div>`;
}

function posListHtml() {
  const all = state.contract.po.orders, f = state.fb.pos;
  const list = all.filter((o) => fbHit(f.kw, [o.poNo, o.supplier]) && spHit(f, o) && (!f.cat || (o.kinds || []).includes(f.cat))
    && (!f.factory || o.supplier === f.factory) && (!f.status || { none: !o.receipt, in: !!o.receipt, lock: o.frozen }[f.status]));
  const rows = list.map((o) => `<tr class="tap-row" onclick="go('po','${o.id}')">
      <td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}${o.frozen ? `<span class="tag warn">已锁</span>` : ""}</td>
      <td>${esc(o.supplier || "—")}</td><td class="r">${o.lineCount}</td><td>${esc(o.delivery || "—")}</td>
      <td class="r">${o.units.length === 1 ? `${qtyText(o.qty, o.units[0])} ${esc(o.units[0])}` : "—"}</td><td class="r">${money(o.amount)}</td>
      <td>${inboundStatusHtml(o.receipt)}</td><td class="chev-cell">›</td></tr>`).join("");
  return `<div class="card">${rows ? `<div class="tbl-wrap"><table class="tbl pos-tbl">
      <thead><tr><th>合同号</th><th>供应商</th><th class="r">物料</th><th>交期</th><th class="r">数量</th><th class="r">金额</th><th>入库</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
    : all.length ? emptyHtml("没有符合条件的采购合同", "search") : emptyHtml("这个季节还没有采购合同", "cart")}</div>`;
}

function vContract() {
  const d = state.contract;
  if (!d || d.contract.id !== route.id) return skeletonHtml(4);
  const id = d.contract.id;
  const link = (v, ic, label, cls = "") => `<div class="row-item tap" role="button" tabindex="0" onclick="go('${v}','${id}')"><span class="row-ic${cls}">${icon(ic)}</span>
      <div class="row-main"><div class="row-label">${label}</div></div><span class="chev">›</span></div>`;
  // 电脑上导出、导入放最上面一排（货号多了拉到底很难点）；手机照旧在最下面
  return `<div class="page-acts d-acts"><button type="button" class="btn mini" onclick="A.exportContract()">${icon("download")}导出整个订单</button>
      <button type="button" class="btn ghost mini" onclick="A.importStart(true)">${icon("upload")}导入 Excel</button>
      <button type="button" class="btn ghost mini" onclick="A.importTemplate()">${icon("download")}下载导入模板</button>
      <button type="button" class="btn danger ghost mini" onclick="A.deleteContract()" title="${d.styles.length ? "订单里还有货号，只有管理员能删" : "空订单可以直接删"}">${icon("trash")}删除订单</button></div>
    ${contractHeadHtml(d)}
    ${contractFilterHtml(d.styles)}
    <section class="group" id="ct-styles">${contractStylesHtml(d.styles)}</section>
    <section class="group m-only"><div class="card">
      ${link("pos", "cart", `采购合同 <span class="muted">${d.po.orders.length}</span>`)}${link("inbound", "inbound", "采购入库", " c-in")}
      ${link("outbound", "outbound", "采购出库", " c-out")}${link("stock", "stock", "库存管理")}
    </div></section>
    <section class="group m-only"><div class="card">
      <div class="row-item tap" role="button" tabindex="0" onclick="A.exportContract()"><span class="row-ic">${icon("download")}</span>
        <div class="row-main"><div class="row-label">导出整个订单</div><div class="row-sub">按需勾选：总表、面料表、订单表、唛头表、车缝物料、包装物料、采购合同</div></div><span class="chev">›</span></div>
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
      html: mField("ec-no", "季节", c.contractNo) + mField("ec-customer", "客户", c.customer, dlAttr("customer")),
      okText: "保存",
      onOk: () => act(() => api("PATCH", `/contracts/${c.id}`, {
        contractNo: val("ec-no"), customer: val("ec-customer"),
      }), "已保存"),
    });
  },

  ctPrevEdit() {
    const box = $("ct-prev");
    if (!box) return;
    box.innerHTML = ctPrevInHtml(state.contract.contract.prevTotal ?? "");
    box.querySelector("input").focus();
  },
  async ctPrevSave(v) {
    // 数字对不对后端校验（空 = 清掉）
    const s = String(v).replace(/[,，\s]/g, "");
    try { await act(() => api("PATCH", `/contracts/${state.contract.contract.id}`, { prevTotal: s || null }), "已保存"); }
    catch (e) { toast((e && e.error) || "没保存上"); }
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

  /** 导出整个订单：左边勾表，右边勾货号（能搜、按工厂 / 供应商一键勾，两个能一起选）；底下预览、打印、下载 Excel */
  exportContract() {
    const styles = state.contract.styles;
    const TYPES = [["master", "总表"], ["cost", "成本表"], ["fabric", "面料表"], ["order", "订单表"], ["mark", "唛头表"], ["usage", "物料使用明细表"], ["sewing", "车缝物料"], ["packing", "包装物料"], ["printDetail", "印绣花加工明细表"], ["schedule", "订单排产明细及工费确认表"], ["fabricShip", "面料分厂发货明细单"], ["po", "采购合同"], ["bagBox", "胶袋及纸盒使用明细表"]];
    const box = (name, v, t, sub = "") => `<label class="ex-opt"><input type="checkbox" name="${name}" value="${esc(v)}" checked onchange="A.exCount()">
      <span>${esc(t)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></label>`;
    // 按工厂 / 供应商一键只勾那些货号（供应商 = 货号物料里填的）
    const pickBy = (k, t, list) => `<select class="in" data-k="${k}" aria-label="${t}" onchange="A.exPickBy(this)">${exOpts(t, list)}</select>`;
    modal({
      title: "导出整个订单", cls: "wide", okText: "下载 Excel",
      html: `<div class="ex-cols">
        <div><div class="ex-sec"><span class="ex-acts"><button type="button" class="link-btn" onclick="A.exTypeAll(true)">全选</button>
            <button type="button" class="link-btn" onclick="A.exTypeAll(false)">全不选</button></span></div>
          <div class="ex-list">${TYPES.map(([k, t]) => box("ex-type", k, t)).join("")}</div></div>
        <div><div class="ex-sec">货号 <span id="ex-n"></span><span class="ex-acts"><button type="button" class="link-btn" onclick="A.exStyleAll(true)">全选</button>
            <button type="button" class="link-btn" onclick="A.exStyleAll(false)">全不选</button></span></div>
          <div class="ex-by">${pickBy("factory", "按工厂选", styles.map((s) => s.factory))}${pickBy("supplier", "按供应商选", styles.flatMap((s) => s.suppliers || []))}</div>
          ${styles.length > 6 ? `<input class="in ex-q" placeholder="搜货号 / 款式" oninput="A.exFind()">` : ""}
          <div class="ex-list ex-styles">${styles.map((s) => box("ex-style", s.id, s.artNo || "（没填货号）", [modelText(s), `${fmtInt(s.total)} 件`].filter(Boolean).join(" · "))).join("")}</div></div>
      </div>`,
      okIcon: "download", onOk: () => A.exGo(false),
      extra: `<button type="button" class="btn ghost" onclick="A.exGo(true)">${icon("eye")}预览</button>
        <button type="button" class="btn ghost" onclick="A.exGo('print')">${icon("print")}打印</button>`,
    });
    A.exCount();
  },
  /** 预览 / 打印 / 下载：勾的表、货号拼成参数；没勾全的才带 styles */
  exGo(preview) {
    const c = state.contract.contract, styles = state.contract.styles;
    const q = (n) => [...$("mask").querySelectorAll(`input[name=${n}]:checked`)].map((x) => x.value);
    const types = q("ex-type").join(","), ids = q("ex-style");
    if (!types) { toast("至少勾一种表"); return false; }
    if (!ids.length) { toast("至少勾一个货号"); return false; }
    const by = Object.fromEntries([...$("mask").querySelectorAll(".ex-by select")].filter((x) => x.value).map((x) => [x.dataset.k, x.value])); // 按工厂 / 供应商选的，表里也只要这些
    const qs = { types, ...(ids.length < styles.length ? { styles: ids.join(",") } : {}), ...by };
    const path = `/contracts/${c.id}/export?${new URLSearchParams(qs)}`;
    if (!preview) return exportFile(path);
    if (preview === "print") return printExport("contract", { id: c.id, ...qs });
    const title = `${c.contractNo} ${[by.factory, by.supplier].filter(Boolean).join(" ") || (ids.length < styles.length ? `${ids.length} 个货号` : "整个订单")}`;
    A.modalCancel(); // 勾选弹窗关掉再开预览，免得两个弹窗叠在一起
    setTimeout(() => previewExport(title, "contract", { id: c.id, ...qs }, path), 0);
  },
  exTypeAll(on) { $("mask").querySelectorAll("input[name=ex-type]").forEach((x) => { x.checked = on; }); },
  exFind() { A.exShow(); },
  /** 只显示对上工厂 / 供应商、搜索的货号（选了工厂、供应商，不符合的不显示） */
  exShow() {
    const q = $("mask").querySelector(".ex-q"), kw = q ? q.value.trim().toLowerCase() : "", hit = exPicked();
    $("mask").querySelectorAll(".ex-styles .ex-opt").forEach((el) => {
      el.hidden = (hit && !hit.has(el.querySelector("input").value)) || (!!kw && !el.textContent.toLowerCase().includes(kw));
    });
  },
  /** 工厂、供应商可以一起选：两个都对上的货号才勾；两个都清空 = 全勾。换了工厂，供应商下拉只列这个工厂的货号用到的 */
  exPickBy(el) {
    const [fs, ss] = ["factory", "supplier"].map((k) => $("mask").querySelector(`.ex-by select[data-k=${k}]`));
    if (el === fs) {
      const keep = ss.value, list = state.contract.styles.filter((s) => !fs.value || s.factory === fs.value).flatMap((s) => s.suppliers || []);
      ss.innerHTML = exOpts("按供应商选", list);
      ss.value = list.includes(keep) ? keep : "";
    }
    const hit = exPicked();
    $("mask").querySelectorAll("input[name=ex-style]").forEach((x) => { x.checked = !hit || hit.has(x.value); });
    A.exShow();
    A.exCount();
  },
  exStyleAll(on) { $("mask").querySelectorAll(".ex-styles .ex-opt:not([hidden]) input").forEach((x) => { x.checked = on; }); A.exCount(); },
  exCount() {
    const all = $("mask").querySelectorAll("input[name=ex-style]"), n = [...all].filter((x) => x.checked).length;
    const el = $("ex-n");
    if (el) el.textContent = `${n}/${all.length}`;
  },

  cfKw(v) {
    if (A._ime) return;
    state.cf.kw = v;
    A.cfPaint();
  },
  cfSet(key, el) {
    state.cf[key] = el.value;
    el.classList.toggle("on", !!el.value);
    A.cfPaint();
  },
  stView(v) {
    stView = v;
    try { localStorage.setItem("erp_style_view", v); } catch (e) { /* 存不了就只这次 */ }
    A.cfPaint();
  },
  cfPaint() {
    const box = $("ct-styles");
    if (box) box.innerHTML = contractStylesHtml(state.contract.styles);
  },

  deleteStyle(id) {
    const s = state.contract.styles.find((x) => x.id === id);
    if (!s) return;
    modal({
      title: `删除货号 ${s.artNo}？`, body: "配比、数量、物料会一起删掉，删了找不回来。", danger: true, okText: "删除",
      onOk: async () => {
        await act(() => api("DELETE", `/styles/${id}`), "已删除");
        try { localStorage.removeItem(backupKey(id)); } catch (e) { }
      },
    });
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
