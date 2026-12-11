"use strict";
// 采购订单（库里叫 purchase_orders）：在订单里勾物料行（可以跨货号，单选多选都行），生成面料/辅料采购订单。
// 明细（名称、门幅、颜色、单价、订料数、金额）都从货号的物料现算，物料改了采购订单跟着变；抬头和条款存在采购订单上。
// 追加订单：客户中途加数量，在采购订单上点「追加订单」：这张的明细锁住（frozen，以后不再变），新出一张 ML001A，
// 数量 = 现在算出来的 − 前面几张已经订的。物料行的 po_id 一律指原单（链头）；只有最后一张能改勾选、能删。
// 采购入库：一张采购订单入一次库，同名同色同单位一行，填实收数；单价跟采购订单走；导出入库单。
const { badRequest, notFound } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");
const { DEFAULT_QUALITY, DEFAULT_PRINT_NOTE, DEFAULT_TEST_NOTE } = require("../domain/po-terms");
const { roundsToInt } = require("../../shared/calc");
const { slipNo } = require("../domain/slip-no");

/** 物料行在页面和接口里的标识：物料 id + 色组号（不分色组的物料色组号为空） */
const lineKey = (materialId, colorIdx) => `${materialId}:${colorIdx == null ? "" : colorIdx}`;
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京时间
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
const norm = (v) => String(v == null ? "" : v).trim();
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
const nonZero = (l) => Math.abs(l.orderMat) > 1e-9 || Math.abs(Number(l.extraFee) || 0) > 1e-9 || (l.bySize || []).some(([, , q]) => Math.abs(q) > 1e-9);
/** 入库一行的标识：同类、同名、同色、同单位的合一行 */
const receiptKey = (r) => JSON.stringify([r.kind, norm(r.name), norm(r.color), norm(r.unit)]);
/** 入库单上的一行：同一种料、同一个货号（以前没分货号存的 styleId 没有，算空） */
const rowKey = (r) => JSON.stringify([r.kind, norm(r.name), norm(r.color), norm(r.unit), r.styleId || ""]);
/** 克重：200 → 200GSM；一行里有几种克重写成 200/220GSM；都没填是空 */
const gsmText = (list) => {
  const u = [...new Set(list.filter((v) => v !== null && v !== undefined && v !== "").map(Number))];
  return u.length ? `${u.join("/")}GSM` : "";
};

/**
 * 按份额把 total 分给几行（份额是各行订料数；都是 0 就平分）：取整的按 1 分、留小数的按 0.01 分，
 * 零头给小数部分大的，几行加起来正好是 total
 */
function split(total, weights, toInt) {
  const unit = toInt ? 1 : 0.01;
  const w = weights.map((x) => Math.max(0, Number(x) || 0));
  const sum = w.reduce((a, b) => a + b, 0);
  const raw = w.map((x) => (sum > 0 ? (total * x) / sum : total / w.length) / unit);
  const out = raw.map((x) => Math.floor(x + 1e-9));
  let left = Math.round(total / unit) - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k][1]]++;
  return out.map((n) => Math.round(n * unit * 100) / 100);
}

/** 每码规格：数字连着单位写（30cm）；没填是空 */
const specText = (m, size) => (m.sizeSpecs && m.sizeSpecs[size] ? `${m.sizeSpecs[size]}${m.sizeSpecUnit || ""}` : "");

