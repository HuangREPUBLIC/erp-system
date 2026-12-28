"use strict";
// 库存管理：库存只认采购入库和出库；入库只算点过「保存」的行（照单带入、没保存的不算）。
//   一条库存 = 一张采购订单（合同号，追加单 ML001A 算在原单 ML001 下）里的一种料（类别 + 名称 + 颜色 + 单位）；
//   库存 = 入库实收 − 出库（货号「成本」里各批的出库数，来源默认是物料行自己的采购订单，可以改成别张的库存）± 校正；
//   金额 = 库存 × 入库均价。没挂采购订单的出库不进库存（采购出库页照样列出来）。
//   入库照采购订单带入、出库照入库带入（auto），有人核对改过的是「已校正」；两边都带上所在订单的季节、货号的业务员。
//   按码入库 / 出库的（sizes）每码一条库存，名称接规格（树脂拉链30cm），带 baseName / size / spec；老数据没按码的记在原名下。
//   冲（退回供应商，采购入库页）算负的入库，退库（工厂退回仓库，采购出库页）算负的出库：明细里各是一条负数，back / ret 标着。
//   分批入库的：入库 = 各批合计；每批照它带的出库是一张出库单（号尾跟入库单号一样 A、B…）。
// 校正（以前叫盘点）：填校正后的实际数，记改前改后（stock_fixes，item_key 是 [原单 id, 类别, 名称, 颜色, 单位]；以前按物料汇总的老记录不再算）。
const { badRequest, notFound } = require("../errors");
const V = require("../validation/fields");
const { KINDS, roundsToInt, split } = require("../../shared/calc");
const { zh, norm, round2, DATE_RE, today, names, lineKey, ledgerOrder } = require("../utils/values");
const { gsmText, sizeRows } = require("./purchase-orders.service");
const { slipNo, withBatch, rcNo } = require("../domain/slip-no");
/** 分行用的单价：去掉浮点尾巴（0.11999999999999998 = 0.12） */
const p4 = (v) => (v === null || v === undefined || v === "" ? null : Math.round(Number(v) * 1e4) / 1e4);

const KIND_ORDER = Object.keys(KINDS).filter((k) => k !== "labor");
const keyOf = (rootId, kind, name, color, unit) => JSON.stringify([rootId, kind, norm(name), norm(color), norm(unit)]);
/** 库存 key 里的原单 id；不是我们的 key 返回空 */
const rootInKey = (key) => { try { return String(JSON.parse(key)[0] || ""); } catch { return ""; } };
/** 一批出库是哪批：按第几批找，再对一下它是不是还是页面上那批（使用库存撤销了一批，后面的会往前挪） */
const batchTag = (b) => `${b.po || b.src || ""}:${b.rb || 0}:${b.use ? 1 : 0}${b.man ? `:${b.man}` : ""}`;
/** 采购出库台账：这个季节的，再照采购出库页上的筛选（业务员、出库工厂、供应商、状态、关键字） */
function ledgerHit(x, contractId, f) {
  const kw = String(f.kw || "").trim().toLowerCase();
  // 给了合同就只看合同，不看季节：别的季节用了它的库存，汇总页也列着
  return (f.po ? x.slipPo === f.po : !contractId || x.contractId === contractId || x.slipContractId === contractId)
    && (!f.sp || String(x.salesperson || "").split("、").includes(f.sp))
    && (!f.factory || x.factory === f.factory) && (!f.supplier || x.supplier === f.supplier)
    && (!f.status || (f.status !== "none" && (f.status === "open") !== !!x.checked))
    && (!kw || [x.slipNo, x.retNo, x.slipMain, x.slipPoNo, x.name, x.color].some((v) => String(v ?? "").toLowerCase().includes(kw)));
}
/** 一行里最靠前的货号（A-Z），出入库、库存都先按它排 */
function firstArt(list) {
  return (list || []).map((x) => x.artNo || "").filter(Boolean).sort((a, b) => zh(a, b))[0] || "";
}

/** 采购出库页传来的「哪一批」 */
function readRef(r) {
  const materialId = r && typeof r.materialId === "string" ? r.materialId : "";
  const colorIdx = r && r.colorIdx !== null && r.colorIdx !== undefined && r.colorIdx !== "" ? Number(r.colorIdx) : null;
  const batch = Number(r && r.batch);
  if (!materialId || (colorIdx !== null && !Number.isInteger(colorIdx)) || !Number.isInteger(batch) || batch < 1) {
    throw badRequest("出库不对，刷新页面再试");
  }
  return { materialId, colorIdx, batch, tag: r && typeof r.tag === "string" ? r.tag : null };
}
const readRefs = (body) => (Array.isArray(body.refs) ? body.refs : []).map(readRef);

