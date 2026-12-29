"use strict";
// 导出：单个货号的业务资料（面料表、订单表、唛头表，以前叫三张表）、整个订单（总表 + 各货号业务资料 + 采购订单）、单张采购订单、
// 入库单、出库单、采购入库 / 采购出库台账、导入模板，随时可导。
// 每种单据先拼成表格模型（DOCS），导出 Excel 和网页上的「导出前先看」用同一份，看到的就是下载下来的。
const { Worker } = require("node:worker_threads");
const { HttpError, badRequest, conflict, notFound } = require("../errors");
const { writeGrids } = require("../exporters/xlsx-writer");
const { exportImportTemplate } = require("../exporters/import-template");
const { buildBagBoxSheet, buildPrintDetailSheet, buildScheduleSheet, buildFabricShipSheets, buildPackingSheets, buildSewingSheets, buildStyleSheets, buildCostSheet, buildUsageSheets, buildPoSheets, buildMasterSheet, buildSlipSheet, buildLedgerSheet, buildPayableSheet, buildFlowSheet, partsSent, CELL_STYLES } = require("../sheets");
const { sizeRows } = require("./purchase-orders.service");
const { logoData } = require("../sheets/logos");
const { linePics } = require("../../shared/calc");

// 预览一张表最多画这么多行（两百个货号的总表有二十多万格，浏览器画不动），下载的是全的
const PREVIEW_ROWS = 300;
function firstRows(g, n) {
  const rows = g.cells.reduce((m, c) => Math.max(m, c.r), 0);
  if (rows <= n) return { sheet: g, rows, cut: 0 };
  return {
    rows, cut: n,
    sheet: { ...g, cells: g.cells.filter((c) => c.r <= n), merges: g.merges.filter(([r1]) => r1 <= n).map(([r1, c1, r2, c2]) => [r1, c1, Math.min(r2, n), c2]),
      pictures: (g.pictures || []).filter((p) => p.r <= n), rows: Object.fromEntries(Object.entries(g.rows).filter(([r]) => Number(r) <= n)) },
  };
}

// 文件名里不能有的字符换成 -
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\r\n]/g, "-").trim();
const str = (v) => (typeof v === "string" ? v : "");
/** 文件名后面的时间（北京时间，到秒）：同一张表导几次都是新文件，不会盖掉上一次的 */
const stamp = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
// 导出整个订单能勾的表 → 文件名里的叫法；面料表 / 订单表 / 唛头表是每个货号的（buildStyleSheets 的顺序）
const STYLE_TYPES = ["fabric", "order", "mark"];
const grouped = (group, grids) => grids.map((g) => ({ ...g.toJSON(), group }));
const TYPE_NAMES = { master: "总表", cost: "成本表", fabric: "面料表", order: "订单表", mark: "唛头表", usage: "物料使用明细表", sewing: "车缝物料", packing: "包装物料",
  printDetail: "印绣花加工明细表", schedule: "订单排产明细及工费确认表", fabricShip: "面料分厂发货明细单", po: "采购合同", bagBox: "胶袋及纸盒使用明细表" };
const CONTRACT_TYPES = Object.keys(TYPE_NAMES);
/** 勾了哪几种表：全勾 = 整个订单，三种以内写全，多了写「X等 N 种表」 */
const typesName = (types) => {
  const names = CONTRACT_TYPES.filter((k) => types.has(k)).map((k) => TYPE_NAMES[k]);
  return names.length === CONTRACT_TYPES.length ? "整个订单" : names.length <= 3 ? names.join("+") : `${names[0]}等${names.length}种表`;
};

