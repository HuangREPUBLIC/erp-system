#!/usr/bin/env python3
"""生成 PWA 图标：public/app-icon.svg、icon-192.png、icon-512.png、icon-maskable.png、apple-touch-icon.png。

图形是一张表格：白底、表头一栏浅青、下面几条格线 —— ERP 就是把那一大本 Excel 收进系统。
底色是本系统专属的青碧色（跟单是藏青、计件是紫、报销是绿），跟 CSS 的 --brand 一致。
页面里内嵌的 logo（public/index.html 启动页、public/js/brand.js 的 APP_LOGO）用的是同一段图形，改图形时三处一起改。
改完跑一次：python3 scripts/make_icons.py（需要 Pillow）
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public")
S = 1024            # 先画 1024 再缩小，等于 4 倍超采样抗锯齿
K = S / 512         # 设计稿坐标系是 512
BRAND = (0x0E, 0x74, 0x90)
HEAD = (0xA8, 0xE2, 0xEE)
STOPS = [(0.0, (0x2B, 0xB3, 0xC9)), (0.55, (0x0E, 0x74, 0x90)), (1.0, (0x0A, 0x4A, 0x5C))]

SVG = """<svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" fill="none">
  <defs>
    <linearGradient id="bg" x1="60" y1="30" x2="440" y2="490" gradientUnits="userSpaceOnUse">
      <stop stop-color="#2BB3C9"/><stop offset=".55" stop-color="#0E7490"/><stop offset="1" stop-color="#0A4A5C"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="116" fill="url(#bg)"/>
  <rect x="132" y="104" width="248" height="304" rx="26" fill="#fff"/>
  <path d="M158 104H354A26 26 0 0 1 380 130V186H132V130A26 26 0 0 1 158 104Z" fill="#A8E2EE"/>
  <path d="M132 260H380M132 334H380M214 186V408" stroke="#0E7490" stroke-width="16"/>
</svg>
"""


def lerp(t):
    for (t0, c0), (t1, c1) in zip(STOPS, STOPS[1:]):
        if t <= t1:
            u = (t - t0) / (t1 - t0)
            return tuple(round(a + (b - a) * u) for a, b in zip(c0, c1))
    return STOPS[-1][1]


def gradient():
    # 跟 SVG 一样：渐变轴从 (60,30) 到 (440,490)，每个像素投影到轴上取颜色
    ax, ay, bx, by = 60 * K, 30 * K, 440 * K, 490 * K
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    lut = [lerp(i / 255) for i in range(256)]
    img = Image.new("RGB", (S, S))
    px = img.load()
    for y in range(S):
        for x in range(S):
            t = ((x - ax) * dx + (y - ay) * dy) / l2
            px[x, y] = lut[int(min(1, max(0, t)) * 255)]
    return img


def draw_glyph(img, scale):
    """scale < 1 时整体往中心缩（maskable 图标要留安全区）"""
    d = ImageDraw.Draw(img)
    c = 256

    def p(x, y):
        return ((c + (x - c) * scale) * K, (c + (y - c) * scale) * K)

    def box(x0, y0, x1, y1):
        (a, b), (e, f) = p(x0, y0), p(x1, y1)
        return [a, b, e, f]

    r = 26 * scale * K
    d.rounded_rectangle(box(132, 104, 380, 408), radius=r, fill=(255, 255, 255))
    # 表头：上两角圆、下边平
    d.rounded_rectangle(box(132, 104, 380, 186), radius=r, fill=HEAD)
    d.rectangle(box(132, 160, 380, 186), fill=HEAD)
    # 格线贯通到卡片边缘，像一张真的表格
    w = round(16 * scale * K)
    for a, b in [((132, 260), (380, 260)), ((132, 334), (380, 334)), ((214, 186), (214, 408))]:
        d.line([p(*a), p(*b)], fill=BRAND, width=w)


def rounded_mask():
    m = Image.new("L", (S, S), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, S - 1, S - 1], radius=116 * K, fill=255)
    return m


def main():
    with open(os.path.join(ROOT, "app-icon.svg"), "w", encoding="utf-8") as f:
        f.write(SVG)

    # 普通图标：圆角方块（透明角）
    icon = gradient()
    draw_glyph(icon, 1)
    rgba = icon.convert("RGBA")
    rgba.putalpha(rounded_mask())
    for size, name in [(192, "icon-192.png"), (512, "icon-512.png")]:
        rgba.resize((size, size), Image.LANCZOS).save(os.path.join(ROOT, name))

    # 苹果主屏图标：iOS 自己裁圆角，给满版方图
    apple = gradient()
    draw_glyph(apple, 1)
    apple.resize((180, 180), Image.LANCZOS).save(os.path.join(ROOT, "apple-touch-icon.png"))

    # maskable：安卓会按各种形状裁，图形缩到 78% 留安全区
    mask = gradient()
    draw_glyph(mask, 0.78)
    mask.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, "icon-maskable.png"))
    print("图标已生成")


if __name__ == "__main__":
    main()
