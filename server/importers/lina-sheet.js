"use strict";
// 另一种表（李娜那种「大货面辅料订单表」）：「分数表」+「面辅料明细」两张，每个物料、每个组色一行。
// 不另写一套算法：按货号拼成老模板「物料明细总表」的样子（每个货号一块，位置照模板），再交给 master-sheet-parser，
// 损耗、确认单耗、按色组合并、加裁这些规则就跟导入老表完全一样。图片不管，导入后手动加。
const { SIZES, FIRST_SIZE_COLUMN } = require("../../shared/sizes");
const { colNo } = require("../sheets/common");
const { DEFAULT_PACKINGS } = require("../domain/default-packings");
const { ZH_COL } = require("./master-sheet-parser");

const bare = (v) => String(v ?? "").replace(/\s+/g, "");
const val = (row, c) => (c && row.get(c) ? row.get(c).v : null);
const str = (row, c) => {
  const v = val(row, c);
  if (v === null || v === undefined) return "";
  const s = String(v).trim();
  return s.startsWith("=DISPIMG") ? "" : s;
};
const num = (row, c) => {
  const v = val(row, c);
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const varOf = (s) => { const m = /VAR\.?\s*(\d+)/i.exec(s); return m ? Number(m[1]) : null; };

/** 表头 → 名字 → 列号（名字去掉空格；startsWith 的按前缀找，比如「合同号（备注栏）」） */
function cols(header, names) {
  const cells = [...header].sort((a, b) => a[0] - b[0]).map(([c, x]) => [c, bare(x.v)]);
  return Object.fromEntries(names.map((n) => [n, (cells.find(([, t]) => t === n) || cells.find(([, t]) => t.startsWith(n)) || [])[0] || null]));
}

/** 分数名对到系统的 6 种分数：胶袋 / 纸盒、正配 / 非正配、意大利 / 希腊 */
const packKey = (name) => [/纸盒/.test(name) ? "box" : "bag", /非/.test(name) ? "free" : "ratio", /希腊/.test(name) ? "gr" : "it"].join();

/** 大类 → 老表的类别（「绣印花」「印花」都算印绣花，「标类」「辅料」算车缝辅料） */
const kindLabel = (big) => (/工费/.test(big) ? "工费" : /印|绣/.test(big) ? "印绣花" : /包装/.test(big) ? "包装辅料"
  : /面料/.test(big) ? "面料" : /标|辅料/.test(big) ? "车缝辅料" : null);
/** 表里中间重复的表头行、公式算出 0 的空行不是货号 */
const isArt = (art) => !!art && art !== "0" && art !== "货号";
/**
 * 同一个货号在表里隔开又出现一次（抄错了的），只认第一段：返回这一行要不要跳过。
 * seen 记已经出现过的货号，run 是当前这段的货号
 */
function dupSkipper(warn, what) {
  const seen = new Set();
  let run = null;
  let skip = false;
  return (art) => {
    if (art === run) return skip;
    run = art;
    skip = seen.has(art);
    if (skip) warn(`${what}里货号 ${art} 出现了两段，只导入了第一段`);
    seen.add(art);
    return skip;
  };
}

/**
 * @param {{ fen: Map, mx: Map }} lina 两张表的行（行号 → 列号 → { v }）
 * @returns {{ header: Map, rows: Map, head: {}, warnings: string[] }} 跟 readWorkbook 读老表的结果同一个样子
 */
const PIC_COL = 300; // 图片 ID 放在老模板用不到的列

function linaToMaster({ fen, mx }) {
  const warnings = [];
  const F = cols(fen.get(1) || new Map(), ["系列", "货号", "款号", "款式", "面料", "品名", "中文颜色", "意大利颜色", "组色", "订单数", "出运数", "工厂"]);
  // 尺码列：「组色」和「订单数」中间那几列；42/S、54/4XL 就是系统里的 42\S、54\4XL。
  // 分数表每个货号上面都有一行表头，尺码各写各的（普码、童码、意码…）：碰到表头行就换成那一行的
  const warned = new Set();
  const extra = []; // 不在标准 27 码里的尺码（3、6、S/M…），接在标准码后面
  const headSizes = (row) => [...row].filter(([c]) => c > F.组色 && c < F.订单数).sort((a, b) => a[0] - b[0]).map(([c, x]) => {
    const t = bare(x.v);
    let size = SIZES.includes(t) ? t : SIZES.includes(t.replace("/", "\\")) || /^\d{2}\/\d*X*[SML]$/i.test(t) ? t.replace("/", "\\") : t;
    // 不像尺码的（合计、小计…）不当尺码
    if (size && !SIZES.includes(size) && !/^(\d{1,2}(\\\d*X*[SML])?|\d*X*[SML]\+?(\/\d*X*[SML])?)$/i.test(size)) {
      if (!warned.has(t)) warnings.push(`分数表里有认不出的尺码「${t}」，这一列没导入`);
      warned.add(t);
      size = "";
    }
    if (size && !SIZES.includes(size) && !extra.includes(size)) extra.push(size);
    return [size, c];
  }).filter(([size]) => size);
  let sizeCols = headSizes(fen.get(1) || new Map());
  const sizeOrder = new Map(); // 货号 → 分数表上尺码的顺序
  const sizesOf = (row) => Object.fromEntries(sizeCols.map(([s, c]) => [s, num(row, c)]).filter(([, v]) => v));
  const sumOf = (q) => Object.values(q).reduce((t, v) => t + v, 0);

  const styles = new Map();
  const styleOf = (art, row) => {
    if (!styles.has(art)) {
      styles.set(art, {
        art, category: str(row, F.系列), modelNo: str(row, F.款号), modelName: str(row, F.款式), fabricDesc: str(row, F.面料),
        factory: str(row, F.工厂), ratio: {}, colorName: {}, colorZh: {}, colorQty: {}, packs: new Map(), total: { all: null, bag: null, box: null },
        materials: [], composition: "", patternMaker: "",
      });
      sizeOrder.set(art, sizeCols.map(([size]) => size));
    }
    return styles.get(art);
  };

  const fenDup = dupSkipper((m) => warnings.push(m), "分数表");
  for (const [r, row] of [...fen].sort((a, b) => a[0] - b[0])) {
    const art = str(row, F.货号);
    const label = str(row, F.品名);
    if (art === "货号") { const h = headSizes(row); if (h.length) sizeCols = h; continue; }
    if (!isArt(art) || !label) continue;
    if (/[\u4e00-\u9fa5]/.test(art)) {
      if (!styles.has(art)) warnings.push(`分数表里「${art}」不像货号，没导入`);
      styles.set(art, null);
      continue;
    }
    if (fenDup(art)) continue;
    const st = styleOf(art, row);
    const k = varOf(str(row, F.组色));
    if (label === "配比") {
      if (!k) continue;
      st.ratio[k] = sizesOf(row);
      st.colorName[k] = str(row, F.意大利颜色) || str(row, F.中文颜色);
      st.colorZh[k] = /[#＃]/.test(str(row, F.中文颜色)) ? str(row, F.中文颜色) : ""; // 不带 # 的不是颜色（主标、尺码号这类）
    } else if (label === "合计组色") {
      if (k) st.colorQty[k] = { order: num(row, F.订单数), ship: num(row, F.出运数) };
    } else if (label === "订单总合计") st.total.all = num(row, F.订单数);
    else if (label === "胶袋总合计") st.total.bag = num(row, F.订单数);
    else if (label === "纸盒总合计") st.total.box = num(row, F.订单数);
    else if (/合计|总/.test(label)) continue;
    else if (/胶袋|纸盒/.test(label)) {
      if (!k) continue;
      const key = packKey(label);
      if (!st.packs.has(key)) st.packs.set(key, {});
      const q = sizesOf(row);
      if (sumOf(q)) st.packs.get(key)[k] = q;
    }
    // 其余（主标、尺码号的每码数量）不用读：类别写着主标 / 尺码的物料按码订，跟导入老表一样认
  }

  const M = cols(mx.get(1) || new Map(), ["货号", "大类", "色系", "类别", "部位", "组色", "品名", "颜色", "单位", "技术单耗", "毛幅宽", "克重",
    "订货单耗", "确认单耗", "订单数", "单价", "版费", "上机费", "染费", "快递费", "服装厂", "供应商", "合同号", "版师",
    "辅料图1", "辅料图2", "辅料图3", "辅料图4", "配色图1", "配色图2"]);
  // 嵌入图片格（=DISPIMG(...)）原样带过去，总表解析按行认：货号第一行的是款式图，物料行的是物料图
  const picsOf = (row, names) => names.map((n) => String(val(row, M[n]) ?? "")).filter((v) => v.includes("DISPIMG"));
  let cur = null;
  const mxDup = dupSkipper((m) => warnings.push(m), "面辅料明细");
  for (const [r, row] of [...mx].sort((a, b) => a[0] - b[0])) {
    if (r === 1) continue;
    // 货号格空着（合并单元格只有第一格有值）算上一行的货号
    let art = str(row, M.货号) || cur || "";
    // 胶袋决算、纸盒决算两行的货号后面多个 P / B
    if (!styles.has(art) && /[PB]$/.test(art) && styles.has(art.slice(0, -1))) art = art.slice(0, -1);
    if (!styles.has(art)) {
      mxDup(art);
      if (isArt(art) && art !== cur) warnings.push(`面辅料明细里的货号 ${art} 在分数表里没有，没导入`);
      cur = art;
      continue;
    }
    cur = art;
    const st = styles.get(art);
    if (!st || mxDup(art)) continue;
    const cat = str(row, M.类别);
    const pname = str(row, M.品名);
    if (!cat && !pname) continue;
    if (!st.patternMaker && str(row, M.版师)) st.patternMaker = str(row, M.版师);
    if (!st.factory && str(row, M.服装厂)) st.factory = str(row, M.服装厂);
    if (!st.composition && /洗标|成分/.test(cat)) st.composition = pname;
    const price = num(row, M.单价);
    if (price === null && !str(row, M.供应商)) continue; // 只占位、没下单的行
    const big = str(row, M.大类);
    st.materials.push({ row, big, cat, pname });
  }

  // 拼成老模板：每个货号一块，位置照 master-sheet-parser 里的偏移
  const rows = new Map();
  const set = (r, col, v) => {
    if (v === null || v === undefined || v === "") return;
    if (!rows.has(r)) rows.set(r, new Map());
    rows.get(r).set(typeof col === "number" ? col : colNo(col), { v, f: null });
  };
  const sizeAt = (size) => FIRST_SIZE_COLUMN + (SIZES.includes(size) ? SIZES.indexOf(size) : SIZES.length + extra.indexOf(size));
  const setSizes = (r, q) => { for (const [size, v] of Object.entries(q || {})) set(r, sizeAt(size), v); };
  const PACK_ROWS = [4, 8, 12, 20, 24, 28];
  let s = 2;
  let seq = 0;
  for (const st of styles.values()) {
    if (!st) continue;
    const warn = (msg) => warnings.push(`${st.art}：${msg}`);
    const ks = [...new Set([...Object.keys(st.ratio), ...Object.keys(st.colorName)].map(Number))].sort((a, b) => a - b);
    if (ks.some((k) => k > 4)) warn("色组超过 4 个，第 5 组以后没导入");
    set(s, "A", ++seq); set(s, "B", st.category); set(s, "C", st.art); set(s, "D", st.modelNo); set(s, "E", st.modelName);
    set(s, "F", st.fabricDesc); set(s, "G", st.factory); set(s, "J", "板师"); set(s, "O", st.patternMaker);
    [...new Set(st.materials.flatMap(({ row }) => picsOf(row, ["配色图1", "配色图2"])))].forEach((v, i) => set(s, PIC_COL + i, v));
    for (let k = 1; k <= 4; k++) {
      set(s + k - 1, "AM", `VAR.${k}：`); set(s + k - 1, "AO", "配比"); setSizes(s + k - 1, st.ratio[k]);
      set(s + 5 + k, "S", st.colorName[k]); set(s + 5 + k, ZH_COL, st.colorZh[k]);
      const cq = st.colorQty[k];
      if (cq && cq.order !== null) { set(s + 5 + k, "Z", cq.order); set(s + 5 + k, "AA", cq.ship ?? cq.order); }
    }
    // 正配给目标件数 = 分数表里正配那几行的合计（这样箱数跟原表一样）；非正配照每色每码
    const packTotal = (key) => Object.values(st.packs.get(key) || {}).reduce((t, q) => t + sumOf(q), 0);
    set(s + 4, "R", packTotal(packKey("胶袋正")));
    set(s + 5, "R", packTotal(packKey("纸盒正")));
    const bag = st.total.bag, box = st.total.box, all = st.total.all ?? (bag || 0) + (box || 0);
    set(s + 3, "Z", all); set(s + 4, "Z", bag); set(s + 5, "Z", box);
    DEFAULT_PACKINGS.forEach((p, i) => {
      const q = st.packs.get(packKey(p.name)) || {};
      for (let k = 1; k <= 4; k++) {
        set(s + PACK_ROWS[i] + k - 1, "AM", `VAR.${k}：`); set(s + PACK_ROWS[i] + k - 1, "AO", p.name);
        if (p.mode === "free") setSizes(s + PACK_ROWS[i] + k - 1, q[k]);
      }
    });

    let r = s + 10;
    for (const { row, big, cat, pname } of st.materials) {
      const k = varOf(str(row, M.组色));
      const qty = num(row, M.订单数);
      // 不分组色的：名字带胶袋 / 纸盒的按胶袋 / 纸盒订单，不然看订单数对得上哪个
      const basis = k ? "color"
        : /胶袋/.test(cat + pname) ? "bag" : /纸盒/.test(cat + pname) ? "box"
          : qty !== null && qty === bag && bag !== all ? "bag" : qty !== null && qty === box && box !== all ? "box" : "all";
      const label = kindLabel(big) === "工费" ? (basis === "box" ? "纸盒工费" : "胶袋工费") : kindLabel(big);
      if (!label) { warn(`「${cat || pname}」的大类「${big}」认不出来，这行没导入`); continue; }
      if (k && !st.colorName[k] && !st.ratio[k]) { warn(`「${cat || pname}」用到了分数表里没有的 VAR${k}，这行没导入`); continue; }
      const fabric = label === "面料";
      const q1 = num(row, M.毛幅宽), g = num(row, M.克重), net = num(row, M.技术单耗);
      // 品名只有尺寸（35*29）的，前面接上类别（胶袋35*29）
      const name = fabric ? pname || cat : !pname || pname === "无" ? cat : /[一-龥a-z]/i.test(pname) ? pname : cat + pname;
      const fee = ["版费", "上机费", "染费", "快递费"].reduce((t, n) => t + (num(row, M[n]) || 0), 0);
      set(r, "J", label); set(r, "K", str(row, M.合同号));
      set(r, "M", fabric ? str(row, M.色系) : cat); set(r, "N", str(row, M.部位)); set(r, "O", str(row, M.供应商));
      set(r, "P", name); set(r, "Q", num(row, M.单价)); set(r, "R", k ? `VAR.${k}` : null); set(r, "S", str(row, M.颜色));
      if (fabric) { set(r, "T", q1); set(r, "U", g !== null && g < 5 ? Math.round(g * 1000 * 1e6) / 1e6 : g); set(r, "V", net); }
      else {
        // 不分组色、订单数又对不上胶袋 / 纸盒 / 全部的（箱贴按箱数订）：单耗按比例折过来，订货数跟原表一样
        const scale = basis === "all" && qty !== null && all && qty !== all ? qty / all : 1;
        set(r, "V", net === null ? null : Math.round(net * (q1 || 1) * (g || 1) * scale * 1e6) / 1e6);
        if (scale !== 1) for (const [c, n] of [["W", "订货单耗"], ["X", "确认单耗"]]) if (num(row, M[n]) !== null) set(r, c, Math.round(num(row, M[n]) * scale * 1e6) / 1e6);
      }
      if (!rows.get(r) || !rows.get(r).has(colNo("W"))) set(r, "W", num(row, M.订货单耗));
      if (!rows.get(r).has(colNo("X"))) set(r, "X", num(row, M.确认单耗)); set(r, "Y", str(row, M.单位));
      // 胶袋 / 纸盒的不写订单数，让解析按 P / B 标记认（只有胶袋没纸盒时胶袋订单数 = 全部，按数对会认成全部）
      if (basis === "color" || basis === "all") set(r, "Z", basis === "color" ? (st.colorQty[k] || {}).order : st.total.all);
      if (basis !== "box") set(r, "H", "P");
      if (basis !== "bag") set(r, "I", "B");
      if (fee) set(r, "AG", fee);
      const pic = picsOf(row, ["辅料图1", "辅料图2", "辅料图3", "辅料图4"])[0];
      if (pic) set(r, PIC_COL, pic);
      r++;
    }
    // 面料成分（洗标那行的品名）：老模板写在洗标行的门幅格里，解析从那儿取
    if (st.composition) { set(r, "M", "洗标"); set(r, "T", st.composition); r++; }
    set(r, "J", "胶袋决算");
    s = Math.max(s + 100, r + 2);
  }
  return { header: new Map(), rows, head: {}, warnings, sizes: extra, sizeOrder };
}

module.exports = { linaToMaster };
