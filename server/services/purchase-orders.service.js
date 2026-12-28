"use strict";
// 采购订单（库里叫 purchase_orders）：在订单里勾物料行（可以跨货号，单选多选都行），生成面料/辅料采购订单。
// 明细（名称、门幅、颜色、单价、订料数、金额）都从货号的物料现算，物料改了采购订单跟着变；抬头和条款存在采购订单上。
// 追加：在物料卡片上点「追加」，填各货号各颜色追加多少：链上最后一张锁住（frozen，以后不再变），新出一张 ML001A，
// 它的明细就是填的数（建好就锁住）。物料行的 po_id 一律指原单（链头）；只有最后一张能删。合同号在一个季节里不重复。
// 采购入库：一张采购订单能分几批入库（第 k 批入库单号 = 第一批的号 + A、B…），同名同色同单位一行，填实收数；单价跟采购订单走；导出入库单。
const { badRequest, notFound } = require("../errors");
const { uid } = require("../utils/ids");
const { zh, norm, round2, DATE_RE, today, names, lineKey, ledgerOrder } = require("../utils/values");
const V = require("../validation/fields");
const { DEFAULT_QUALITY, DEFAULT_PRINT_NOTE, DEFAULT_TEST_NOTE } = require("../domain/po-terms");
const { computeStyle, roundsToInt, split, sizedName, linePics } = require("../../shared/calc");
const { SIZES } = require("../../shared/sizes");
const { slipNo, rcNo } = require("../domain/slip-no");

const nonZero = (l) => Math.abs(l.orderMat) > 1e-9 || Math.abs(Number(l.extraFee) || 0) > 1e-9 || (l.bySize || []).some(([, , q]) => Math.abs(q) > 1e-9);
/** 入库一行的标识：同类、同名、同色、同单位的合一行 */
const receiptKey = (r) => JSON.stringify([r.kind, norm(r.name), norm(r.color), norm(r.unit)]);
/** 入库单上的一行：同一种料、同一个货号、同一个单价（以前没分货号存的 styleId 没有，算空） */
/** 单价不同分开列（不算加权平均价）；去掉浮点尾巴 */
const p4 = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? "" : Math.round(Number(v) * 1e4) / 1e4);
const rowKey = (r) => JSON.stringify([r.kind, norm(r.name), norm(r.color), norm(r.unit), r.styleId || "", p4(r.price)]);
/** 按码的行拆成每码一行（名称接规格，跟采购合同一样；baseName 是原名）：导出入库单、出库单、台账，库存按码记都用它 */
const sizeRows = (r) => (r.sizes ? r.sizes.filter((x) => x[2]).map(([size, spec, qty]) => ({ ...r, name: sizedName(r.name, spec, size), baseName: r.name, size, spec, qty, sizes: null })) : [r]);
/** 入过库没有：哪一批存过行就算 */
const isReceived = (o) => o.receipts.some((b) => b.rows.length);
/** 物料行 [尺码, 规格, 数] 里这一码的数 */
const sizeQty = (l, size) => Number(((l.bySize || []).find((x) => x[0] === size) || [])[2]) || 0;
/** 物料页生成采购合同的编号前缀 */
const PREFIX = { fabric: "ML", sewing: "CFL", packing: "BFL", print: "XY" };
/** 克重：200 → 200GSM；一行里有几种克重写成 200/220GSM；都没填是空 */
const gsmText = (list) => {
  const u = [...new Set(list.filter((v) => v !== null && v !== undefined && v !== "").map(Number))];
  return u.length ? `${u.join("/")}GSM` : "";
};

/** 每码规格：数字连着单位写（30cm）；没填是空 */
const specText = (m, size) => (m.sizeSpecs && m.sizeSpecs[size] ? `${m.sizeSpecs[size]}${m.sizeSpecUnit || ""}` : "");

/** 各类下一个合同号：这个季节里这个前缀最大的号 + 1，补足 3 位（ML001）；追加单号 ML001A 不算 */
function nextNos(poNos) {
  return Object.fromEntries(Object.entries(PREFIX).map(([kind, p]) => {
    const re = new RegExp(`^${p}(\\d+)$`, "i");
    const max = poNos.reduce((t, no) => Math.max(t, Number((re.exec(no) || [])[1]) || 0), 0);
    return [kind, p + String(max + 1).padStart(3, "0")];
  }));
}

function date(value, label) {
  const s = V.text(value, label, { max: 10 });
  if (s && !DATE_RE.test(s)) throw badRequest(`${label}格式不对`);
  return s;
}

