"use strict";
// 读老 Excel：只取「物料明细总表」里有货号的行，和第一张「面料表」抬头里的合同号、业务员。
// 原文件几十上百 MB、500 多张表：只解压要用的几个部件，工作表直接从 XML 字节上一行一行读，
// 不经过 exceljs（它读一张 20 MB 的总表要 1GB 内存，服务器会崩）。
const { crc32 } = require("zlib");
const unzipper = require("unzipper");
const { badRequest } = require("../errors");

const MASTER = "物料明细总表";
const MAX_COL = 70; // A..BR

const decodeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10))).replace(/&amp;/g, "&")
  .replace(/_x000D_/g, "");

/** 共享字符串表：<si> 里所有 <t> 拼起来（去掉注音 <rPh>） */
function sharedStrings(xml) {
  if (!xml) return [];
  return [...xml.toString("utf8").matchAll(/<si(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) =>
    [...(m[1] || "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1])).join(""));
}

/** 工作表 XML（字节）→ 一行一行给 [行号, 这行的 XML]；一次只有一行转成字符串 */
function* eachRow(buf) {
  const stop = buf.lastIndexOf("</sheetData>");
  for (let at = buf.indexOf("<row", buf.indexOf("<sheetData")); at >= 0 && at < stop;) {
    const open = buf.indexOf(">", at);
    const empty = buf[open - 1] === 47; // <row …/>：空行
    const end = empty ? open + 1 : buf.indexOf("</row>", open) + 6;
    if (end < 6) return; // 没有收尾：文件不完整
    const xml = buf.toString("utf8", at, end);
    const r = /^<row\b[^>]*?\br="(\d+)"/.exec(xml);
    if (r && !empty) yield [Number(r[1]), xml];
    at = buf.indexOf("<row", end);
  }
}

/** 一行 XML → Map(列号 → { v: 值, f: 公式 })；公式的值取缓存的结果，错误值当空 */
function cellsOf(xml, sst, maxCol) {
  const cells = new Map();
  for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\br="([A-Z]+)\d+"/.exec(c[1]);
    if (!ref || !c[2]) continue;
    const col = colNum(ref[1]);
    if (col > maxCol) continue;
    const type = (/\bt="(\w+)"/.exec(c[1]) || [])[1];
    const raw = (/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(c[2]) || [])[1];
    const f = decodeXml((/<f(?:\s[^>]*[^/])?>([\s\S]*?)<\/f>/.exec(c[2]) || [])[1] || "") || null;
    let v = null;
    if (type === "inlineStr") v = [...c[2].matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1])).join("");
    else if (raw === undefined || type === "e") v = null;
    else if (type === "s") v = sst[Number(raw)] || null; // 空字符串当没填（货号格里的不能当成这个货号到头了）
    else if (type === "str") v = decodeXml(raw);
    else if (type === "b") v = raw === "1";
    else if (type === "d") v = raw;
    else if (raw !== "") v = Number(raw);
    if (v !== null || f) cells.set(col, { v, f });
  }
  return cells;
}

/** 整张表：行号 → 列号 → { v, f } */
function sheetRows(buf, sst, maxCol = 80) {
  const rows = new Map();
  for (const [r, xml] of eachRow(buf)) {
    const cells = cellsOf(xml, sst, maxCol);
    if (cells.size) rows.set(r, cells);
  }
  return rows;
}

/**
 * 总表：表头 + 有货号的行。有货号的行开始读，一直读到货号格变成 0 / 空字符串（空模板位置的公式算出来的）；
 * 货号格没有东西的行算上一个货号的（照导入模板手填的只有第一行有货号）
 */
function masterRows(buf, sst) {
  let header = new Map(), artCol = 3, lastCol = MAX_COL, used = false;
  const rows = new Map();
  for (const [r, xml] of eachRow(buf)) {
    if (r === 1) {
      header = cellsOf(xml, sst, MAX_COL + 60); // 表头多读几列：系统导出的表里非标准尺码接在后面
      for (const [c, x] of header) if (String(x.v ?? "").replace(/\s+/g, "") === "货号") { artCol = c; break; }
      lastCol = Math.max(MAX_COL, ...header.keys()); // 别人插了列，尺码会挪到 BR 后面
      continue;
    }
    const cells = cellsOf(xml, sst, lastCol);
    const art = (cells.get(artCol) || { v: null }).v;
    if (art === "" || art === 0) used = false;
    else if (art !== null) used = true;
    if (used) rows.set(r, cells);
  }
  return { header, rows };
}

const colNum = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

/** 从 workbook.xml + rels 里找出工作表名 → 部件路径 */
async function sheetPaths(get) {
  const wbXml = (await get("xl/workbook.xml")).toString("utf8");
  const relsXml = (await get("xl/_rels/workbook.xml.rels")).toString("utf8");
  const targets = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const target = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && target) targets.set(id[1], target[1].replace(/^\/?xl\//, ""));
  }
  const out = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(m[0]);
    const rid = /\br:id="([^"]+)"/.exec(m[0]);
    if (name && rid && targets.has(rid[1])) out.push({ name: decodeXml(name[1]), path: `xl/${targets.get(rid[1])}` });
  }
  return out;
}

/**
 * 找总表那张：名字正好是「物料明细总表」最好；不然名字里带「物料明细总表」「明细总表」「总表」的（空格不算，
 * 比如「物料明细总表 (2)」「FW2728物料明细总表」）；整个文件只有一张表就是它。都没有返回 null
 */
