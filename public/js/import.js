"use strict";
// 导入老 Excel：选文件 → 服务器解析出预览（季节、货号、提示）→ 确认导入 → 打开订单。也能下载导入模板（老表同一个格式）。

function importPreviewHtml(p, contractNo) {
  const rows = p.styles.map((s) => `<tr>
    <td><b>${esc(s.artNo)}</b><div class="muted" style="font-size:var(--fs-cap)">${esc(modelText(s))}</div></td>
    <td>${esc(s.colors.join(" / "))}</td><td class="r">${fmtInt(s.total)} 件</td><td class="r">${s.materials} 条</td>
    <td>${s.exists ? `<span class="tag grey">已有，跳过</span>` : `<span class="tag ok">新导入</span>`}</td></tr>`).join("");
  return `${mField("imp-no", "季节", contractNo, `placeholder="文件里没读到，请填写"`)}
    <div class="hint" style="padding:6px 2px 0">${p.contractExists ? "这个订单已经有了，货号会加到这个订单下。" : "会新建这个订单。"}
      ${p.salesperson ? `业务员：${esc(p.salesperson)}` : ""}</div>
    <div class="imp-tbl tbl-wrap"><table class="tbl"><thead><tr><th>货号</th><th>颜色</th><th class="r">件数</th><th class="r">物料</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    ${p.warnings.length ? `<div class="warn-box"><b>请留意：</b><ul style="margin:4px 0 0;padding:0">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}`;
}

Object.assign(A, {
  /** 点「导入 Excel」：选文件，或者先下载模板 */
  importStart(inContract) {
    modal({
      title: "导入 Excel",
      html: `<div class="imp-start">
        <button type="button" class="btn block" onclick="A.importExcel(${inContract ? "true" : "false"})">${icon("upload")}选择 Excel 文件</button>
        <button type="button" class="btn ghost block" onclick="A.importTemplate()">${icon("download")}下载导入模板</button></div>`,
      cancelOnly: true,
    });
  },

  importTemplate() {
    return guard("import-template", () => exportFile("/import/template"));
  },

  /** inContract：从订单页点进来的，季节默认用这个订单的 */
  importExcel(inContract) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const form = new FormData();
      form.append("file", file, file.name);
      toast("正在读取 Excel…", true);
      let p;
      try { p = await apiForm("/import/preview", form); }
      catch (e) { return toast((e && e.error) || "读取失败"); }
      toast("读好了");
      const fixedNo = inContract && state.contract ? state.contract.contract.contractNo : "";
      const newCount = p.styles.filter((s) => !s.exists).length;
      modal({
        title: `从「${file.name}」导入`, wide: true,
        html: importPreviewHtml(p, fixedNo || p.contractNo),
        okText: newCount ? `导入 ${newCount} 个货号` : "导入",
        onOk: async () => {
          const r = await api("POST", "/import/commit", { token: p.token, contractNo: val("imp-no") });
          modalState = null; renderModal();
          const msg = [`导入了 ${r.created.length} 个货号`, r.skipped.length && `跳过 ${r.skipped.length} 个已有的`].filter(Boolean).join("，");
          toast(msg);
          if (route.v === "contract" && route.id === r.contractId) { await loadView("contract"); render(); }
          else go("contract", r.contractId);
          if (r.warnings && r.warnings.length) {
            modal({ title: "导入完了，有几处请留意", cancelOnly: true, cancelText: "知道了",
              html: `<ul class="warn-box" style="padding-left:20px">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` });
          }
          return false;
        },
      });
    };
    input.click();
  },
});