function createExportService({ repos, styles: stylesService, contracts: contractsService, purchaseOrders, stock, settings, config }) {
  const { oplog } = repos;
  // 印绣 / 辅料合同抬头的负责人、辅料条款第几套：工厂管理里这家厂填的
  const poSheets = (ctx) => buildPoSheets({ ...ctx, ...(settings ? settings.factoryInfo(ctx.order.supplier) : {}) });
  const loadImage = (id, small) => logoData(id) ?? (small ? repos.images.thumb(id) : repos.images.data(id));
  /** 文件名里的季节：没选季节就是「全部」 */
  const seasonName = (contractId) => {
    const c = contractId ? repos.contracts.byId(contractId) : null;
    return c ? c.contractNo : "全部";
  };

  /** 每种单据 → { name: 文件名（不带 .xlsx）, grids: 表格模型, log: 导出时记的操作记录 }；q 是参数（id / contractId / po、factory） */
  const DOCS = {
    style(q) {
      const ctx = stylesService.context(str(q.id));
      return { name: `${ctx.contract.contractNo}-${ctx.doc.artNo}-业务资料`, grids: buildStyleSheets(ctx),
        log: { contractId: ctx.doc.contractId, styleId: ctx.doc.id, action: "导出", detail: "业务资料" } };
    },
    /** 整个订单；q.types = 要哪几种表（逗号隔开，没给 = 全部） */
    contract(q) {
      const contract = contractsService.mustGet(str(q.id));
      const types = new Set(q.types === undefined ? CONTRACT_TYPES : str(q.types).split(",").map((s) => s.trim()).filter((s) => CONTRACT_TYPES.includes(s)));
      if (!types.size) throw badRequest("没有勾要导出的表");
      // q.styles = 只要哪几个货号（逗号隔开的 id，没给 = 全部）；采购合同只导用到这几个货号的
      const pick = q.styles === undefined || q.styles === "" ? null : new Set(str(q.styles).split(",").map((s) => s.trim()).filter(Boolean));
      // q.factory / q.supplier = 弹窗里按工厂、供应商选的：货号只要这个工厂的，物料（车缝、包装、面料、印绣、采购合同）只要这家供应商的
      const fac = str(q.factory), sup = str(q.supplier);
      const keep = (l) => (!pick || pick.has(l.styleId)) && (!fac || l.factory === fac) && (!sup || l.supplier === sup);
      const all = repos.styles.summariesByContract(contract.id);
      if (!all.length) throw conflict("这个订单还没有货号");
      const items = all.filter((s) => (!pick || pick.has(s.id)) && (!fac || s.factory === fac)).map((s) => stylesService.context(s.id));
      if (!items.length) throw badRequest("没有勾要导出的货号");
      // 车缝、包装、面料分厂、采购合同都从整季的采购行来：勾了才算，只算一次
      let season;
      const lines = () => (season = season || purchaseOrders.lines(contract.id));
      const kind = (k) => lines().filter((l) => l.kind === k && keep(l));
      const grids = [...(types.has("master") ? [buildMasterSheet(items)] : []),
        ...(types.has("cost") ? [buildCostSheet(items, `${contract.contractNo} 成本表`)] : []),
        ...items.flatMap((ctx) => buildStyleSheets(ctx).filter((_, i) => types.has(STYLE_TYPES[i])).map((g) => ({ ...g.toJSON(), name: `${ctx.doc.artNo}-${g.name}`, group: `货号 ${ctx.doc.artNo}` }))),
        ...(types.has("usage") ? grouped("物料使用明细表", buildUsageSheets(items, sup)) : []),
        // 车缝物料、包装物料各几张，预览里归到一组（group）
        ...(types.has("sewing") ? grouped("车缝物料", buildSewingSheets(kind("sewing"),
          (l) => linePics(items.reduce((imgs, ctx) => imgs || ctx.materialImages[l.materialId] || null, null), ...l.lineAt), contract.contractNo)) : []),
        ...(types.has("packing") ? grouped("包装物料", buildPackingSheets(kind("packing"), contract.contractNo)) : []),
        ...[types.has("printDetail") && buildPrintDetailSheet(items, contract.contractNo, sup), types.has("schedule") && buildScheduleSheet(items, contract.contractNo)].filter(Boolean),
        ...(types.has("fabricShip") ? grouped("面料分厂发货明细单", buildFabricShipSheets(kind("fabric"), contract.contractNo)) : []),
        ...(types.has("po") ? (fac || sup ? purchaseOrders.exportContexts(contract.id, lines(), keep).filter((ctx) => ctx.lines.length && (!sup || ctx.order.supplier === sup))
          : purchaseOrders.exportContexts(contract.id, lines()).filter((ctx) => !pick || ctx.lines.some((l) => pick.has(l.styleId)))).flatMap(poSheets).map((g) => ({ ...(g.toJSON ? g.toJSON() : g), group: "采购合同" })) : []),
        ...[types.has("bagBox") && buildBagBoxSheet(items, contract.contractNo)].filter(Boolean)]; // 一个货号一行，按供应商选了也整行出
      if (!grids.length) throw conflict("勾的表这个订单还没有，没东西可导");
      return {
        name: [contract.contractNo, typesName(types), fac, sup, items.length === 1 && all.length > 1 && items[0].doc.artNo].filter(Boolean).join("-"),
        grids,
        log: { contractId: contract.id, action: "导出订单", detail: `${items.length} 个货号` },
      };
    },
    purchaseOrder(q) {
      const ctx = purchaseOrders.exportContext(str(q.id));
      return { name: `${ctx.contract.contractNo}-采购订单-${ctx.order.poNo}`, grids: poSheets(ctx),
        log: { contractId: ctx.order.contractId, action: "导出采购订单", detail: ctx.order.poNo } };
    },
    /** 入库单：一张采购订单的一批（q.batch 从 0 起，不给 = 最后一批；制单人是导出的人）；q.back 给了是那张冲（退回供应商） */
    receipt(q, user) {
      const slip = purchaseOrders.receiptSlip(str(q.id), str(q.batch), str(q.back));
      return { name: `${slip.title}-${slip.no || slip.groups[0].no}${slip.date ? `-${slip.date}` : ""}`, grids: [buildSlipSheet({ ...slip, maker: user.name })] };
    },
    /** 出库单：采购出库页上的一张（一批入库发到一个工厂的，q.rb = 第几批，不给 = 第一批），同一种料几个货号的合成一行；带出库单号、入库单号 */
    outbound(q, user) {
      // q.no 给了是一张退库单（工厂退回仓库）
      const no = str(q.no), po = str(q.po);
      const s = stock.slipsAt({ no, po }).find((x) => (no ? x.ret && x.no === no
        : !x.ret && x.po === po && x.factory === str(q.factory) && x.rb === (Number(q.rb) || 0) && x.man === (Number(q.man) || 0)));
      const title = q.no ? "退库单" : "出库单";
      if (!s || !s.rows.length) throw conflict(`这张${title}没有东西，刷新页面再试`);
      return {
        name: `${title}-${s.no || s.factory || "未填工厂"}${s.date ? `-${s.date}` : ""}`,
        grids: [buildSlipSheet({ title, party: s.factory, date: s.date, no: s.no, inNo: s.inNo, maker: user.name,
          groups: [{ no: s.poNo, salesperson: s.salesperson, rows: s.rows.flatMap(sizeRows) }] })],
      };
    },
    /** 采购入库台账（照参考表，一条一行）+ 应付供应商 + 出入库明细（这几张合同的入库、出库、退库、冲排在一起）；contractId 给了只要这个季节的 */
    receiptLedger(q) {
      const f = { sp: str(q.sp), supplier: str(q.supplier), status: str(q.status), kw: str(q.kw), po: str(q.po) }; // 页面上的筛选；po = 只要这张合同的（汇总页）
      const rows = purchaseOrders.receiptLedger(str(q.contractId), f);
      if (!rows.length) throw conflict(Object.values(f).some(Boolean) ? "筛出来没有入库的，没东西可导" : "还没有入库的，没东西可导");
      const keyOf = (x) => `${x.no}\n${x.supplier}`, pos = new Set(rows.map(keyOf));
      const outs = stock.outboundLedger(str(q.contractId), { po: f.po, sp: f.sp }).filter((x) => pos.has(keyOf(x)));
      return { name: `采购入库-${seasonName(str(q.contractId))}${f.po ? `-${rows[0].no}` : ""}`,
        grids: [buildLedgerSheet({ kind: "in", rows: partsSent(rows, outs) }), buildPayableSheet(rows, outs), buildFlowSheet(rows, outs)] };
    },
    /** 采购出库台账 */
    outboundLedger(q) {
      const f = { sp: str(q.sp), factory: str(q.factory), supplier: str(q.supplier), status: str(q.status), kw: str(q.kw), po: str(q.po) }; // 页面上的筛选；po = 只要这张合同的（汇总页）
      const rows = stock.outboundLedger(str(q.contractId), f);
      if (!rows.length) throw conflict(Object.values(f).some(Boolean) ? "筛出来没有出库的，没东西可导" : "还没有出库的，没东西可导");
      return { name: `采购出库-${seasonName(str(q.contractId))}${f.po ? `-${rows[0].no}` : ""}`, grids: [buildLedgerSheet({ kind: "out", rows })] };
    },
  };
  const docOf = (kind, q, user) => {
    if (!Object.hasOwn(DOCS, kind)) throw notFound("没有这种单据");
    return DOCS[kind](q || {}, user);
  };

  async function build(kind, q, user) {
    const d = docOf(kind, q, user);
    return { filename: safeName(`${d.name}-${stamp()}.xlsx`), buffer: await writeGrids(d.grids, loadImage), log: d.log };
  }
  /** 整个订单：另开一个线程做 */
  const inWorker = (q, user) => new Promise((resolve, reject) => {
    const w = new Worker(require.resolve("../exporters/export-worker"), {
      workerData: { config, q: { ...q }, user: { id: user.id, name: user.name } },
      resourceLimits: { maxYoungGenerationSizeMb: 32 }, // 临时用的内存少占一点（最多时少 100 MB 左右），速度一样
    });
    w.once("message", (m) => (m.error ? reject(m.status ? new HttpError(m.status, m.error) : new Error(m.error)) : resolve({ ...m, buffer: Buffer.from(m.buffer.buffer) })));
    w.once("error", (e) => reject(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? new HttpError(500, "一次导出的太多，服务器内存不够。少勾几种表或几个货号，分几次导") : e));
    w.once("exit", () => reject(new Error("导出的线程没做完就停了"))); // 前面已经有结果的，这句不起作用
  });

  // 同一时间只生成一个 Excel：一个两百个货号的订单要几百 MB 内存，两个一起就把服务器撑爆，后来的排队等
  let busy = Promise.resolve();
  const json = (g) => (typeof g.toJSON === "function" ? g.toJSON() : g);

  return {
    build,
    /** 导出 Excel */
    file(kind, q, user) {
      const run = busy.then(async () => {
        const { log, ...out } = await (kind === "contract" ? inWorker(q, user) : build(kind, q, user));
        if (log) oplog.add({ ...log, user });
        return out;
      });
      busy = run.catch(() => {});
      return run;
    },

    /** 导出前先看：同一份表格模型给网页画。q.sheet 给了只回那一张（加上各张的名字），大订单几百张不一次全发 */
    sheets(kind, q, user) {
      const grids = docOf(kind, q, user).grids;
      if (!q || q.sheet === undefined) return { styles: CELL_STYLES, sheets: grids.map(json) };
      const at = Math.min(Math.max(0, Number(q.sheet) || 0), grids.length - 1);
      return { styles: CELL_STYLES, names: grids.map((g) => g.name), groups: grids.map((g) => g.group || ""), at, ...firstRows(json(grids[at]), PREVIEW_ROWS) };
    },

    async importTemplate() {
      return { filename: "ERP导入模板.xlsx", buffer: await exportImportTemplate() };
    },
  };
}

module.exports = { createExportService, firstRows };
