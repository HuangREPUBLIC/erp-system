"use strict";
// 物料计算：单耗 → 订料数/用料数 → 领料数（页面上叫出库数）→ 金额 → 余欠料，每个色组一行。
// 对应 Excel 总表左半边 W..AI 列。
(function () {
  const { num } = typeof require === "function" ? require("./quantities") : globalThis.ERP_CALC;

  const KINDS = { fabric: "面料", sewing: "车缝辅料", packing: "包装辅料", print: "印绣花", labor: "工费" };
  // pack 按分数（AB / PB / AS / PS 各算，采购合同另附订货明细）：不按码的按箱数（外箱贴，每箱几张），按码的按件数（条形码）
  const BASIS = { color: "按色组", all: "全部订单", bag: "胶袋订单", box: "纸盒订单", pack: "按分数" };
  /** 这条物料按箱数算吗（按分数、不按码） */
  const byBoxes = (m) => m.basis === "pack" && !m.bySize;
  /** 条形码、尺码贴一定按尺码订货，不能关（用户定的） */
  const mustBySize = (m) => /条形码|尺码贴/.test(m.label || "");
  /** 胶袋条形码默认按分数（胶袋尺码贴不算） */
  const packByDefault = (m) => { const t = `${m.label || ""}\n${m.name || ""}`; return /胶袋条形码/.test(t) && !/尺码贴/.test(t); };
  /** 物料第 j 行（共 n 行）放哪几张图：图跟色组行一样多就按先后一行一张，不然每行都是全部 */
  const linePics = (pics, n, j) => (pics && n > 1 && pics.length === n ? [pics[j]] : pics || null);
  // 新建物料时默认的订料损耗率（Excel 里面料 ×1.03、主标类辅料 ×1.1）
  const DEFAULT_LOSS = { fabric: 0.03, sewing: 0.1, packing: 0, print: 0, labor: 0 };

  const defaultLossRate = (kind) => DEFAULT_LOSS[kind] || 0;
  /** 类别名：工费按胶袋/纸盒分成两种（跟原表一样） */
  const kindLabel = (m) => (m.kind === "labor" ? (m.basis === "box" ? "纸盒工费" : "胶袋工费") : KINDS[m.kind]);

  /** 公司单耗 = 净单耗 × (1 + 损耗率)：面料是米/件，再乘门幅、克重折成公斤就是订料单耗；其余跟订料单耗一样 */
  const companyUseOf = (m) => num(m.netUse) * (1 + num(m.lossRate));

  /** 面料按米、码订的（单耗直接就是米 / 码，不折公斤） */
  const byLength = (m) => m.kind === "fabric" && /^(米|m|码|yds?)$/i.test(String(m.unit || "").trim());

  /** 订料单耗：面料按米数×门幅×克重折成公斤（单位是米、码的不折），其余按件；都乘 (1 + 损耗率) */
  function orderUseOf(m) {
    const loss = 1 + num(m.lossRate);
    if (m.kind === "fabric" && !byLength(m)) return num(m.netUse) * num(m.width) * num(m.gsm) / 1000 * loss;
    return num(m.netUse) * loss;
  }

  /** 确认单耗没填时的默认值：面料 = 订料单耗；车缝辅料 = 净单耗 × 1.1（Excel 惯例）；其余 = 净单耗 */
  function defaultConfirmUse(m, orderUse) {
    if (m.kind === "fabric") return orderUse;
    if (m.kind === "sewing") return num(m.netUse) * 1.1;
    return num(m.netUse);
  }

  /** 领料数没填时的默认值：面料、车缝辅料按订料数；包装、印花按用料数；工费没有领料 */
  function defaultPicked(kind, orderMat, useMat) {
    if (kind === "labor") return 0;
    if (kind === "packing" || kind === "print") return useMat;
    return orderMat;
  }

  /** 领料批次 [{ date, bolts, picked, extraFee }]；老数据（一行一个领料数、匹数、附加费用）当成一批 */
  function batchesOf(line) {
    if (Array.isArray(line.batches)) return line.batches;
    const has = [line.bolts, line.picked, line.extraFee].some((v) => v != null && v !== "");
    const v = (x) => (x == null || x === "" ? null : x);
    return has ? [{ date: "", bolts: v(line.bolts), picked: v(line.picked), extraFee: v(line.extraFee) }] : [];
  }

  /**
   * 退库里还没再发出去的：退库只回库存，货号的实发、成本不减，再发出去的也不重复加。
   * = 这行收到的（照入库带入的 ref，没有的看出库数；自己加的批不算收到）− 出库净数，不超过退库数；
   * 退回来又冲掉的（cut，退回供应商了）要减
   * shortcut: 同一种料还有从没发过的，再发出去先算从没发过的（实发不会超过收到的）；要分清得记每次发的是哪一批
   */
  function backQty(batches) {
    let ret = 0, got = 0, net = 0, cut = 0;
    for (const b of batches) {
      if (b.use === true) continue;
      const v = num(b.picked);
      net += v;
      if (b.ret === true) { ret -= v; cut += num(b.cut); }
      else if (!b.man) got += Math.max(num(b.ref), v);
    }
    return roundQty(Math.max(0, Math.min(ret, Math.max(0, got - net)) - cut), false);
  }

  function basisQty(m, line, q) {
    const key = m.basis === "color" ? q.basis.color[line.colorIdx] : m.basis === "pack" && m.bySize ? q.basis.all : q.basis[m.basis];
    return key || { order: 0, ship: 0, in: 0 };
  }

  /**
   * 按份额把 total 分给几份（份额都是 0 就平分）：取整的按 1 分、留小数的按 0.01 分，
   * 零头给小数部分大的，加起来正好是 total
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

  /** 按码订货的一码叫什么（全系统统一）：名称后面接规格，没填规格接尺码（树脂拉链30cm / 主标S） */
  const sizedName = (name, spec, size) => `${name || ""}${spec || size}`;

  // 公斤、米这类按重量、长度计的单位，数量留两位小数；个、套、条这类取整（没见过的单位也取整）
  const DECIMAL_UNITS = new Set(["公斤", "千克", "kg", "kgs", "克", "g", "斤", "吨", "t", "磅", "lb", "lbs",
    "米", "m", "码", "yd", "yds", "厘米", "cm", "毫米", "mm", "升", "l", "毫升", "ml"]);
  /** 这个单位默认取整吗 */
  const defaultRoundQty = (unit) => !DECIMAL_UNITS.has(String(unit || "").trim().toLowerCase());
  /** 这条物料的数量取整吗：物料上的「四舍五入」开关（null = 没动过，按单位定） */
  const roundsToInt = (m) => (m.roundQty === null || m.roundQty === undefined ? defaultRoundQty(m.unit) : !!m.roundQty);
  /**
   * 物料数量：取整，或者留两位小数。先去掉浮点误差，免得 3.4999999… 被舍掉（两位小数时 14.495 → 14.5，不是 14.49）
   */
  const roundQty = (v, toInt) => (toInt ? Math.round(Math.round(v * 1e6) / 1e6) : Math.round(Math.round(v * 1e6) / 1e4) / 100);

  function computeLine(m, line, q, sizes) {
    const { order, ship, in: inQty } = basisQty(m, line, q);
    const toInt = roundsToInt(m);
    const orderUse = orderUseOf(m);
    // 只有面料能填确认单耗；别的照每件用量算（以前存的不算了）
    const confirmUse = m.kind === "fabric" && m.confirmUse != null && m.confirmUse !== "" ? num(m.confirmUse) : defaultConfirmUse(m, orderUse);
    const price = num(line.price);
    // 按尺码订货（主标、尺码标、拉链…）：每码 = 每码订单数 × 订料单耗。
    // 按色组的取这个色组的订单数，其余按全部 / 胶袋 / 纸盒订单把各色组加起来
    // 订单件数 → bySize；实裁件数（bagIn / boxIn / cutIn）→ inBySize
    const perSize = (bag, box, cut) => {
      const src = m.basis === "bag" ? bag : m.basis === "box" ? box : cut;
      const rows = m.basis === "color" ? [src.qty[line.colorIdx] || {}] : Object.values(src.qty);
      const out = {};
      for (const s of sizes) out[s] = roundQty(rows.reduce((t, r) => t + num(r[s]), 0) * orderUse, toInt);
      return out;
    };
    const bySize = m.bySize ? perSize(q.bag, q.box, q.cut) : null;
    const inBySize = m.bySize ? perSize(q.bagIn, q.boxIn, q.cutIn) : null;
    // 按尺码订货的订料数 = 各码取整（或两位小数）后相加，跟采购订单里的各码行对得上；再去一次加法的浮点尾巴
    const sizeSum = (o) => roundQty(sizes.reduce((t, s) => t + o[s], 0), toInt);
    const orderMat = bySize ? sizeSum(bySize) : roundQty(orderUse * order, toInt);
    const inMat = inBySize ? sizeSum(inBySize) : roundQty(orderUse * num(inQty), toInt);
    const useMat = roundQty(confirmUse * ship, toInt);
    // 每件单耗（成本用）：按箱数算的（外箱贴）单耗是每箱几张，折成每件 = 每箱用量 × 出运箱数 ÷ 出运件数
    const costUse = !byBoxes(m) ? confirmUse : q.basis.all.ship > 0 ? (confirmUse * q.basis.pack.ship) / q.basis.all.ship : 0;
    // 领料分批发：领料数、附加费用（少量领料的差价）、匹数按批相加；一批领料数都没填时按默认规则估
    const batches = batchesOf(line);
    const filled = (k, list = batches) => list.some((b) => b[k] != null && b[k] !== "");
    const sumOf = (k, list = batches) => list.reduce((t, b) => t + num(b[k]), 0);
    // 使用库存的批次（确认使用）按自己的库存单价算；领料数填没填只看别的批次
    const uses = batches.filter((b) => b.use === true);
    const used = sumOf("picked", uses);
    const priceOf = (b) => (b.use === true && b.price != null && b.price !== "" ? num(b.price) : price);
    const useValue = uses.reduce((t, b) => t + num(b.picked) * priceOf(b), 0);
    let usedBySize = null;
    if (bySize) {
      usedBySize = Object.fromEntries(sizes.map((s) => [s, 0]));
      for (const b of uses) {
        const pk = num(b.picked);
        const shares = b.sizes ? null : split(pk, sizes.map((s) => bySize[s]), toInt && Number.isInteger(pk)); // 没按码记的按订料各码比例分
        const add = b.sizes ? b.sizes.map(([s, , v]) => [s, num(v)]) : sizes.map((s, i) => [s, shares[i]]);
        for (const [s, v] of add) if (s in usedBySize) usedBySize[s] = roundQty(usedBySize[s] + v, false);
      }
    }
    // 用了库存就少买：采购数 = 订料数 − 已用库存（按码的每码各减，不小于 0），订料金额按采购数算（跟采购合同一样）
    const r2 = (v) => roundQty(v, false);
    const buyMat = !used ? orderMat : usedBySize ? r2(sizes.reduce((t, s) => t + r2(Math.max(0, bySize[s] - usedBySize[s])), 0)) : r2(Math.max(0, orderMat - used));
    const pickedDefault = !filled("picked", batches.filter((b) => b.use !== true));
    const picked = pickedDefault ? Math.max(defaultPicked(m.kind, orderMat, useMat), used) : sumOf("picked") + backQty(batches);
    // 附加费用：物料行单价后面填的（fee）+ 以前出库各批里填的（老数据迁移时已搬到 fee）
    const extraFee = num(line.fee) + sumOf("extraFee");
    const out = {
      colorIdx: line.colorIdx == null ? null : line.colorIdx,
      order, ship, companyUse: companyUseOf(m), orderUse, confirmUse,
      costUse,
      unitCost: costUse * price,
      orderMat, buyMat, useMat, picked, pickedDefault, inMat, inBySize, used, usedBySize,
      orderAmount: buyMat * price,
      extraFee,
      bolts: filled("bolts") ? sumOf("bolts") : null,
      batchAmounts: batches.map((b) => num(b.picked) * priceOf(b) + num(b.extraFee)),
      // picked ≥ used；没有使用库存时就是 picked × 单价 + 附加费用
      pickAmount: (picked - used) * price + useValue + extraFee,
      surplus: picked - useMat,
      bySize,
    };
    return out;
  }

  function computeMaterials(doc, q) {
    return (doc.materials || []).map((m) => ({
      lines: (m.lines || []).map((line) => computeLine(m, line, q, doc.sizes || [])),
    }));
  }

  const api = { computeMaterials, orderUseOf, defaultConfirmUse, defaultLossRate, kindLabel, batchesOf, defaultRoundQty, roundsToInt, split, sizedName, byBoxes, byLength, mustBySize, packByDefault, linePics, KINDS, BASIS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign((globalThis.ERP_CALC = globalThis.ERP_CALC || {}), api);
})();
