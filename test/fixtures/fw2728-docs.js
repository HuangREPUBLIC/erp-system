"use strict";
// FW2728 两个货号（FA10130 BEAR、FA10131 BOW）的录入数据，按 StyleDoc 结构手工整理自原 Excel 总表的录入格。

const SIZES = ["XS", "S", "M", "L", "XL"];

// 合同默认的 6 种分数；正配只填目标，非正配两款都没有数量
function packings(targetBag, targetBox) {
  return [
    { packingId: "p1", seq: 1, name: "意大利胶袋正配AB", code: "AB", pack: "bag", mode: "ratio", target: targetBag, qty: {} },
    { packingId: "p2", seq: 2, name: "意大利胶袋非正配PB", code: "PB", pack: "bag", mode: "free", target: 0, qty: {} },
    { packingId: "p3", seq: 3, name: "希腊胶袋非正配PB", code: "PB", pack: "bag", mode: "free", target: 0, qty: {} },
    { packingId: "p4", seq: 4, name: "意大利纸盒正配AS", code: "AS", pack: "box", mode: "ratio", target: targetBox, qty: {} },
    { packingId: "p5", seq: 5, name: "意大利纸盒非正配PS", code: "PS", pack: "box", mode: "free", target: 0, qty: {} },
    { packingId: "p6", seq: 6, name: "希腊纸盒非正配PS", code: "PS", pack: "box", mode: "free", target: 0, qty: {} },
  ];
}

const line = (colorIdx, color, price, extra = {}) => ({
  colorIdx, color, shade: "", price, bolts: null, picked: null, fee: null, feeNote: "", ...extra,
});

function material(seq, kind, fields, lines) {
  return {
    id: `m${seq}`, seq, kind, purchaseNo: "", label: "", part: "", supplier: "", name: "", unit: "",
    width: null, gsm: null, netUse: null, lossRate: 0, confirmUse: null, basis: "color",
    inBagCost: false, inBoxCost: false, bySize: false, ...fields, lines,
  };
}

