"use strict";
// 库存管理：库存只认采购入库和出库；入库只算点过「保存」的行（照单带入、没保存的不算）。
//   一条库存 = 一张采购订单（合同号，追加单 ML001A 算在原单 ML001 下）里的一种料（类别 + 名称 + 颜色 + 单位）；
//   库存 = 入库实收 − 出库（货号「成本」里各批的出库数，来源默认是物料行自己的采购订单，可以改成别张的库存）± 校正；
//   金额 = 库存 × 入库均价。没挂采购订单的出库不进库存（采购出库页照样列出来）。
//   入库照采购订单带入、出库照入库带入（auto），有人核对改过的是「已校正」；两边都带上所在订单的季节、货号的业务员。
//   按码入库 / 出库的（sizes）每码一条库存，名称接规格（树脂拉链30cm），带 baseName / size / spec；老数据没按码的记在原名下。
//   分批入库的：入库 = 各批合计；每批照它带的出库是一张出库单（号尾跟入库单号一样 A、B…）。
// 校正（以前叫盘点）：填校正后的实际数，记改前改后（stock_fixes，item_key 是 [原单 id, 类别, 名称, 颜色, 单位]；以前按物料汇总的老记录不再算）。
const { badRequest, notFound } = require("../errors");
const V = require("../validation/fields");
const { KINDS, roundsToInt, split } = require("../../shared/calc");
const { gsmText, today, sizeRows, names } = require("./purchase-orders.service");
const { slipNo, withBatch, rcNo } = require("../domain/slip-no");
/** 分行用的单价：去掉浮点尾巴（0.11999999999999998 = 0.12） */
const p4 = (v) => (v === null || v === undefined || v === "" ? null : Math.round(Number(v) * 1e4) / 1e4);