/** 编号往后顺一个：ML026 → ML027（taken 里有的跳过）；结尾不是数字的不猜 */
function nextNo(prev, taken) {
  if (!prev) return taken("ML001") ? "" : "ML001";
  const m = /^(.*?)(\d+)$/.exec(prev);
  if (!m) return "";
  for (let n = Number(m[2]) + 1; n < Number(m[2]) + 1000; n++) {
    const no = m[1] + String(n).padStart(m[2].length, "0");
    if (!taken(no)) return no;
  }
  return "";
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
    if (!o) throw notFound("找不到这张采购订单");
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

  /** 追加单默认编号：原单号 + A、B、C…（全公司没用过的） */
  function appendNo(rootNo) {
    for (let i = 0; i < 26; i++) {
      const no = `${rootNo}${String.fromCharCode(65 + i)}`;
      if (!pos.byNo(no)) return no;
    }
    return "";
  }

  /** 存下的实收按行找；以前没分货号存的（没有 styleId）按这张单里各货号的订料数分开，分不出去的原样留着 */
  function savedRows(order, rows) {
    const saved = new Map();
    for (const x of order.received) {
      const g = x.styleId === undefined ? rows.filter((r) => receiptKey(r) === receiptKey(x)) : [];
      if (!g.length) { saved.set(rowKey(x), x); continue; }
      const shares = x.qty === null || x.qty === undefined ? g.map(() => null)
        : split(x.qty, g.map((r) => r.ordered), g.every((r) => r.toInt) && Number.isInteger(x.qty));
      g.forEach((r, i) => saved.set(r.key, { ...x, styleId: r.styleId, artNo: r.artNo, factory: r.factory, qty: shares[i] }));
    }
    return saved;
  }

  /**
   * 入库的行：同类同名同色同单位、同一个货号的合一行（入库单上写货号），订料数相加、单价按订料数加权（一般都一样）；
   * 同一种料的几个货号排在一起（group 一样）。实收数先照订料数一模一样代入（未保存）；入过库的用存下的，点过「保存」的 checked。
   * 以前入过、现在采购订单里没有了的行照样列出来（orphan），实收数和单价用存下的
   */
  function receiptRows(order, eff) {
    const rows = new Map();
    const groupAt = new Map();
    for (const l of eff) {
      const key = rowKey(l);
      if (!groupAt.has(receiptKey(l))) groupAt.set(receiptKey(l), groupAt.size);
      const r = rows.get(key) || { key, kind: l.kind, name: norm(l.name), color: norm(l.color), unit: norm(l.unit), styleId: l.styleId, artNo: l.artNo,
        factory: norm(l.factory), ordered: 0, value: 0, priced: 0, first: null, gsms: [], toInt: true };
      r.ordered += Number(l.orderMat) || 0;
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
    const saved = savedRows(order, [...rows.values()]);
    const out = [...rows.values()].map((r) => {
      const price = r.priced > 0 ? r.value / r.priced : r.first;
      const got = saved.get(r.key);
      const ordered = round2(r.ordered);
      return {
        key: r.key, kind: r.kind, name: r.name, color: r.color, unit: r.unit, styleId: r.styleId, artNo: r.artNo, gsm: gsmText(r.gsms), factory: r.factory,
        ordered, price, qty: got ? got.qty : ordered, checked: !!(got && got.checked), saved: !!got, group: groupAt.get(receiptKey(r)),
      };
    });
    for (const [key, x] of saved) {
      if (!rows.has(key)) {
        const g = groupAt.get(receiptKey(x));
        out.push({ key, kind: x.kind, name: x.name, color: x.color, unit: x.unit, styleId: x.styleId || "", artNo: x.artNo || "", gsm: x.gsm || "",
          factory: x.factory || "", ordered: null, price: x.price, qty: x.qty, checked: !!x.checked, saved: true, orphan: true, group: g === undefined ? 1e9 : g });
      }
    }
    return out.sort((a, b) => a.group - b.group);
  }

  /** 实收金额：每行先取到分再加（跟入库单一样） */
  const receivedAmount = (rows) => rows.reduce((t, r) => t + (r.qty == null ? 0 : round2(r.qty * (Number(r.price) || 0))), 0);
  /** 入库情况（列表、采购订单页用）：入库日期、几行、几行校正过、实收金额；没入库是 null */
  const receiptState = (o) => (o.received.length
    ? { receivedOn: o.receivedOn, no: o.receiptNo, rows: o.received.length, checked: o.received.filter((r) => r.checked).length, amount: receivedAmount(o.received) }
    : null);

  /**
   * 出库照入库带入：原单和追加单入过库的，每个货号每种料的实收数按这个货号里这种料各物料行的订料数分下去，
   * 记成那条物料行的出库批次（auto = 未校正，po = 照哪张单的入库带的，ref = 带入的数，日期 = 入库日期，来源不写 = 本单）。
   * 入库改了、撤销了、物料行挪出这串采购订单了，auto 的跟着重算、删掉，人填的日期、匹数、附加费用留着；
   * 有人校正过的那批，只是它那张单的份额不再带（追加单入库照样带）；出库全是手填的物料行（老数据）整条不动。
   * moved = { 采购订单 id: 改之前的入库日期 }：没人改过的出库日期跟着入库日期走。动到的货号版本号 +1
   */
  function syncAutoOut(root, contractId, moved = {}) {
    const chain = pos.chain(root);
    const ids = new Set(chain.map((o) => o.id));
    const lines = chain.some((o) => o.received.length) ? linesOf(contractId) : [];
    const want = new Map(); // 物料行 key → [{ o: 哪张单的入库, qty: 分到的数 }]
    for (const o of chain) {
      if (!o.received.length) continue;
      const eff = effectiveLines(o, lines, chain);
      const groups = new Map();
      for (const l of eff) {
        const k = rowKey(l);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(l);
      }
      for (const r of receiptRows(o, eff)) {
        const g = groups.get(r.key);
        if (!r.saved || !r.qty || !g) continue;
        const shares = split(r.qty, g.map((l) => l.orderMat), g.every((l) => l.toInt !== false) && Number.isInteger(r.qty)); // 实收带小数就按 0.01 分，加起来才等于实收
        g.forEach((l, i) => {
          if (!shares[i]) return;
          if (!want.has(l.key)) want.set(l.key, []);
          want.get(l.key).push({ o, qty: shares[i] });
        });
      }
    }
    const ours = (b) => b.auto && ids.has(b.po);
    const fill = ({ o, qty }, prev) => {
      const was = o.id in moved ? moved[o.id] : o.receivedOn;
      return {
        date: prev && prev.date !== was ? prev.date : o.receivedOn, bolts: prev ? prev.bolts : null, picked: qty,
        extraFee: prev ? prev.extraFee : null, auto: true, po: o.id, ref: qty,
      };
    };
    const touched = new Set();
    for (const r of materials.lineRefsByContract(contractId)) {
      const add = want.get(lineKey(r.materialId, r.colorIdx)) || [];
      if (!add.length && !r.batches.some(ours)) continue;
      if (!r.batches.some((b) => b.po) && r.batches.some((b) => b.picked !== null && b.picked !== undefined)) continue;
      const done = new Set(r.batches.filter((b) => !b.auto && b.po).map((b) => b.po));
      const left = new Map(add.filter((a) => !done.has(a.o.id)).map((a) => [a.o.id, a]));
      // 原来那批就地换（采购出库页按第几批改，顺序不能乱）；新的接在后面
      const next = [];
      for (const b of r.batches) {
        if (!ours(b)) next.push(b);
        else if (left.has(b.po)) { next.push(fill(left.get(b.po), b)); left.delete(b.po); }
      }
      for (const a of left.values()) next.push(fill(a, null));
      if (JSON.stringify(next) === JSON.stringify(r.batches)) continue;
      materials.setLineBatches(r.materialId, r.colorIdx, next);
      touched.add(r.styleId);
    }
    for (const id of touched) repos.styles.bumpVersion(id);
  }

  /** 一张采购订单的入库：抬头 + 所在订单（季节、客户、业务员）+ 每种料一行（订料数、单价、实收数、校正没有） */
  function receipt(id) {
    const order = mustGet(id);
    const all = pos.listByContract(order.contractId);
    const rows = receiptRows(order, shownLines(order, linesOf(order.contractId), chainOf(order, all)));
    const { frozen: _f, received: _r, ...head } = order;
    return {
      order: { ...head, rootId: rootOf(order), received: order.received.length > 0 },
      contract: contracts.byId(order.contractId), rows, amount: receivedAmount(rows),
    };
  }

  /** 订单里所有能采购的物料行（工费除外），带算好的订料数和金额；按尺码订货的带上 [尺码, 规格（数字连单位）, 数量]（导出时按码拆行） */
  function linesOf(contractId) {
    const out = [];
    for (const s of repos.styles.summariesByContract(contractId)) {
      const { doc, computed } = stylesService.context(s.id);
      doc.materials.forEach((m, i) => {
        if (m.kind === "labor") return;
        m.lines.forEach((l, j) => {
          const c = computed.materials[i].lines[j];
          const color = doc.colors.find((x) => x.idx === l.colorIdx);
          out.push({
            key: lineKey(m.id, l.colorIdx), styleId: doc.id, artNo: doc.artNo, factory: doc.factory, matIdx: i,
            colorIdx: l.colorIdx, colorName: color ? color.name : "",
            kind: m.kind, name: m.name || m.label, part: m.part, supplier: m.supplier, unit: m.unit, width: m.width, gsm: m.gsm,
            color: l.color, shade: l.shade, price: l.price, extraFee: c.extraFee,
            orderMat: c.orderMat, amount: round2(c.orderMat * (Number(l.price) || 0) + c.extraFee),
            useMissing: m.netUse == null, poId: l.poId, toInt: roundsToInt(m),
            bySize: c.bySize ? doc.sizes.map((size) => [size, specText(m, size), c.bySize[size]]) : null,
          });
        });
      });
    }
    return out;
  }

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
      poNo: V.text(pick("poNo"), "订单编号", { required: true, max: 50 }),
      supplier: V.text(pick("supplier"), "供应商", { max: 50 }),
      contact: V.text(pick("contact"), "负责人", { max: 20 }), // 页面上不填了（只留订单负责人），老数据原样留着
      delivery: date(pick("delivery"), "交期"),
      owner: V.text(pick("owner"), "订单负责人", { max: 20 }),
      orderDate: date(pick("orderDate"), "落单日期"),
      quality: V.text(pick("quality"), "品质要求", { max: 3000 }),
      printNote: V.text(pick("printNote"), "印花注意", { max: 1000 }),
      testNote: V.text(pick("testNote"), "检测指标", { max: 3000 }),
    };
  }

  /**
   * 采购订单页：抬头 + 订单里全部可勾的物料行（标出各自在哪张采购订单；这张单名下的数量按追加扣过的算）；
   * 锁住的只列锁住时的明细。chain 是原单和追加单，receipt 是入库情况
   */
  function get(id) {
    const order = mustGet(id);
    const contract = contracts.byId(order.contractId);
    const all = pos.listByContract(order.contractId);
    const nos = Object.fromEntries(all.map((p) => [p.id, p.poNo]));
    const chain = chainOf(order, all);
    const root = rootOf(order);
    const lines = linesOf(order.contractId);
    const eff = effectiveLines(order, lines, chain);
    let shown;
    if (order.frozen) shown = eff.map((l) => ({ ...l, poId: root, poNo: nos[root] || "" }));
    else {
      const mine = new Map(eff.map((l) => [l.key, l]));
      shown = lines.map((l) => ({ ...(mine.get(l.key) || l), poNo: l.poId ? nos[l.poId] || "" : "" }));
    }
    const last = chain[chain.length - 1];
    return {
      order: { ...order, frozen: !!order.frozen, received: undefined, rootId: root },
      contract, lines: shown,
      chain: chain.map((o) => ({ id: o.id, poNo: o.poNo, frozen: !!o.frozen })),
      appendNo: last.id === order.id ? appendNo((all.find((o) => o.id === root) || order).poNo) : "",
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
      ...l, name: `${l.name}${spec || size}`, baseName: l.name, sizeIdx, orderMat: qty, extraFee: i ? 0 : l.extraFee, amount: round2(qty * price + (i ? 0 : l.extraFee)),
    }));
  }

  /** 编号不能跟任何一张采购订单重（不管在哪个订单里） */
  function assertNoFree(poNo, exceptId) {
    const hit = pos.byNo(poNo, exceptId);
    if (hit) throw badRequest(`订单编号 ${poNo} 已经用过了（订单 ${hit.contractNo}），换一个`);
  }

  /**
   * 导出用：采购订单 + 它名下的物料行。同一货号同料同色（只是用在不同部位）合成一行、数量金额相加——工厂只管每种布每个颜色订多少；
   * 同料同色排一起，方便工厂配缸。
   */
  function exportContext(order, contract, lines, chain) {
    const rows = [];
    const byKey = new Map();
    for (const l of shownLines(order, lines, chain).flatMap(splitBySize)) {
      const key = JSON.stringify([l.kind, l.name, l.color, l.shade, l.artNo, l.factory, l.unit, l.price, l.width]);
      const hit = byKey.get(key);
      if (hit) {
        hit.orderMat += l.orderMat;
        hit.amount += l.amount;
        hit.extraFee = (Number(hit.extraFee) || 0) + (Number(l.extraFee) || 0);
        continue;
      }
      const row = { ...l };
      byKey.set(key, row);
      rows.push(row);
    }
    // 按尺码拆的行按物料本身的名称排，同料同色同款里按尺码顺序（不然 L、M、S、XL、XS 按字母排乱了）
    rows.sort((a, b) => zh(a.baseName || a.name, b.baseName || b.name) || zh(a.color, b.color) || zh(a.artNo, b.artNo)
      || a.matIdx - b.matIdx || (a.sizeIdx || 0) - (b.sizeIdx || 0));
    return { contract, order, lines: rows };
  }

  return {
    lineKey,

    /** 订单页：采购订单列表（件数、金额、入库情况；追加单紧跟在原单后面）、新建时默认的编号、还有没进采购订单的物料的供应商 */
    list(contractId) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const lines = linesOf(contractId);
      const all = pos.listByContract(contractId);
      const firstAt = new Map(all.filter((o) => !o.baseId).map((o, i) => [o.id, i]));
      const orders = all.map((o) => {
        const chain = chainOf(o, all);
        const mine = shownLines(o, lines, chain);
        return {
          id: o.id, poNo: o.poNo, supplier: o.supplier, delivery: o.delivery, lineCount: mine.length,
          baseId: o.baseId, frozen: !!o.frozen,
          qty: round2(mine.reduce((t, l) => t + l.orderMat, 0)), amount: round2(mine.reduce((t, l) => t + l.amount, 0)),
          units: [...new Set(mine.map((l) => l.unit).filter(Boolean))],
          receipt: receiptState(o),
          sortKey: [firstAt.has(rootOf(o)) ? firstAt.get(rootOf(o)) : 1e9, chain.findIndex((x) => x.id === o.id)],
        };
      }).sort((a, b) => a.sortKey[0] - b.sortKey[0] || a.sortKey[1] - b.sortKey[1]).map(({ sortKey: _k, ...o }) => o);
      const suppliers = new Map();
      for (const l of lines) {
        if (!l.supplier) continue;
        const s = suppliers.get(l.supplier) || { supplier: l.supplier, open: 0, total: 0 };
        s.total++;
        if (!l.poId) s.open++;
        suppliers.set(l.supplier, s);
      }
      const latest = pos.latest();
      return {
        orders,
        nextNo: nextNo(latest && latest.poNo, (no) => !!pos.byNo(no)),
        suppliers: [...suppliers.values()].sort((a, b) => b.open - a.open || zh(a.supplier, b.supplier)),
      };
    },

    get,

    /** 新建：这个供应商还没进采购订单的物料行默认都勾上；条款沿用上一次的 */
    create(contractId, input, user) {
      const contract = contracts.byId(contractId);
      if (!contract) throw notFound("找不到这个订单");
      const supplier = V.text(input.supplier, "供应商", { required: true, max: 50 });
      const poNo = V.text(input.poNo, "订单编号", { required: true, max: 50 });
      assertNoFree(poNo);
      const latest = pos.latest();
      const id = uid();
      db.tx(() => {
        pos.insert({
          id, contractId, poNo, supplier, contact: "", delivery: "",
          owner: contract.salesperson, orderDate: today(),
          quality: (latest && latest.quality) || DEFAULT_QUALITY, printNote: (latest && latest.printNote) || DEFAULT_PRINT_NOTE,
          testNote: (latest && latest.testNote) || DEFAULT_TEST_NOTE,
          createdBy: user.id,
        });
        const open = materials.lineRefsByContract(contractId).filter((r) => r.kind !== "labor" && !r.poId && r.supplier === supplier);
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
      if (fields.poNo !== cur.poNo) assertNoFree(fields.poNo, id);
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
        }
        contracts.touch(cur.contractId, user.id);
      });
      return get(id);
    },

    /**
     * 追加订单：只能在最后一张上追加。这张的明细按现在的数锁住，新建一张同供应商、同条款的追加单（编号默认 ML001A），
     * 它的数量 = 以后货号里算出来的 − 前面几张已经订的
     */
    append(id, input, user) {
      const cur = mustGet(id);
      const all = pos.listByContract(cur.contractId);
      const chain = chainOf(cur, all);
      if (cur.frozen || chain[chain.length - 1].id !== cur.id) throw badRequest("只能在最后一张追加单上再追加");
      const poNo = V.text(input && input.poNo, "订单编号", { required: true, max: 50 });
      assertNoFree(poNo);
      const snapshot = shownLines(cur, linesOf(cur.contractId), chain);
      const id2 = uid();
      db.tx(() => {
        pos.setFrozen(cur.id, snapshot);
        pos.insert({
          id: id2, contractId: cur.contractId, poNo, supplier: cur.supplier, contact: "", delivery: "", owner: cur.owner, orderDate: today(),
          quality: cur.quality, printNote: cur.printNote, testNote: cur.testNote, baseId: rootOf(cur), createdBy: user.id,
        });
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "追加采购订单", detail: `${cur.poNo} → ${poNo}` });
      });
      return pos.byId(id2);
    },

    /** 删除：追加过的先删后面的追加单；删追加单时前一张解锁，数量重新实时算（删掉的那部分回到它上面） */
    remove(id, user) {
      const cur = mustGet(id);
      const chain = chainOf(cur);
      const at = chain.findIndex((o) => o.id === id);
      if (at < chain.length - 1) throw badRequest(`${cur.poNo} 后面还有追加单 ${chain[chain.length - 1].poNo}，先删掉追加单`);
      if (cur.received.length) throw badRequest(`${cur.poNo} 已经入库了，先在采购入库里撤销入库再删`);
      db.tx(() => {
        pos.remove(id);
        if (at > 0) pos.setFrozen(chain[at - 1].id, null);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "删除采购订单", detail: `${cur.poNo} ${cur.supplier}` });
      });
    },

    exportContext(id) {
      const order = mustGet(id);
      return exportContext(order, contracts.byId(order.contractId), linesOf(order.contractId));
    },

    /** 整个订单导出用：每张采购订单一份（追加单也是一份） */
    exportContexts(contractId) {
      const list = pos.listByContract(contractId);
      if (!list.length) return [];
      const contract = contracts.byId(contractId);
      const lines = linesOf(contractId);
      return list.map((o) => exportContext(o, contract, lines, chainOf(o, list)));
    },

    /** 采购入库页：这个季节（不给就全部）的采购订单，带订料金额、入库日期、入库单号、实收金额 */
    receipts(contractId) {
      const all = pos.listAll().filter((o) => !contractId || o.contractId === contractId);
      const linesBy = new Map();
      const out = all.map((o) => {
        if (!linesBy.has(o.contractId)) linesBy.set(o.contractId, linesOf(o.contractId));
        const mine = shownLines(o, linesBy.get(o.contractId), chainOf(o, all));
        return {
          id: o.id, poNo: o.poNo, baseId: o.baseId, supplier: o.supplier, contractId: o.contractId, contractNo: o.contractNo,
          salesperson: o.salesperson, customer: o.customer, orderDate: o.orderDate, delivery: o.delivery, createdAt: o.createdAt,
          kinds: [...new Set(mine.map((l) => l.kind))], orderAmount: round2(mine.reduce((t, l) => t + l.amount, 0)),
          receipt: receiptState(o),
        };
      });
      return out.reverse();
    },

    receipt,

    /**
     * 存入库：入库日期 + 每行 { key, qty, checked }（没传的照现在的：入过库的用存下的，没入过的照订料数）。
     * 一存就是入库了：所有行都存下（以后采购订单再改也不跟着变），没填日期的记今天；单价存当时的（以后物料行不在了，库存金额还算得出来）。
     * clear = 撤销入库（全部清掉，又照订料数代入）
     */
    saveReceipt(id, input, user) {
      const cur = mustGet(id);
      const body = input || {};
      if (body.clear) {
        db.tx(() => {
          pos.setReceipt(id, "", [], cur.receiptNo);
          syncAutoOut(rootOf(cur), cur.contractId);
          contracts.touch(cur.contractId, user.id);
          oplog.add({ contractId: cur.contractId, user, action: "撤销入库", detail: cur.poNo });
        });
        return receipt(id);
      }
      let receivedOn = body.receivedOn === undefined ? cur.receivedOn : date(body.receivedOn, "入库日期");
      if (body.receivedOn !== undefined && receivedOn > today()) throw badRequest("入库日期不能晚于今天");
      const sent = new Map((Array.isArray(body.rows) ? body.rows : []).map((r) => [String(r && r.key), r || {}]));
      const rows = receiptRows(cur, shownLines(cur, linesOf(cur.contractId), chainOf(cur)));
      const keep = rows.map((r) => {
        const s = sent.get(r.key);
        const qty = s && s.qty !== undefined ? V.number(s.qty, `${r.artNo || ""} ${r.name} ${r.color} 入库数量`.trim(), { max: 1e9 }) : r.qty;
        const checked = s && s.checked !== undefined ? !!s.checked : r.checked;
        return { kind: r.kind, name: r.name, color: r.color, unit: r.unit, styleId: r.styleId, artNo: r.artNo, gsm: r.gsm, factory: r.factory, price: r.price, qty, checked };
      });
      if (!receivedOn) receivedOn = today();
      const receiptNo = cur.receiptNo || slipNo(contracts.byId(cur.contractId).contractNo, cur.poNo, pos.listByContract(cur.contractId).map((o) => o.receiptNo));
      db.tx(() => {
        pos.setReceipt(id, receivedOn, keep, receiptNo);
        syncAutoOut(rootOf(cur), cur.contractId, { [id]: cur.receivedOn });
        contracts.touch(cur.contractId, user.id);
        if (!cur.received.length) oplog.add({ contractId: cur.contractId, user, action: "入库", detail: cur.poNo });
      });
      return receipt(id);
    },

    /**
     * 采购入库台账（照参考表：入库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、入库数量、单位、采购单价、采购金额、待发工厂）：
     * 入过库的每一行，按入库日期排；contractId 给了只要这个季节的
     */
    receiptLedger(contractId) {
      const all = pos.listAll();
      const linesBy = new Map(); // 一个订单的物料行只算一次（每张单都算一遍整季货号太慢）
      const rows = [];
      for (const o of all) {
        if (!o.received.length || (contractId && o.contractId !== contractId)) continue;
        if (!linesBy.has(o.contractId)) linesBy.set(o.contractId, linesOf(o.contractId));
        // 台账照参考表不分货号：同一种料几个货号的加起来一行，待发工厂写在一起
        const merged = new Map();
        for (const r of receiptRows(o, shownLines(o, linesBy.get(o.contractId), chainOf(o, all)))) {
          if (!r.qty || !r.saved) continue; // 入库后才勾进来、还没存的行不算入过库
          const k = receiptKey(r);
          const m = merged.get(k) || { date: o.receivedOn, no: o.poNo, salesperson: o.salesperson || "", supplier: o.supplier, name: r.name, color: r.color,
            gsm: r.gsm, qty: 0, unit: r.unit, value: 0, priced: 0, factories: [] };
          m.qty += r.qty;
          if (r.price !== null && r.price !== undefined) { m.value += r.qty * Number(r.price); m.priced += r.qty; }
          if (r.factory && !m.factories.includes(r.factory)) m.factories.push(r.factory);
          merged.set(k, m);
        }
        for (const { value, priced, factories, ...m } of merged.values()) {
          rows.push({ ...m, qty: round2(m.qty), price: priced ? value / priced : null, factory: factories.join("、") });
        }
      }
      return rows.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no, "zh-CN", { numeric: true }));
    },

    /** 导出入库单用：一张采购订单一组；还没入库的照订料数（页面上看到的就是导出的） */
    receiptSlip(id) {
      const { order, contract, rows } = receipt(id);
      return {
        title: "入库单", party: order.supplier, date: order.receivedOn, no: order.received ? order.receiptNo : "", withArtNo: true,
        groups: [{ no: order.poNo, salesperson: contract.salesperson, rows: rows.filter((r) => r.qty) }],
      };
    },

    /**
     * 导入老表：按每行写的采购合同号找这个订单下同号的采购订单（不分大小写），没有就建一张，返回 { id }。
     * 编号所有订单里不能重：别的订单已经用了这个号就不挂，返回 { id: null, takenBy: 那个订单的季节 }
     */
    ensureByNo(contractId, rawNo, supplier, user) {
      const poNo = String(rawNo).trim().slice(0, 50);
      if (!poNo) return { id: null };
      const hit = pos.listByContract(contractId).find((p) => p.poNo.toLowerCase() === poNo.toLowerCase());
      if (hit) return { id: rootOf(hit) }; // 物料行一律挂原单（写的是追加单号也挂到它的原单上）
      const other = pos.byNo(poNo);
      if (other) return { id: null, takenBy: other.contractNo };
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

module.exports = { createPurchaseOrdersService, nextNo, receiptKey, gsmText, today, split };