// 两款共用的车缝辅料、包装、工费（只有颜色、领料数不同的地方单独传）
function commonMaterials(v) {
  const labelFields = { purchaseNo: "FL004", supplier: "青岛华彩飞扬", unit: "个", netUse: 1, lossRate: 0.1, bySize: true, inBagCost: true, inBoxCost: true };
  const lingdao = { purchaseNo: "FL012", supplier: "天津灵岛" };
  const haotong = { purchaseNo: "FL022", supplier: "黄骅浩通", netUse: 1 };
  return [
    material(4, "sewing", { ...labelFields, label: "主标", part: "上衣后领中", name: "单层6x1.5CM-UNITO-船型连号主标" },
      [line(1, "UNITO白卡其底黑字", 0.12), line(2, "UNITO白卡其底黑字", 0.12)]),
    material(5, "sewing", { ...labelFields, label: "尺码标", part: "长裤中缝", name: "UNITO尺码标" },
      [line(1, "UNITO白卡其底黑字", 0.025), line(2, "UNITO白卡其底黑字", 0.025)]),
    material(6, "sewing", {
      purchaseNo: "FL017", label: "洗标+简介", part: "上衣侧缝", supplier: "雄县三彩", name: "简介标+成分款式编码标",
      unit: "套", netUse: 1, lossRate: 0.1, basis: "all", inBagCost: true, inBoxCost: true,
    }, [line(null, "成分1-1#-80%COTONE 20%POLIESTERE", 0.224)]),
    material(7, "sewing", { ...lingdao, label: "纽扣", part: "上衣前门", name: "20L二眼亮面树脂扣*实色*", unit: "个", netUse: 3, lossRate: 0, inBagCost: true, inBoxCost: true },
      [line(1, v.button1, 0.07, { picked: v.buttonPicked[0] }), line(2, "5#黑", 0.07, { picked: v.buttonPicked[1] })]),
    material(8, "sewing", { ...lingdao, label: "织带", part: "上衣后领口", name: "1CM全棉斜纹边带", unit: "码", netUse: 0.3, lossRate: 0.1, inBagCost: true, inBoxCost: true },
      [line(1, v.color1, 0.55, { picked: 700, fee: 230 }), line(2, "318#白卡其", 0.55, { picked: 800, fee: 115 })]),
    material(9, "sewing", { ...lingdao, label: "松紧带", part: "长裤裤腰", name: "2.5CM裤腰弹力橡根", unit: "米", netUse: 0.85, lossRate: 0.05, inBagCost: true, inBoxCost: true },
      [line(1, "本白（5纱冬装品质）", 0.45, { picked: 1257 }), line(2, "本白（5纱冬装品质）", 0.45, { picked: v.elasticPicked2 })]),
    material(10, "packing", { ...haotong, label: "图片吊牌", name: "图片+箱贴", unit: "套", basis: "all", inBagCost: true, inBoxCost: true },
      [line(null, "", 0.3)]),
    material(11, "packing", { ...haotong, label: "条形码", name: "胶袋条形码+尺码贴", unit: "套", basis: "bag", bySize: true, inBagCost: true },
      [line(null, "", 0.09)]),
    material(12, "packing", { ...haotong, label: "垫板", part: "33.5x25cm", name: "胶袋靠背板", unit: "张", basis: "bag", inBagCost: true },
      [line(null, "", 0.31)]),
    material(13, "packing", { purchaseNo: "FL017", supplier: "雄县三彩", netUse: 1, label: "胶袋", part: "38x30cm", name: "胶袋", unit: "个", basis: "bag", inBagCost: true },
      [line(null, "普通透明+磨砂PE封口袋", 0.99)]),
    material(14, "packing", { supplier: "黄骅浩通", netUse: 0, label: "素白防潮纸", name: "胶袋防潮纸", unit: "套", basis: "bag", inBagCost: true },
      [line(null, "", 0)]),
    material(15, "packing", { ...haotong, label: "纸盒", part: "31*23*5.5CM", name: "纸盒", unit: "套", basis: "box", inBoxCost: true },
      [line(null, "纸袋粉底黑字", 3.3)]),
    material(16, "packing", { supplier: "黄骅浩通", netUse: 0, label: "素白防潮纸", name: "纸盒防潮纸", unit: "套", basis: "box", inBoxCost: true },
      [line(null, "", 0)]),
    material(17, "packing", { ...lingdao, netUse: 2, label: "卡扣", name: "塑料夹子", unit: "个", basis: "box", inBoxCost: true },
      [line(null, "白色，无齿", 0.04, { picked: 2050 })]),
    material(18, "print", {
      purchaseNo: "YX004", label: "*加工服务*印花加工费", part: "上衣前片", supplier: "滨州友艺", name: v.printName,
      unit: "套", netUse: 1, basis: "all", inBagCost: true, inBoxCost: true,
    }, [line(null, "", v.printPrice)]),
    material(19, "labor", { supplier: "惠民惠锦", unit: "套", netUse: 1, basis: "bag", inBagCost: true }, [line(null, "", 11)]),
    material(20, "labor", { supplier: "惠民惠锦", unit: "套", netUse: 1, basis: "box", inBoxCost: true }, [line(null, "", 11.2)]),
  ];
}

// 物料顺序跟上面一致；数字是相对「货号起始行」的偏移（FA10130 起始行 2，FA10131 起始行 102）
const EXCEL_ROWS = [
  [10, 17], [11, 18], [12, 19],          // 面料：大身、裤绳、印花
  [38, 40], [39, 41], [46],              // 主标、尺码标、洗标
  [47, 48], [51, 52], [55, 56],          // 纽扣、织带、松紧带
  [87], [88], [89], [90], [91], [92], [93], [94], // 包装
  [95], [96], [97],                      // 印花、胶袋工费、纸盒工费
];

function base(extra) {
  return {
    id: extra.artNo, contractId: "c1", category: "EXTRA服装-女成人普码", fabricDesc: "CVC棉毛", factory: "惠民惠锦",
    modelName: "LL - int", patternMaker: "戴景松", composition: "80%COTONE 20%POLIESTERE", sizes: SIZES,
    version: 1, packings: packings(3000, 1000), ...extra,
  };
}