function createPurchaseOrdersService({ db, repos, styles: stylesService }) {
  const { purchaseOrders: pos, materials, contracts, oplog } = repos;

  function mustGet(id) {
    const o = pos.byId(id);
    if (!o) throw notFound("找不到这张采购合同");
    return o;
  }

  const rootOf = (o) => o.baseId || o.id;
  /** 原单 + 追加单（按先后）；list 给了就从里面挑，不再查库 */
  const chainOf = (o, list) => (list ? list.filter((x) => x.id === rootOf(o) || x.baseId === rootOf(o)) : pos.chain(rootOf(o)));

  /**
   * 一张采购订单的明细（跟导出的物料行一样）：锁住的用锁住时的；实时的 = 原单名下的物料行 − 前面锁住的几张，
   * 数量、附加费用、每码都减。lines = linesOf(订单)
   */
  function effectiveLines(order, lines, chain) {
    if (order.frozen) return order.frozen;
    const root = rootOf(order);
    const mine = lines.filter((l) => l.poId === root);
    const before = (chain || chainOf(order)).filter((o) => o.id !== order.id && o.frozen);
    if (!before.length) return mine;
    const done = new Map();
    for (const o of before) {
      for (const f of o.frozen) {
        const d = done.get(f.key) || { qty: 0, fee: 0, sizes: {} };
        d.qty += Number(f.orderMat) || 0;
        d.fee += Number(f.extraFee) || 0;
        for (const [size, , q] of f.bySize || []) d.sizes[size] = (d.sizes[size] || 0) + (Number(q) || 0);
        done.set(f.key, d);
      }
    }
    return mine.map((l) => {
      const d = done.get(l.key);
      if (!d) return l;
      const orderMat = round2(l.orderMat - d.qty);
      const extraFee = round2((Number(l.extraFee) || 0) - d.fee);
      const bySize = l.bySize ? l.bySize.map(([size, spec, q]) => [size, spec, round2(q - (d.sizes[size] || 0))]) : null;
      return { ...l, orderMat, extraFee, amount: round2(orderMat * (Number(l.price) || 0) + extraFee), bySize };
    });
  }

  /** 采购订单上列出来、导出的明细：追加单只列有增减的 */
  const shownLines = (order, lines, chain) => {
    const eff = effectiveLines(order, lines, chain);
    return order.baseId ? eff.filter(nonZero) : eff;
  };

  /** 追加单默认编号：原单号 + A、B、C…（这个季节没用过的） */
  function appendNo(contractId, rootNo) {
    for (let i = 0; i < 26; i++) {
      const no = `${rootNo}${String.fromCharCode(65 + i)}`;
      if (!pos.byNo(contractId, no)) return no;
    }
    return "";
  }

  /** 一批存下的实收（list）按行找；以前没分货号存的（没有 styleId）按这张单里各货号的订料数分开，分不出去的原样留着 */
  function savedRows(list, rows) {
    const saved = new Map();
    const keys = new Set(rows.map((r) => r.key));
    for (const x of list) {
      // 对不上的（以前没分货号存的；以前几个单价合一行存的；后来改了单价的）按同料同色、同货号的行，照各行订料数分开
      const g = keys.has(rowKey(x)) ? [] : rows.filter((r) => receiptKey(r) === receiptKey(x) && (x.styleId === undefined || r.styleId === x.styleId));
      if (!g.length) { saved.set(rowKey(x), x); continue; }
      const shares = x.qty === null || x.qty === undefined ? g.map(() => null)
        : split(x.qty, g.map((r) => r.ordered), g.every((r) => r.toInt) && Number.isInteger(x.qty));
      g.forEach((r, i) => {
        const { fee, ...rest } = x; // 附加费用只记在第一行，不重复
        saved.set(r.key, { ...rest, ...(i === 0 && fee != null ? { fee } : {}), styleId: r.styleId, artNo: r.artNo, factory: r.factory, price: r.priced > 0 ? r.value / r.priced : r.first,
          qty: shares[i], sizes: g.length > 1 ? null : x.sizes });
      });
    }
    return saved;
  }

  /**
   * 入库的行：同类同名同色同单位、同一个货号的合一行（入库单上写货号），订料数相加、单价按订料数加权（一般都一样）；
   * 同一种料的几个货号排在一起（group 一样）。实收数先照订料数一模一样代入（未保存）；入过库的用存下的，点过「保存」的 checked。
   * 以前入过、现在采购订单里没有了的行照样列出来（orphan），实收数和单价用存下的。
   * 按码订货的：ordSizes = 各码采购数 [[尺码, 规格, 数]]，sizes = 各码实收（没存过照 ordSizes；老数据没存是 null）
   * 第 k 批（从 0 起）：prior / priorSizes = 前几批这一行的入库合计（按码的每码合计，前几批没按码存是 null）；
   * 这一批没存过的照「采购数 − 前几批」带入（不小于 0，按码的每码各减）。
   * 冲（退回供应商，order.backs）：在 hist 里是负数的一条（back）；这一批之前冲的从前几批里减，再入库默认就补上冲掉的。
   * got = 点过保存的各批合计 − 冲 { qty, sizes }：还能冲多少
   */
  function receiptRows(order, eff, k) {
    const rows = new Map();
    const groupAt = new Map();
    for (const l of eff) {
      const key = rowKey(l);
      if (!groupAt.has(receiptKey(l))) groupAt.set(receiptKey(l), groupAt.size);
      const r = rows.get(key) || { key, kind: l.kind, name: norm(l.name), color: norm(l.color), unit: norm(l.unit), styleId: l.styleId, artNo: l.artNo,
        factory: norm(l.factory), salesperson: l.salesperson || "", ordered: 0, value: 0, priced: 0, first: null, gsms: [], toInt: true, ord: null, fee: null, notes: [] };
      if (l.fee != null && l.fee !== "") r.fee = round2((r.fee || 0) + Number(l.fee));
      if (l.feeNote && !r.notes.includes(l.feeNote)) r.notes.push(l.feeNote);
      r.ordered += Number(l.orderMat) || 0;
      for (const [size, spec, q] of l.bySize || []) {
        r.ord = r.ord || new Map();
        const x = r.ord.get(size) || [size, spec, 0];
        x[2] += Number(q) || 0;
        r.ord.set(size, x);
      }
      r.gsms.push(l.gsm);
      if (l.toInt === false) r.toInt = false;
      const p = l.price === null || l.price === undefined || l.price === "" ? NaN : Number(l.price);
      if (Number.isFinite(p)) {
        r.value += (Number(l.orderMat) || 0) * p;
        r.priced += Number(l.orderMat) || 0;
        if (r.first === null) r.first = p;
      }
      rows.set(key, r);
    }
    const list = [...rows.values()];
    const saved = savedRows((order.receipts[k] || { rows: [] }).rows, list);
    // 加起来：行 key → { qty, sizes: Map(尺码 → [尺码, 规格, 数]), plain: 有一批没按码存 }；sign = -1 是减
    const addTo = (map, key, x, sign = 1) => {
      const p = map.get(key) || { qty: 0, sizes: new Map(), plain: false };
      p.qty += sign * (Number(x.qty) || 0);
      if (!x.sizes) p.plain = true;
      for (const [size, spec, q] of x.sizes || []) {
        const y = p.sizes.get(size) || [size, spec, 0];
        y[2] += sign * (Number(q) || 0);
        p.sizes.set(size, y);
      }
      map.set(key, p);
    };
    const sizesOf = (p) => [...p.sizes.values()].map(([size, spec, q]) => [size, spec, round2(q)]);
    const before = new Map(), all = new Map(); // 前几批的、所有批的（都减掉冲）
    const hist = new Map(); // 行 key → 各批 [{ k, no: 入库单号, date, qty, price, fee }]（明细用）
    const byKey = new Map(list.map((r) => [r.key, r]));
    order.receipts.forEach((b, j) => {
      for (const [key, x] of savedRows(b.rows, list)) {
        if (!x.checked) continue; // 没点保存的不算入过库，也不算前几批收到的
        addTo(all, key, x);
        if (j < k) addTo(before, key, x);
        if (!hist.has(key)) hist.set(key, []);
        const r = byKey.get(key);
        // 附加费用每批各填；没填过的第一批带采购合同里的，后面几批 0
        const fee = x.fee != null ? x.fee : j === 0 && r && r.fee != null ? r.fee : 0;
        hist.get(key).push({ k: j, no: rcNo(order, j), date: b.date, qty: x.qty, price: x.price ?? null, fee, feeSet: x.fee != null });
      }
    });
    const rc = order.receipts[k];
    const on = new Set(countedBacks(order).backs.flatMap((b) => b.rows.map(receiptKey)));
    for (const b of order.backs) {
      for (const [key, x] of savedRows(b.rows, list)) {
        addTo(all, key, x, -1);
        if (before.has(key) && (!rc.rows.length || b.date <= rc.date)) addTo(before, key, x, -1);
        if (!hist.has(key)) hist.set(key, []);
        hist.get(key).push({ back: true, ...(on.has(receiptKey(x)) ? {} : { off: true }), no: b.no, date: b.date, qty: -x.qty, sizes: x.sizes, price: x.price ?? null, fee: 0 });
      }
    }
    if (order.backs.length) for (const h of hist.values()) h.sort((a, b) => a.date.localeCompare(b.date));
    const priorOf = (key) => {
      const p = before.get(key), a = all.get(key);
      return { prior: p ? round2(Math.max(0, p.qty)) : 0, priorSizes: p && !p.plain ? sizesOf(p) : null,
        got: { qty: a ? round2(a.qty) : 0, sizes: a && a.sizes.size ? sizesOf(a) : null } };
    };
    const out = list.map((r) => {
      const price = r.priced > 0 ? r.value / r.priced : r.first;
      const got = saved.get(r.key);
      const ordered = round2(r.ordered);
      const ordSizes = r.ord && [...r.ord.values()].map(([size, spec, q]) => [size, spec, round2(q)]);
      const { prior, priorSizes, got: net } = priorOf(r.key);
      let qty = ordered, sizes = ordSizes;
      if (got) { qty = got.qty; sizes = got.sizes || null; }
      else if (prior && ordSizes && priorSizes) {
        const had = new Map(priorSizes.map((x) => [x[0], x[2]]));
        sizes = ordSizes.map(([size, spec, q]) => [size, spec, round2(Math.max(0, q - (had.get(size) || 0)))]);
        qty = round2(sizes.reduce((t, x) => t + x[2], 0));
      } else if (prior) { // 前几批没按码存（老数据）：剩下的按各码采购数分
        qty = round2(Math.max(0, ordered - prior));
        const sh = ordSizes && split(qty, ordSizes.map((x) => x[2]), r.toInt && Number.isInteger(qty));
        sizes = sh && ordSizes.map(([size, spec], i) => [size, spec, sh[i]]);
      }
      return {
        // 服装工厂：第一次照货号带入，存过以后用入库这行自己的（货号再改不跟着变；清空了又照货号）
        key: r.key, kind: r.kind, name: r.name, color: r.color, unit: r.unit, styleId: r.styleId, artNo: r.artNo, gsm: gsmText(r.gsms), factory: (got && got.factory) || r.factory,
        salesperson: r.salesperson, ordered, price, qty, checked: !!(got && got.checked), saved: !!got, group: groupAt.get(receiptKey(r)),
        toInt: r.toInt, ordSizes, sizes, prior, priorSizes, got: net, fee: r.fee, feeNote: r.notes.join("；"), hist: hist.get(r.key) || [], batchFee: got ? got.fee : undefined,
      };
    });
    for (const [key, x] of saved) {
      if (!rows.has(key)) {
        const g = groupAt.get(receiptKey(x));
        out.push({ key, kind: x.kind, name: x.name, color: x.color, unit: x.unit, styleId: x.styleId || "", artNo: x.artNo || "", gsm: x.gsm || "",
          factory: x.factory || "", salesperson: x.salesperson || "", ordered: null, price: x.price, qty: x.qty, checked: !!x.checked, saved: true, orphan: true,
          group: g === undefined ? 1e9 : g, toInt: roundsToInt({ unit: x.unit }), ordSizes: null, sizes: x.sizes || null, ...priorOf(key), fee: null, feeNote: "", hist: hist.get(key) || [], batchFee: x.fee });
      }
    }
    return out.sort((a, b) => zh(a.artNo, b.artNo) || a.group - b.group); // 先按货号 A-Z
  }

  /** 实收金额：只算点过保存的行，每行先取到分再加（跟入库单一样） */
  const receivedAmount = (rows) => rows.reduce((t, r) => t + (r.qty == null || !r.checked ? 0 : round2(r.qty * (Number(r.price) || 0))), 0);
  /** 每批：第几批、入库单号（第一批存过才排号；加的批一建就有号）、日期、存过几行、保存过几行、实收金额 */
  const batchStates = (o) => o.receipts.map((b, k) => ({
    k, no: rcNo(o, k), date: b.date, rows: b.rows.length, checked: b.rows.filter((r) => r.checked).length, amount: receivedAmount(b.rows),
  }));
  /** 入库行里的冲：每张每行一条，数是正的 */
  const backRows = (rows) => rows.flatMap((r) => r.hist.filter((h) => h.back).map((h) => ({ ...r, no: h.no, qty: -h.qty, sizes: h.sizes, price: h.price })));
  /**
   * 算数的冲：入库点了「修改」还没再存，剩下存过的不够冲（按码的看每一码），那种料的冲先不算，不然是一条负数。
   * 入库列表、台账、应付、库存、出库少带多少都照这个。k = 这一批没保存的行也当入库（库存存前存后比的时候用，见 stock 的 guard）
   */
  const countedBacks = (o, k) => {
    if (!o.backs.length) return o;
    const net = new Map(), id = (y) => `${y.size || ""}\n${receiptKey({ ...y, name: y.size ? y.baseName : y.name })}`;
    const add = (r, sign) => { for (const y of sizeRows(r)) net.set(id(y), (net.get(id(y)) || 0) + sign * (Number(y.qty) || 0)); };
    o.receipts.forEach((b, j) => { for (const r of b.rows) if (r.checked || j === k) add(r, 1); });
    for (const b of o.backs) for (const r of b.rows) add(r, -1);
    const short = (r) => sizeRows(r).some((y) => net.get(id(y)) < -5e-3);
    const off = new Set(o.backs.flatMap((b) => b.rows).filter(short).map(receiptKey));
    return off.size ? { ...o, backs: o.backs.map((b) => ({ ...b, rows: b.rows.filter((r) => !off.has(receiptKey(r))) })) } : o;
  };
  /** 每张冲：号、日期、金额（正的） */
  const backStates = (o) => o.backs.map((b) => ({ no: b.no, date: b.date, amount: receivedAmount(b.rows.map((r) => ({ ...r, checked: true }))) }));
  /**
   * 入库情况（采购入库列表、订单页、采购合同页用）：各批、各张冲、合计金额（减掉冲）、最近一批的日期、第一批的号；没入库是 null。
   * receivedOn / rows / checked 是老页面用的（日期、各批行数合计）
   */
  const receiptState = (o) => {
    if (!isReceived(o)) return null;
    const batches = batchStates(o), backs = backStates(countedBacks(o));
    const sum = (f) => batches.reduce((t, b) => t + b[f], 0);
    const date = batches.filter((b) => b.rows).reduce((d, b) => (b.date > d ? b.date : d), "");
    return { batches, backs, amount: round2(sum("amount") - backs.reduce((t, b) => t + b.amount, 0)), date, no: o.receiptNo || "", receivedOn: date, rows: sum("rows"), checked: sum("checked") };
  };

  /**
   * 出库照入库带入：原单和追加单入过库的，每个货号每种料的实收数按这个货号里这种料各物料行的订料数分下去，
   * 记成那条物料行的出库批次（auto = 未校正，po = 照哪张单的入库带的，ref = 带入的数，日期 = 入库日期，来源不写 = 本单）。
   * 入库改了、撤销了、物料行挪出这串采购订单了，auto 的跟着重算、删掉，人填的日期、匹数、附加费用留着；
   * 有人校正过的那批，只是它那张单的份额不再带（追加单入库照样带）；物料行上有手填的出库（老数据）：那就是它自己那张单第一批入库的出库，这批不再带，后来加的批、追加单照样带（使用库存的批次不算）。
   * 按码入库的：每码按各物料行这一码的采购数分，批次带 sizes。分批入库的每批各带一批出库（rb = 第几批，第一批不写），按 (po, rb) 认。
   * moved = { "采购订单 id:第几批": 改之前的入库日期 }：没人改过的出库日期跟着入库日期走。动到的货号版本号 +1。
   * 冲过的（退回供应商）：没保存的出库少带、退库记上冲掉多少，见 takeBacks。
   * lines / refs：外面已经算好的物料行、读好的归属（一次重算好几张合同时共用；改了出库的 refs 里跟着改）
   */
  function syncAutoOut(root, contractId, { moved = {}, lines, refs = materials.lineRefsByContract(contractId) } = {}) {
    const chain = pos.chain(root);
    const ids = chain.map((o) => o.id);
    if (!lines) lines = chain.some(isReceived) ? linesOf(contractId, root) : [];
    const want = new Map(); // 物料行 key → [{ o: 哪张单, k: 第几批, date: 那批入库日期, qty: 分到的数 }]
    const backs = []; // 冲：[{ lines: 落在哪几条物料行, date, qty, sizes }]
    const hold = new Set(); // 点了「修正」还没再保存的：物料行 key + 单 + 批，原来带出的出库先留着
    for (const o of chain) {
      if (!isReceived(o)) continue;
      const eff = effectiveLines(o, lines, chain);
      const groups = new Map();
      for (const l of eff) {
        const key = rowKey(l);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(l);
      }
      o.receipts.forEach((b, k) => {
        if (!b.rows.length) return;
        for (const r of receiptRows(o, eff, k)) {
          const g = groups.get(r.key);
          if (g && r.qty && !r.checked) for (const l of g) hold.add(`${l.key}|${o.id}:${k || 0}`);
          if (!r.checked || !r.qty || !g) continue; // 入库没点保存的行不带出库
          const toInt = g.every((l) => l.toInt !== false);
          const per = r.sizes && r.sizes.map(([size, spec, q]) => [size, spec, split(q, g.map((l) => sizeQty(l, size)), toInt && Number.isInteger(q))]);
          const shares = per ? g.map((_, i) => round2(per.reduce((t, x) => t + x[2][i], 0)))
            : split(r.qty, g.map((l) => l.orderMat), toInt && Number.isInteger(r.qty)); // 实收带小数就按 0.01 分，加起来才等于实收
          g.forEach((l, i) => {
            if (!shares[i]) return;
            if (!want.has(l.key)) want.set(l.key, []);
            want.get(l.key).push({ o, k, date: b.date, qty: shares[i], sizes: per && per.map(([size, spec, sh]) => [size, spec, sh[i]]).filter((x) => x[2]) });
          });
        }
      });
      for (const r of o.backs.length ? receiptRows(o, eff, 0) : []) {
        if (groups.has(r.key)) for (const h of r.hist) if (h.back && !h.off) backs.push({ o: o.id, r, lines: groups.get(r.key), date: h.date, qty: -h.qty, sizes: h.sizes });
      }
    }
    const ours = (b) => b.auto && ids.includes(b.po);
    const tag = (po, k) => `${po}:${k || 0}`;
    const fill = ({ o, k, date, qty, sizes, off }, prev) => {
      const was = tag(o.id, k) in moved ? moved[tag(o.id, k)] : date;
      return {
        ...(prev && prev.factory ? { factory: prev.factory } : {}), // 改过的出库工厂留着
        date: prev && prev.date !== was ? prev.date : date, bolts: prev ? prev.bolts : null, picked: qty,
        extraFee: prev ? prev.extraFee : null, auto: true, po: o.id, ...(k ? { rb: k } : {}), ref: qty, ...(sizes ? { sizes } : {}), ...(off ? { off } : {}),
      };
    };
    const jobs = [];
    for (const r of refs) {
      const wanted = want.get(lineKey(r.materialId, r.colorIdx)) || [];
      if (!wanted.length && !ids.some((id) => r.batches.includes(id))) continue; // 跟这串合同没关系的不用解析
      const batches = JSON.parse(r.batches), was = JSON.stringify(batches);
      // 老数据：手填的出库（没有 po、不是用别处库存）就是这条物料自己那张单第一批入库的出库，那批不再带；后来加的批、追加单照样带
      const legacy = batches.some((b) => !b.use && !b.man && !b.po && !b.src && b.picked !== null && b.picked !== undefined);
      const add = wanted.filter((a) => !(legacy && a.o.id === r.poId && !a.k));
      if (!backs.length && !add.length && !batches.some((b) => ours(b) || b.cut || b.off)) continue;
      for (const b of batches) { // 下面重新算；用了别的合同库存的批，记的是那边的冲
        if (!ids.includes(b.src || b.po || r.poId)) continue;
        delete b.cut;
        if (b.off) { b.ref = round2((Number(b.ref) || 0) + b.off); delete b.off; }
      }
      const held = (b) => hold.has(`${lineKey(r.materialId, r.colorIdx)}|${tag(b.po, b.rb)}`);
      const done = new Set(batches.filter((b) => !b.auto && !b.man && !b.ret && b.po).map((b) => tag(b.po, b.rb))); // 自己加的那批不算校正
      const left = new Map(add.filter((a) => !done.has(tag(a.o.id, a.k))).map((a) => [tag(a.o.id, a.k), a]));
      jobs.push({ r, was, batches, left, held });
    }
    if (backs.length) takeBacks({ root, ids, lines, want, backs, jobs, kept: (j, b) => !ours(b) || (j.held(b) && !j.left.has(tag(b.po, b.rb))) });
    const touched = new Set();
    for (const { r, was, batches, left, held } of jobs) {
      // 原来那批就地换（采购出库页按第几批改，顺序不能乱）；新的接在后面
      const next = [];
      for (const b of batches) {
        if (!ours(b)) next.push(b);
        else if (held(b) && !left.has(tag(b.po, b.rb))) next.push(b);
        else if (left.has(tag(b.po, b.rb))) { next.push(fill(left.get(tag(b.po, b.rb)), b)); left.delete(tag(b.po, b.rb)); }
      }
      for (const a of left.values()) next.push(fill(a, null));
      if (JSON.stringify(next) === was) continue;
      materials.setLineBatches(r.materialId, r.colorIdx, next);
      r.batches = JSON.stringify(next);
      touched.add(r.styleId);
    }
    for (const id of touched) repos.styles.bumpVersion(id);
  }

  /**
   * 冲（退回供应商）落到各物料行。同一种料（按码的同一码）的货号一起算，一笔一笔按日期来，先用：
   * 冲那天之前这个货号退库回来的 → 从没发过的 → 别的货号退库回来的 → 还没保存的出库少带（前面的批先减，后来补的那批不动；
   * 减光了留一个 0，货号成本才跟着是 0；最多减到还在工厂的）→ 日期对不上的退库。
   * 冲掉的退库记在那批上（cut），货号成本跟着减（calc 的 backQty）；别的让那批出库带入的数少了多少也记着（off），冲撤销了要还回来。
   * want / backs / jobs 见 syncAutoOut；kept(job, 批) = 这批出库照旧留着（不是照入库重带的）
   */
  function takeBacks({ root, ids, lines, want, backs, jobs, kept }) {
    const mats = new Map(lines.map((l) => [l.key, receiptKey(l)]));
    const parts = (x, qty) => (x.sizes && x.sizes.length ? x.sizes.map(([size, , q]) => [size, Number(q) || 0]) : [["", Number(qty) || 0]]); // 不按码的码是 ""
    // 不归这串物料行管的库存：校正加减的、别的合同的料用掉的。库存那一条（跟库存管理的 key 一样）→ 数
    const other = new Map(), itemOf = (y) => JSON.stringify([root, y.kind, norm(y.name), norm(y.color), norm(y.unit)]);
    const move = (k, q) => other.set(k, (other.get(k) || 0) + q);
    // 校正加出来的不算「从没发过」：冲的是入库来的料。shortcut: 冲的日期早于退库、又把库存校正少了的，重算会把校正少的还回来，要分清得比校正的时间
    const fixed = new Map();
    for (const f of repos.stock.fixes()) fixed.set(f.key, (fixed.get(f.key) || 0) + f.after - f.before);
    for (const [k, q] of fixed) move(k, Math.min(0, q));
    for (const l of materials.batchLines(ids)) {
      if (mats.has(lineKey(l.materialId, l.colorIdx))) continue;
      for (const b of l.batches) if (ids.includes(b.src || b.po || l.poId)) for (const y of sizeRows({ ...l, sizes: b.sizes, qty: Number(b.picked) || 0 })) move(itemOf(y), -y.qty);
    }
    const groups = new Map(), items = new Map(); // 料 + 码 → 各物料行：收到、发了、还没保存的出库、退库、冲；→ 库存那一条
    const groupOf = (key, size) => `${mats.get(key)}\n${size}`;
    const cell = (key, size) => {
      const k = groupOf(key, size);
      if (!groups.has(k)) groups.set(k, new Map());
      const g = groups.get(k);
      if (!g.has(key)) g.set(key, { got: 0, sent: 0, idle: [], autos: [], rets: [], backs: [] });
      return g.get(key);
    };
    for (const [key, list] of want) for (const a of list) for (const [size, q] of parts(a, a.qty)) cell(key, size).got += q;
    for (const j of jobs) {
      const key = lineKey(j.r.materialId, j.r.colorIdx);
      if (!mats.has(key)) continue;
      for (const b of j.batches) {
        if (!ids.includes(b.src || b.po || j.r.poId)) continue;
        for (const [size, q] of parts(b, b.picked)) {
          if (b.ret) cell(key, size).rets.push({ b, date: b.date || "", qty: -q });
          else if (kept(j, b)) {
            const c = cell(key, size), a = !b.man && !b.use && (want.get(key) || []).find((y) => y.o.id === b.po && (y.k || 0) === (b.rb || 0));
            c.sent += q;
            if (a) c.idle.push({ b, a, qty: Math.max(0, (parts(a, a.qty).find((y) => y[0] === size) || [])[1] - q || 0) });
          }
        }
      }
      for (const a of j.left.values()) for (const [size, q] of parts(a, a.qty)) cell(key, size).autos.push({ a, size, qty: q });
    }
    for (const x of backs) {
      for (const y of sizeRows({ ...x.r, qty: x.qty, sizes: x.sizes })) {
        const size = y.size || "", q = y.qty;
        const to = x.lines.map((l) => cell(l.key, size)), got = to.map((c) => c.got);
        items.set(groupOf(x.lines[0].key, size), itemOf(y));
        const sh = split(q, got.some((v) => v > 0) ? got : x.lines.map((l) => l.orderMat), x.lines.every((l) => l.toInt !== false) && Number.isInteger(q));
        to.forEach((c, i) => { if (sh[i]) c.backs.push({ c, o: x.o, date: x.date, qty: sh[i] }); });
      }
    }
    const sum = (list) => list.reduce((t, x) => t + x.qty, 0);
    for (const [k, g] of groups) {
      const all = [...g.values()], rets = all.flatMap((c) => c.rets);
      const spare = all.reduce((t, c) => t + c.got - c.sent - sum(c.autos), other.get(items.get(k)) || 0); // 负的 = 退库回来的又发出去了
      let never = Math.max(0, spare), left = Math.max(0, sum(rets) + Math.min(0, spare));
      /** 从 list 里拿来抵这笔冲，最多 max；返回拿了多少 */
      const take = (x, list, max, hit) => {
        let done = 0;
        for (const y of list) {
          const v = round2(Math.min(x.qty, y.qty, max - done));
          if (!(v > 0)) continue;
          y.qty = round2(y.qty - v); x.qty = round2(x.qty - v); done = round2(done + v);
          hit(y, v);
        }
        return done;
      };
      const cut = (x, list) => { left -= take(x, list, left, (y, v) => { y.b.cut = round2((y.b.cut || 0) + v); }); };
      for (const x of all.flatMap((c) => c.backs).sort((a, b) => a.date.localeCompare(b.date))) {
        const early = (r) => r.date <= x.date, near = [x.c, ...all.filter((c) => c !== x.c)];
        cut(x, x.c.rets.filter(early));
        never -= take(x, near.flatMap((c) => c.idle), never, ({ b, a }, v) => {
          // 出库存了以后入库又加过的，冲先冲加的那些：带入的数只在超过「剩下的入库」时才减
          a.kept = round2((a.kept ?? a.qty) - v);
          const d = round2(Math.max(0, (Number(b.ref) || 0) - a.kept));
          if (d) { b.ref = round2(b.ref - d); b.off = round2((b.off || 0) + d); }
        });
        never -= take(x, [{ qty: never }], never, () => { });
        cut(x, rets.filter(early));
        const mine = (y) => (y.a.o.id === x.o ? 0 : 1); // 先减这张合同自己的（追加单的冲减追加单的出库）
        const less = (max) => take(x, near.flatMap((c) => c.autos).sort((p, q) => mine(p) - mine(q)), max, ({ a, size }, v) => {
          if (a.sizes) a.sizes = a.sizes.map(([z, spec, q]) => [z, spec, z === size ? round2(q - v) : q]).filter((y) => y[2]);
          a.qty = round2(a.qty - v);
          a.off = round2((a.off || 0) + v);
        });
        less(Math.max(0, all.reduce((t, c) => t + c.sent + sum(c.autos), 0) - sum(rets))); // 退回来的那部分已经不在工厂了，留给下一行
        cut(x, rets);
        less(Infinity);
      }
    }
  }

  /**
   * 采购合同里已经没有的入库行（orphan：物料删了、挪出这张合同了、改了名称颜色单位）自动清掉：
   * 各批删掉这些行，照入库带的出库跟着重算（入过库的都重算，订料数变了也跟着分；every = 没入过库的也重算），库存也就没了。返回清掉了几行
   */
  function pruneOrphans(contractId, every = false) {
    const all = pos.listByContract(contractId);
    const received = all.filter(isReceived);
    if (!received.length && !every) return 0;
    const lines = received.length ? linesOf(contractId) : [];
    let n = 0;
    for (const o of received) {
      const eff = shownLines(o, lines, chainOf(o, all));
      let changed = false;
      const receipts = o.receipts.map((b, k) => {
        const dead = new Set(receiptRows(o, eff, k).filter((r) => r.orphan).map((r) => r.key));
        if (!dead.size) return b;
        const rows = b.rows.filter((x) => !dead.has(rowKey(x)));
        if (rows.length === b.rows.length) return b;
        n += b.rows.length - rows.length;
        changed = true;
        return { ...b, rows };
      });
      if (changed) pos.setReceipts(o.id, receipts, o.receiptNo);
      if (!o.backs.length) continue;
      // 冲过的跟着清：这种料、这个货号已经不在这张合同里了
      const matOf = (r) => `${receiptKey(r)}\n${r.styleId}`, live = new Set(eff.map(matOf));
      const backs = o.backs.map((b) => ({ ...b, rows: b.rows.filter((r) => live.has(matOf(r))) })).filter((b) => b.rows.length);
      if (JSON.stringify(backs) !== JSON.stringify(o.backs)) pos.setBacks(o.id, backs);
    }
    // 没清也重算一遍：订单数、用库存改了，照入库带的出库按新的订料数分
    const refs = materials.lineRefsByContract(contractId);
    for (const r of new Set((every ? all : received).map(rootOf))) syncAutoOut(r, contractId, { lines, refs });
    return n;
  }

  /** 入库不能比冲的少；点了「修改」还没再存的先不看，再存的时候看 */
  function checkBacks(o) {
    if (!o.backs.length) return;
    const open = new Set(o.receipts.flatMap((b) => b.rows.filter((r) => !r.checked && r.qty).map(receiptKey)));
    const r = receiptRows(o, shownLines(o, linesFor(o)), 0).find((x) => !open.has(receiptKey(x)) && [x.got.qty, ...(x.got.sizes || []).map((y) => y[2])].some((q) => q < -5e-3));
    if (r) throw badRequest(`${[r.artNo, r.name, r.color].filter(Boolean).join(" ")} 冲过，入库不能比冲的少，先撤销冲`);
  }

  /** 入库存了，冲的单价、规格跟着那一行（那行还在、只是没保存就不动；一种料两个价钱的各跟各的）；改成按码（或不按码）了对不上，要先撤销冲 */
  const followReceipt = (backs, rows) => backs.map((b) => ({ ...b, rows: b.rows.map((x) => {
    const same = rows.filter((r) => r.styleId === x.styleId && receiptKey(r) === receiptKey(x));
    const r = same.find((y) => rowKey(y) === rowKey(x)) || same.find((y) => y.checked && y.qty);
    if (!r || !r.checked) return x;
    if (!r.sizes !== !x.sizes) throw badRequest(`${[x.artNo, x.name, x.color].filter(Boolean).join(" ")} 冲过，按码不按码改了对不上，先撤销冲 ${b.no}`);
    return { ...x, price: r.price, sizes: x.sizes && x.sizes.map(([size, spec, q]) => [size, (r.sizes.find((y) => y[0] === size) || [size, spec])[1], q]) };
  }) }));

  /** 存冲的单，照入库带的出库、退库跟着重算 */
  function setBacks(cur, backs, user, action, no) {
    pos.setBacks(cur.id, backs);
    syncAutoOut(rootOf(cur), cur.contractId);
    contracts.touch(cur.contractId, user.id);
    oplog.add({ contractId: cur.contractId, user, action, detail: no });
  }

  /** 第几批（从 0 起）：不给 = 最后一批（一批都没有 = 0） */
  function batchOf(o, raw) {
    const last = Math.max(0, o.receipts.length - 1);
    if (raw === undefined || raw === null || raw === "") return last;
    const k = Number(raw);
    if (!Number.isInteger(k) || k < 0 || k > last) throw badRequest("没有这一批入库，刷新页面再试");
    return k;
  }

  /**
   * 一张采购订单第 k 批的入库：抬头（batches = 各批，一批都没有时是一个空的第一批；received / receivedOn = 这一批存过没有、日期）
   * + 所在订单（季节、客户、业务员）+ 每种料一行（订料数、前几批合计、单价、实收数、校正没有）
   */
  function receipt(id, rawBatch) {
    const order = mustGet(id);
    const k = batchOf(order, rawBatch);
    const rows = receiptRows(order, shownLines(order, linesFor(order)), k);
    const { frozen: _f, receipts, backs: _b, ...head } = order;
    const batches = batchStates(order), contract = contracts.byId(order.contractId);
    return {
      order: { ...head, rootId: rootOf(order), backs: backStates(order), batches: batches.length ? batches : [{ k: 0, no: "", date: "", rows: 0, checked: 0, amount: 0 }],
        received: !!(receipts[k] && receipts[k].rows.length), receivedOn: receipts[k] ? receipts[k].date : "" },
      batch: k, contract: { ...contract, salesperson: names(rows.map((r) => r.salesperson)) || contract.salesperson }, rows, amount: receivedAmount(rows),
    };
  }

  /**
   * 按分数的物料（外箱贴、条形码）照 AB / PB / AS / PS 拆开的订货数（采购合同附的「订货明细」用）：
   * 不按码 = 订料数照各分数箱数分（{ AB: 32, … }）；按码 = 每个色组、每个分数一行（先后缀、再色组），每码订料数照件数分。同一个后缀（意大利、希腊）的合在一起，
   * 没填后缀的记「其他」；分完加起来正好是订料数（有损耗、取整也对得上）。
   * shortcut: 照订料数拆，没减用掉的库存；按分数的料用了库存再说
   */
  function packDetail(m, c, doc, computed, style) {
    const toInt = roundsToInt(m);
    const codeOf = (p) => p.code || "其他";
    if (!m.bySize) {
      const boxes = new Map();
      for (const p of computed.packings) boxes.set(codeOf(p), (boxes.get(codeOf(p)) || 0) + p.boxes);
      const codes = [...boxes.keys()], qs = split(c.orderMat, codes.map((k) => boxes.get(k)), toInt);
      return { style, label: m.label, byCode: Object.fromEntries(codes.map((k, i) => [k, qs[i]])) };
    }
    const rows = []; // 色组 × 后缀，pieces = 每码件数（分订料数的份额）
    for (const col of doc.colors) {
      const byCode = new Map();
      for (const p of computed.packings) {
        const pieces = byCode.get(codeOf(p)) || {};
        for (const s of doc.sizes) pieces[s] = (pieces[s] || 0) + (Number(p.qty[col.idx] && p.qty[col.idx][s]) || 0);
        byCode.set(codeOf(p), pieces);
      }
      for (const [code, pieces] of byCode) rows.push({ colorIdx: col.idx, color: col.name, code, pieces, sizes: {} });
    }
    for (const s of doc.sizes) {
      const qs = split(c.bySize[s] || 0, rows.map((r) => r.pieces[s]), toInt);
      rows.forEach((r, i) => { r.sizes[s] = qs[i]; });
    }
    // 先按后缀 AB、PB、AS、PS（别的放最后），同一个后缀里再按色组
    const at = (r) => { const i = ["AB", "PB", "AS", "PS"].indexOf(r.code); return i < 0 ? 4 : i; };
    rows.sort((a, b) => at(a) - at(b) || a.code.localeCompare(b.code) || a.colorIdx - b.colorIdx);
    return { style, label: m.label, sizes: doc.sizes, rows: rows.filter((r) => Object.values(r.sizes).some((v) => v)).map(({ pieces: _p, ...r }) => r) };
  }

  /** 不按码订的包装料每码的件数（胶袋尺码贴把订料数照它分到各码）：照这种料算件数的胶袋 / 纸盒 / 全部，按色组的只算这个色组 */
  function piecesBySize(m, l, computed, sizes) {
    const src = m.basis === "bag" ? computed.bag : m.basis === "box" ? computed.box : computed.cut;
    const rows = m.basis === "color" ? [src.qty[l.colorIdx] || {}] : Object.values(src.qty);
    return Object.fromEntries(sizes.map((sz) => [sz, rows.reduce((t, r) => t + (Number(r[sz]) || 0), 0)]));
  }

  /**
   * 订单里所有能采购的物料行（工费除外），带算好的采购数和金额；按尺码订货的带上 [尺码, 规格（数字连单位）, 数量]（导出时按码拆行）。
   * 用了库存的少订：need = 算出来的订料数，stockUsed = 已用库存，orderMat（采购数）= need − stockUsed（按码的每码各减，不小于 0）。
   * root 给了只要这张采购合同（原单）名下的：打开一张合同、改一格入库，不用把整季的货号都算一遍
   */
  function linesOf(contractId, root) {
    const contract = contracts.byId(contractId);
    const out = [];
    for (const id of repos.styles.idsByContract(contractId, root)) {
      const doc = stylesService.loadDoc(id);
      const computed = computeStyle(doc);
      const style = { salesperson: doc.salesperson || (contract && contract.salesperson) || "", category: doc.category, artNo: doc.artNo,
        modelNo: doc.modelNo, modelName: doc.modelName, fabricDesc: doc.fabricDesc, factory: doc.factory };
      doc.materials.forEach((m, i) => {
        if (m.kind === "labor") return;
        m.lines.forEach((l, j) => {
          if (root && l.poId !== root) return;
          const c = computed.materials[i].lines[j];
          const color = doc.colors.find((x) => x.idx === l.colorIdx);
          const bySize = c.bySize ? doc.sizes.map((size) => [size, specText(m, size), round2(Math.max(0, c.bySize[size] - (c.usedBySize[size] || 0)))]) : null;
          const orderMat = bySize ? round2(bySize.reduce((t, x) => t + x[2], 0)) : round2(Math.max(0, c.orderMat - c.used));
          out.push({
            key: lineKey(m.id, l.colorIdx), materialId: m.id, styleId: doc.id, artNo: doc.artNo, factory: doc.factory, matIdx: i,
            lineAt: [m.lines.length, j], // 这条物料共几行、第几行（一个色组一张图时按它取）
            salesperson: style.salesperson,
            colorIdx: l.colorIdx, colorName: color ? color.name : "",
            kind: m.kind, name: m.name || m.label, part: l.part || m.part, supplier: m.supplier, unit: m.unit, width: m.width, gsm: m.gsm,
            color: l.color, shade: l.shade, price: l.price, extraFee: c.extraFee, fee: l.fee ?? null, feeNote: l.feeNote || "",
            need: c.orderMat, stockUsed: c.used, inMat: c.inMat, inBySize: c.inBySize, usedBySize: c.usedBySize,
            orderMat, amount: round2(orderMat * (Number(l.price) || 0) + c.extraFee),
            useMissing: m.netUse == null, poId: l.poId, toInt: roundsToInt(m), bySize,
            pack: m.basis === "pack" ? packDetail(m, c, doc, computed, style) : null,
            label: m.label, netUse: m.netUse, order: c.order, style, // 包装物料表用
            sizePieces: m.kind === "packing" && !bySize ? piecesBySize(m, l, computed, doc.sizes) : null,
          });
        });
      });
    }
    return out;
  }
  /** 算一张采购合同的明细要用的物料行；锁住的单用锁住时存的，不用算 */
  const linesFor = (order) => (order.frozen ? [] : linesOf(order.contractId, rootOf(order)));

  /** 改物料行归属：add 的挂到这张、drop 的摘掉；动到的货号版本号 +1（开着的人保存时会提示，不会盖掉） */
  function assign(poId, add, drop) {
    const touched = new Set();
    for (const r of add) { materials.setLinePo(r.materialId, r.colorIdx, poId); touched.add(r.styleId); }
    for (const r of drop) { materials.setLinePo(r.materialId, r.colorIdx, null); touched.add(r.styleId); }
    for (const id of touched) repos.styles.bumpVersion(id);
  }

  function readFields(input, cur) {
    const pick = (k) => (input[k] !== undefined ? input[k] : cur[k]);
    return {
      poNo: V.text(pick("poNo"), "合同号", { required: true, max: 50 }),
      supplier: V.text(pick("supplier"), "供应商", { max: 50 }),
      contact: V.text(pick("contact"), "负责人", { max: 20 }), // 页面上不填了（只留订单负责人），老数据原样留着
      delivery: date(pick("delivery"), "交期"),
      owner: cur.owner || "", // 订单负责人跟着订单里的业务员走（ownerOf），页面上不能改
      orderDate: date(pick("orderDate"), "落单日期"),
      quality: V.text(pick("quality"), "品质要求", { max: 3000 }),
      printNote: V.text(pick("printNote"), "印花注意", { max: 1000 }),
      testNote: V.text(pick("testNote"), "检测指标", { max: 3000 }),
    };
  }

  /**
   * 采购订单页：抬头 + 这张合同名下的物料行（数量按追加扣过的算；锁住的是锁住时的明细）。
   * chain 是原单和追加单，receipt 是入库情况
   */
  function get(id) {
    const order = mustGet(id);
    const contract = contracts.byId(order.contractId);
    const chain = chainOf(order);
    const root = rootOf(order);
    const eff = effectiveLines(order, linesFor(order), chain);
    return {
      order: { ...order, frozen: !!order.frozen, receipts: undefined, backs: undefined, rootId: root, owner: ownerOf(order, eff, contract) },
      contract, lines: eff.map((l) => ({ ...l, poId: root, poNo: (chain.find((o) => o.id === root) || {}).poNo || "" })),
      chain: chain.map((o) => ({ id: o.id, poNo: o.poNo, frozen: !!o.frozen })),
      receipt: receiptState(order),
    };
  }

  /** 按尺码订货的：每个尺码拆一行，规格（没填就写尺码）紧跟在名称后面（树脂拉链30cm）；附加费用算在第一行 */
  function splitBySize(l) {
    if (!l.bySize) return [l];
    const price = Number(l.price) || 0;
    // sizeIdx 是在这个货号尺码里的位置（排序用）；各码都是 0（单耗还没填）就照原样一行，附加费用不丢
    const rows = l.bySize.map(([size, spec, qty], sizeIdx) => ({ size, spec, qty, sizeIdx })).filter((x) => Math.abs(x.qty) > 1e-9); // 追加单减少的码也要列出来（负数）
    if (!rows.length) return [l];
    return rows.map(({ size, spec, qty, sizeIdx }, i) => ({
      ...l, name: sizedName(l.name, spec, size), baseName: l.name, size, sizeIdx, orderMat: qty, extraFee: i ? 0 : l.extraFee, amount: round2(qty * price + (i ? 0 : l.extraFee)),
    }));
  }

  /** 合同号在一个季节里不能重（不分大小写）；别的季节可以用同一个号 */
  function assertNoFree(contractId, poNo, exceptId) {
    if (pos.byNo(contractId, poNo, exceptId)) throw badRequest(`合同号 ${poNo} 这个季节已经用过了，换一个`);
  }

  /**
   * 导出用：采购订单 + 它名下的物料行。同一货号同料同色（只是用在不同部位）合成一行、数量金额相加——工厂只管每种布每个颜色订多少；
   * 同料同色排一起，方便工厂配缸。
   */
  /** 订单负责人 = 这张单里物料所属货号的业务员（订单信息里定的），都没填就用订单的业务员 */
  const ownerOf = (order, shown, contract) => names(shown.map((l) => l.salesperson)) || (contract && contract.salesperson) || order.owner || "";

  /** pics：货号 → 它的物料图（导出整个订单时几十张合同共用） */
  function exportContext(order, contract, lines, chain, pics = new Map()) {
    const rows = [];
    const byKey = new Map();
    const shown = shownLines(order, lines, chain);
    order = { ...order, owner: ownerOf(order, shown, contract) };
    // 按分数的料采购合同上只写合计（按码的也不拆），明细另附一张「订货明细」
    const packs = new Map(); // 物料名称 → 这张单里它的各货号
    // shortcut: 追加单不附明细（明细是整单的数，不是这次加的）；追加单要明细再按增减拆
    for (const l of order.baseId ? [] : shown) {
      if (!l.pack) continue;
      const k = JSON.stringify([l.name, !!l.pack.rows]); // 同名的料有的按码、有的不按码，分两张
      if (!packs.has(k)) packs.set(k, { name: l.name, list: [] });
      packs.get(k).list.push(l.pack);
    }
    for (const l of shown.flatMap((x) => (x.pack ? [{ ...x, bySize: null }] : splitBySize(x)))) {
      const key = JSON.stringify([l.kind, l.name, l.color, l.shade, l.artNo, l.factory, l.unit, l.price, l.width]);
      const hit = byKey.get(key);
      if (!pics.has(l.styleId)) pics.set(l.styleId, repos.images.materialImages(l.styleId));
      const materialId = l.materialId || String(l.key || "").split(":")[0]; // 锁住的单（frozen）存的老快照没有 materialId，从 key 拆
      const images = linePics(pics.get(l.styleId)[materialId], ...(l.lineAt || [1, 0])); // 老快照没有 lineAt：放全部
      if (hit) {
        if (!hit.images && images) Object.assign(hit, { images, materialId }); // 并成一行的几条物料，谁有图用谁的
        hit.orderMat += l.orderMat;
        hit.extraFee = (Number(hit.extraFee) || 0) + (Number(l.extraFee) || 0);
        hit.amount = round2(hit.orderMat * (Number(l.price) || 0) + hit.extraFee); // 照合起来的数算：各自取到分再加，纸上数量 × 单价对不上
        continue;
      }
      const row = { ...l, materialId, images };
      byKey.set(key, row);
      rows.push(row);
    }
    // 物料品类 → 名称 → 颜色 → 尺寸 → 发往工厂，都一样的按货号。尺码按标准顺序（不然 L、M、S、XL、XS 按字母排乱了），包装料的尺寸写在部位里
    const sizeAt = (l) => { const i = SIZES.indexOf(l.size); return i < 0 ? SIZES.length + (l.sizeIdx || 0) : i; };
    const packSize = (l) => (l.kind === "packing" && /\d/.test(l.part || "") ? l.part : "");
    rows.sort((a, b) => zh(a.label, b.label) || zh(a.baseName || a.name, b.baseName || b.name) || zh(a.color, b.color)
      || sizeAt(a) - sizeAt(b) || zh(packSize(a), packSize(b)) || zh(a.factory, b.factory) || zh(a.artNo, b.artNo) || a.matIdx - b.matIdx);
    return { contract, order, lines: rows, packs: [...packs.values()] };
  }

  return {
    lineKey,
    /** 出库页撤销了照入库带的出库：这几张单照入库重算带出的出库 */
    countedBacks,
    resyncOut: (ids) => { for (const id of new Set(ids)) { const o = pos.byId(id); if (o) syncAutoOut(rootOf(o), o.contractId); } },
    pruneOrphans: (contractId) => db.tx(() => pruneOrphans(contractId)),
    /** 起服务时清一遍所有季节（老数据里已经有的；照没保存的入库带出来的出库也清掉） */
    pruneAll: () => db.tx(() => contracts.list().reduce((t, c) => t + pruneOrphans(c.id, true), 0)),

    /** 订单页：采购订单列表（件数、金额、入库情况；追加单紧跟在原单后面）、还有没进采购订单的物料的供应商 */
    list(contractId) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const lines = linesOf(contractId);
      const all = pos.listByContract(contractId);
      const noOf = new Map(all.map((o) => [o.id, o.poNo]));
      const orders = all.map((o) => {
        const chain = chainOf(o, all);
        const mine = shownLines(o, lines, chain);
        return {
          id: o.id, poNo: o.poNo, supplier: o.supplier, delivery: o.delivery, lineCount: mine.length,
          baseId: o.baseId, frozen: !!o.frozen, salesperson: names(mine.map((l) => l.salesperson)) || o.owner || "",
          qty: round2(mine.reduce((t, l) => t + l.orderMat, 0)), amount: round2(mine.reduce((t, l) => t + l.amount, 0)),
          units: [...new Set(mine.map((l) => l.unit).filter(Boolean))],
          kinds: [...new Set(mine.map((l) => l.kind).filter(Boolean))], // 合同里有哪几类物料（采购合同页按类别筛；老表的号 FL、YX 看不出类别）
          receipt: receiptState(o),
          sortKey: [noOf.get(rootOf(o)) || "", chain.findIndex((x) => x.id === o.id)],
        };
      }).sort((a, b) => zh(a.sortKey[0], b.sortKey[0]) || a.sortKey[1] - b.sortKey[1]) // 合同号 A-Z，追加单跟在原单后面
        .map(({ sortKey: _k, ...o }) => o);
      const suppliers = new Map();
      for (const l of lines) {
        if (!l.supplier) continue;
        const s = suppliers.get(l.supplier) || { supplier: l.supplier, open: 0, total: 0 };
        s.total++;
        if (!l.poId) s.open++;
        suppliers.set(l.supplier, s);
      }
      return {
        orders,
        suppliers: [...suppliers.values()].sort((a, b) => b.open - a.open || zh(a.supplier, b.supplier)),
      };
    },

    get,

    /**
     * 新建：keys（物料页勾的物料行）给了就只挂这些（都得是这个季节、没进采购合同、同一个供应商、采购数大于 0），
     * 订单负责人默认 = 第一个勾的货号的业务员；没给 keys 就挂这个供应商还没进采购合同的全部物料行。条款沿用上一次的
     */
    create(contractId, input, user) {
      const contract = contracts.byId(contractId);
      if (!contract) throw notFound("找不到这个订单");
      const body = input || {};
      const supplier = V.text(body.supplier, "供应商", { required: true, max: 50 });
      const poNo = V.text(body.poNo, "合同号", { required: true, max: 50 });
      assertNoFree(contractId, poNo);
      const refs = materials.lineRefsByContract(contractId).filter((r) => r.kind !== "labor");
      let open = refs.filter((r) => !r.poId && r.supplier === supplier);
      let owner = contract.salesperson;
      if (body.keys !== undefined) {
        const keys = [...new Set((Array.isArray(body.keys) ? body.keys : []).map(String))];
        if (!keys.length) throw badRequest("没有要采购的物料");
        const live = new Map(linesOf(contractId).map((l) => [l.key, l]));
        const byKey = new Map(refs.map((r) => [lineKey(r.materialId, r.colorIdx), r]));
        open = keys.map((k) => {
          const r = byKey.get(k);
          const l = live.get(k);
          if (!r || !l) throw badRequest("有物料不在这个季节了，刷新页面再试");
          if (r.poId) throw badRequest("有物料已经进了别的采购合同，刷新页面再试");
          if (r.supplier !== supplier) throw badRequest("一张采购合同只能一个供应商");
          if (!(l.orderMat > 0)) throw badRequest(`${l.artNo} ${l.name} ${l.color || ""} 不用采购（数量是 0），刷新页面再试`.replace(/ +/g, " "));
          return r;
        });
        owner = live.get(keys[0]).salesperson || owner;
      }
      const id = uid();
      db.tx(() => {
        pos.insert({
          id, contractId, poNo, supplier, contact: "", delivery: "",
          owner, orderDate: today(),
          // 条款每张新合同都从标准版开始；在某张合同里改只改那一张
          quality: DEFAULT_QUALITY, printNote: DEFAULT_PRINT_NOTE, testNote: DEFAULT_TEST_NOTE,
          createdBy: user.id,
        });
        assign(id, open, []);
        contracts.touch(contractId, user.id);
        oplog.add({ contractId, user, action: "新建采购订单", detail: `${poNo} ${supplier}` });
      });
      return pos.byId(id);
    },

    /**
     * 改抬头、条款；add / drop 是页面上这次勾上、取消的物料行（只改这些，别人在别处的改动不受影响）。
     * 勾上别的采购订单里的就挪过来；取消只摘本来在这张里的；物料行已经不在了（删了、色组重排了）就跳过。
     * 追加过的（锁住的）只能改抬头、条款，勾选到最后一张追加单里改；物料行一律挂在原单上。
     */
    update(id, input, user) {
      const cur = mustGet(id);
      const body = input || {};
      const fields = readFields(body, cur);
      // 只在改了编号时查重：上线前已经重了的老单子照样能改别的
      if (fields.poNo !== cur.poNo) assertNoFree(cur.contractId, fields.poNo, id);
      const keys = (list) => new Set((Array.isArray(list) ? list : []).map(String));
      const add = keys(body.add);
      const drop = keys(body.drop);
      if (cur.frozen && (add.size || drop.size)) throw badRequest(`${cur.poNo} 已经追加过，数量锁住了；要加减物料到最后一张追加单里改`);
      const root = rootOf(cur);
      db.tx(() => {
        pos.update(id, fields);
        if (add.size || drop.size) {
          const refs = materials.lineRefsByContract(cur.contractId).filter((r) => r.kind !== "labor");
          const key = (r) => lineKey(r.materialId, r.colorIdx);
          const moveIn = refs.filter((r) => add.has(key(r)) && r.poId !== root);
          assign(root, moveIn, refs.filter((r) => drop.has(key(r)) && r.poId === root));
          // 入过库的：照入库带的出库跟着物料行走（挪走的删掉、挪来的分一份）；挪出来的那串也重算
          for (const r of new Set([root, ...moveIn.map((x) => x.poId).filter(Boolean)])) syncAutoOut(r, cur.contractId);
          pruneOrphans(cur.contractId);
        }
        contracts.touch(cur.contractId, user.id);
      });
      return get(id);
    },

    /** 物料页「生成采购合同」：还没进采购合同的物料行（采购数 = 需要 − 已用库存）和各类默认合同号 */
    openLines(contractId) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const lines = linesOf(contractId).filter((l) => !l.poId).map(({ key, styleId, artNo, colorIdx, colorName, kind, name, supplier, unit, color, price,
        need, stockUsed, orderMat, amount, toInt, bySize }) => ({ key, styleId, artNo, colorIdx, colorName, kind, name, supplier, unit, color, price,
        need, stockUsed, orderMat, amount, toInt, bySize }));
      return { lines, nextNos: nextNos(pos.listByContract(contractId).map((o) => o.poNo)) };
    },

    /**
     * 追加弹窗（id 是链上任意一张）：链上跟 key 那行同类同名的物料行（跨货号），
     * 实裁需要（need）、已采购（链上各张的明细相加）、已用库存、缺口 = 需要 − 已采购 − 已用库存；按码的每码一样算
     */
    appendPreview(id, key) {
      const cur = mustGet(id);
      const chain = chainOf(cur);
      const root = chain.find((o) => o.id === rootOf(cur));
      const lines = linesOf(cur.contractId, root.id);
      const at = lines.find((l) => l.key === key && l.poId === root.id);
      if (!at) throw badRequest("这条物料不在这张采购合同上，刷新页面再试");
      const effs = chain.map((o) => effectiveLines(o, lines, chain));
      const rows = lines.filter((l) => l.poId === root.id && l.kind === at.kind && l.name === at.name).map((l) => {
        const mine = effs.flatMap((e) => e.filter((x) => x.key === l.key));
        const bought = round2(mine.reduce((t, x) => t + (Number(x.orderMat) || 0), 0));
        const sizes = l.bySize && l.bySize.map(([size, spec]) => {
          const b = round2(mine.reduce((t, x) => t + sizeQty(x, size), 0));
          const need = l.inBySize[size] || 0, used = l.usedBySize[size] || 0;
          return { size, spec, need, bought: b, used, gap: round2(need - b - used) };
        });
        return { key: l.key, styleId: l.styleId, artNo: l.artNo, colorIdx: l.colorIdx, colorName: l.colorName, color: l.color, name: l.name, unit: l.unit,
          toInt: l.toInt, need: l.inMat, bought, used: l.stockUsed, gap: round2(l.inMat - bought - l.stockUsed), sizes };
      });
      return { rootId: root.id, rootNo: root.poNo, supplier: root.supplier, poNo: appendNo(cur.contractId, root.poNo), rows };
    },

    /**
     * 追加：lines = [{ key, qty } | { key, sizes: {尺码: 数} }]（按码订的按码填）。链上最后一张没锁就按现在的数锁住，
     * 新建一张同供应商、同条款的追加单（编号默认 ML001A），它的明细就是填的数（每行照实时那条物料行，建好就锁住）
     */
    append(id, input, user) {
      const cur = mustGet(id);
      const body = input || {};
      const chain = chainOf(cur);
      const root = chain.find((o) => o.id === rootOf(cur));
      const last = chain[chain.length - 1];
      const poNo = V.text(body.poNo, "合同号", { required: true, max: 50 });
      assertNoFree(cur.contractId, poNo);
      const lines = linesOf(cur.contractId, root.id);
      const live = new Map(lines.map((l) => [l.key, l]));
      const add = [];
      for (const x of new Map((Array.isArray(body.lines) ? body.lines : []).map((x) => [String(x && x.key), x || {}])).values()) {
        const l = live.get(String(x.key));
        if (!l) throw badRequest("有物料不在这张采购合同上，刷新页面再试");
        const label = `${l.artNo} ${l.name} ${l.color || ""}`.trim();
        let bySize = null, qty;
        if (l.bySize) {
          if (!x.sizes || typeof x.sizes !== "object") throw badRequest(`${label} 按尺码订的，要按码填追加数`);
          bySize = l.bySize.map(([size, spec]) => [size, spec, V.number(x.sizes[size], `${label} ${size} 追加数`, { max: 1e9 }) || 0]);
          qty = round2(bySize.reduce((t, r) => t + r[2], 0));
        } else qty = V.number(x.qty, `${label} 追加数`, { max: 1e9 }) || 0;
        if (qty > 0) add.push({ ...l, orderMat: qty, bySize, extraFee: 0, amount: round2(qty * (Number(l.price) || 0)) });
      }
      if (!add.length) throw badRequest("没有要追加的数量");
      const id2 = uid();
      db.tx(() => {
        if (!last.frozen) pos.setFrozen(last.id, shownLines(last, lines, chain));
        pos.insert({
          id: id2, contractId: cur.contractId, poNo, supplier: last.supplier, contact: "", delivery: "", owner: last.owner, orderDate: today(),
          quality: last.quality, printNote: last.printNote, testNote: last.testNote, baseId: root.id, createdBy: user.id,
        });
        pos.setFrozen(id2, add);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "追加采购合同", detail: `${root.poNo} → ${poNo}` });
      });
      return pos.byId(id2);
    },

    /** 删除：追加过的先删后面的追加单；删的是第一张追加单时原单解锁（数量重新实时算），前面还有追加单就照样锁着 */
    remove(id, user) {
      const cur = mustGet(id);
      const chain = chainOf(cur);
      const at = chain.findIndex((o) => o.id === id);
      if (at < chain.length - 1) throw badRequest(`${cur.poNo} 后面还有追加单 ${chain[chain.length - 1].poNo}，先删掉追加单`);
      if (isReceived(cur)) throw badRequest(`${cur.poNo} 已经入库了，先在采购入库里撤销入库再删`);
      db.tx(() => {
        pos.remove(id);
        if (at === 1) pos.setFrozen(chain[0].id, null);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "删除采购订单", detail: `${cur.poNo} ${cur.supplier}` });
      });
    },

    exportContext(id) {
      const order = mustGet(id);
      return exportContext(order, contracts.byId(order.contractId), linesFor(order));
    },

    /** 整个订单能采购的物料行（带货号信息、采购数）：导出车缝、包装物料、面料分厂发货明细、采购合同用 */
    lines: (contractId) => linesOf(contractId),
    /** 整个订单导出用：每张采购订单一份（追加单也是一份）；lines = 上面那份，按工厂 / 供应商导出时用 keep 筛（锁住的单存的行也筛） */
    exportContexts(contractId, all, keep) {
      const lines = keep ? all.filter(keep) : all;
      const list = pos.listByContract(contractId);
      const contract = contracts.byId(contractId), pics = new Map();
      return list.map((o) => exportContext(keep && o.frozen ? { ...o, frozen: o.frozen.filter(keep) } : o, contract, lines, chainOf(o, list), pics));
    },

    /** 采购入库页：这个季节（不给就全部）的采购订单，带订料金额、入库日期、入库单号、实收金额 */
    receipts(contractId) {
      const all = pos.listAll(contractId);
      const linesBy = new Map();
      const out = all.map((o) => {
        if (!linesBy.has(o.contractId)) linesBy.set(o.contractId, linesOf(o.contractId));
        const mine = shownLines(o, linesBy.get(o.contractId), chainOf(o, all));
        return {
          id: o.id, poNo: o.poNo, baseId: o.baseId, supplier: o.supplier, contractId: o.contractId, contractNo: o.contractNo,
          salesperson: names(mine.map((l) => l.salesperson)) || o.salesperson, customer: o.customer, orderDate: o.orderDate, delivery: o.delivery, createdAt: o.createdAt,
          kinds: [...new Set(mine.map((l) => l.kind))], orderAmount: round2(mine.reduce((t, l) => t + l.amount, 0)),
          receipt: receiptState(o),
        };
      });
      const noOf = new Map(all.map((o) => [o.id, o.poNo]));
      const root = (o) => noOf.get(o.baseId) || o.poNo;
      return out.sort((a, b) => zh(a.contractNo, b.contractNo) || zh(root(a), root(b)) || (!!a.baseId - !!b.baseId) || zh(a.poNo, b.poNo)); // 合同号 A-Z，追加单跟在原单后面
    },

    receipt,

    /**
     * 存第 batch 批入库（不给 = 最后一批）：入库日期 date（老页面传 receivedOn 也认）+ 每行 { key, qty, sizes: {尺码: 数}, checked }
     * （没传的照现在的：存过的用存下的，没存过的照「采购数 − 前几批」）。
     * 按码的行：传了 sizes 实收 = 各码相加；只改了 qty 的按各码采购数的比例分到各码。
     * 一存就是入库了：所有行都存下（以后采购订单再改也不跟着变），没填日期的记今天；单价存当时的（以后物料行不在了，库存金额还算得出来）。
     * clear = 撤销这一批，只能撤最后一批：第一批是全部清掉（入库单号留着），后面的批整批删掉
     */
    saveReceipt(id, input, user) {
      const cur = mustGet(id);
      const body = input || {};
      const view = batchOf(cur, body.batch);
      // 明细里修正前几批的附加费用：存到那一批（feeBatch），返回的还是正在看的这批
      const k = body.feeBatch !== undefined ? batchOf(cur, body.feeBatch) : view;
      const detail = k ? `${cur.poNo} 第 ${k + 1} 批` : cur.poNo; // 操作记录里写哪一批
      if (body.clear) {
        if (k < cur.receipts.length - 1) throw badRequest("先撤销后面的批");
        if (!k && cur.backs.length) throw badRequest(`这张合同冲过，先撤销冲 ${cur.backs.map((b) => b.no).join("、")}`);
        checkBacks({ ...cur, receipts: cur.receipts.slice(0, k) });
        db.tx(() => {
          pos.setReceipts(id, cur.receipts.slice(0, k), cur.receiptNo);
          syncAutoOut(rootOf(cur), cur.contractId);
          contracts.touch(cur.contractId, user.id);
          oplog.add({ contractId: cur.contractId, user, action: "撤销入库", detail });
        });
        return receipt(id);
      }
      const raw = body.date !== undefined ? body.date : body.receivedOn;
      const was = cur.receipts[k] ? cur.receipts[k].date : "";
      let receivedOn = raw === undefined ? was : date(raw, "入库日期");
      if (raw !== undefined && receivedOn > today()) throw badRequest("入库日期不能晚于今天");
      if (raw !== undefined && receivedOn && receivedOn < "2000") throw badRequest("入库日期不对");
      const sent = new Map((Array.isArray(body.rows) ? body.rows : []).map((r) => [String(r && r.key), r || {}]));
      const lines = linesFor(cur);
      const rows = receiptRows(cur, shownLines(cur, lines), k);
      const keep = rows.map((r) => {
        const s = sent.get(r.key);
        const label = `${r.artNo || ""} ${r.name} ${r.color} 入库数量`.trim();
        let qty = s && s.qty !== undefined ? V.number(s.qty, label, { max: 1e9 }) : r.qty;
        let sizes = r.sizes;
        const tpl = r.ordSizes || r.sizes;
        if (tpl && s && s.sizes && typeof s.sizes === "object") {
          const has = new Map((r.sizes || r.ordSizes).map(([size, , q]) => [size, q])); // 没传的码照旧
          sizes = tpl.map(([size, spec]) => [size, spec, (Object.hasOwn(s.sizes, size) ? V.number(s.sizes[size], `${label} ${size}`, { max: 1e9 }) : has.get(size)) || 0]);
          qty = round2(sizes.reduce((t, x) => t + x[2], 0));
        } else if (tpl && s && s.qty !== undefined && qty !== r.qty) { // 数没变（页面上点保存也带 qty）就不重分，免得冲掉按码填的
          const sh = qty === null ? null : split(qty, tpl.map((x) => x[2]), r.toInt && Number.isInteger(qty));
          sizes = sh && tpl.map(([size, spec], i) => [size, spec, sh[i]]);
        }
        const checked = s && s.checked !== undefined ? !!s.checked : r.checked;
        const fee = s && s.fee !== undefined ? V.number(s.fee, `${label.replace(/入库数量$/, "")}附加费用`, { max: 1e9 }) : r.batchFee;
        const factory = s && s.factory !== undefined ? V.text(s.factory, `${label.replace(/入库数量$/, "")}服装工厂`, { max: 50 }) : r.factory;
        return { kind: r.kind, name: r.name, color: r.color, unit: r.unit, styleId: r.styleId, artNo: r.artNo, gsm: r.gsm, factory,
          salesperson: r.salesperson, price: r.price, qty, checked, sizes, ...(fee != null ? { fee } : {}) };
      });
      if (!receivedOn) receivedOn = today();
      const receiptNo = cur.receiptNo || slipNo("入", contracts.byId(cur.contractId).contractNo, cur.poNo);
      const receipts = cur.receipts.slice();
      receipts[k] = { date: receivedOn, rows: keep };
      const backs = followReceipt(cur.backs, keep);
      checkBacks({ ...cur, receipts, backs });
      db.tx(() => {
        pos.setReceipts(id, receipts, receiptNo);
        if (backs.length) pos.setBacks(id, backs);
        syncAutoOut(rootOf(cur), cur.contractId, { moved: { [`${id}:${k}`]: was } });
        contracts.touch(cur.contractId, user.id);
        if (!(cur.receipts[k] && cur.receipts[k].rows.length)) oplog.add({ contractId: cur.contractId, user, action: "入库", detail });
      });
      return receipt(id, view);
    },

    /**
     * 冲（质量不行，退回供应商）：算负的入库，库存、应付供应商、货号成本都减；没有服装工厂。已经发给工厂的先在出库页退库，再冲。
     * items = [{ key: 入库那一行, qty 或 sizes: {尺码: 数} }]（数填正的），不能超过这行入库的（各批合计 − 已经冲的）；库存够不够由库存那边看（见 services/index.js）。
     * 号 = 冲 + 合同的号 + -1、-2…（一张合同接着排）；no 给了是改那一张，号照旧。返回这张合同的入库，back = 这张冲的号
     */
    saveBack(id, input, user) {
      const cur = mustGet(id), body = input || {};
      const at = body.no ? cur.backs.findIndex((b) => b.no === body.no) : cur.backs.length;
      if (at < 0) throw notFound("这张冲没有了，刷新页面再试");
      const day = date(body.date, "冲的日期") || today();
      if (day > today()) throw badRequest("冲的日期不能晚于今天");
      if (day < "2000") throw badRequest("冲的日期不对");
      const items = new Map((Array.isArray(body.items) ? body.items : []).map((x) => [String(x && x.key), x || {}]));
      const others = cur.backs.filter((_, i) => i !== at);
      const rows = receiptRows({ ...cur, backs: others }, shownLines(cur, linesFor(cur)), 0);
      if ([...items.keys()].some((key) => !rows.some((r) => r.key === key))) throw badRequest("这张入库变了，刷新页面再试");
      const keep = [];
      for (const r of rows) {
        const it = items.get(r.key);
        if (!it) continue;
        const label = [r.artNo, r.name, r.color].filter(Boolean).join(" ");
        const read = (v, has, size) => {
          const q = V.number(v, `${label}${size ? ` ${size}` : ""} 冲的数量`, { max: 1e9 }) || 0;
          if (q > has + 5e-3) throw badRequest(`${label}${size ? ` ${size}` : ""} 只入库 ${round2(Math.max(0, has))} ${r.unit}，冲不能超过这个数`);
          return q;
        };
        let qty, sizes = null;
        if (r.got.sizes) {
          if (!it.sizes || typeof it.sizes !== "object") throw badRequest(`${label} 是按码的，要按码填冲的数量`);
          sizes = r.got.sizes.map(([size, spec, has]) => [size, spec, read(it.sizes[size], has, size)]).filter((x) => x[2]);
          qty = round2(sizes.reduce((t, x) => t + x[2], 0));
        } else qty = read(it.qty, r.got.qty);
        if (!qty) continue;
        // 单价照入库时存的：采购合同后来改了价、入库还没再存的，不按新价冲。shortcut: 几批入库存的价不一样、冲的又超过那一批，先都按一个价，入库再存一次就对上
        const got = cur.receipts.flatMap((b) => b.rows).filter((y) => y.checked && y.qty && y.styleId === r.styleId && receiptKey(y) === receiptKey(r));
        const paid = got.find((y) => rowKey(y) === r.key) || got.at(-1) || r;
        keep.push({ kind: r.kind, name: r.name, color: r.color, unit: r.unit, styleId: r.styleId, artNo: r.artNo, gsm: r.gsm, salesperson: r.salesperson, price: paid.price, qty, sizes });
      }
      if (!keep.length) throw badRequest("请填冲的数量");
      const base = `${slipNo("冲", contracts.byId(cur.contractId).contractNo, cur.poNo)}-`;
      const no = body.no || base + (Math.max(0, ...cur.backs.map((b) => Number(b.no.slice(b.no.lastIndexOf("-") + 1)) || 0)) + 1);
      const backs = cur.backs.slice();
      backs[at] = { no, date: day, rows: keep };
      // 这种料有入库点了修改还没再存，剩下的不够冲：冲会先不算，库存就看不出超没超
      const on = new Set(countedBacks({ ...cur, backs }).backs[at].rows), idle = keep.find((r) => !on.has(r));
      if (idle) throw badRequest(`${[idle.artNo, idle.name, idle.color].filter(Boolean).join(" ")} 有入库点了修改还没保存，先保存再冲`);
      db.tx(() => {
        setBacks(cur, backs, user, body.no ? "改冲" : "冲", no);
      });
      return { ...receipt(id), back: no };
    },

    /** 撤销一张冲：入库、应付、成本都回来 */
    removeBack(id, input, user) {
      const cur = mustGet(id), no = input && input.no;
      if (!cur.backs.some((b) => b.no === no)) throw notFound("这张冲没有了，刷新页面再试");
      db.tx(() => setBacks(cur, cur.backs.filter((b) => b.no !== no), user, "撤销冲", no));
      return receipt(id);
    },

    /** 加一批：接一个空批（日期今天，号 = 第一批的号 + 下一个字母），最后一批还一行没存就不让加；返回新的这批（退库在采购出库那边） */
    addBatch(id, user) {
      const cur = mustGet(id);
      const last = cur.receipts[cur.receipts.length - 1];
      if (!last || !last.rows.length) throw badRequest("上一批还没入库");
      if (cur.receipts.length > 26) throw badRequest("一张采购合同最多分 27 批入库"); // 号尾 A–Z 用完了
      db.tx(() => {
        pos.setReceipts(id, [...cur.receipts, { date: today(), rows: [] }], cur.receiptNo);
        contracts.touch(cur.contractId, user.id);
      });
      return receipt(id);
    },

    /**
     * 采购入库台账（照参考表：入库日期、合同号、业务员、供应商、采购品名、颜色、克重、入库数量、单位、采购单价、采购金额、服装工厂）：
     * 入过库的每一行（分批的每批各列），按入库日期排；冲（退回供应商）的是负数，不写服装工厂；contractId 给了只要这个季节的，
     * f 是采购入库页上的筛选（业务员、供应商、状态、关键字，po = 只要这张合同）
     */
    receiptLedger(contractId, f = {}) {
      const kw = String(f.kw || "").trim().toLowerCase();
      const hit = (o) => {
        if ((f.po && o.id !== f.po) || (f.supplier && o.supplier !== f.supplier) || f.status === "none") return false;
        const rc = receiptState(o);
        return !kw || [o.poNo, o.supplier, rc.no, ...rc.batches.map((b) => b.no), ...rc.backs.map((b) => b.no)].some((v) => String(v ?? "").toLowerCase().includes(kw));
      };
      const all = pos.listAll(contractId);
      const linesBy = new Map(); // 一个订单的物料行只算一次（每张单都算一遍整季货号太慢）
      const rows = [];
      for (const o of all) {
        if (!isReceived(o) || !hit(o)) continue;
        if (!linesBy.has(o.contractId)) linesBy.set(o.contractId, linesOf(o.contractId));
        const eff = shownLines(o, linesBy.get(o.contractId), chainOf(o, all));
        // 台账照参考表不分货号：同一种料几个货号的加起来一行，服装工厂写在一起
        const put = (list, date) => {
          const merged = new Map();
          for (const row of list) {
            if (!row.qty) continue;
            if (f.sp && !String(row.salesperson || o.salesperson || "").split("、").includes(f.sp)) continue;
            for (const r of sizeRows(row)) {
              const key = `${receiptKey(r)}\n${r.price == null ? "" : Math.round(Number(r.price) * 1e4) / 1e4}`; // 单价不同分行，不算加权平均价
              const m = merged.get(key) || { date, no: o.poNo, supplier: o.supplier, name: r.name, color: r.color,
                gsm: r.gsm, qty: 0, unit: r.unit, value: 0, priced: 0, factories: [], sps: [], parts: {} };
              m.qty += r.qty;
              if (r.price !== null && r.price !== undefined) { m.value += r.qty * Number(r.price); m.priced += r.qty; }
              m.parts[r.factory || ""] = (m.parts[r.factory || ""] || 0) + r.qty; // 各服装工厂几多（应付供应商用）
              if (r.factory && r.qty > 0 && !m.factories.includes(r.factory)) m.factories.push(r.factory);
              m.sps.push(r.salesperson);
              merged.set(key, m);
            }
          }
          for (const { value, priced, factories, sps, ...m } of merged.values()) {
            rows.push({ ...m, salesperson: names(sps) || o.salesperson || "", qty: round2(m.qty), price: priced ? value / priced : null, factory: factories.join("、") });
          }
        };
        o.receipts.forEach((b, k) => put(receiptRows(o, eff, k).filter((r) => r.checked), b.date)); // 没点保存的行不算入过库（跟库存、出库一样）
        const back = o.backs.length ? backRows(receiptRows(countedBacks(o), eff, 0)) : [];
        for (const b of o.backs) put(back.filter((r) => r.no === b.no).map((r) => ({ ...r, qty: -r.qty, sizes: r.sizes && r.sizes.map(([size, spec, q]) => [size, spec, -q]), factory: "冲" })), b.date);
      }
      return ledgerOrder(rows);
    },

    /** 导出入库单用：一张采购订单的一批一组，按码的每码一行；还没入库的照带入的数（页面上看到的就是导出的）；back 给了是那张冲 */
    receiptSlip(id, batch, back) {
      const { order, contract, rows, batch: k } = receipt(id, batch);
      const b = back && order.backs.find((x) => x.no === back);
      if (back && !b) throw notFound("这张冲没有了，刷新页面再试");
      const list = b ? backRows(rows).filter((r) => r.no === back) : rows.filter((r) => r.checked && r.qty); // 只导点过「保存」的行
      return {
        title: b ? "冲单" : "入库单", party: order.supplier, date: b ? b.date : order.receivedOn, no: b ? b.no : order.batches[k].no, withArtNo: true,
        groups: [{ no: order.poNo, salesperson: names(list.map((r) => r.salesperson)) || contract.salesperson, rows: list.flatMap(sizeRows) }],
      };
    },

    /** 导入老表：按每行写的采购合同号找这个季节里同号的采购合同（不分大小写），没有就建一张，返回 { id } */
    ensureByNo(contractId, rawNo, supplier, user) {
      const poNo = String(rawNo).trim().slice(0, 50);
      if (!poNo) return { id: null };
      const hit = pos.listByContract(contractId).find((p) => p.poNo.toLowerCase() === poNo.toLowerCase());
      if (hit) return { id: rootOf(hit) }; // 物料行一律挂原单（写的是追加单号也挂到它的原单上）
      const contract = contracts.byId(contractId);
      const id = uid();
      pos.insert({
        id, contractId, poNo, supplier, contact: "", delivery: "", owner: contract.salesperson,
        orderDate: "", quality: DEFAULT_QUALITY, printNote: DEFAULT_PRINT_NOTE, testNote: DEFAULT_TEST_NOTE, createdBy: user.id,
      });
      return { id };
    },
  };
}

module.exports = { createPurchaseOrdersService, nextNos, gsmText, sizeRows };
