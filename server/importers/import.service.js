"use strict";
// 导入老 Excel：先预览（读出季节、货号、提示），确认后再真正建订单和货号（一个事务：要么全进，要么全不进）。
// 预览结果按令牌暂存在内存里 30 分钟，确认时不用再传一遍大文件。
const { badRequest, HttpError } = require("../errors");
const { acquire } = require("../middleware/one-at-a-time");
const { uid } = require("../utils/ids");
const { computeStyle } = require("../../shared/calc");
const { readWorkbook } = require("./workbook-reader");
const { parseMasterSheet } = require("./master-sheet-parser");
const { linaToMaster } = require("./lina-sheet");
const { validateStyleDoc } = require("../validation/style-doc");
const { shrinkImage } = require("../utils/shrink-image");

const TTL = 30 * 60 * 1000;
const STYLE_SIDE = 1600; // 跟前端上传款式图一样
const MATERIAL_SIDE = 800; // 跟前端上传物料图一样
const MAX_PICS = 6; // 款式图、每条物料的图，都跟手动传一样最多 6 张

function createImportService({ db, repos, styles: stylesService, contracts: contractsService, purchaseOrders }) {
  const pending = new Map();

  function sweep() {
    const now = Date.now();
    for (const [token, job] of pending) if (job.expires < now) pending.delete(token);
  }

  /** 解析出的分数对到包装管理里的哪种：按名字，「意大利」写不写都算。别的对法会把件数放错分数；对不上的导入时加一种 */
  const plain = (name) => name.replace("意大利", "");
  const packingOf = (p, all) => all.find((cp) => cp.name === p.name) || all.find((cp) => plain(cp.name) === plain(p.name) && cp.pack === p.pack && cp.mode === p.mode);
  const hasQty = (p) => p.target || Object.keys(p.qty).length;

  /** 这些货号填了数、包装管理里却没有的分数（比如希腊的被删掉了） */
  function missingPackings(styles) {
    const all = repos.packings.list(), out = new Map();
    for (const d of styles) d.packings.forEach((p) => { if (hasQty(p) && !packingOf(p, all)) out.set(p.name, p); });
    return [...out.values()];
  }
  /** 加进包装管理，接在同一种包装（胶袋 / 纸盒）后面，跟原表的顺序一样 */
  function addPackings(missing, user) {
    if (!missing.length) return;
    const list = repos.packings.list();
    for (const { name, code, pack, mode } of missing) list.splice(list.findLastIndex((x) => x.pack === pack) + 1 || list.length, 0, { name, code, pack, mode });
    list.forEach((p, i) => (p.id ? repos.packings.update({ ...p, seq: i + 1 }) : repos.packings.insert({ ...p, id: uid(), seq: i + 1 })));
    repos.oplog.add({ user, action: "修改包装管理", detail: `导入时加上 ${missing.map((p) => p.name).join("、")}` });
  }

  /** 有存不了的格子（太大、负数、字太长）：预览时就空着（字截短）并提示，不等确认时让一格挡住整个文件 */
  function fitToSave(doc, warn) {
    doc.packings.forEach((p, i) => { p.id = p.packingId = String(i); });
    for (const done = new Set(); ;) {
      try {
        return validateStyleDoc(doc, { packings: doc.packings }, { allowNegativeFee: true });
      } catch (e) {
        const { field = "", max } = e.extra || {}, keys = field.split("."), last = keys.pop();
        const box = keys.reduce((o, k) => o && o[k], doc) || {}, v = box[last];
        if (done.has(field) || !["string", "number"].includes(typeof v)) throw new HttpError(400, `货号 ${doc.artNo}：${e.message}`);
        done.add(field);
        if (typeof v === "string") box[last] = v.trim().slice(0, max);
        else if (keys[0] === "materials" || last === "target") box[last] = null;
        else delete box[last]; // 各码的数：没有就是没填
        warn(`${doc.artNo}：${e.message}，${typeof v === "string" ? `只导入了前 ${max} 个字` : "这格没导入"}`);
      }
    }
  }

  /**
   * 表里嵌入的图：款式图（货号第一行）、物料图（这条物料的那几行）取出来压缩好，挂到 doc 上（pics / materials[i].pics 换成图）。
   * 压不了的图跳过，提示一次
   */
  async function loadPictures(book, styles, warn, job) {
    const want = new Set(styles.flatMap((d) => [d.pics, ...d.materials.map((m) => m.pics)].flat()));
    job.step("处理图片", want.size);
    const raw = want.size && book.pictures ? await book.pictures(want) : new Map();
    const done = new Map();
    let bad = 0, over = 0;
    const shrink = async (key, side, q) => {
      const k = `${key}:${side}`;
      if (!done.has(k)) {
        job.check();
        job.done++;
        const buf = raw.has(key) ? await raw.get(key)() : null;
        done.set(k, buf ? await shrinkImage(buf, side, q).catch(() => null) : null);
        if (raw.has(key) && !done.get(k)) bad++;
      }
      return done.get(k);
    };
    const load = async (keys, side, q) => {
      const pics = [];
      for (const key of keys) {
        const p = await shrink(key, side, q);
        if (!p || pics.some((x) => x.data.equals(p.data))) continue; // 几个色组的行各贴一遍同一张的只留一张
        if (pics.length === MAX_PICS) { over++; break; }
        pics.push(p);
      }
      return pics;
    };
    for (const d of styles) {
      d.pics = await load(d.pics, STYLE_SIDE, 85);
      for (const m of d.materials) m.pics = await load(m.pics, MATERIAL_SIDE, 80);
    }
    if (bad) warn(`有 ${bad} 张图片读不出来，没导入`);
    if (over) warn(`有 ${over} 处的图超过 ${MAX_PICS} 张，只导入了前 ${MAX_PICS} 张`);
  }

  /**
   * 导入在后台跑（大厂那种：上传 → 排队 → 读表 → 解析 → 处理图片，随时能取消）：
   * 同一个人重新上传，上一次的先停掉；一次只跑一个，前面的真停下来才开始。job 记着到哪一步了，前端轮询
   */
  const jobs = new Map();
  function startJob(input, user, cleanup) {
    for (const [id, j] of jobs) if (j.finished && Date.now() - j.ended > 10 * 60 * 1000) jobs.delete(id);
    for (const j of jobs.values()) if (j.userId === user.id && !j.finished) j.ctrl.abort(); // 重新上传：上一次的停掉
    const ctrl = new AbortController();
    const job = {
      id: uid(), userId: user.id, ctrl, stage: "排队中", done: 0, total: 0, finished: false, ended: 0, result: null, error: null,
      check() { if (ctrl.signal.aborted) throw new HttpError(400, "已取消导入"); },
      step(stage, total = 0) { this.check(); Object.assign(this, { stage, total, done: 0 }); },
    };
    job.promise = (async () => {
      let release = null;
      try {
        release = await acquire(ctrl.signal);
        return await preview(input, user, job);
      } finally {
        if (release) release();
        Object.assign(job, { finished: true, ended: Date.now() });
        if (cleanup) cleanup();
      }
    })();
    job.promise.then((r) => { job.result = r; }, (e) => {
      job.error = ctrl.signal.aborted ? "已取消导入" : e instanceof HttpError ? e.message : "读取失败，请检查文件后重试";
      if (!(e instanceof HttpError) && !ctrl.signal.aborted) console.error("[import]", e);
    });
    jobs.set(job.id, job);
    return job;
  }
  const jobView = (j) => ({ id: j.id, stage: j.stage, done: j.done, total: j.total, finished: j.finished, error: j.error, result: j.finished ? j.result : null });
  const myJob = (id, user) => {
    const j = jobs.get(String(id));
    if (!j || j.userId !== user.id) throw badRequest("这次导入找不到了，请重新上传");
    return j;
  };

  async function preview(input, user, job) {
      sweep();
      job.step("读取 Excel");
      let book = await readWorkbook(input);
      job.step("解析货号");
      const pre = [];
      if (book.lina) {
        if (!book.lina.fen || !book.lina.mx) throw badRequest("「分数表」「面辅料明细」两张表读不全");
        book = { ...linaToMaster(book.lina), pictures: book.pictures };
        pre.push(...book.warnings);
      }
      const { styles, warnings: parsedWarnings } = parseMasterSheet(book);
      const warnings = [...pre, ...parsedWarnings];
      if (!styles.length) throw badRequest(warnings.slice(0, 3).join("；") || "总表里没有找到任何货号");
      for (const d of styles) fitToSave(d, (m) => warnings.push(m));
      const seen = new Set();
      for (const { artNo } of styles) {
        if (seen.has(artNo.toLowerCase())) warnings.push(`${artNo}：表里有两个一样的货号，只导入第一个`);
        seen.add(artNo.toLowerCase());
      }
      const packs = missingPackings(styles);
      if (packs.length) warnings.push(`包装管理里没有${packs.map((p) => `「${p.name}」`).join("")}，导入时会自动加上`);
      await loadPictures(book, styles, (m) => warnings.push(m), job);
      job.check();
      const contractNo = book.head.contractNo ? String(book.head.contractNo).trim() : "";
      const salesperson = book.head.salesperson ? String(book.head.salesperson).trim().slice(0, 20) : "";
      for (const d of styles) d.salesperson = ((book.head.sps && book.head.sps.get(d.artNo.toLowerCase())) || salesperson).slice(0, 20); // 每个货号照自己那张面料表
      const existing = contractNo ? repos.contracts.byNo(contractNo) : null;
      for (const [t, job] of pending) if (job.userId === user.id) pending.delete(t); // 重新预览：上一次的（带着压好的图）不留
      const token = uid();
      pending.set(token, { userId: user.id, styles, warnings, contractNo, salesperson, expires: Date.now() + TTL });
      return {
        token, contractNo, salesperson: [...new Set(styles.map((d) => d.salesperson).filter(Boolean))].join("、"), contractExists: !!existing, warnings,
        styles: styles.map((d) => {
          const c = computeStyle(d);
          return {
            artNo: d.artNo, modelNo: d.modelNo, modelName: d.modelName, colors: d.colors.map((x) => x.name),
            total: c.cut.total, materials: d.materials.length,
            exists: !!existing && repos.styles.artNoTaken(existing.id, d.artNo),
          };
        }),
      };
  }

  return {
    /** 后台导入：返回 job（前端拿 id 轮询 / 取消） */
    start: startJob,
    job: (id, user) => jobView(myJob(id, user)),
    cancel: (id, user) => { const j = myJob(id, user); j.ctrl.abort(); return jobView(j); },
    /** 等着出结果（老接口、测试用）：跟后台导入同一条路，一样排队、能取消 */
    preview: (input, user, signal) => {
      const j = startJob(input, user);
      if (signal) signal.addEventListener("abort", () => j.ctrl.abort());
      return j.promise;
    },

    /** contractNo（季节）可以在预览页改（文件里没读到时必须填） */
    commit(token, input, user) {
      sweep();
      const job = pending.get(token);
      if (!job || job.userId !== user.id) throw badRequest("导入已过期，请重新上传文件");
      const contractNo = String((input && input.contractNo) || job.contractNo || "").trim();
      if (!contractNo) throw badRequest("文件里没读到季节，请填写季节");

      return db.tx(() => {
        const contract = repos.contracts.byNo(contractNo)
          || contractsService.create({ contractNo, salesperson: job.salesperson }, user);
        addPackings(missingPackings(job.styles.filter((d) => !repos.styles.artNoTaken(contract.id, d.artNo))), user);
        const allPackings = repos.packings.list();
        const created = [];
        const skipped = [];
        // 采购合同号（不分大小写）→ 采购订单 id；别的订单已经用了的号是 null，只提示一次
        const poIds = new Map();
        const poOf = (m) => {
          const no = String(m.purchaseNo).trim();
          if (!poIds.has(no.toLowerCase())) {
            const r = purchaseOrders.ensureByNo(contract.id, no, m.supplier, user);
            poIds.set(no.toLowerCase(), r.id);
          }
          return poIds.get(no.toLowerCase());
        };
        for (const doc of job.styles) {
          if (repos.styles.artNoTaken(contract.id, doc.artNo)) {
            skipped.push(doc.artNo);
            continue;
          }
          const packings = doc.packings.map((p) => ({ packingId: (packingOf(p, allPackings) || {}).id, target: p.target, qty: p.qty, inQty: p.inQty })).filter((p) => p.packingId);
          // 老表每行写的采购合同号 → 这个订单下同号的采购订单（没有就建）；使用部位写到每一行
          const materials = doc.materials.map((m) => {
            const poId = m.purchaseNo && m.kind !== "labor" ? poOf(m) : null;
            return { ...m, lines: m.lines.map((l) => ({ ...l, poId, part: m.part })) };
          });
          try {
            stylesService.createFromDoc(contract.id, { ...doc, salesperson: doc.salesperson || contract.salesperson, packings, materials }, user,
              { style: doc.pics, materials: doc.materials.map((m) => m.pics) });
          } catch (e) {
            throw e instanceof HttpError ? new HttpError(e.status, `货号 ${doc.artNo}：${e.message}`) : e; // 几十个货号一起导，要说清是哪一个
          }
          created.push(doc.artNo);
        }
        pending.delete(token);
        return { contractId: contract.id, created, skipped };
      });
    },
  };
}

module.exports = { createImportService };