const KIND_ORDER = Object.keys(KINDS).filter((k) => k !== "labor");
const norm = (v) => String(v == null ? "" : v).trim();
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
const keyOf = (rootId, kind, name, color, unit) => JSON.stringify([rootId, kind, norm(name), norm(color), norm(unit)]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 采购出库页传来的「哪一批」 */
/** 一批出库是哪批：按第几批找，再对一下它是不是还是页面上那批（使用库存撤销了一批，后面的会往前挪） */
const batchTag = (b) => `${b.po || b.src || ""}:${b.rb || 0}:${b.use ? 1 : 0}${b.man ? `:${b.man}` : ""}`;
/** 采购出库台账 / 应付供应商：这个季节的，再照采购出库页上的筛选（业务员、出库工厂、供应商、状态、关键字） */
function ledgerHit(x, contractId, f) {
  const kw = String(f.kw || "").trim().toLowerCase();
  return (!contractId || x.contractId === contractId || x.slipContractId === contractId)
    && (!f.sp || String(x.salesperson || "").split("、").includes(f.sp))
    && (!f.factory || x.factory === f.factory) && (!f.supplier || x.supplier === f.supplier)
    && (!f.status || (f.status !== "none" && (f.status === "open") !== !!x.checked))
    && (!kw || [x.slipNo, x.retNo, x.slipMain, x.slipPoNo, x.name, x.color].some((v) => String(v ?? "").toLowerCase().includes(kw)));
}
/** 一行里最靠前的货号（A-Z），出入库、库存都先按它排 */
function firstArt(list) {
  return (list || []).map((x) => x.artNo || "").filter(Boolean).sort((a, b) => zh(a, b))[0] || "";
}

function readRef(r) {
  const materialId = r && typeof r.materialId === "string" ? r.materialId : "";
  const colorIdx = r && r.colorIdx !== null && r.colorIdx !== undefined && r.colorIdx !== "" ? Number(r.colorIdx) : null;
  const batch = Number(r && r.batch);
  if (!materialId || (colorIdx !== null && !Number.isInteger(colorIdx)) || !Number.isInteger(batch) || batch < 1) {
    throw badRequest("出库不对，刷新页面再试");
  }
  return { materialId, colorIdx, batch, tag: r && typeof r.tag === "string" ? r.tag : null };
}

/** 再出一批里的一种料：照页面上那一行（refs）分到各货号；qty 照各货号现在的数分，sizes 每码分 */
function planOut(body, rows) {
  const refs = (Array.isArray(body.refs) ? body.refs : []).map(readRef);
  if (!refs.length) throw badRequest("没有要出库的料");
  const tpl = refs.map((ref) => {
    const x = rows.find((y) => y.materialId === ref.materialId && y.colorIdx === ref.colorIdx && y.batch === ref.batch && (!ref.tag || y.tag === ref.tag));
    if (!x) throw notFound("这批出库变了，刷新页面再试");
    if (x.use || x.ret) throw badRequest("用的是别的单的库存，不能在这里再出一批");
    return x;
  });
  const toInt = tpl.every((x) => roundsToInt(x));
  let shares, sizes = tpl.map(() => null);
  if (body.sizes && typeof body.sizes === "object") {
    const all = [];
    for (const x of tpl) for (const [size, spec] of x.sizes || []) if (!all.some((y) => y[0] === size)) all.push([size, spec]);
    if (!all.length) throw badRequest("这一行不是按码出库的，刷新页面再试");
    sizes = tpl.map(() => []);
    for (const [size, spec] of all) {
      const q = V.number(body.sizes[size], `${size} 出库数`, { max: 1e9 }) || 0;
      const has = tpl.map((x) => (x.sizes || []).find((y) => y[0] === size));
      const w = [has.map((h) => (h ? Number(h[2]) || 0 : 0)), has.map((h) => (h ? 1 : 0))].find((a) => a.some((v) => v > 0));
      const sh = split(q, w, toInt && Number.isInteger(q));
      has.forEach((h, i) => { if (h) sizes[i].push([size, h[1] || spec, sh[i]]); });
    }
    shares = sizes.map((list) => round2(list.reduce((t, y) => t + y[2], 0)));
  } else {
    const qty = V.number(body.qty, "出库数", { max: 1e9 }) || 0;
    const now = tpl.map((x) => Number(x.qty) || 0);
    shares = !qty ? tpl.map(() => 0) : tpl.length === 1 ? [qty] : split(qty, now.some((v) => v > 0) ? now : tpl.map(() => 1), toInt && Number.isInteger(qty));
    sizes = tpl.map((x, i) => {
      if (!x.sizes || !shares[i]) return null;
      const sh = split(shares[i], x.sizes.map((y) => y[2]), toInt && Number.isInteger(shares[i]));
      return x.sizes.map(([size, spec], k) => [size, spec, sh[k]]);
    });
  }
  return { tpl, shares, sizes };
}

function createStockService({ db, repos }) {
  const { stock, purchaseOrders: pos, materials, oplog } = repos;

  /** 全部采购订单，和 id → 原单 id */
  function ordersIndex() {
    const orders = pos.listAll();
    const byId = new Map(orders.map((o) => [o.id, o]));
    const rootOf = (id) => {
      const o = id && byId.get(id);
      return o ? o.baseId || o.id : null;
    };
    return { orders, byId, rootOf };
  }

  /**
   * 出库：每批一行（填了出库数的），来源换成原单 id；slipPo 是哪张入库单（照入库带的是那一张，追加单就是追加单自己；别的是来源原单），
   * rb 是那张单的第几批入库（别的算第一批）
   */
  function outRows({ byId, rootOf }) {
    const rows = [];
    // 照入库带的出库（自己加的也是）：没改过出库工厂就是入库那行的服装工厂，入库那行也没有才是货号的
    const inFactory = (l, b) => {
      const rc = b.po && byId.has(b.po) ? byId.get(b.po).receipts[b.rb || 0] : null;
      const r = rc && rc.rows.find((x) => x.styleId === l.styleId && x.kind === l.kind && norm(x.name) === norm(l.name) && norm(x.color) === norm(l.color) && norm(x.unit) === norm(l.unit));
      return r ? r.factory : "";
    };
    for (const l of materials.batchLines()) {
      l.batches.forEach((b, i) => {
        if (b.picked === null || b.picked === undefined) return;
        const fromPo = b.po && byId.has(b.po);
        rows.push({
          contractId: l.contractId, contractNo: l.contractNo, salesperson: l.salesperson || "", customer: l.customer || "",
          styleId: l.styleId, artNo: l.artNo, factory: norm(b.factory || inFactory(l, b) || l.factory), materialId: l.materialId, colorIdx: l.colorIdx, man: b.man || 0,
          kind: l.kind, name: norm(l.name), color: norm(l.color), unit: norm(l.unit), linePrice: l.price,
          gsm: gsmText([l.gsm]), matSupplier: norm(l.supplier),
          batch: i + 1, tag: batchTag(b), date: b.date || "", qty: b.picked, sizes: Array.isArray(b.sizes) && b.sizes.length ? b.sizes : null, srcId: rootOf(b.src || b.po || l.poId),
          slipPo: fromPo ? b.po : rootOf(b.src || l.poId), rb: (fromPo && b.rb) || 0, inPo: !!b.po,
          use: !!b.use, ret: !!b.ret, retNo: b.ret ? b.no || "" : "", auto: !!b.auto, undo: !!(b.man || (!b.auto && !b.use && !b.ret && (b.po || !b.src))), checked: !b.auto && !b.open, ref: typeof b.ref === "number" ? b.ref : null,
          bolts: b.bolts === undefined ? null : b.bolts, extraFee: b.extraFee === undefined ? null : b.extraFee, fee: l.fee, feeNote: l.feeNote,
        });
      });
    }
    return rows;
  }

  function build() {
    const { orders, byId, rootOf } = ordersIndex();
    const items = new Map();
    // src 是拆成每码的那行（sizeRows）：按码的条目带原名、尺码、规格，不按码的 size = null
    const itemOf = (root, kind, name, color, unit, src) => {
      const key = keyOf(root, kind, name, color, unit);
      if (!items.has(key)) {
        const o = byId.get(root);
        const sized = !!(src && src.size);
        items.set(key, {
          key, poId: root, poNo: o.poNo, contractId: o.contractId, contractNo: o.contractNo, salesperson: o.salesperson || "", supplier: o.supplier,
          kind, name: norm(name), baseName: norm(sized ? src.baseName : name), size: sized ? src.size : null, spec: sized ? src.spec || "" : null,
          color: norm(color), unit: norm(unit),
          inQty: 0, inValue: 0, outQty: 0, retQty: 0, fixQty: 0, ins: [], outs: [], rets: [], fixes: [], sps: [], arts: [],
        });
      }
      return items.get(key);
    };
    // 库存管理里列这种料是哪几个货号的（点了跳过去）
    const addArt = (it, styleId, artNo) => { if (artNo && !it.arts.some((a) => a.artNo === artNo)) it.arts.push({ styleId: styleId || "", artNo }); };
    for (const o of orders) {
      o.receipts.forEach((b, rb) => {
        for (const r of b.rows.flatMap(sizeRows)) {
          if (!r.qty || !r.checked) continue; // 入库只认点过「保存」的行
          const it = itemOf(rootOf(o.id), r.kind, r.name, r.color, r.unit, r);
          addArt(it, r.styleId, r.artNo);
          it.sps.push(r.salesperson); // 业务员 = 买给哪几个货号的（老数据没存，用季节的）
          it.inQty += r.qty;
          it.inValue += r.qty * (Number(r.price) || 0);
          const amount = round2(r.qty * (Number(r.price) || 0));
          const hit = it.ins.find((x) => x.poId === o.id && x.rb === rb); // 入库单上按货号分了行，这里一张单一批一种料还是一条
          if (hit) Object.assign(hit, { qty: round2(hit.qty + r.qty), amount: round2(hit.amount + amount), checked: hit.checked && !!r.checked });
          else it.ins.push({ poId: o.id, poNo: o.poNo, rb, no: rcNo(o, rb), date: b.date, qty: r.qty, price: r.price, amount, checked: !!r.checked });
        }
      });
    }
    // 出库只认有入库的：没点过「保存」入库的料，库存里没有它，出库页也不列（货号里的领料数照存）。
    // 使用库存的例外：货号里已经按它少订了，来源的入库撤销了也照列，库存记成负的（欠），不能悄悄没了
    const has = (x, y) => x.use || items.has(keyOf(x.srcId, x.kind, y.name, x.color, x.unit));
    const outs = outRows({ byId, rootOf }).filter((x) => x.srcId && sizeRows(x).some((y) => has(x, y)));
    for (const x of outs) {
      for (const y of sizeRows(x)) {
        if (!has(x, y)) continue;
        const it = itemOf(x.srcId, x.kind, y.name, x.color, x.unit, y);
        if (x.ret) { // 退库（出库数记负的）：一张退库单几个货号的合一条
          it.retQty -= y.qty;
          const hit = it.rets.find((r) => r.no === x.retNo);
          if (hit) hit.qty = round2(hit.qty - y.qty);
          else it.rets.push({ date: x.date, no: x.retNo, factory: x.factory, contractId: x.contractId, contractNo: x.contractNo, qty: -y.qty });
          continue;
        }
        it.outQty += y.qty;
        addArt(it, x.styleId, x.artNo);
        it.outs.push({
          date: x.date, contractId: x.contractId, contractNo: x.contractNo, salesperson: x.salesperson, styleId: x.styleId, artNo: x.artNo,
          factory: x.factory, batch: x.batch, qty: y.qty, checked: x.checked, use: x.use,
        });
      }
    }
    for (const f of stock.fixes()) {
      let k;
      try { k = JSON.parse(f.key); } catch { continue; }
      if (!Array.isArray(k) || k.length !== 5 || !byId.has(k[0])) continue;
      if (!items.has(keyOf(...k))) continue; // 入库撤销了 / 清掉了：只剩校正记录的不凭空变出一条库存
      const it = itemOf(...k);
      it.fixQty += f.after - f.before;
      it.fixes.push(f);
    }
    const list = [...items.values()].map(({ inValue, fixQty, sps, ...it }) => {
      const price = it.inQty > 0 ? inValue / it.inQty : null;
      const qty = round2(it.inQty - it.outQty + it.retQty + fixQty);
      return {
        ...it, salesperson: names(sps) || it.salesperson, inQty: round2(it.inQty), outQty: round2(it.outQty), retQty: round2(it.retQty), qty, price, amount: price === null ? null : round2(qty * price),
        unchecked: it.ins.some((x) => !x.checked) || it.outs.some((x) => !x.checked),
      };
    }).sort((a, b) => zh(a.contractNo, b.contractNo) || zh(a.poNo, b.poNo) || zh(firstArt(a.arts), firstArt(b.arts)) // 照表头从左往右：季节、合同号、货号
      || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color) || zh(a.unit, b.unit));
    return { list, outs, byId };
  }

  const list = () => build().list;

  /** 出库单号：一张入库单发到一个工厂是一张出库单，第一次列出来时排（出库日期早的先排），以后不变 */
  /** 一张出库单（第几批入库 + 工厂 + 自己加的第几次）在 outNos 里的键 */
  const outKeyOf = (x) => `${x.rb}\n${x.factory}\n${x.man || 0}`;
  /**
   * 出库单号：一张合同的出库单不管发哪个工厂，按先后接 A、B、C…（出FW2728ML064A、B）；outNos = { 键: 第几个（从 0 起）}。
   * 没了的单（撤销了自己加的）把字母让出来，新的单取最小的空字母
   */
  function assignOutNos(outs, byId) {
    const live = new Map(); // po → 键 → 最早日期
    for (const x of outs) {
      const o = !x.ret && x.slipPo && byId.get(x.slipPo);
      if (!o) continue;
      if (!live.has(o.id)) live.set(o.id, new Map());
      const m = live.get(o.id), k = outKeyOf(x), d = x.date || "9999";
      if (!m.has(k) || d < m.get(k)) m.set(k, d);
    }
    db.tx(() => {
      for (const [id, m] of live) {
        const o = byId.get(id), old = o.outNos;
        const keep = Object.fromEntries(Object.entries(old).filter(([k, i]) => m.has(k) && Number.isInteger(i)));
        // 先日期；同一天照入库带的在前（第几批入库），自己加的照加的先后，最后看工厂
        const part = (k) => { const [rb, f, man] = k.split("\n"); return [Number(man), Number(rb), f]; };
        const add = [...m].filter(([k]) => !Object.hasOwn(keep, k)).sort(([a, da], [b, db2]) => {
          const [ma, ra, fa] = part(a), [mb, rbb, fb] = part(b);
          return da.localeCompare(db2) || ma - mb || ra - rbb || fa.localeCompare(fb, "zh-CN");
        });
        if (!add.length && Object.keys(keep).length === Object.keys(old).length) continue;
        const used = new Set(Object.values(keep));
        let i = 0;
        for (const [k] of add) { while (used.has(i)) i++; keep[k] = i; used.add(i); }
        o.outNos = keep;
        pos.setOutNos(o.id, keep);
      }
    });
  }

  /** 出库每批一行（见 outbound），连同全部采购订单（id → 单） */
  function outboundRows() {
    const { list: items, outs, byId } = build();
    const priceOf = new Map(items.map((it) => [it.key, it.price]));
    assignOutNos(outs, byId);
    const rows = outs.map((x) => {
      const at = (name) => {
        const p = x.srcId ? priceOf.get(keyOf(x.srcId, x.kind, name, x.color, x.unit)) : null;
        return p !== null && p !== undefined ? p : x.linePrice;
      };
      // 按码出的按各码库存均价加权
      const parts = x.sizes ? sizeRows(x).map((y) => [y.qty, at(y.name)]).filter(([, p]) => p !== null && p !== undefined) : [];
      const n = parts.reduce((t, [q]) => t + q, 0);
      const price = n > 0 ? parts.reduce((t, [q, p]) => t + q * p, 0) / n : at(x.name);
      const src = x.srcId ? byId.get(x.srcId) : null;
      const slip = x.slipPo ? byId.get(x.slipPo) : null;
      const rc = slip && slip.receipts[x.rb];
      return {
        ...x, srcNo: src ? src.poNo : "", supplier: src ? src.supplier : x.matSupplier, price,
        amount: price === null || price === undefined ? null : round2(x.qty * price),
        // 出库单号、入库单号都是那一批的：第一批的号 + 号尾
        slipMain: slip ? slipNo("出", slip.contractNo, slip.poNo) : "",
        slipNo: slip && !x.ret && Object.hasOwn(slip.outNos, outKeyOf(x)) ? withBatch(slipNo("出", slip.contractNo, slip.poNo), slip.outNos[outKeyOf(x)]) : "", slipPoNo: slip ? slip.poNo : "",
        inNo: rc && rc.rows.length ? rcNo(slip, x.rb) : "", slipContractId: slip ? slip.contractId : x.contractId,
        slipSalesperson: slip ? slip.salesperson || "" : x.salesperson,
      };
    });
    return { rows, byId, items };
  }

  return {
    list,

    /** 库存提示用：库存大于 0 的（物料页、采购订单页、出库选来源），再带上全部原单的编号（出库来源显示单号） */
    available() {
      const { list: items, byId } = build();
      return {
        items: items.filter((it) => it.qty > 1e-9)
          .map(({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price }) => ({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price })),
        orders: [...byId.values()].filter((o) => !o.baseId).map((o) => ({ id: o.id, poNo: o.poNo, contractNo: o.contractNo })),
      };
    },

    /** 采购出库：每批一行，带来源采购订单号、单价（来源库存的入库均价，没入库的用物料行单价）、金额、出库单号、入库单号 */
    outbound: () => outboundRows().rows,

    /**
     * 出库单（采购出库页、导出）：一批入库发到一个工厂是一张（po + rb + factory；出库单号、入库单号），同一种料几个货号的合成一行：
     * refs 是合进来的各批，parts 是这几批各一条（货号、色组、出库数、匹数、附加费用），sizes 是各批按码相加（都没按码是 null），
     * refSizes 是那批入库这几个货号这种料的各码实收（没按码入库是 null）；业务员 = 里面各货号的；
     * 日期 = 里面最晚的那天；日子近的在前。contractId 给了只要这个季节的（入库单或货号在这个季节）
     */
    slips(contractId) {
      const { rows: outs, byId } = outboundRows();
      const colors = new Map(); // 货号 id → 色组
      const colorName = (styleId, idx) => {
        if (idx === null || idx === undefined) return "";
        if (!colors.has(styleId)) colors.set(styleId, repos.styles.colors(styleId));
        return (colors.get(styleId).find((c) => c.idx === idx) || {}).name || "";
      };
      const map = new Map();
      for (const x0 of outs) {
        // 退库（ret）一张退库单一张，数量翻成正的
        const x = x0.ret ? { ...x0, qty: -x0.qty, sizes: x0.sizes && x0.sizes.map(([size, spec, q]) => [size, spec, -q]) } : x0;
        const k = x.ret ? `ret\n${x.retNo}` : `${x.slipPo || ""}\n${x.rb}\n${x.factory}\n${x.man}`;
        if (!map.has(k)) {
          map.set(k, { key: k, ret: x.ret, po: x.slipPo || "", rb: x.rb, man: x.man, poNo: x.slipPoNo, mainNo: x.ret ? "" : x.slipMain, no: x.ret ? x.retNo : x.slipNo,
            inNo: x.ret ? "" : x.inNo, factory: x.factory, supplier: x.supplier,
            salesperson: x.slipSalesperson, sps: [], seasons: new Set(), date: "", saved: false, rows: new Map() });
        }
        const s = map.get(k);
        if (x.undo) s.saved = true; // 存过的才有「撤销出库」（使用库存的不算）
        s.seasons.add(x.contractId).add(x.slipContractId);
        s.sps.push(x.salesperson);
        if (x.date > s.date) s.date = x.date;
        const rk = JSON.stringify([x.kind, x.name, x.color, x.unit, p4(x.price)]); // 单价不同分行，不算加权平均价
        if (!s.rows.has(rk)) {
          s.rows.set(rk, { key: rk, kind: x.kind, name: x.name, color: x.color, gsm: x.gsm, unit: x.unit, qty: 0, ref: 0, refOk: true,
            value: 0, priced: 0, checked: true, sizes: null, refs: [], parts: [], styleIds: new Set() });
        }
        const r = s.rows.get(rk);
        r.qty += x.qty;
        if (x.ref === null) r.refOk = false;
        else r.ref += x.ref;
        if (x.price !== null && x.price !== undefined) { r.value += x.qty * x.price; r.priced += x.qty; }
        r.checked = r.checked && x.checked;
        if (!x.sizes) r.mixed = true; // 有一批没按码：整行不按码列，免得导出少数
        for (const [size, spec, q] of x.sizes || []) {
          r.sizes = r.sizes || [];
          const hit = r.sizes.find((y) => y[0] === size);
          if (hit) hit[2] += q;
          else r.sizes.push([size, spec, q]);
        }
        const ref = { materialId: x.materialId, colorIdx: x.colorIdx, batch: x.batch, tag: x.tag };
        r.refs.push(ref);
        r.parts.push({ ref, artNo: x.artNo, colorName: colorName(x.styleId, x.colorIdx), qty: x.qty, bolts: x.bolts, extraFee: x.extraFee, fee: x.fee, feeNote: x.feeNote });
        r.styleIds.add(x.styleId);
      }
      /** 那批入库里这种料、这几个货号的各码实收相加（以前没分货号存的行不看货号） */
      const refSizesOf = (s, r, styleIds) => {
        const b = s.po && byId.has(s.po) ? byId.get(s.po).receipts[s.rb] : null;
        let out = null;
        for (const y of b ? b.rows : []) {
          if (!y.sizes || y.kind !== r.kind || norm(y.name) !== r.name || norm(y.color) !== r.color || norm(y.unit) !== r.unit) continue;
          if (y.styleId !== undefined && !styleIds.has(y.styleId)) continue;
          out = out || [];
          for (const [size, spec, q] of y.sizes) {
            const hit = out.find((z) => z[0] === size);
            if (hit) hit[2] += Number(q) || 0;
            else out.push([size, spec, Number(q) || 0]);
          }
        }
        return out && out.map(([size, spec, q]) => [size, spec, round2(q)]);
      };
      // 每种料现在的库存（按码的各码）：「＋ 出库」默认填这个
      const stk = new Map();
      for (const it of list()) {
        if (it.outs.some((o) => o.use)) continue;
        const k = JSON.stringify([it.poId, it.kind, it.baseName, it.color, it.unit]);
        const x = stk.get(k) || { qty: 0, sizes: [] };
        x.qty += it.qty;
        if (it.size) x.sizes.push([it.size, it.spec, round2(Math.max(0, it.qty))]);
        stk.set(k, x);
      }
      const root = (id) => (byId.has(id) && byId.get(id).baseId) || id; // 追加单的库存记在原单上
      const leftOf = (s, r) => stk.get(JSON.stringify([root(s.po), r.kind, r.name, r.color, r.unit]));
      return [...map.values()].filter((s) => !contractId || s.seasons.has(contractId)).map(({ seasons: _s, sps, rows, ...s }) => ({
        ...s, salesperson: names(sps) || s.salesperson,
        rows: [...rows.values()].map(({ value, priced, refOk, styleIds, mixed, ...r }) => {
          const price = priced ? value / priced : null, left = s.ret ? null : leftOf(s, r);
          return { ...r, left: left ? round2(Math.max(0, left.qty)) : null, leftSizes: left && left.sizes.length ? left.sizes : null, qty: round2(r.qty), ref: refOk ? round2(r.ref) : null, price, amount: price === null ? null : round2(r.qty * price),
            sizes: !mixed && r.sizes && r.sizes.map(([size, spec, q]) => [size, spec, round2(q)]), refSizes: s.ret ? null : refSizesOf(s, r, styleIds) };
        }).sort((a, b) => zh(firstArt(a.parts), firstArt(b.parts)) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color)),
      })).sort((a, b) => (!a.date) - (!b.date) || b.date.localeCompare(a.date) || zh(a.no, b.no));
    },

    /** 采购出库页改一张出库单的出库工厂：refs 是这张单里的各批（空着 = 回到货号的服装工厂） */
    setOutFactory(input, user) {
      const body = input || {};
      const factory = V.text(body.factory, "出库工厂", { max: 50 });
      const refs = (Array.isArray(body.refs) ? body.refs : []).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      db.tx(() => {
        const touched = new Set();
        for (const ref of refs) {
          const cur = materials.lineBatches(ref.materialId, ref.colorIdx);
          const at = cur && cur.batches[ref.batch - 1];
          if (!at || (ref.tag && batchTag(at) !== ref.tag)) throw notFound("这批出库变了，刷新页面再试");
          if (at.ret) throw badRequest("退库在退库那一行改");
          const { factory: _f, ...rest } = at;
          materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.map((x, i) => (i === ref.batch - 1 ? { ...rest, ...(factory ? { factory } : {}) } : x)));
          touched.add(cur.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        oplog.add({ user, action: "改出库工厂", detail: `${refs.length} 批 → ${factory || "货号的服装工厂"}` });
      });
      return this.slips(typeof body.contractId === "string" ? body.contractId : "");
    },

    /**
     * 采购出库页自己加一批（不跟入库）：照出库单上一行（refs = 合进来的各批）再出一次，同一批入库、同一种料、同几个货号。
     * qty（或按码 sizes）按那几批现在的出库数分到各货号；出库工厂、日期自己填。号 = 那批的号 + -2、-3…；出了不能超过库存
     */
    addOut(input, user) {
      return this.noNewNegatives(() => {
        const body = input || {};
        // 一次可以出几种料（items），合成一张出库单；只出一种的照旧直接给 refs
        const items = Array.isArray(body.items) ? body.items : [body];
        if (!items.length || items.length > 200) throw badRequest("没有要出库的料");
        const factory = V.text(body.factory, "出库工厂", { max: 50 });
        const date = V.text(body.date, "出库日期", { max: 10 }) || today();
        if (!DATE_RE.test(date)) throw badRequest("出库日期格式不对");
        if (date > today()) throw badRequest("出库日期不能晚于今天");
        const { rows } = outboundRows();
        const plans = items.map((it) => planOut(it || {}, rows)).filter((pl) => pl.shares.some((v) => v));
        if (!plans.length) throw badRequest("请填出库数");
        const { slipPo: po, rb } = plans[0].tpl[0];
        if (!po || plans.some((pl) => pl.tpl.some((x) => x.slipPo !== po || x.rb !== rb))) throw badRequest("出库不对，刷新页面再试");
        // 号尾：这批入库已经加过几次就接着往后（-2、-3…）
        // 从所有物料行的批次里找（库存里看不到的也算，免得号重了两张单并成一张）
        // 同一天发同一个工厂、这几种料还没在上面的：并进那张（一种一种加也合成一张单）
        const lineIds = new Set(plans.flatMap((pl) => pl.tpl.map((x) => `${x.materialId}:${x.colorIdx}`)));
        const same = rows.filter((y) => y.man && !y.ret && y.slipPo === po && y.rb === rb);
        const join = factory && [...new Set(same.map((y) => y.man))].find((m) => same.filter((y) => y.man === m)
          .every((y) => y.factory === factory && y.date === date && !lineIds.has(`${y.materialId}:${y.colorIdx}`)));
        const man = join || Math.max(1, ...materials.batchLines().flatMap((l) => l.batches).filter((b) => b.man && b.po === po && (b.rb || 0) === rb).map((b) => b.man)) + 1;
        const touched = new Set();
        let total = 0;
        db.tx(() => {
          for (const { tpl, shares, sizes } of plans) {
            tpl.forEach((x, i) => {
              if (!shares[i]) return;
              total += shares[i];
              const cur = materials.lineBatches(x.materialId, x.colorIdx);
              const b = { date, bolts: null, picked: shares[i], extraFee: null, po, ...(rb ? { rb } : {}), man,
                ...(factory ? { factory } : {}), ...(sizes[i] ? { sizes: sizes[i].filter((y) => y[2]) } : {}) };
              materials.setLineBatches(x.materialId, x.colorIdx, [...cur.batches, b]);
              touched.add(cur.styleId);
            });
          }
          for (const id of touched) repos.styles.bumpVersion(id);
          oplog.add({ user, action: "加一批出库", detail: `${round2(total)} → ${factory || "货号的服装工厂"}` });
        });
        return this.slips(typeof body.contractId === "string" ? body.contractId : "");
      }, { each: true }); // 每码、用过库存的料都单独看
    },

    /**
     * 撤销一张出库单：refs 是这张单里的各批。自己加的整批删掉；照入库带的回到没保存（数照入库带出的）。
     * 这张单退过库的先撤销退库
     */
    removeOut(input, user) {
      const body = input || {};
      const refs = (Array.isArray(body.refs) ? body.refs : []).map(readRef);
      if (!refs.length) throw badRequest("没有要撤销的出库");
      const key = (f) => `${f.materialId}:${f.colorIdx}:${f.batch}`;
      const mine = new Set(refs.map(key));
      const slip = this.slips().find((s) => !s.ret && s.rows.some((r) => r.refs.some((f) => mine.has(key(f)))));
      // 撤了以后这个工厂收到的（每条物料行）不能少于它退回来的；自己加的、老数据手填的整批没了，照入库带的回到入库数
      // shortcut: 只按合计比，不按码比；按码退的出了问题再按码查
      const { rows } = outboundRows(), lines = new Set(refs.map((f) => `${f.materialId}:${f.colorIdx}`));
      const short = slip && [...lines].some((ln) => {
        let got = 0, back = 0;
        for (const x of rows) {
          if (`${x.materialId}:${x.colorIdx}` !== ln || x.factory !== slip.factory || x.use) continue;
          if (x.ret) { back -= x.qty; continue; }
          const gone = mine.has(key(x)) && !x.auto;
          got += !gone ? x.qty : x.man || !x.inPo || x.ref === null ? 0 : x.ref;
        }
        return back > got + 1e-9;
      });
      if (short) {
        const rets = this.slips().filter((s) => s.ret && s.po === slip.po && s.factory === slip.factory).map((s) => s.no);
        throw badRequest(`撤了以后${slip.factory || "这个工厂"}收到的比退回来的少，先撤销退库 ${rets.join("、")}`);
      }
      // 不查库存：回到照入库带出的数，别处又用了这批库存的会显示成负的（撤销入库前反正要先撤出库）
      return this.removeOutNow(refs, body, user, slip && slip.po);
    },
    removeOutNow(refs, body, user, slipPo) {
      const pos = new Set();
      db.tx(() => {
        const byLine = new Map();
        for (const ref of refs) {
          const k = JSON.stringify([ref.materialId, ref.colorIdx]);
          if (!byLine.has(k)) byLine.set(k, { ref, cur: materials.lineBatches(ref.materialId, ref.colorIdx), drop: new Set() });
          const g = byLine.get(k);
          const at = g.cur && g.cur.batches[ref.batch - 1];
          if (!at || (ref.tag && batchTag(at) !== ref.tag)) throw notFound("这批出库变了，刷新页面再试");
          if (at.ret) throw badRequest("退库在退库那一张撤销");
          if (at.man) g.drop.add(ref.batch - 1);
          else if (at.auto || at.use) continue; // 没保存的、使用库存的（货号已经按它少订了）不动
          else if (at.po) { // 照入库带的：回到没保存，下面照入库重算数
            const { open: _o, ...rest } = at;
            g.cur.batches[ref.batch - 1] = { ...rest, auto: true };
            pos.add(at.po);
          } else if (!at.src) { // 老数据手填的（那张单第一批入库的出库）：删掉，照入库重新带
            g.drop.add(ref.batch - 1);
            if (slipPo) pos.add(slipPo);
          }
        }
        const touched = new Set();
        for (const { ref, cur, drop } of byLine.values()) {
          materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.filter((_, i) => !drop.has(i)));
          touched.add(cur.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        if (pos.size && this.resync) this.resync([...pos]);
        oplog.add({ user, action: "撤销出库", detail: `${refs.length} 批` });
      });
      return this.slips(typeof body.contractId === "string" ? body.contractId : "");
    },

    /**
     * 退库（服装工厂把料退回仓库，库存加）：记在物料行的出库批次里（ret，出库数记负的，货号的实发跟着少），一条物料行一批；
     * items 是几种料（各自 refs = 出库单上那一行，合进来的各批，只认物料行；qty 或 sizes），合成一张退库单；只一种的直接给 refs。号 = 退 + 合同的号（去掉「出」，不带字母）+ -1、-2…（一张合同接着排）；
     * 一个工厂退的不能超过它收到的（发给它的 − 它退过的），按码的要按码填、每码各算，按各物料行收到的分。
     * no 给了是改那一张退库（先删掉，号照旧）
     */
    saveReturn(input, user) {
      return this.noNewNegatives(() => {
        const body = input || {};
        const factory = V.text(body.factory, "退库工厂", { max: 50 });
        if (!factory) throw badRequest("请填退库工厂");
        const date = V.text(body.date, "退库日期", { max: 10 }) || today();
        if (!DATE_RE.test(date)) throw badRequest("退库日期格式不对");
        if (date > today()) throw badRequest("退库日期不能晚于今天");
        // 一次可以退几种料（items，一张退库单一个号）；只退一种的照旧直接给 refs
        const items = (Array.isArray(body.items) ? body.items : [body]).map((it) => ({ ...it, refs: (Array.isArray(it && it.refs) ? it.refs : []).map(readRef) }));
        if (!items.length || items.length > 200 || items.some((it) => !it.refs.length)) throw badRequest("没有要退的料");
        const oldNo = typeof body.no === "string" ? body.no : "";
        let po = oldNo ? this.dropReturn(oldNo) : "", no = oldNo;
        const { rows } = outboundRows();
        if (!oldNo) {
          const r0 = items[0].refs[0];
          const src = rows.find((x) => !x.ret && x.materialId === r0.materialId && x.colorIdx === r0.colorIdx && x.batch === r0.batch);
          if (!src || !src.slipNo || src.use) throw notFound("这张出库单变了，刷新页面再试");
          po = src.slipPo;
          const base = `退${src.slipMain.replace(/^出/, "")}-`; // 一张合同的退库接 -1、-2…
          no = base + (Math.max(0, ...materials.batchLines().flatMap((l) => l.batches)
            .filter((b) => b.ret && String(b.no || "").startsWith(base)).map((b) => Number(b.no.slice(base.length)) || 0)) + 1);
        }
        const taken = new Map(); // 前面几种料已经从同一条物料行退了的（合计、每码），后面的照剩下的算
        const takenOf = (l) => taken.get(`${l.materialId}:${l.colorIdx}`) || { qty: 0, sizes: new Map() };
        const adds = [];
        let what = "", total = 0, unit = "";
        for (const it of items) {
          // 各物料行这个工厂收到的（发的 − 退过的）：合计、每码
          const lines = [...new Map(it.refs.map((r) => [`${r.materialId}:${r.colorIdx}`, r])).values()].map((r) => {
            const mine = rows.filter((x) => x.materialId === r.materialId && x.colorIdx === r.colorIdx);
            const got = mine.filter((x) => x.factory === factory && !x.use);
            const sizes = new Map();
            for (const x of got) for (const [size, spec, q] of x.sizes || []) { const y = sizes.get(size) || [size, spec, 0]; y[2] += q; sizes.set(size, y); }
            return { ...r, x: mine[0], qty: round2(got.reduce((t, x) => t + x.qty, 0)), sizes };
          });
          if (lines.some((l) => !l.x)) throw notFound("这张出库单变了，刷新页面再试");
          const { name, color } = lines[0].x;
          unit = lines[0].x.unit;
          const w0 = [factory, name, color].filter(Boolean).join(" ");
          const toInt = lines.every((l) => roundsToInt(l.x));
          let shares, sizes = null;
          if (lines.some((l) => l.sizes.size)) {
            if (!it.sizes || typeof it.sizes !== "object") throw badRequest(`${name} 是按码的，要按码填退库数`);
            const all = [];
            for (const l of lines) for (const y of l.sizes.values()) if (!all.includes(y[0])) all.push(y[0]);
            sizes = lines.map(() => []);
            for (const size of all) {
              const q = V.number(it.sizes[size], `${size} 退库数`, { max: 1e9 }) || 0;
              const w = lines.map((l) => Math.max(0, round2(((l.sizes.get(size) || [])[2] || 0) - (takenOf(l).sizes.get(size) || 0))));
              const has = round2(w.reduce((a, b) => a + b, 0));
              if (q > has + 5e-3) throw badRequest(`${w0} ${size} 只收到 ${has} ${unit}，退库不能超过这个数`);
              if (!q) continue;
              const sh = split(q, w, toInt && Number.isInteger(q));
              lines.forEach((l, i) => { if (sh[i]) sizes[i].push([size, l.sizes.get(size)[1], sh[i]]); });
            }
            shares = sizes.map((list) => round2(list.reduce((t, y) => t + y[2], 0)));
          } else {
            const q = V.number(it.qty, "退库数", { max: 1e9 }) || 0;
            const w = lines.map((l) => Math.max(0, round2(l.qty - takenOf(l).qty)));
            const has = round2(w.reduce((a, b) => a + b, 0));
            if (q > has + 5e-3) throw badRequest(`${w0} 只收到 ${has} ${unit}，退库不能超过这个数`);
            shares = q ? split(q, w, toInt && Number.isInteger(q)) : w.map(() => 0);
          }
          lines.forEach((l, i) => {
            if (!shares[i]) return;
            const t = takenOf(l);
            t.qty += shares[i];
            for (const [size, , q] of sizes ? sizes[i] : []) t.sizes.set(size, (t.sizes.get(size) || 0) + q);
            taken.set(`${l.materialId}:${l.colorIdx}`, t);
            adds.push({ l, qty: shares[i], sizes: sizes && sizes[i] });
          });
          if (shares.some((v) => v)) { what = what || w0; total += shares.reduce((a, b) => a + b, 0); }
        }
        if (!adds.length) throw badRequest("请填退库数");
        const touched = new Set();
        for (const { l, qty, sizes } of adds) {
          const cur = materials.lineBatches(l.materialId, l.colorIdx);
          const b = { date, bolts: null, picked: -qty, extraFee: null, po, ret: true, no, factory, ...(sizes ? { sizes: sizes.map(([s, sp, q]) => [s, sp, -q]) } : {}) };
          materials.setLineBatches(l.materialId, l.colorIdx, [...cur.batches, b]);
          touched.add(cur.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        oplog.add({ user, action: oldNo ? "改退库" : "退库", detail: `${no}：${what}${items.length > 1 ? " 等" : ""} ${round2(total)} ${unit}` });
        return this.slips(typeof body.contractId === "string" ? body.contractId : "");
      }, { each: true, why: "退回来的已经又出库了，先把那张出库改少或删掉" });
    },

    /** 删掉一张退库（库存跟着少，不能因此变负） */
    removeReturn(input, user) {
      const body = input || {};
      return this.noNewNegatives(() => {
        const no = typeof body.no === "string" ? body.no : "";
        this.dropReturn(no);
        oplog.add({ user, action: "删退库", detail: no });
        return this.slips(typeof body.contractId === "string" ? body.contractId : "");
      }, { each: true, why: "退回来的已经又出库了，先把那张出库改少或删掉" });
    },

    /** 把号是 no 的退库各批从物料行里拿掉，返回它记在哪张单（po） */
    dropReturn(no) {
      let po = "";
      const touched = new Set();
      for (const l of materials.batchLines()) {
        if (!no || !l.batches.some((b) => b.ret && b.no === no)) continue;
        po = l.batches.find((b) => b.ret && b.no === no).po || po;
        materials.setLineBatches(l.materialId, l.colorIdx, l.batches.filter((b) => !(b.ret && b.no === no)));
        touched.add(l.styleId);
      }
      if (!touched.size) throw notFound("这张退库没有了，刷新页面再试");
      for (const id of touched) repos.styles.bumpVersion(id);
      return po;
    },

    /**
     * 采购出库台账（照参考表：出库日期、合同号、业务员、供应商、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂）：
     * 不分货号，同一天同一张单同一批同一个工厂的同一种料加起来一行（按码的每码一行）；业务员 = 各货号的；按出库日期排；contractId 给了只要这个季节的
     */
    outboundLedger(contractId, f = {}) {
      const map = new Map();
      for (const x0 of this.outbound()) {
        if (!ledgerHit(x0, contractId, f)) continue; // 退库的数是负的，照样进
        for (const x of sizeRows(x0)) {
          const k = JSON.stringify([x.ret ? `ret${x.retNo}` : "", x.date, x.slipPo || x.srcId || "", x.rb, x.factory, x.kind, x.name, x.color, x.unit, p4(x.price)]);
          const m = map.get(k) || { date: x.date, no: x.slipPoNo || x.srcNo, fallback: x.slipSalesperson, sps: [], supplier: x.supplier, name: x.name, color: x.color,
            gsm: x.gsm, qty: 0, unit: x.unit, value: 0, priced: 0, factory: x.factory };
          m.qty += x.qty;
          m.sps.push(x.salesperson);
          if (x.price !== null && x.price !== undefined) { m.value += x.qty * x.price; m.priced += x.qty; }
          map.set(k, m);
        }
      }
      return [...map.values()].map(({ value, priced, sps, fallback, ...m }) => ({ ...m, salesperson: names(sps) || fallback, qty: round2(m.qty), price: priced ? value / priced : null }))
        .sort((a, b) => (!a.date) - (!b.date) || a.date.localeCompare(b.date) || String(a.no || "").localeCompare(String(b.no || ""), "zh-CN", { numeric: true }));
    },

    /**
     * 应付供应商：这个季节各供应商发出去的 × 单价，下面分各出库工厂。
     * 退库是工厂退回自己仓库，料没退给供应商，只回库存不减应付：从退回的工厂减掉，还没再发出的记在「退库未再发」；再发出去的算在新的工厂，不重复算
     */
    payables(contractId, f = {}) {
      const map = new Map();
      const add = (supplier, factory, v) => {
        const sup = map.get(supplier || "") || new Map();
        sup.set(factory || "", (sup.get(factory || "") || 0) + v);
        map.set(supplier || "", sup);
      };
      const { rows, items } = outboundRows();
      // shortcut: 同一种料既有退回来的又有从没发过的，再发出去先算从没发过的（合计不会超过入库金额）；要分清得记每次发的是哪一批
      // 每种料退库里还没再发出的占几成。不看校正（盘亏了照样要付），也不看被别的单「使用库存」用掉的（那边不算应付）
      const backOf = new Map(items.filter((it) => it.retQty > 0).map((it) => {
        const left = it.inQty + it.retQty - it.outs.reduce((t, o) => t + (o.use ? 0 : o.qty), 0);
        return [it.key, { rate: Math.min(1, Math.max(0, left / it.retQty)), price: it.price }];
      }));
      for (const x of rows) {
        if (x.use || !ledgerHit(x, contractId, f)) continue;
        add(x.supplier, x.factory, (x.qty || 0) * (Number(x.price) || 0)); // 就是出库金额；退库的 qty 是负的
        if (!x.ret) continue;
        for (const y of sizeRows(x)) {
          const b = backOf.get(keyOf(x.srcId, x.kind, y.name, x.color, x.unit));
          if (b) add(x.supplier, "退库未再发", -y.qty * b.rate * (Number(b.price) || 0));
        }
      }
      return [...map].map(([supplier, f]) => ({ supplier, factories: [...f].map(([factory, amount]) => ({ factory, amount: round2(amount) })).filter((y) => y.amount) }))
        .map((x) => ({ ...x, amount: round2(x.factories.reduce((t, y) => t + y.amount, 0)) })).filter((x) => x.factories.length)
        .sort((a, b) => zh(a.supplier, b.supplier));
    },

    /**
     * 采购出库页改一行（合进来的几批一起）：refs = [{ materialId, colorIdx, batch（第几批，从 1 起） }]；
     * qty = 这行的出库数，照各批现在的数（都是 0 就照带入的数）按比例分回各货号，按码的批次各码跟着按比例缩放；
     * 或者 sizes = {尺码: 数}：每码照各批这一码现在的数（都是 0 就照带入的数）分回去，各批出库数 = 各码相加。改了没点保存的标 open；
     * checked = true 是「保存」（只读），false 是「修正」（又能改）。refs 只有一批时还能改 bolts（匹数）、extraFee（附加费用），未校正照旧。
     * 动到的货号版本号 +1（开着那个货号的人保存时会提示刷新）
     */
    /**
     * 存了以后库存不能变成负的（或更负）：出库不能超过库存，入库不能改到比已出库的还少。整个算一遍、超了就整笔撤回。
     * 用了别的单剩的料（使用库存）的照旧可以欠，不拦；原来就是负的，只要不更负也不拦（让人慢慢改回来）。按码的整种料合起来算
     */
    /** 撤销入库前：这批入库带出的出库存过了（或后加了出库、退库）不让撤，先去出库页撤销 */
    assertNoOut(po, rb) {
      const hit = new Set();
      for (const l of materials.batchLines()) {
        l.batches.forEach((b, i) => {
          if (b.po === po && (b.rb || 0) === rb && !b.auto && !b.use && b.picked !== null && b.picked !== undefined) hit.add(`${l.materialId}:${l.colorIdx}:${i + 1}`);
        });
      }
      if (!hit.size) return;
      const nos = this.slips().filter((s) => s.rows.some((r) => r.refs.some((f) => hit.has(`${f.materialId}:${f.colorIdx}:${f.batch}`)))).map((s) => s.no).filter(Boolean);
      throw badRequest(`这批入库已经出库了，先去出库页撤销${nos.length ? ` ${nos.join("、")}` : "出库"}`);
    },

    noNewNegatives(fn, { vanish = true, each: byItem = false, view = null, why = "出库、撤销退库都不能超过库存" } = {}) {
      // 按码的几码合起来看（改总数各码按比例分，单独一码可能一时变负）
      const sums = () => {
        const m = new Map();
        for (const it of list()) {
          if (it.outs.some((o) => o.use)) continue;
          const k = JSON.stringify([it.poId, it.kind, it.baseName, it.color, it.unit]);
          const x = m.get(k) || { what: [it.poNo, it.baseName, it.color].filter(Boolean).join(" "), unit: it.unit, qty: 0, inQty: 0, outQty: 0 };
          x.qty += it.qty; x.inQty += it.inQty; x.outQty += it.outQty;
          m.set(k, x);
        }
        return m;
      };
      // 另按每一条（按码的每码、用过库存的也算）看：库存因此变成负的（或更负）就拦
      const each = () => new Map(list().map((it) => [it.key, { what: [it.poNo, it.name, it.color].filter(Boolean).join(" "), unit: it.unit, qty: it.qty, inQty: it.inQty, outQty: it.outQty }]));
      return db.tx(() => {
        // view：前后都换成拿来比的样子再算（算完换回去）
        const look = (f) => { if (view) view.on(); try { return f(); } finally { if (view) view.off(); } };
        const was = look(sums);
        const wasEach = byItem ? look(each) : null;
        const result = fn();
        const now = look(sums);
        for (const [k, x] of byItem ? look(each) : []) {
          const w = wasEach.get(k) || { qty: 0, inQty: 0, outQty: 0 };
          if (!(x.qty < -5e-3 && x.qty < w.qty - 5e-3)) continue;
          if (x.inQty < w.inQty - 5e-3) throw badRequest(`${x.what} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}，入库改少不能超过库存`);
          throw badRequest(`${x.what} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}，${why}`);
        }
        // 入库改成 0：这种料从库存里整个没了，出库跟着不算了，也要拦（整批撤销入库 vanish = false 照旧可以）
        for (const [k, w] of was) {
          if (vanish && !now.has(k) && w.outQty > 5e-3) throw badRequest(`${w.what} 已出库 ${round2(w.outQty)} ${w.unit}，入库不能少于这个数，先去改出库`);
        }
        for (const [k, x] of now) {
          const w = was.get(k);
          // 新冒出来的（刚入库、以前手填的出库这才算上）不拦：入库只会让库存变多
          if (!w || x.qty >= -5e-3 || x.qty >= w.qty - 5e-3) continue;
          if (x.inQty < w.inQty - 5e-3) throw badRequest(`${x.what} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}（已出库 ${round2(x.outQty)}），入库改少不能超过库存`);
          throw badRequest(`${x.what} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}，${why}`);
        }
        return result;
      });
    },

    setOut(input, user) {
      return this.noNewNegatives(() => this.setOutNow(input, user));
    },
    setOutNow(input, user) {
      const body = input || {};
      const refs = (Array.isArray(body.refs) ? body.refs : [body]).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      const lines = new Map();
      const cur = refs.map((ref) => {
        const k = JSON.stringify([ref.materialId, ref.colorIdx]);
        if (!lines.has(k)) lines.set(k, materials.lineBatches(ref.materialId, ref.colorIdx));
        const line = lines.get(k);
        const at = line && line.batches[ref.batch - 1];
        if (!at || (ref.tag && batchTag(at) !== ref.tag)) throw notFound("这批出库变了（可能刚撤销了使用库存），刷新页面再试");
        if (at.ret) throw badRequest("退库在退库那一行改");
        return { ref, line, b: line.batches[ref.batch - 1] };
      });
      let shares = null, sizes = null; // 各批新的出库数（null = 这批不动）、各码
      const toInt = cur.every((c) => roundsToInt(c.line));
      if (body.sizes !== undefined) {
        if (!body.sizes || typeof body.sizes !== "object") throw badRequest("出库数不对，刷新页面再试");
        const tpl = [];
        for (const c of cur) for (const [size, spec] of c.b.sizes || []) if (!tpl.some((x) => x[0] === size)) tpl.push([size, spec]);
        if (!tpl.length) throw badRequest("这一行不是按码出库的，刷新页面再试");
        sizes = cur.map(() => []);
        for (const [size] of tpl) {
          const qty = V.number(body.sizes[size], `${size} 出库数`, { max: 1e9 }) || 0;
          const has = cur.map((c) => (c.b.sizes || []).find((y) => y[0] === size));
          // 这一码只分给有这一码的批次：照现在的数，都是 0 照带入的数，再不行平分
          const w = [has.map((h) => (h ? Number(h[2]) || 0 : 0)), has.map((h, i) => (h ? Number(cur[i].b.ref) || 0 : 0)), has.map((h) => (h ? 1 : 0))]
            .find((a) => a.some((v) => v > 0));
          const sh = split(qty, w, toInt && Number.isInteger(qty));
          has.forEach((h, i) => { if (h) sizes[i].push([size, h[1], sh[i]]); });
        }
        shares = cur.map((c, i) => (c.b.sizes ? round2(sizes[i].reduce((t, y) => t + y[2], 0)) : null));
      } else if (body.qty !== undefined) {
        const qty = V.number(body.qty, "出库数", { max: 1e9 });
        if (qty === null) throw badRequest("请填出库数");
        const now = cur.map((c) => Number(c.b.picked) || 0);
        const weights = now.some((v) => v > 0) ? now : cur.map((c) => Number(c.b.ref) || 0);
        shares = cur.length === 1 ? [qty] : split(qty, weights, toInt && Number.isInteger(qty));
        // 按码的批次各码按原来的比例缩放
        sizes = cur.map((c, i) => {
          if (!c.b.sizes) return null;
          const sh = split(shares[i], c.b.sizes.map((y) => y[2]), roundsToInt(c.line) && Number.isInteger(shares[i]));
          return c.b.sizes.map(([size, spec], k) => [size, spec, sh[k]]);
        });
      }
      // 匹数、附加费用（出库展开里一批一格）：只改一批，数字 ≥ 0 或空，跟货号里存的校验一样
      const extra = {};
      if (body.bolts !== undefined) extra.bolts = V.number(body.bolts, "匹数");
      if (body.extraFee !== undefined) extra.extraFee = V.number(body.extraFee, "附加费用", { min: 0 });
      if (Object.keys(extra).length && refs.length !== 1) throw badRequest("出库不对，刷新页面再试");
      const before = round2(cur.reduce((t, c) => t + (Number(c.b.picked) || 0), 0));
      db.tx(() => {
        cur.forEach((c, i) => {
          const set = shares && shares[i] !== null;
          let next;
          if (!set && body.checked !== true && body.checked !== false) next = { ...c.b, ...extra }; // 没改数也没点按钮：未校正 / 未保存照旧
          else {
            const { auto: _a, open: _o, ...rest } = c.b;
            next = { ...rest, ...extra };
            if (set) next.picked = shares[i];
            if (set && sizes[i] && c.b.sizes) next.sizes = sizes[i];
            if (body.checked === false || (set && body.checked !== true)) next.open = true;
          }
          c.line.batches[c.ref.batch - 1] = next;
        });
        const touched = new Set();
        for (const [k, line] of lines) {
          const [materialId, colorIdx] = JSON.parse(k);
          materials.setLineBatches(materialId, colorIdx, line.batches);
          touched.add(line.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        if (shares) oplog.add({ user, action: "改出库数", detail: `${refs.length} 批：${before} → ${round2(cur.reduce((t, c) => t + (Number(c.line.batches[c.ref.batch - 1].picked) || 0), 0))}` });
      });
      return this.slips(typeof body.contractId === "string" ? body.contractId : "");
    },

    /** 采购出库页改一张出库单的日期：refs 是这张单里的各批 */
    setOutDate(input, user) {
      const body = input || {};
      const date = V.text(body.date, "出库日期", { max: 10 });
      if (date && !DATE_RE.test(date)) throw badRequest("出库日期格式不对");
      if (date > today()) throw badRequest("出库日期不能晚于今天");
      const refs = (Array.isArray(body.refs) ? body.refs : []).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      db.tx(() => {
        const touched = new Set();
        for (const ref of refs) {
          const cur = materials.lineBatches(ref.materialId, ref.colorIdx);
          if (!cur || !cur.batches[ref.batch - 1] || (ref.tag && batchTag(cur.batches[ref.batch - 1]) !== ref.tag)) continue;
          if (cur.batches[ref.batch - 1].ret) throw badRequest("退库在退库那一行改");
          materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.map((x, i) => (i === ref.batch - 1 ? { ...x, date } : x)));
          touched.add(cur.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        oplog.add({ user, action: "改出库日期", detail: `${refs.length} 批 → ${date || "空"}` });
      });
      return this.slips(typeof body.contractId === "string" ? body.contractId : "");
    },

    /** 校正（以前叫盘点）：填实际数（欠的是负数），在现在的库存上记一笔改前 → 改后 */
    fix(input, user) {
      const body = input || {};
      const cur = list().find((it) => it.key === body.key);
      if (!cur) throw notFound("找不到这条库存，刷新页面再试");
      const after = V.number(body.qty, "实际数量", { min: -1e9, max: 1e9 });
      if (after === null) throw badRequest("请填实际数量");
      if (Math.abs(after - cur.qty) < 5e-4) return list(); // 跟现在一样（或连点了两下）不记
      db.tx(() => {
        stock.addFix({ key: cur.key, before: cur.qty, after, userId: user.id });
        oplog.add({ user, action: "修改库存", detail: `${cur.poNo} ${[cur.name, cur.color].filter(Boolean).join(" ")}：${cur.qty} → ${after} ${cur.unit}` });
      });
      return list();
    },
  };
}

module.exports = { createStockService };