/** 再出一批里的一种料：照页面上那一行（refs）分到各货号；qty 照各货号现在的数分，sizes 每码分 */
function planOut(body, rows) {
  const refs = readRefs(body);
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

function createStockService({ db, repos, purchaseOrders }) {
  const { stock, purchaseOrders: pos, materials, oplog } = repos;
  /** 一个季节要算哪几张原单：自己的，加上它的货号用了人家库存的；没给季节就是全部（undefined） */
  const rootsFor = (contractId) => (contractId ? pos.rootsUsedBy(contractId) : undefined);

  /**
   * 出库：每批一行（填了出库数的），来源换成原单 id；slipPo 是哪张入库单（照入库带的是那一张，追加单就是追加单自己；别的是来源原单），
   * rb 是那张单的第几批入库（别的算第一批）
   */
  function outRows(byId, rootOf, poIds) {
    const rows = [];
    // 照入库带的出库（自己加的也是）：没改过出库工厂就是入库那行的服装工厂，入库那行也没有才是货号的
    const rowKey = (x) => keyOf(x.styleId, x.kind, x.name, x.color, x.unit);
    const inRows = new Map(); // 一批入库 → 它的行（货号 + 料）
    const inFactory = (l, b) => {
      const rc = b.po && byId.has(b.po) ? byId.get(b.po).receipts[b.rb || 0] : null;
      if (!rc) return "";
      if (!inRows.has(rc)) inRows.set(rc, new Map(rc.rows.map((r) => [rowKey(r), r]).reverse())); // 倒过来：重了留第一行
      const r = inRows.get(rc).get(rowKey(l));
      return r ? r.factory : "";
    };
    for (const l of materials.batchLines(poIds)) {
      l.batches.forEach((b, i) => {
        if (b.picked === null || b.picked === undefined || (b.auto && !b.picked)) return; // 全冲掉了的那批（0）不列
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

  /**
   * 算一遍库存：list = 每条库存（照表头排好），outs = 出库每批一行，byId = 采购合同。
   * roots 给了只算这几张原单（连同追加单）的：一条库存只跟它自己那串合同有关，改一格不用把所有季节重算一遍；不给就是全部。
   * opened = { id, k }：这张合同第 k 批入库里点了「修正」还没再存的行也算（存入库前后比库存用，见 guard）
   */
  function build(roots, opened) {
    const byId = new Map((roots ? pos.chains(roots) : pos.listAll()).map((o) => [o.id, o]));
    const rootOf = (id) => {
      const o = id && byId.get(id);
      return o ? o.baseId || o.id : null;
    };
    const items = new Map();
    // y 是拆成每码的那行（sizeRows）：按码的条目带原名、尺码、规格，不按码的 size = null
    const itemOf = (key, root, y) => {
      if (!items.has(key)) {
        const o = byId.get(root), sized = !!y.size;
        items.set(key, {
          key, poId: root, poNo: o.poNo, contractId: o.contractId, contractNo: o.contractNo, salesperson: o.salesperson || "", supplier: o.supplier,
          kind: y.kind, name: norm(y.name), baseName: norm(sized ? y.baseName : y.name), size: sized ? y.size : null, spec: sized ? y.spec || "" : null,
          color: norm(y.color), unit: norm(y.unit),
          inQty: 0, inValue: 0, outQty: 0, retQty: 0, fixQty: 0, ins: [], outs: [], rets: [], fixes: [], sps: [], arts: [],
        });
      }
      return items.get(key);
    };
    // 库存管理里列这种料是哪几个货号的（点了跳过去）
    const addArt = (it, styleId, artNo) => { if (artNo && !it.arts.some((a) => a.artNo === artNo)) it.arts.push({ styleId: styleId || "", artNo }); };
    for (const o of byId.values()) {
      const root = rootOf(o.id);
      o.receipts.forEach((b, rb) => {
        const open = opened && opened.id === o.id && opened.k === rb;
        for (const r of b.rows.flatMap(sizeRows)) {
          if (!r.qty || !(r.checked || open)) continue; // 入库只认点过「保存」的行
          const it = itemOf(keyOf(root, r.kind, r.name, r.color, r.unit), root, r);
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
    // 冲：从入库里减，单价照那一行的；几个货号的合一条
    for (const o of byId.values()) {
      const root = rootOf(o.id);
      for (const b of purchaseOrders.countedBacks(o, opened && opened.id === o.id ? opened.k : undefined).backs) {
        for (const r of b.rows.flatMap(sizeRows)) {
          const it = items.get(keyOf(root, r.kind, r.name, r.color, r.unit));
          if (!it) continue;
          const amount = round2(r.qty * (Number(r.price) || 0));
          it.inQty -= r.qty;
          it.inValue -= r.qty * (Number(r.price) || 0);
          const hit = it.ins.find((x) => x.back && x.no === b.no);
          if (hit) Object.assign(hit, { qty: round2(hit.qty - r.qty), amount: round2(hit.amount - amount) });
          else it.ins.push({ poId: o.id, poNo: o.poNo, no: b.no, date: b.date, qty: -r.qty, price: r.price, amount: -amount, checked: true, back: true });
        }
      }
    }
    // 出库只认有入库的：没点过「保存」入库的料，库存里没有它，出库页也不列（货号里的领料数照存）。
    // 使用库存的例外：货号里已经按它少订了，来源的入库撤销了也照列，库存记成负的（欠），不能悄悄没了
    const has = ({ x, key }) => x.use || items.has(key);
    const parts = outRows(byId, rootOf, roots && [...byId.keys()]).filter((x) => x.srcId)
      .map((x) => sizeRows(x).map((y) => ({ x, y, key: keyOf(x.srcId, x.kind, y.name, x.color, x.unit) }))).filter((l) => l.some(has));
    for (const p of parts.flat()) {
      if (!has(p)) continue;
      const { x, y, key } = p, it = itemOf(key, x.srcId, y);
      if (x.ret) { // 退库（出库数记负的）：一张退库单几个货号的合一条
        it.retQty -= y.qty;
        const hit = it.rets.find((r) => r.no === x.retNo);
        if (hit) hit.qty = round2(hit.qty + y.qty);
        else it.rets.push({ date: x.date, no: x.retNo, factory: x.factory, contractId: x.contractId, contractNo: x.contractNo, qty: y.qty, ret: true });
        continue;
      }
      // 照这批入库自动带的，那一行入库点了修改：入库存了会跟着变，不拦入库改少（别的货号的那行存着，它的出库照算）
      if (opened && x.auto && x.slipPo === opened.id && x.rb === opened.k
        && openRow(byId.get(opened.id).receipts[opened.k], x, (r) => r.styleId === undefined || r.styleId === x.styleId)) continue;
      it.outQty += y.qty;
      addArt(it, x.styleId, x.artNo);
      it.outs.push({
        date: x.date, contractId: x.contractId, contractNo: x.contractNo, salesperson: x.salesperson, styleId: x.styleId, artNo: x.artNo,
        factory: x.factory, batch: x.batch, qty: y.qty, checked: x.checked, use: x.use, auto: x.auto,
      });
    }
    for (const f of stock.fixes()) {
      const it = items.get(f.key); // 入库撤销了 / 清掉了：只剩校正记录的不凭空变出一条库存；老的按物料汇总的 key 也对不上
      if (!it) continue;
      it.fixQty += f.after - f.before;
      it.fixes.push(f);
    }
    const art = new Map(); // 照表头从左往右排：季节、合同号、货号
    const list = [...items.values()].map(({ inValue, fixQty, retQty, rets, sps, ...it }) => {
      const price = round2(it.inQty) > 0 ? inValue / it.inQty : null;
      const qty = round2(it.inQty - it.outQty + retQty + fixQty);
      const row = {
        ...it, salesperson: names(sps) || it.salesperson, inQty: round2(it.inQty), outQty: round2(it.outQty - retQty), outs: [...it.outs, ...rets], qty, price, amount: price === null ? null : round2(qty * price),
        unchecked: it.ins.some((x) => !x.checked) || it.outs.some((x) => !x.checked),
        rets: [], retQty: 0, // 还没刷新的老页面用的
      };
      art.set(row, firstArt(it.arts));
      return row;
    }).sort((a, b) => zh(a.contractNo, b.contractNo) || zh(a.poNo, b.poNo) || zh(art.get(a), art.get(b))
      || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color) || zh(a.unit, b.unit));
    return { list, outs: parts.map((l) => l[0].x), byId };
  }

  /** 这批入库里有没有这种料、点了修改还没再存的行 */
  const openRow = (b, x, also = () => true) => b.rows.some((r) => !r.checked && r.qty && r.kind === x.kind && norm(r.name) === norm(x.name)
    && norm(r.color) === norm(x.color) && norm(r.unit) === norm(x.unit) && also(r));
  /** 现在先不算的冲（入库点了修改，剩下的不够冲）是哪几种料：跟 totals 的 key 一样 */
  const idleBacks = ({ byId }) => new Set([...byId.values()].flatMap((o) => {
    const on = new Set(purchaseOrders.countedBacks(o).backs.flatMap((b) => b.rows));
    return o.backs.flatMap((b) => b.rows).filter((r) => !on.has(r)).map((r) => keyOf(o.baseId || o.id, r.kind, r.name, r.color, r.unit));
  }));

  /** 一张出库单（第几批入库 + 工厂 + 自己加的第几次）在 outNos 里的键 */
  const outKeyOf = (x) => `${x.rb}\n${x.factory}\n${x.man || 0}`;
  /**
   * 出库单号：一张合同的出库单不管发哪个工厂，按先后接 A、B、C…（出FW2728ML064A、B），第一次列出来时排，以后不变；outNos = { 键: 第几个（从 0 起）}。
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

  /** 出库每批一行，带来源采购合同号、单价（来源库存的入库均价，没入库的用物料行单价）、金额、出库单号、入库单号；now = build() 给的 */
  function outboundRows({ list: items, outs, byId }) {
    const priceOf = new Map(items.map((it) => [it.key, it.price]));
    assignOutNos(outs, byId);
    return outs.map((x) => {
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
  }

  /** 同一种料按码的几码合起来：还剩多少（qty、各码 sizes）、入库、出库（减掉退库）、出库页动过多少（sent：存过的出库、退库；照入库自动带的不算）、存过的出库（out）、有没有入库（got）、别的合同用过没有（use） */
  function totals(list) {
    const m = new Map();
    for (const it of list) {
      const k = keyOf(it.poId, it.kind, it.baseName, it.color, it.unit);
      const x = m.get(k) || { what: [it.poNo, it.baseName, it.color].filter(Boolean).join(" "), unit: it.unit, qty: 0, inQty: 0, outQty: 0, sent: 0, out: 0, got: false, use: false, sizes: [] };
      x.qty += it.qty; x.inQty += it.inQty; x.outQty += it.outQty;
      if (it.ins.some((i) => !i.back)) x.got = true;
      for (const o of it.outs) { if (o.use) x.use = true; else if (o.ret || !o.auto) x.sent += Math.abs(o.qty); if (!o.ret && !o.auto) x.out += o.qty; }
      if (it.size) x.sizes.push([it.size, it.spec, round2(Math.max(0, it.qty))]);
      m.set(k, x);
    }
    return m;
  }

  /**
   * 出库单（采购出库页、导出）：一批入库发到一个工厂是一张（po + rb + factory；出库单号、入库单号），同一种料几个货号的合成一行：
   * refs 是合进来的各批，parts 是这几批各一条（货号、色组、出库数、匹数、附加费用），sizes 是各批按码相加（都没按码是 null），
   * refSizes 是那批入库这几个货号这种料的各码实收（没按码入库是 null）；left / leftSizes = 这种料现在的库存（「＋ 出库」默认填这个）；
   * 业务员 = 里面各货号的；日期 = 里面最晚的那天；日子近的在前。contractId 给了只要这个季节的（入库单或货号在这个季节）
   */
  function slipsOf(now, contractId) {
    const { byId } = now;
    const colors = new Map(); // 货号 id → 色组
    const colorName = (styleId, idx) => {
      if (idx === null || idx === undefined) return "";
      if (!colors.has(styleId)) colors.set(styleId, repos.styles.colors(styleId));
      return (colors.get(styleId).find((c) => c.idx === idx) || {}).name || "";
    };
    const map = new Map();
    for (const x0 of outboundRows(now)) {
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
    const has = totals(now.list);
    const root = (id) => (byId.has(id) && byId.get(id).baseId) || id; // 追加单的库存记在原单上
    return [...map.values()].filter((s) => !contractId || s.seasons.has(contractId)).map(({ seasons: _s, sps, rows, ...s }) => ({
      ...s, salesperson: names(sps) || s.salesperson,
      rows: [...rows.values()].map(({ value, priced, refOk, styleIds, mixed, ...r }) => {
        const price = priced ? value / priced : null, t = has.get(keyOf(root(s.po), r.kind, r.name, r.color, r.unit)), left = s.ret || (t && t.use) ? null : t;
        return { ...r, left: left ? round2(Math.max(0, left.qty)) : null, leftSizes: left && left.sizes.length ? left.sizes : null, qty: round2(r.qty), ref: refOk ? round2(r.ref) : null, price, amount: price === null ? null : round2(r.qty * price),
          sizes: !mixed && r.sizes && r.sizes.map(([size, spec, q]) => [size, spec, round2(q)]), refSizes: s.ret ? null : refSizesOf(s, r, styleIds) };
      }).sort((a, b) => zh(firstArt(a.parts), firstArt(b.parts)) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color)),
    })).sort((a, b) => (!a.date) - (!b.date) || b.date.localeCompare(a.date) || zh(a.no, b.no));
  }

  const seasonOf = (body) => (typeof body.contractId === "string" ? body.contractId : "");
  /** 存完回给页面的：只有动到的这几张合同（pos）的出库单，页面换掉这几张的就行 */
  const reply = (now, body) => ({ pos: [...now.byId.keys()], slips: slipsOf(now, seasonOf(body)) });
  /** 库存；contractId 给了只要这个季节的 */
  const listOf = (contractId) => build(rootsFor(contractId)).list.filter((it) => !contractId || it.contractId === contractId);

  /* ---------- 改出库 ---------- */

  /** 页面传来的 refs 说的各批（同一条物料行只读一次）：[{ ref, line, b }]；页面上的已经旧了、是退库的不让改 */
  function batchesAt(refs) {
    const lines = new Map();
    return refs.map((ref) => {
      const k = lineKey(ref.materialId, ref.colorIdx);
      if (!lines.has(k)) lines.set(k, materials.lineBatches(ref.materialId, ref.colorIdx));
      const line = lines.get(k), b = line && line.batches[ref.batch - 1];
      if (!b || (ref.tag && batchTag(b) !== ref.tag)) throw notFound("这批出库变了，刷新页面再试");
      if (b.ret) throw badRequest("退库在退库那一张改");
      return { ref, line, b };
    });
  }
  /** 写回动过的物料行，货号版本号 +1（开着那个货号的人保存时会提示刷新） */
  function saveLines(lines) {
    for (const l of lines) materials.setLineBatches(l.materialId, l.colorIdx, l.batches);
    for (const id of new Set(lines.map((l) => l.styleId))) repos.styles.bumpVersion(id);
  }
  /** 给物料行接上新的出库批次：adds = [[哪条物料行, 批次]] */
  function addBatches(adds) {
    const lines = new Map();
    for (const [{ materialId, colorIdx }, b] of adds) {
      const k = lineKey(materialId, colorIdx);
      if (!lines.has(k)) lines.set(k, materials.lineBatches(materialId, colorIdx));
      lines.get(k).batches.push(b);
    }
    saveLines([...lines.values()]);
  }
  /** 这些批从哪几张原单出的（库存记在那几张上） */
  const rootsOf = (batches) => [...new Set(batches.map((b) => b.src || b.po || b.poId))].map((id) => id && pos.rootOf(id)).filter(Boolean);
  /** 这几条物料行上所有批的原单：删一批后面的都挪一位，页面上别的合同的单要一起换新的；一条料换过合同的也得合起来看收到多少 */
  const rootsAt = (cur) => rootsOf(cur.flatMap(({ line }) => line.batches.map((b) => ({ ...b, poId: line.poId }))));

  /** 冲过的合同：出库、退库动了，冲落在哪（没保存的出库少带多少、退库里冲掉多少）要重算 */
  const follow = (roots) => purchaseOrders.resyncOut(roots.filter((id) => pos.chain(id).some((o) => o.backs.length)));

  /**
   * 存了以后库存不能变成负的（或更负）：出库不能超过库存，入库不能改到比已出库的还少。存之前、之后各算一遍，超了就整笔撤回；返回存之后的库存。
   * 用了别的单剩的料（使用库存）的照旧可以欠，不拦；原来就是负的，只要不更负也不拦（让人慢慢改回来）。按码的整种料合起来算。
   * roots = 这次动到的原单；each = 每码、用过库存的料也单独看；vanish = 入库改没了、出库还在的也拦；opened 见 build；
   * why / less = 出库多了、入库少了各怎么说；fn(存之前的库存)
   */
  function guard(roots, fn, { vanish = true, each = false, opened, why = "出库、撤销退库都不能超过库存", less = "入库改少不能超过库存" } = {}) {
    return db.tx(() => {
      const before = build(roots, opened);
      fn(before);
      follow(roots);
      const after = build(roots, opened);
      if (each) {
        const was = new Map(before.list.map((it) => [it.key, it]));
        for (const x of after.list) {
          const w = was.get(x.key) || { qty: 0, inQty: 0 };
          if (!(x.qty < -5e-3 && x.qty < w.qty - 5e-3)) continue;
          throw badRequest(`${[x.poNo, x.name, x.color].filter(Boolean).join(" ")} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}，${x.inQty < w.inQty - 5e-3 ? less : why}`);
        }
      }
      const was = totals(before.list), now = totals(after.list);
      // 入库改成 0：这种料从库存里整个没了，出库跟着不算了，也要拦（整批撤销入库 vanish = false 照旧可以）
      for (const [k, w] of was) {
        if (vanish && w.got && !(now.has(k) && now.get(k).got) && w.sent > 5e-3) throw badRequest(`${w.what} 已经出库（或退库）过，入库不能改没了，先去出库页撤销`);
      }
      // 冲先不算的时候，出库会多带出已经退给供应商的：这时候存了，等入库再存就成负的
      for (const k of opened ? [] : idleBacks(after)) {
        const x = now.get(k);
        if (x && x.out > ((was.get(k) || {}).out || 0) + 5e-3) throw badRequest(`${x.what} 冲过，入库点了修改还没保存，先去采购入库保存`);
      }
      for (const [k, x] of now) {
        const w = was.get(k);
        // 新冒出来的（刚入库、以前手填的出库这才算上）不拦：入库只会让库存变多；用过库存的可以欠
        if (!w || x.use || x.qty >= -5e-3 || x.qty >= w.qty - 5e-3) continue;
        const left = `${x.what} 库存只剩 ${round2(Math.max(0, w.qty))} ${x.unit}`;
        throw badRequest(x.inQty < w.inQty - 5e-3 ? `${left}（已出库 ${round2(x.outQty)}），${less}` : `${left}，${why}`);
      }
      return after;
    });
  }

  /** 这个工厂其实是这张合同的供应商（自己不是收料的服装工厂）：出给它就是退回供应商 */
  const isSupplier = (o, factory) => !!o && !!norm(factory) && norm(o.supplier) === norm(factory)
    && !o.receipts.some((b) => b.rows.some((r) => norm(r.factory) === norm(factory)));

  /**
   * 「＋ 出库」出给供应商自己：记成冲（退回供应商），入库、应付、成本一起减，不算普通出库。返回冲的号；不是供应商返回 null，照旧出库。
   * 出库页按料合着填，照各货号现在的数分开，落到各货号的入库行上
   */
  function outToSupplier(items, factory, date, { outs, byId }, user) {
    const plans = items.map((it) => planOut(it || {}, outs)).filter((pl) => pl.shares.some((v) => v));
    const po = plans.length ? plans[0].tpl[0].slipPo : "";
    if (!isSupplier(byId.get(po), factory)) return null;
    if (plans.some((pl) => pl.tpl.some((x) => x.slipPo !== po))) throw badRequest("出库不对，刷新页面再试");
    const { rows } = purchaseOrders.receipt(po), want = new Map();
    for (const { tpl, shares, sizes } of plans) tpl.forEach((x, i) => {
      if (!shares[i]) return;
      const r = rows.find((y) => y.got.qty > 0 && y.styleId === x.styleId && keyOf("", y.kind, y.name, y.color, y.unit) === keyOf("", x.kind, x.name, x.color, x.unit));
      if (!r) throw badRequest(`${[x.artNo, x.name, x.color].filter(Boolean).join(" ")} 没有入过库，不能退给供应商`);
      const w = want.get(r.key) || { key: r.key, qty: 0, sizes: {} };
      w.qty = round2(w.qty + shares[i]);
      for (const [size, , q] of sizes[i] || []) w.sizes[size] = round2((w.sizes[size] || 0) + q);
      want.set(r.key, w);
    });
    return purchaseOrders.saveBack(po, { date, items: [...want.values()] }, user).back;
  }

  /** 出库 / 退库的日期：不填是今天，不能是以后 */
  function pastDate(value, label, empty = today()) {
    const date = V.text(value, label, { max: 10 }) || empty;
    if (date && !DATE_RE.test(date)) throw badRequest(`${label}格式不对`);
    if (date > today()) throw badRequest(`${label}不能晚于今天`);
    if (date && date < "2000") throw badRequest(`${label}不对`);
    return date;
  }

  /** 号是 no 的退库记在哪几条物料行上 */
  const returnLines = (no) => (no ? materials.linesWith(`"no":${JSON.stringify(no)}`).filter((l) => l.batches.some((b) => b.ret && b.no === no)) : []);
  const returnRoots = (lines) => rootsAt(lines.map((line) => ({ line })));
  /** 把号是 no 的退库各批从物料行里拿掉，返回它记在哪张单；now = 现在的库存：有料的入库点了修改没再存，页面上这张退库是不全的，先不让动 */
  function dropReturn(lines, no, { outs, byId }) {
    if (!lines.length) throw notFound("这张退库没有了，刷新页面再试");
    const hit = (b) => b.ret && b.no === no;
    const seen = new Set(outs.filter((x) => x.ret && x.retNo === no).map((x) => lineKey(x.materialId, x.colorIdx)));
    const lost = new Set(lines.map((l) => lineKey(l.materialId, l.colorIdx)).filter((k) => !seen.has(k)));
    if (lost.size && materials.batchLines([...byId.keys()]).some((l) => lost.has(lineKey(l.materialId, l.colorIdx)) && [...byId.values()].some((o) => o.receipts.some((b) => openRow(b, l))))) throw badRequest("这张退库里有料的入库还没保存，先去采购入库保存");
    const { po } = lines[lines.length - 1].batches.find(hit);
    saveLines(lines.map((l) => ({ ...l, batches: l.batches.filter((b) => !hit(b)) })));
    return po || "";
  }
  /** 退回来的已经又出库了，撤销、改少就会不够 */
  const RETURN = { each: true, why: "退回来的已经又出库了（或者冲掉了），先把那张出库改少、撤销冲" };

  return {
    guard,

    /** 库存管理（contractId 给了只要这个季节的）、库存汇总 */
    list: listOf,

    /** 库存提示用：库存大于 0 的（物料页、采购订单页、出库选来源），再带上全部原单的编号（出库来源显示单号） */
    available() {
      const { list: items, byId } = build();
      return {
        items: items.filter((it) => it.qty > 1e-9)
          .map(({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price }) => ({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price })),
        orders: [...byId.values()].filter((o) => !o.baseId).map((o) => ({ id: o.id, poNo: o.poNo, contractNo: o.contractNo })),
      };
    },

    /** 采购出库：每批一行，字段见 outboundRows */
    outbound: (contractId) => outboundRows(build(rootsFor(contractId))),

    /** 出库单，字段见 slipsOf */
    slips: (contractId) => slipsOf(build(rootsFor(contractId)), contractId),

    /** 导出一张出库单 / 退库单用：采购合同 po（或退库单 no）那串合同的全部出库单 */
    slipsAt: ({ po, no }) => slipsOf(build(no ? returnRoots(returnLines(no)) : rootsOf([{ po }]))),

    /**
     * 采购出库台账（照参考表：出库日期、合同号、业务员、供应商、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂）：
     * 不分货号，同一天同一张单同一批同一个工厂的同一种料加起来一行（按码的每码一行）；业务员 = 各货号的；按出库日期、合同号排，同一天同一张合同的同名同色排在一起（导出好小计）；contractId 给了只要这个季节的
     */
    outboundLedger(contractId, f = {}) {
      const map = new Map();
      for (const x0 of outboundRows(build(f.po ? rootsOf([{ po: f.po }]) : rootsFor(contractId)))) {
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
      return ledgerOrder([...map.values()].map(({ value, priced, sps, fallback, ...m }) => ({ ...m, salesperson: names(sps) || fallback, qty: round2(m.qty), price: priced ? value / priced : null })));
    },

    /** 撤销入库前：这批入库带出的出库存过了（或后加了出库、退库）不让撤，先去出库页撤销 */
    assertNoOut(po, rb) {
      const hit = new Set();
      for (const l of materials.linesWith(`"po":${JSON.stringify(po)}`)) {
        l.batches.forEach((b, i) => {
          if (b.po === po && (b.rb || 0) === rb && !b.auto && !b.use && b.picked !== null && b.picked !== undefined) hit.add(`${lineKey(l.materialId, l.colorIdx)}:${i + 1}`);
        });
      }
      if (!hit.size) return;
      const nos = this.slipsAt({ po }).filter((s) => s.rows.some((r) => r.refs.some((f) => hit.has(`${lineKey(f.materialId, f.colorIdx)}:${f.batch}`)))).map((s) => s.no).filter(Boolean);
      throw badRequest(`这批入库已经出库了，先去出库页撤销${nos.length ? ` ${nos.join("、")}` : "出库"}`);
    },

    /**
     * 采购出库页改一行（合进来的几批一起）：refs = [{ materialId, colorIdx, batch（第几批，从 1 起） }]；
     * qty = 这行的出库数，照各批现在的数（都是 0 就照带入的数）按比例分回各货号，按码的批次各码跟着按比例缩放；
     * 或者 sizes = {尺码: 数}：每码照各批这一码现在的数（都是 0 就照带入的数）分回去，各批出库数 = 各码相加。改了没点保存的标 open；
     * checked = true 是「保存」（只读），false 是「修正」（又能改）。refs 只有一批时还能改 bolts（匹数）、extraFee（附加费用），未校正照旧。
     */
    setOut(input, user) {
      const body = input || {};
      const refs = (Array.isArray(body.refs) ? body.refs : [body]).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      const cur = batchesAt(refs);
      let shares = null, sizes = null; // 各批新的出库数（null = 这批不动）、各码
      const toInt = cur.every((c) => roundsToInt(c.line));
      if (body.sizes !== undefined) {
        if (!body.sizes || typeof body.sizes !== "object") throw badRequest("出库数不对，刷新页面再试");
        const tpl = [];
        for (const c of cur) for (const [size, spec] of c.b.sizes || []) if (!tpl.some((x) => x[0] === size)) tpl.push([size, spec]);
        if (!tpl.length) throw badRequest("这一行不是按码出库的，刷新页面再试");
        sizes = cur.map(() => []);
        for (const [size] of tpl) {
          const has = cur.map((c) => (c.b.sizes || []).find((y) => y[0] === size));
          const qty = (Object.hasOwn(body.sizes, size) ? V.number(body.sizes[size], `${size} 出库数`, { max: 1e9 }) : round2(has.reduce((t, h) => t + (h ? Number(h[2]) || 0 : 0), 0))) || 0; // 没传的码照旧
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
      const picked = () => round2(cur.reduce((t, { ref, line }) => t + (Number(line.batches[ref.batch - 1].picked) || 0), 0));
      const now = guard(rootsAt(cur), () => {
        const before = picked();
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
        saveLines([...new Set(cur.map((c) => c.line))]);
        if (shares) oplog.add({ user, action: "改出库数", detail: `${refs.length} 批：${before} → ${picked()}` });
      });
      return reply(now, body);
    },

    /** 采购出库页改一张出库单的日期、出库工厂（空着 = 回到货号的服装工厂）：refs 是这张单里的各批 */
    setOutDate(input, user) {
      const body = input || {}, date = pastDate(body.date, "出库日期", "");
      return this.patchOut(body, (b) => ({ ...b, date }), (n) => oplog.add({ user, action: "改出库日期", detail: `${n} 批 → ${date || "空"}` }));
    },
    setOutFactory(input, user) {
      const body = input || {}, factory = V.text(body.factory, "出库工厂", { max: 50 });
      for (const { b } of factory ? batchesAt(readRefs(body)) : []) {
        if (b.po && isSupplier(pos.byId(b.po), factory)) throw badRequest(`${factory}是供应商，不能改成出库工厂；退给供应商请用「＋ 出库」开一张，入库和应付会一起减`);
      }
      return this.patchOut(body, ({ factory: _f, ...b }) => ({ ...b, ...(factory ? { factory } : {}) }),
        (n) => oplog.add({ user, action: "改出库工厂", detail: `${n} 批 → ${factory || "货号的服装工厂"}` }));
    },
    patchOut(body, change, log) {
      const refs = readRefs(body);
      if (!refs.length) throw badRequest("没有要改的出库");
      const cur = batchesAt(refs);
      db.tx(() => {
        for (const { ref, line } of cur) line.batches[ref.batch - 1] = change(line.batches[ref.batch - 1]);
        saveLines([...new Set(cur.map((c) => c.line))]);
        log(refs.length);
      });
      return reply(build(rootsAt(cur)), body);
    },

    /**
     * 采购出库页自己加一批（不跟入库）：照出库单上一行（refs = 合进来的各批）再出一次，同一批入库、同一种料、同几个货号。
     * 一次可以出几种料（items），合成一张出库单。qty（或按码 sizes）按那几批现在的出库数分到各货号；出库工厂、日期自己填。
     * 号 = 那批的号 + -2、-3…；出了不能超过库存（每码、用过库存的料都单独看）。工厂填的是供应商自己：记成冲，返回带 back = 冲的号
     */
    addOut(input, user) {
      const body = input || {};
      const items = Array.isArray(body.items) ? body.items : [body];
      if (!items.length || items.length > 200) throw badRequest("没有要出库的料");
      const factory = V.text(body.factory, "出库工厂", { max: 50 });
      const date = pastDate(body.date, "出库日期");
      const roots = rootsAt(batchesAt(items.flatMap((it) => readRefs(it || {}))));
      const back = factory && outToSupplier(items, factory, date, build(roots), user);
      if (back) return { ...reply(build(roots), body), back };
      const now = guard(roots, ({ outs }) => {
        const plans = items.map((it) => planOut(it || {}, outs)).filter((pl) => pl.shares.some((v) => v));
        if (!plans.length) throw badRequest("请填出库数");
        const { slipPo: po, rb } = plans[0].tpl[0];
        if (!po || plans.some((pl) => pl.tpl.some((x) => x.slipPo !== po || x.rb !== rb))) throw badRequest("出库不对，刷新页面再试");
        // 同一天发同一个工厂、这几种料还没在上面的：并进那张（一种一种加也合成一张单）
        const lineIds = new Set(plans.flatMap((pl) => pl.tpl.map((x) => lineKey(x.materialId, x.colorIdx))));
        const same = outs.filter((y) => y.man && !y.ret && y.slipPo === po && y.rb === rb);
        const join = factory && [...new Set(same.map((y) => y.man))].find((m) => same.filter((y) => y.man === m)
          .every((y) => y.factory === factory && y.date === date && !lineIds.has(lineKey(y.materialId, y.colorIdx))));
        // 号尾：这批入库已经加过几次就接着往后（-2、-3…）；从所有物料行的批次里找（库存里看不到的也算，免得号重了两张单并成一张）
        const man = join || Math.max(1, ...materials.linesWith(`"po":${JSON.stringify(po)}`).flatMap((l) => l.batches).filter((b) => b.man && b.po === po && (b.rb || 0) === rb).map((b) => b.man)) + 1;
        const adds = plans.flatMap(({ tpl, shares, sizes }) => tpl.map((x, i) => [x, { date, bolts: null, picked: shares[i], extraFee: null, po, ...(rb ? { rb } : {}), man,
          ...(factory ? { factory } : {}), ...(sizes[i] ? { sizes: sizes[i].filter((y) => y[2]) } : {}) }])).filter(([, b]) => b.picked);
        addBatches(adds);
        oplog.add({ user, action: "加一批出库", detail: `${round2(adds.reduce((t, [, b]) => t + b.picked, 0))} → ${factory || "货号的服装工厂"}` });
      }, { each: true });
      return reply(now, body);
    },

    /**
     * 撤销一张出库单：refs 是这张单里的各批。自己加的整批删掉；照入库带的回到没保存（数照入库带出的）；这张单退过库的先撤销退库。
     * 不查库存：回到照入库带出的数，别处又用了这批库存的会显示成负的（撤销入库前反正要先撤出库）
     */
    removeOut(input, user) {
      const body = input || {};
      const refs = readRefs(body);
      if (!refs.length) throw badRequest("没有要撤销的出库");
      const cur = batchesAt(refs), roots = rootsAt(cur);
      const now = build(roots), slips = slipsOf(now);
      const key = (f) => `${lineKey(f.materialId, f.colorIdx)}:${f.batch}`;
      const mine = new Set(refs.map(key));
      const slip = slips.find((s) => !s.ret && s.rows.some((r) => r.refs.some((f) => mine.has(key(f)))));
      // 撤了以后这个工厂收到的（每条物料行）不能少于它退回来的；自己加的、老数据手填的整批没了，照入库带的回到入库数
      // shortcut: 只按合计比，不按码比；按码退的出了问题再按码查
      const got = new Map(refs.map((f) => [lineKey(f.materialId, f.colorIdx), 0]));
      for (const x of slip ? now.outs : []) {
        const k = lineKey(x.materialId, x.colorIdx);
        if (!got.has(k) || x.factory !== slip.factory || x.use) continue;
        const gone = !x.ret && mine.has(key(x)) && !x.auto;
        got.set(k, got.get(k) + (!gone ? x.qty : x.man || !x.inPo || x.ref === null ? 0 : x.ref));
      }
      if ([...got.values()].some((q) => q < -1e-9)) {
        const rets = slips.filter((s) => s.ret && s.po === slip.po && s.factory === slip.factory).map((s) => s.no);
        throw badRequest(`撤了以后${slip.factory || "这个工厂"}收到的比退回来的少，先撤销退库 ${rets.join("、")}`);
      }
      const again = new Set(); // 要照入库重新带出库的单
      db.tx(() => {
        const drop = new Set();
        for (const { ref, line, b } of cur) {
          if (b.man) drop.add(b);
          else if (b.auto || b.use) continue; // 没保存的、使用库存的（货号已经按它少订了）不动
          else if (b.po) { // 照入库带的：回到没保存，下面照入库重算数
            const { open: _o, ...rest } = b;
            line.batches[ref.batch - 1] = { ...rest, auto: true };
            again.add(b.po);
          } else if (!b.src) { // 老数据手填的（那张单第一批入库的出库）：删掉，照入库重新带
            drop.add(b);
            if (slip) again.add(slip.po);
          }
        }
        const lines = [...new Set(cur.map((c) => c.line))];
        for (const l of lines) l.batches = l.batches.filter((b) => !drop.has(b));
        saveLines(lines);
        if (again.size) purchaseOrders.resyncOut([...again]);
        follow(roots);
        oplog.add({ user, action: "撤销出库", detail: `${refs.length} 批` });
      });
      return reply(build(roots), body);
    },

    /**
     * 退库（服装工厂把料退回仓库，库存加）：记在物料行的出库批次里（ret，出库数记负的；货号的实发、成本不减，见 calc 的 backQty），一条物料行一批；
     * items 是几种料（各自 refs = 出库单上那一行，合进来的各批，只认物料行；qty 或 sizes），合成一张退库单；只一种的直接给 refs。号 = 退 + 合同的号（去掉「出」，不带字母）+ -1、-2…（一张合同接着排）；
     * 一个工厂退的不能超过它收到的（发给它的 − 它退过的），按码的要按码填、每码各算，按各物料行收到的分。
     * no 给了是改那一张退库（先删掉，号照旧）
     */
    saveReturn(input, user) {
      const body = input || {};
      const factory = V.text(body.factory, "退库工厂", { max: 50 });
      if (!factory) throw badRequest("请填退库工厂");
      const date = pastDate(body.date, "退库日期");
      const items = (Array.isArray(body.items) ? body.items : [body]).map((it) => ({ ...it, refs: readRefs(it || {}) }));
      if (!items.length || items.length > 200 || items.some((it) => !it.refs.length)) throw badRequest("没有要退的料");
      const oldNo = typeof body.no === "string" ? body.no : "", old = returnLines(oldNo);
      if (oldNo && !old.length) throw notFound("这张退库没有了，刷新页面再试");
      const roots = [...new Set([...returnRoots(old), ...rootsOf(items.flatMap((it) => it.refs).flatMap((r) => {
        const line = materials.lineBatches(r.materialId, r.colorIdx);
        return line ? line.batches.map((b) => ({ ...b, poId: line.poId })) : [];
      }))])];
      const now = guard(roots, (before) => {
        let po = oldNo ? dropReturn(old, oldNo, before) : "", no = oldNo;
        const { outs, byId } = oldNo ? build(roots) : before;
        if (!oldNo) {
          const r0 = items[0].refs[0];
          const src = outs.find((x) => !x.ret && x.materialId === r0.materialId && x.colorIdx === r0.colorIdx && x.batch === r0.batch);
          const slip = src && !src.use && byId.get(src.slipPo);
          if (!slip) throw notFound("这张出库单变了，刷新页面再试");
          po = slip.id;
          const base = `${slipNo("退", slip.contractNo, slip.poNo)}-`; // 一张合同的退库接 -1、-2…
          no = base + (Math.max(0, ...materials.linesWith(`"no":${JSON.stringify(base).slice(0, -1)}`).flatMap((l) => l.batches)
            .filter((b) => b.ret && String(b.no || "").startsWith(base)).map((b) => Number(b.no.slice(base.length)) || 0)) + 1);
        }
        const taken = new Map(); // 前面几种料已经从同一条物料行退了的（合计、每码），后面的照剩下的算
        const takenOf = (l) => taken.get(lineKey(l.materialId, l.colorIdx)) || { qty: 0, sizes: new Map() };
        const adds = [];
        let what = "", total = 0, unit = "";
        for (const it of items) {
          // 各物料行这个工厂收到的（发的 − 退过的）：合计、每码
          const lines = [...new Map(it.refs.map((r) => [lineKey(r.materialId, r.colorIdx), r])).values()].map((r) => {
            const mine = outs.filter((x) => x.materialId === r.materialId && x.colorIdx === r.colorIdx);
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
            taken.set(lineKey(l.materialId, l.colorIdx), t);
            adds.push({ l, qty: shares[i], sizes: sizes && sizes[i] });
          });
          if (shares.some((v) => v)) { what = what || w0; total += shares.reduce((a, b) => a + b, 0); }
        }
        if (!adds.length) throw badRequest("请填退库数");
        addBatches(adds.map(({ l, qty, sizes }) => [l, { date, bolts: null, picked: -qty, extraFee: null, po, ret: true, no, factory,
          ...(sizes ? { sizes: sizes.map(([s, sp, q]) => [s, sp, -q]) } : {}) }]));
        oplog.add({ user, action: oldNo ? "改退库" : "退库", detail: `${no}：${what}${items.length > 1 ? " 等" : ""} ${round2(total)} ${unit}` });
      }, RETURN);
      return reply(now, body);
    },

    /** 删掉一张退库（库存跟着少，不能因此变负） */
    removeReturn(input, user) {
      const body = input || {};
      const no = typeof body.no === "string" ? body.no : "", lines = returnLines(no);
      return reply(guard(returnRoots(lines), (before) => {
        dropReturn(lines, no, before);
        oplog.add({ user, action: "删退库", detail: no });
      }, RETURN), body);
    },

    /** 校正（以前叫盘点）：填实际数（欠的是负数），在现在的库存上记一笔改前 → 改后；按码的几码一起存（items = [{ key, qty }]） */
    fix(input, user) {
      const body = input || {};
      const items = (Array.isArray(body.items) ? body.items : [body]).map((x) => ({ key: String((x && x.key) || ""), qty: x && x.qty }));
      const now = new Map(build(rootsOf(items.map((x) => ({ po: rootInKey(x.key) })))).list.map((it) => [it.key, it]));
      db.tx(() => {
        for (const { key, qty } of items) {
          const cur = now.get(key);
          if (!cur) throw notFound("找不到这条库存，刷新页面再试");
          const after = V.number(qty, "实际数量", { min: -1e9, max: 1e9 });
          if (after === null) throw badRequest("请填实际数量");
          if (Math.abs(after - cur.qty) < 5e-4) continue; // 跟现在一样（或连点了两下）不记
          stock.addFix({ key, before: cur.qty, after, userId: user.id });
          oplog.add({ user, action: "修改库存", detail: `${cur.poNo} ${[cur.name, cur.color].filter(Boolean).join(" ")}：${cur.qty} → ${after} ${cur.unit}` });
        }
      });
      return listOf(seasonOf(body));
    },
  };
}

module.exports = { createStockService };