function findMaster(sheets) {
  const bare = (n) => n.replace(/\s+/g, "");
  return sheets.find((x) => x.name === MASTER)
    || ["物料明细总表", "明细总表", "总表"].map((k) => sheets.find((x) => bare(x.name).includes(k))).find(Boolean)
    || (sheets.length === 1 ? sheets[0] : null);
}

/**
 * WPS「嵌入单元格的图片」：格子里是 =DISPIMG("ID_xxx",1)，图在 xl/cellimages.xml（ID → rId）+ 它的 rels（rId → media 文件）。
 * 返回 Map(ID → 读原图的函数)；读不出来的读出 null
 */
async function cellPictures(get, ids) {
  const out = new Map();
  if (!ids.size) return out;
  const xml = await get("xl/cellimages.xml").catch(() => null); // shortcut: 整个 cellimages.xml 读进内存，几百张图也就几百 KB
  const rels = await get("xl/_rels/cellimages.xml.rels").catch(() => null);
  if (!xml || !rels) return out;
  const target = new Map();
  for (const m of rels.toString("utf8").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const t = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && t) target.set(id[1], `xl/${t[1].replace(/^\/?xl\//, "")}`);
  }
  for (const m of xml.toString("utf8").matchAll(/<etc:cellImage>([\s\S]*?)<\/etc:cellImage>/g)) {
    const name = (/\bname="([^"]+)"/.exec(m[1]) || [])[1];
    const rid = (/r:embed="([^"]+)"/.exec(m[1]) || [])[1];
    if (!ids.has(name) || out.has(name) || !target.has(rid)) continue;
    out.set(name, () => get(target.get(rid)).catch(() => null));
  }
  return out;
}

const MAX_PIC_BYTES = 30 * 1024 * 1024; // 一张图解压后超过这个的不读（正常的单元格图片几 MB）

/**
 * 传文件路径时只解压要用的几个部件（李娜那种表 200 多 MB，几乎全是图片，整个读进内存服务器吃不消）
 * @returns {{ header: Map, rows: Map<number, Map>, head: { contractNo, salesperson, sps: 货号（小写）→ 业务员 }, lina?: { fen: Map, mx: Map }, pictures: Function }}
 */
async function readWorkbook(input) {
  let dir;
  try {
    dir = typeof input === "string" ? await unzipper.Open.file(input) : await unzipper.Open.buffer(input);
  } catch {
    throw badRequest("文件打不开，请确认是 .xlsx 格式的 Excel");
  }
  const entries = new Map(dir.files.map((f) => [f.path, f]));
  const get = async (p) => {
    if (!entries.has(p)) return null;
    try {
      const e = entries.get(p), buf = await e.buffer();
      if (crc32(buf) !== e.crc32) throw new Error("crc"); // 坏了一段的文件也能解压，不拦会悄悄少物料
      return buf;
    } catch {
      throw badRequest("文件内容读不出来，可能文件不完整，请重新保存后再导入");
    }
  };
  if (!entries.has("xl/workbook.xml") || !entries.has("xl/_rels/workbook.xml.rels")) {
    throw badRequest("文件打不开，请确认是 .xlsx 格式的 Excel");
  }
  const sheets = await sheetPaths(get);
  // 图片一张一张读（读一张压一张），太大的条目不解压
  const getPic = (p) => (entries.has(p) && entries.get(p).uncompressedSize > MAX_PIC_BYTES ? null : get(p));
  const pictures = (ids) => cellPictures(getPic, ids);
  const master = findMaster(sheets);
  // 另一种表：「分数表」+「面辅料明细」两张（每个物料一行）
  const fen = !master && sheets.find((x) => x.name.includes("分数"));
  const mx = !master && sheets.find((x) => x.name.includes("面辅料"));
  if (!master && !(fen && mx)) {
    const names = sheets.slice(0, 8).map((x) => `「${x.name}」`).join("、") + (sheets.length > 8 ? ` 等 ${sheets.length} 张` : "");
    throw badRequest(`文件里找不到「${MASTER}」（这个文件里的表：${names}）。把总表那张改名叫「${MASTER}」再导入`);
  }
  const sst = sharedStrings(await get("xl/sharedStrings.xml"));
  const xmlOf = async (sheet) => {
    const xml = await get(sheet.path);
    if (!xml) throw badRequest("文件内容读不出来，可能文件不完整，请重新保存后再导入");
    return xml;
  };
  if (!master) return { header: new Map(), rows: new Map(), head: {}, lina: { fen: sheetRows(await xmlOf(fen), sst), mx: sheetRows(await xmlOf(mx), sst) }, pictures };
  // 面料表一个货号一张：第 3 行合同号、货号，第 4 行业务员；合同号、业务员没写的照第一张
  const head = { sps: new Map() };
  for (const fabric of sheets.filter((x) => x !== master && /面料表$/.test(x.name))) {
    const top = {};
    for (const [r, xml] of eachRow(await xmlOf(fabric))) {
      if (r === 3 || r === 4) top[r] = cellsOf(xml, sst, 6);
      if (r >= 4) break;
    }
    const at = (r, c) => String((((top[r] || new Map()).get(c)) || {}).v ?? "").trim();
    head.contractNo ||= at(3, 2);
    head.salesperson ||= at(4, 2);
    if (at(3, 6) && at(4, 2)) head.sps.set(at(3, 6).toLowerCase(), at(4, 2));
  }
  return { ...masterRows(await xmlOf(master), sst), head, pictures };
}

module.exports = { readWorkbook, findMaster };
