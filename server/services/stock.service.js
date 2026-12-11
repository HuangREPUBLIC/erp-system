"use strict";
// 库存管理：库存只认采购入库和出库。
//   一条库存 = 一张采购订单（合同号，追加单 ML001A 算在原单 ML001 下）里的一种料（类别 + 名称 + 颜色 + 单位）；
//   库存 = 入库实收 − 出库（货号「成本」里各批的出库数，来源默认是物料行自己的采购订单，可以改成别张的库存）± 校正；
//   金额 = 库存 × 入库均价。没挂采购订单的出库不进库存（采购出库页照样列出来）。
//   入库照采购订单带入、出库照入库带入（auto），有人核对改过的是「已校正」；两边都带上所在订单的季节、业务员。
// 校正（以前叫盘点）：填校正后的实际数，记改前改后（stock_fixes，item_key 是 [原单 id, 类别, 名称, 颜色, 单位]；以前按物料汇总的老记录不再算）。
const { badRequest, notFound } = require("../errors");
const V = require("../validation/fields");
const { KINDS, roundsToInt } = require("../../shared/calc");
const { gsmText, today, split } = require("./purchase-orders.service");
const { slipNo } = require("../domain/slip-no");

const KIND_ORDER = Object.keys(KINDS).filter((k) => k !== "labor");
const norm = (v) => String(v == null ? "" : v).trim();
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
const keyOf = (rootId, kind, name, color, unit) => JSON.stringify([rootId, kind, norm(name), norm(color), norm(unit)]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 采购出库页传来的「哪一批」 */
function readRef(r) {
  const materialId = r && typeof r.materialId === "string" ? r.materialId : "";
  const colorIdx = r && r.colorIdx !== null && r.colorIdx !== undefined && r.colorIdx !== "" ? Number(r.colorIdx) : null;
  const batch = Number(r && r.batch);
  if (!materialId || (colorIdx !== null && !Number.isInteger(colorIdx)) || !Number.isInteger(batch) || batch < 1) {
    throw badRequest("出库不对，刷新页面再试");
  }
  return { materialId, colorIdx, batch };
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

  /** 出库：每批一行（填了出库数的），来源换成原单 id；slipPo 是哪张入库单（照入库带的是那一张，追加单就是追加单自己；别的是来源原单） */
  function outRows({ byId, rootOf }) {
    const rows = [];
    for (const l of materials.batchLines()) {
      l.batches.forEach((b, i) => {
        if (b.picked === null || b.picked === undefined) return;
        rows.push({
          contractId: l.contractId, contractNo: l.contractNo, salesperson: l.salesperson || "", customer: l.customer || "",
          styleId: l.styleId, artNo: l.artNo, factory: norm(l.factory), materialId: l.materialId, colorIdx: l.colorIdx,
          kind: l.kind, name: norm(l.name), color: norm(l.color), unit: norm(l.unit), linePrice: l.price,
          gsm: gsmText([l.gsm]), matSupplier: norm(l.supplier),
          batch: i + 1, date: b.date || "", qty: b.picked, srcId: rootOf(b.src || b.po || l.poId),
          slipPo: b.po && byId.has(b.po) ? b.po : rootOf(b.src || l.poId),
          checked: !b.auto && !b.open, ref: typeof b.ref === "number" ? b.ref : null,
        });
      });
    }
    return rows;
  }

  function build() {
    const { orders, byId, rootOf } = ordersIndex();
    const items = new Map();
    const itemOf = (root, kind, name, color, unit) => {
      const key = keyOf(root, kind, name, color, unit);
      if (!items.has(key)) {
        const o = byId.get(root);
        items.set(key, {
          key, poId: root, poNo: o.poNo, contractId: o.contractId, contractNo: o.contractNo, salesperson: o.salesperson || "", supplier: o.supplier,
          kind, name: norm(name), color: norm(color), unit: norm(unit),
          inQty: 0, inValue: 0, outQty: 0, fixQty: 0, ins: [], outs: [], fixes: [],
        });
      }
      return items.get(key);
    };
    for (const o of orders) {
      for (const r of o.received) {
        if (!r.qty) continue;
        const it = itemOf(rootOf(o.id), r.kind, r.name, r.color, r.unit);
        it.inQty += r.qty;
        it.inValue += r.qty * (Number(r.price) || 0);
        const amount = round2(r.qty * (Number(r.price) || 0));
        const hit = it.ins.find((x) => x.poId === o.id); // 入库单上按货号分了行，这里一张单一种料还是一条
        if (hit) Object.assign(hit, { qty: round2(hit.qty + r.qty), amount: round2(hit.amount + amount), checked: hit.checked && !!r.checked });
        else it.ins.push({ poId: o.id, poNo: o.poNo, no: o.receiptNo, date: o.receivedOn, qty: r.qty, price: r.price, amount, checked: !!r.checked });
      }
    }
    const outs = outRows({ byId, rootOf });
    for (const x of outs) {
      if (!x.srcId) continue;
      const it = itemOf(x.srcId, x.kind, x.name, x.color, x.unit);
      it.outQty += x.qty;
      it.outs.push({
        date: x.date, contractId: x.contractId, contractNo: x.contractNo, salesperson: x.salesperson, styleId: x.styleId, artNo: x.artNo,
        factory: x.factory, batch: x.batch, qty: x.qty, checked: x.checked,
      });
    }
    for (const f of stock.fixes()) {
      let k;
      try { k = JSON.parse(f.key); } catch { continue; }
      if (!Array.isArray(k) || k.length !== 5 || !byId.has(k[0])) continue;
      const it = itemOf(...k);
      it.fixQty += f.after - f.before;
      it.fixes.push(f);
    }
    const list = [...items.values()].map(({ inValue, fixQty, ...it }) => {
      const price = it.inQty > 0 ? inValue / it.inQty : null;
      const qty = round2(it.inQty - it.outQty + fixQty);
      return {
        ...it, inQty: round2(it.inQty), outQty: round2(it.outQty), qty, price, amount: price === null ? null : round2(qty * price),
        unchecked: it.ins.some((x) => !x.checked) || it.outs.some((x) => !x.checked),
      };
    }).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color)
      || zh(a.unit, b.unit) || zh(a.contractNo, b.contractNo) || zh(a.poNo, b.poNo));
    return { list, outs, byId };
  }

  const list = () => build().list;

  /** 出库单号：一张入库单发到一个工厂是一张出库单，第一次列出来时排（出库日期早的先排），以后不变 */
  function assignOutNos(outs, byId) {
    const want = new Map();
    for (const x of outs) {
      const o = x.slipPo && byId.get(x.slipPo);
      if (!o || Object.hasOwn(o.outNos, x.factory)) continue;
      const k = `${o.id}\n${x.factory}`;
      const d = x.date || "9999";
      if (!want.has(k) || d < want.get(k).d) want.set(k, { o, factory: x.factory, d });
    }
    if (!want.size) return;
    db.tx(() => {
      for (const { o, factory } of [...want.values()].sort((a, b) => a.d.localeCompare(b.d) || zh(a.o.poNo, b.o.poNo) || zh(a.factory, b.factory))) {
        const taken = [...byId.values()].filter((p) => p.contractId === o.contractId).flatMap((p) => Object.values(p.outNos));
        o.outNos = { ...o.outNos, [factory]: slipNo(o.contractNo, o.poNo, taken) };
        pos.setOutNos(o.id, o.outNos);
      }
    });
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
    outbound() {
      const { list: items, outs, byId } = build();
      const priceOf = new Map(items.map((it) => [it.key, it.price]));
      assignOutNos(outs, byId);
      return outs.map((x) => {
        const p = x.srcId ? priceOf.get(keyOf(x.srcId, x.kind, x.name, x.color, x.unit)) : null;
        const price = p !== null && p !== undefined ? p : x.linePrice;
        const src = x.srcId ? byId.get(x.srcId) : null;
        const slip = x.slipPo ? byId.get(x.slipPo) : null;
        return {
          ...x, srcNo: src ? src.poNo : "", supplier: src ? src.supplier : x.matSupplier, price,
          amount: price === null || price === undefined ? null : round2(x.qty * price),
          slipNo: slip && Object.hasOwn(slip.outNos, x.factory) ? slip.outNos[x.factory] : "", slipPoNo: slip ? slip.poNo : "",
          inNo: slip && slip.received.length ? slip.receiptNo : "", slipContractId: slip ? slip.contractId : x.contractId,
          slipSalesperson: slip ? slip.salesperson || "" : x.salesperson,
        };
      });
    },

    /**
     * 出库单（采购出库页、导出）：一张入库单发到一个工厂是一张（出库单号、入库单号），同一种料几个货号的合成一行（refs 是合进来的各批）；
     * 日期 = 里面最晚的那天；日子近的在前。contractId 给了只要这个季节的（入库单或货号在这个季节）
     */
    slips(contractId) {
      const map = new Map();
      for (const x of this.outbound()) {
        const k = `${x.slipPo || ""}\n${x.factory}`;
        if (!map.has(k)) {
          map.set(k, { key: k, po: x.slipPo || "", poNo: x.slipPoNo, no: x.slipNo, inNo: x.inNo, factory: x.factory, supplier: x.supplier,
            salesperson: x.slipSalesperson, seasons: new Set(), date: "", rows: new Map() });
        }
        const s = map.get(k);
        s.seasons.add(x.contractId).add(x.slipContractId);
        if (x.date > s.date) s.date = x.date;
        const rk = JSON.stringify([x.kind, x.name, x.color, x.unit]);
        if (!s.rows.has(rk)) {
          s.rows.set(rk, { key: rk, kind: x.kind, name: x.name, color: x.color, gsm: x.gsm, unit: x.unit, qty: 0, ref: 0, refOk: true,
            value: 0, priced: 0, checked: true, refs: [] });
        }
        const r = s.rows.get(rk);
        r.qty += x.qty;
        if (x.ref === null) r.refOk = false;
        else r.ref += x.ref;
        if (x.price !== null && x.price !== undefined) { r.value += x.qty * x.price; r.priced += x.qty; }
        r.checked = r.checked && x.checked;
        r.refs.push({ materialId: x.materialId, colorIdx: x.colorIdx, batch: x.batch });
      }
      return [...map.values()].filter((s) => !contractId || s.seasons.has(contractId)).map(({ seasons: _s, rows, ...s }) => ({
        ...s,
        rows: [...rows.values()].map(({ value, priced, refOk, ...r }) => {
          const price = priced ? value / priced : null;
          return { ...r, qty: round2(r.qty), ref: refOk ? round2(r.ref) : null, price, amount: price === null ? null : round2(r.qty * price) };
        }).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color)),
      })).sort((a, b) => (!a.date) - (!b.date) || b.date.localeCompare(a.date) || zh(a.no, b.no));
    },

    /**
     * 采购出库台账（照参考表：出库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂）：
     * 不分货号，同一天同一张单同一个工厂的同一种料加起来一行；按出库日期排；contractId 给了只要这个季节的
     */
    outboundLedger(contractId) {
      const map = new Map();
      for (const x of this.outbound()) {
        if (contractId && x.contractId !== contractId && x.slipContractId !== contractId) continue;
        const k = JSON.stringify([x.date, x.slipPo || x.srcId || "", x.factory, x.kind, x.name, x.color, x.unit]);
        const m = map.get(k) || { date: x.date, no: x.slipPoNo || x.srcNo, salesperson: x.slipSalesperson, supplier: x.supplier, name: x.name, color: x.color,
          gsm: x.gsm, qty: 0, unit: x.unit, value: 0, priced: 0, factory: x.factory };
        m.qty += x.qty;
        if (x.price !== null && x.price !== undefined) { m.value += x.qty * x.price; m.priced += x.qty; }
        map.set(k, m);
      }
      return [...map.values()].map(({ value, priced, ...m }) => ({ ...m, qty: round2(m.qty), price: priced ? value / priced : null }))
        .sort((a, b) => (!a.date) - (!b.date) || a.date.localeCompare(b.date) || a.no.localeCompare(b.no, "zh-CN", { numeric: true }));
    },

    /**
     * 采购出库页改一行（合进来的几批一起）：refs = [{ materialId, colorIdx, batch（第几批，从 1 起） }]；
     * qty = 这行的出库数，照各批现在的数（都是 0 就照带入的数）按比例分回各货号，改了没点保存的标 open；
     * checked = true 是「保存」（只读），false 是「修正」（又能改）。动到的货号版本号 +1（开着那个货号的人保存时会提示刷新）
     */
    setOut(input, user) {
      const body = input || {};
      const refs = (Array.isArray(body.refs) ? body.refs : [body]).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      const lines = new Map();
      const cur = refs.map((ref) => {
        const k = JSON.stringify([ref.materialId, ref.colorIdx]);
        if (!lines.has(k)) lines.set(k, materials.lineBatches(ref.materialId, ref.colorIdx));
        const line = lines.get(k);
        if (!line || !line.batches[ref.batch - 1]) throw notFound("找不到这批出库，刷新页面再试");
        return { ref, line, b: line.batches[ref.batch - 1] };
      });
      let shares = null;
      if (body.qty !== undefined) {
        const qty = V.number(body.qty, "出库数", { max: 1e9 });
        if (qty === null) throw badRequest("请填出库数");
        const now = cur.map((c) => Number(c.b.picked) || 0);
        const weights = now.some((v) => v > 0) ? now : cur.map((c) => Number(c.b.ref) || 0);
        shares = cur.length === 1 ? [qty] : split(qty, weights, cur.every((c) => roundsToInt(c.line)) && Number.isInteger(qty));
      }
      const before = round2(cur.reduce((t, c) => t + (Number(c.b.picked) || 0), 0));
      db.tx(() => {
        cur.forEach((c, i) => {
          const { auto: _a, open: _o, ...next } = c.line.batches[c.ref.batch - 1];
          if (shares) next.picked = shares[i];
          if (body.checked === false || (shares && body.checked !== true)) next.open = true;
          else if (body.checked !== true) Object.assign(next, c.b.auto ? { auto: true } : {}, c.b.open ? { open: true } : {}); // 没改数也没点按钮：照旧
          c.line.batches[c.ref.batch - 1] = next;
        });
        const touched = new Set();
        for (const [k, line] of lines) {
          const [materialId, colorIdx] = JSON.parse(k);
          materials.setLineBatches(materialId, colorIdx, line.batches);
          touched.add(line.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        if (shares) oplog.add({ user, action: "改出库数", detail: `${refs.length} 批：${before} → ${body.qty}` });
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
          if (!cur || !cur.batches[ref.batch - 1]) continue;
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
        oplog.add({ user, action: "校正", detail: `${cur.poNo} ${[cur.name, cur.color].filter(Boolean).join(" ")}：${cur.qty} → ${after} ${cur.unit}` });
      });
      return list();
    },
  };
}

module.exports = { createStockService };