function fa10130() {
  const fabric = { purchaseNo: "ML007", supplier: "惠民富荣", unit: "公斤", width: 1.95, gsm: 200, lossRate: 0.03, inBagCost: true, inBoxCost: true };
  return base({
    seq: 1, artNo: "FA10130", modelNo: "BEAR",
    colors: [
      { idx: 1, name: "BEIGE", nameZh: "", ratio: { XS: 1, S: 2, M: 2, L: 2, XL: 1 }, extraCut: 16 },
      { idx: 2, name: "BEIGE CHIARO", nameZh: "", ratio: { XS: 1, S: 2, M: 3, L: 2, XL: 2 }, extraCut: 20 },
    ],
    materials: [
      material(1, "fabric", { ...fabric, part: "上衣前片，后片，袖子，袖口，领子，前门", name: "CVC棉毛195~205G", netUse: 0.73, confirmUse: 0.295 }, [
        line(1, "341#奶茶", 40, { shade: "中", bolts: 29, picked: 529.5 }),
        line(2, "318#白卡其", 38, { shade: "浅", bolts: 36, picked: 670.6 }),
      ]),
      material(2, "fabric", { ...fabric, part: "长裤裤绳", name: "CVC棉毛195~205G", netUse: 0.04, confirmUse: 0.015 }, [
        line(1, "341#奶茶", 40, { shade: "中", picked: 29 }),
        line(2, "318#白卡其", 38, { shade: "浅", picked: 36 }),
      ]),
      material(3, "fabric", { ...fabric, part: "长裤裤片，裤口，上衣底襟", name: "CVC印花棉毛（ORSETTO CUORI印爱心玩具熊10.5*12.8CM）195~205G", netUse: 0.72, confirmUse: 0.29 }, [
        line(1, "341#奶茶印19-1930tcx+15-1220tcx+17-1322tcx", 47.8, { shade: "中", bolts: 27, picked: 504.3 }),
        line(2, "318#白卡其印05#黑+15-1220tcx+17-1322tcx", 45.8, { shade: "浅", bolts: 34, picked: 657.8 }),
      ]),
      ...commonMaterials({
        button1: "19-1930tcx酱红色", buttonPicked: [6000, 6780], color1: "341#奶茶", elasticPicked2: 1572,
        printName: "水印3套色字母爱心玩具熊", printPrice: 1.2,
      }),
    ],
  });
}

function fa10131() {
  const fabric = { purchaseNo: "ML002", supplier: "惠民晨瑶", unit: "公斤", width: 1.95, gsm: 200, lossRate: 0.03, inBagCost: true, inBoxCost: true };
  return base({
    seq: 2, artNo: "FA10131", modelNo: "BOW",
    colors: [
      { idx: 1, name: "ROSA POLVERE", nameZh: "", ratio: { XS: 1, S: 2, M: 2, L: 2, XL: 1 }, extraCut: 32 },
      { idx: 2, name: "BEIGE CHIARO", nameZh: "", ratio: { XS: 1, S: 2, M: 3, L: 2, XL: 2 }, extraCut: 40 },
    ],
    materials: [
      material(1, "fabric", { ...fabric, part: "上衣前片，后片，袖子，袖口，领子，前门", name: "CVC棉毛195~205G", netUse: 0.73, confirmUse: 0.295 }, [
        line(1, "381#千禧粉", 38.5, { shade: "浅", bolts: 29, picked: 533.25, fee: -298.5 }),
        line(2, "318#白卡其", 38.5, { shade: "浅", bolts: 37, picked: 685.16 }),
      ]),
      material(2, "fabric", { ...fabric, part: "长裤裤绳", name: "CVC棉毛195~205G", netUse: 0.04, confirmUse: 0.015 }, [
        line(1, "381#千禧粉", 38.5, { shade: "浅", picked: 27 }),
        line(2, "318#白卡其", 38.5, { shade: "浅", picked: 33 }),
      ]),
      material(3, "fabric", { ...fabric, part: "长裤裤片，裤口，上衣底襟", name: "CVC印花棉毛（BOWS印爱心丝带蝴蝶结14*17.3CM）195~205G", netUse: 0.72, confirmUse: 0.29 }, [
        line(1, "381#千禧粉印05#黑", 46, { shade: "浅", bolts: 29, picked: 526.86 }),
        line(2, "318#白卡其印05#黑", 46, { shade: "浅", bolts: 35, picked: 658.78 }),
      ]),
      ...commonMaterials({
        button1: "5#黑", buttonPicked: [5425, 6795], color1: "381#千禧粉", elasticPicked2: 1584,
        printName: "水印1套色字母爱心丝带蝴蝶结", printPrice: 0.6,
      }),
    ],
  });
}

// 原表的加裁（extraCut）照导入时一样放进实裁
const { extraCutToCut } = require("../../server/importers/master-sheet-parser");

module.exports = {
  EXCEL_ROWS,
  styles: [
    { build: () => extraCutToCut(fa10130()), blockStart: 2, sheetPrefix: "2-货号-" },
    { build: () => extraCutToCut(fa10131()), blockStart: 102, sheetPrefix: "102-货号-" },
  ],
};
