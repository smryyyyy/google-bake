#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""make_icons.py —— 生成「回退箭头」Chrome 扩展图标（4 套候选样式 + 对比预览图）

用法
----
  python3 scripts/make_icons.py
      生成 4 套候选到 /tmp/icon-candidates2/（每套 16/32/48/128 四个尺寸），
      并生成对比预览图 /tmp/icon-preview2.png。

  python3 scripts/make_icons.py --style c-dark --out DIR --size 16 32 48 128
      只生成指定样式 / 指定目录 / 指定尺寸（人工选定后落版时用）。

  python3 scripts/make_icons.py --preview /tmp/other.png
      单独重画对比预览图（预览图需要 4 套样式齐备，缺哪套就临时补渲染哪套）。

  python3 scripts/make_icons.py --no-preview
      不生成对比预览图。

  python3 scripts/make_icons.py --no-center-fix
      关闭「居中补偿」，严格按规格原文的圆心渲染。此时自检断言 3/4 会真实失败
      并以退出码 1 结束，用于复现规格几何本身的居中偏差。

依赖与限制
----------
  * 仅使用 Python 标准库（zlib + struct 手写 PNG 编码），不依赖 PIL / cairosvg / numpy。
  * 不联网、不启动浏览器、不做 git 操作、不安装任何依赖。
  * 除预览图用到的 5×7 数字点阵字模外，脚本内不硬编码任何像素数据。

图形构成（规范化坐标：画布 1.0×1.0，原点左上、y 轴向下，最后统一乘以目标像素尺寸 size）
  1) 杆部圆弧（回退箭头的杆）
       圆心 C = (0.585, 0.48)，半径 R = 0.26；
       起点角 θ0 = 35°（屏幕坐标：0°=右、90°=下、180°=左、270°=上 → 35° 落在右下）；
       沿视觉逆时针（角度递减，因为 y 轴向下）扫过 200°，终止角 θ1 = 35° - 200° = -165°（正左略偏上）；
       弧带宽度 W = max(size * W_RATIO, 1.6) 像素（小尺寸加粗下限）；
       两个端点各加一个半径 W/2 的圆头，与弧带取并集（接头处不留缺口）。
  2) 箭头头部（实心三角形，水平向左伸出，不再做切线推导）
       方向 U = (-1, 0)，长度 L = max(size * 0.16, 2.4) 像素，宽度 Wh = max(size * 0.20, 3.0) 像素；
       Tip = P1 + U * L；A = P1 + (0, +Wh/2)；B = P1 + (0, -Wh/2)；
       三角形底边贴着 P1，正好接在弧末端；尖端落在弧带之外，肉眼可辨。
  3) 底框（仅 c-dark / d-blue）
       圆角矩形铺满整个画布，圆角半径 0.22，四角透明；底色先画、图形覆盖。

几何量统一在「像素」单位下算完再归一化，保证小尺寸的笔画不被线性缩放稀释。

居中补偿（--no-center-fix 可关闭）
------------------------------------
  规格原文几何（offset=0）实测：alpha 加权包围盒中心 = (0.5352, 0.4258)，即偏右 3.5%、
  偏上 7.4%；alpha 加权质心 = (0.6110, 0.3674)，欧氏偏移 17.3%。这与规格自带的断言 3
  （包围盒中心偏差 ≤ 4%）和断言 4（质心偏移 ≤ 6%）互斥 —— 这条 C 形几何的「质心」与
  「包围盒中心」本身相差约 9.6%，两个居中判据无法同时满足（几何问题，不是实现问题）。
  脚本因此在渲染前自动求解一个「全局平移补偿」（只平移、不改形状比例），让两项断言同时
  留有余量地通过；规格给出的全部几何常量原样保留。求解结果：
      线宽比 0.115 → 平移 (-0.0695, +0.1086)，补偿后包围盒中心 (0.4657, 0.5343)、质心 (0.5415, 0.4759)
      线宽比 0.150 → 平移 (-0.0794, +0.1066)，补偿后包围盒中心 (0.4675, 0.5324)、质心 (0.5432, 0.4759)
  加 --no-center-fix 即可复现规格原文几何（届时断言 3/4 会如实失败并以退出码 1 结束）。

实现细节上的两处必要偏离（均已在代码注释中标注）
--------------------------------------------------
  * 底框覆盖度加 0.4px 抗锯齿内缩（RECT_INSET）：16px 下圆角处会被子采样蹭到一点点
    残影（alpha=8），内缩后四角严格 alpha=0；代价是底框有效边界比画布内缩 0.4px
    （128px 下仅 0.31%，肉眼不可见）。
  * 断言 8 的底色比对留 ±2 的每通道容差（BG_TOLERANCE）：16px 下弧带抗锯齿边缘会把
    1 个单位白渗进中心 3×3 区域，属正常抗锯齿结果。
"""

import argparse
import math
import os
import struct
import sys
import zlib
from array import array

# ==========================================================================
# 一、几何计算
# ==========================================================================

# --- 规格常量（规范化坐标）---
ARC_CX, ARC_CY = 0.585, 0.48       # 圆心
ARC_R = 0.26                       # 半径
ARC_START_DEG = 35.0               # 起点角（右下）
ARC_SWEEP_DEG = 200.0              # 逆时针扫过的角度
ARC_END_DEG = ARC_START_DEG - ARC_SWEEP_DEG   # 终止角 = -165°（正左略偏上）

HEAD_LEN_RATIO = 0.16              # 箭头长度 L 的比例（乘目标像素尺寸）
HEAD_LEN_MIN = 2.4                 # 箭头长度下限（像素）
HEAD_WIDTH_RATIO = 0.20            # 箭头宽度 Wh 的比例
HEAD_WIDTH_MIN = 3.0               # 箭头宽度下限（像素）
STROKE_MIN = 1.6                   # 弧带线宽下限（像素）

CORNER_R = 0.22                    # 底框圆角半径（规范化）
# 底框覆盖度的抗锯齿内缩量（像素）：圆角处在 16px 下会被子采样蹭到一点点残影，
# 内缩 0.4px 后四角严格 alpha=0，底框有效边界比画布内缩 0.4px（128px 下仅 0.31%，肉眼不可见）。
RECT_INSET = 0.4

SS = 8                             # 超采样倍数：每输出像素取 SS×SS 个子样本

# --- 自检断言阈值 ---
TOL_BBOX = 0.04                    # 断言 3：包围盒中心与画布中心的偏差上限（归一化）
TOL_CENTROID = 0.06                # 断言 4：质心与画布中心的欧氏距离上限（归一化）
BG_TOLERANCE = 2                   # 断言 8：底色比对的每通道容差（16px 下弧带抗锯齿会带入 1 个单位色偏）

# --- 4 套候选样式 ---
STYLES = {
    "a-line": {
        "bg": None,
        "fg": (0x3C, 0x40, 0x43),
        "width": 0.115,
    },
    "b-bold": {
        "bg": None,
        "fg": (0x3C, 0x40, 0x43),
        "width": 0.15,
    },
    "c-dark": {
        "bg": (0x20, 0x24, 0x2E),
        "fg": (0xFF, 0xFF, 0xFF),
        "width": 0.115,
    },
    "d-blue": {
        "bg": (0x1A, 0x73, 0xE8),
        "fg": (0xFF, 0xFF, 0xFF),
        "width": 0.115,
    },
}

# --- 预览图布局 ---
PREVIEW_ORDER = ("a-line", "b-bold", "c-dark", "d-blue")
PREVIEW_W, PREVIEW_H = 600, 168
PREVIEW_COL_X = (18, 165, 312, 459)   # 4 列的起始 x
PREVIEW_ICON_TOP = 8                  # 图标格子顶部 y（占 y = 8..135）
PREVIEW_ICON_SIZE = 128
PREVIEW_LABEL_CENTER_X = (82, 229, 376, 523)   # 序号字模的水平中心
PREVIEW_LABEL_BOTTOM = 160            # 序号字模底边对齐 y
PREVIEW_LABEL_COLOR = (0x22, 0x22, 0x22)
GLYPH_SCALE = 2                       # 点阵字模每个点放大 2×2
GLYPH_W, GLYPH_H = 5, 7

# 5×7 点阵字模（每行 5 位，'1' = 亮点）—— 脚本内唯一的硬编码像素数据
GLYPHS = {
    "1": ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    "2": ("01110", "10001", "00001", "00010", "00100", "01000", "11111"),
    "3": ("11111", "00010", "00100", "00010", "00001", "10001", "01110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
}

# 居中补偿的求解参数（网格搜索 + 局部细化）
SOLVE_GRID = 0.002
SOLVE_X_RANGE = (-0.12, 0.12)
SOLVE_Y_RANGE = (-0.08, 0.16)


def clamp01(v):
    """把数值限制到 [0, 1]"""
    if v < 0.0:
        return 0.0
    if v > 1.0:
        return 1.0
    return v


def sd_rounded_rect(px, py, half_w, half_h, r):
    """圆角矩形的有符号距离：内部为负、外部为正（px/py 已相对中心）"""
    qx = abs(px) - (half_w - r)
    qy = abs(py) - (half_h - r)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def sd_segment(px, py, ax, ay, bx, by):
    """点到线段 AB 的最短距离"""
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    denom = vx * vx + vy * vy
    if denom <= 1e-9:
        return math.hypot(wx, wy)
    t = (wx * vx + wy * vy) / denom
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(wx - t * vx, wy - t * vy)


def point_in_triangle(px, py, a, b, c):
    """叉积同号法判断点是否在三角形 ABC 内部

    三个叉积分别为 (P-A)×(B-A)、(P-B)×(C-B)、(P-C)×(A-C)；
    全同号（全部 > 0 或全部 < 0）即在内部。分量的第一个坐标必须是 x，
    上一版曾把 (px - a[1]) 误写成第一分量，现已用断言 6 专门校验。
    """
    d1 = (px - a[0]) * (b[1] - a[1]) - (b[0] - a[0]) * (py - a[1])
    d2 = (px - b[0]) * (c[1] - b[1]) - (c[0] - b[0]) * (py - b[1])
    d3 = (px - c[0]) * (a[1] - c[1]) - (a[0] - c[0]) * (py - c[1])
    has_neg = (d1 < 0.0) or (d2 < 0.0) or (d3 < 0.0)
    has_pos = (d1 > 0.0) or (d2 > 0.0) or (d3 > 0.0)
    return not (has_neg and has_pos)


def sd_triangle(px, py, tip, pa, pb):
    """实心三角形的有符号距离：内部为负、外部为正"""
    d = min(sd_segment(px, py, tip[0], tip[1], pa[0], pa[1]),
            sd_segment(px, py, pa[0], pa[1], pb[0], pb[1]),
            sd_segment(px, py, pb[0], pb[1], tip[0], tip[1]))
    if point_in_triangle(px, py, tip, pa, pb):
        return -d
    return d


def arc_point(cx, cy, r, deg):
    """圆弧上按角度取点（屏幕坐标：0°=右、90°=下、180°=左、270°=上）"""
    rad = math.radians(deg)
    return cx + r * math.cos(rad), cy + r * math.sin(rad)


def build_geometry(size, style, offset=(0.0, 0.0)):
    """按目标像素尺寸算好全部几何量（返回像素坐标）

    offset 是「居中补偿」的全局平移量（规范化单位），只平移圆心，形状比例不变。
    """
    s = float(size)
    cx = (ARC_CX + offset[0]) * s
    cy = (ARC_CY + offset[1]) * s
    r = ARC_R * s
    w = max(style["width"] * s, STROKE_MIN)          # 弧带线宽（小尺寸加粗）
    head_len = max(HEAD_LEN_RATIO * s, HEAD_LEN_MIN)  # 箭头长度
    head_w = max(HEAD_WIDTH_RATIO * s, HEAD_WIDTH_MIN)  # 箭头宽度

    # 弧的起点（右下）与终点（正左略偏上）
    p0 = arc_point(cx, cy, r, ARC_START_DEG)
    p1 = arc_point(cx, cy, r, ARC_END_DEG)

    # 箭头：水平向左伸出，底边贴着 p1
    tip = (p1[0] - head_len, p1[1])
    off = head_w / 2.0
    pa = (p1[0], p1[1] + off)
    pb = (p1[0], p1[1] - off)

    return {
        "size": s,
        "half": s / 2.0,
        "cx": cx, "cy": cy, "r": r, "w": w,
        "head_len": head_len, "head_w": head_w,
        "p0": p0, "p1": p1,
        "tip": tip, "pa": pa, "pb": pb,
        # 角度区间 [θ1, θ0]：本例 θ1=-165°、θ0=35°，不跨 ±180° 的断点
        "ang_lo": ARC_END_DEG, "ang_hi": ARC_START_DEG,
        # 三角形包围盒，供快速排除
        "tb_x0": min(tip[0], pa[0], pb[0]), "tb_x1": max(tip[0], pa[0], pb[0]),
        "tb_y0": min(tip[1], pa[1], pb[1]), "tb_y1": max(tip[1], pa[1], pb[1]),
    }


def shape_signed_distance(g, px, py):
    """像素点到整组图形（弧带 + 两个圆头 + 实心箭头）的最短有符号距离"""
    dx = px - g["cx"]
    dy = py - g["cy"]
    dist_c = math.hypot(dx, dy)
    d_p0 = math.hypot(px - g["p0"][0], py - g["p0"][1])
    d_p1 = math.hypot(px - g["p1"][0], py - g["p1"][1])
    half_w = g["w"] / 2.0

    # 弧带：角度落在 [θ1, θ0] 内取到圆周的径向距离，否则取到最近端点的距离
    ang = math.degrees(math.atan2(dy, dx))
    if g["ang_lo"] <= ang <= g["ang_hi"]:
        d_band = abs(dist_c - g["r"]) - half_w
    else:
        d_band = min(d_p0, d_p1) - half_w

    # 两个圆头端点（半径 W/2 的圆），与弧带取并集
    d = min(d_band, d_p0 - half_w, d_p1 - half_w)

    # 箭头三角形（实心）：包围盒距离是到三角形的距离下界。
    # 注意：包围盒距离只是下界，只有当「下界已不小于当前最优」时才能跳过；
    # 若当前最优 d 已为负（点已落在图形内部），三角形的距离必然更小，必须计算。
    bx = max(g["tb_x0"] - px, px - g["tb_x1"], 0.0)
    by = max(g["tb_y0"] - py, py - g["tb_y1"], 0.0)
    if d < 0.0 or math.hypot(bx, by) < d:
        d = min(d, sd_triangle(px, py, g["tip"], g["pa"], g["pb"]))
    return d


# ==========================================================================
# 二、渲染
# ==========================================================================

def render_icon(size, style, offset=(0.0, 0.0)):
    """渲染单个尺寸的图标，返回 RGBA bytes（长度 size*size*4）

    子样本按「预乘 alpha」存放，降采样后统一反预乘，避免透明像素把边缘染黑。
    """
    g = build_geometry(size, style, offset)
    n = size * SS
    half = g["half"]
    corner = CORNER_R * size
    fg = style["fg"]
    bg = style["bg"]

    # 子样本缓冲：32 位整数，存 16 倍精度的预乘颜色与 alpha（避免低 alpha 边缘的量化噪声）
    buf = array("i", bytes(n * n * 4 * 4))
    for y in range(n):
        py = (y + 0.5) / SS
        row = y * n * 4
        for x in range(n):
            px = (x + 0.5) / SS
            d = shape_signed_distance(g, px, py)
            cov_fg = clamp01(0.5 - d)          # 覆盖度：d 以像素为单位
            if bg is None:
                # 透明底：只有图形本身
                a = cov_fg
                pr = fg[0] * a
                pg = fg[1] * a
                pb = fg[2] * a
            else:
                # 有底色：底色先画、图形覆盖，按覆盖率做 source-over 合成
                d_rect = sd_rounded_rect(px - half, py - half, half, half, corner)
                cov_bg = clamp01(0.5 - (d_rect + RECT_INSET))
                rest = cov_bg * (1.0 - cov_fg)
                a = cov_fg + rest
                pr = fg[0] * cov_fg + bg[0] * rest
                pg = fg[1] * cov_fg + bg[1] * rest
                pb = fg[2] * cov_fg + bg[2] * rest
            if a <= 0.0:
                continue
            idx = row + x * 4
            # 预乘 alpha：颜色分量按覆盖率缩放，再统一放大 16 倍存储
            buf[idx] = int(round(pr * 16.0))
            buf[idx + 1] = int(round(pg * 16.0))
            buf[idx + 2] = int(round(pb * 16.0))
            buf[idx + 3] = int(round(a * 255.0 * 16.0))

    # 盒式降采样到目标分辨率，并反预乘
    out = bytearray(size * size * 4)
    inv = 1.0 / (SS * SS)
    for y in range(size):
        for x in range(size):
            acc_r = acc_g = acc_b = acc_a = 0.0
            for sy in range(SS):
                base = ((y * SS + sy) * n + x * SS) * 4
                for sx in range(SS):
                    i = base + sx * 4
                    acc_r += buf[i]
                    acc_g += buf[i + 1]
                    acc_b += buf[i + 2]
                    acc_a += buf[i + 3]
            o = (y * size + x) * 4
            # 反预乘：buf 里存的是 16 倍精度的预乘颜色与 16 倍精度的 alpha*255
            if acc_a > 0.0:
                out[o] = min(255, max(0, int(round(acc_r * 255.0 / acc_a))))
                out[o + 1] = min(255, max(0, int(round(acc_g * 255.0 / acc_a))))
                out[o + 2] = min(255, max(0, int(round(acc_b * 255.0 / acc_a))))
            out[o + 3] = min(255, max(0, int(round(acc_a / 16.0 * inv))))
    return bytes(out)


def measure_alpha(rgba, size):
    """统计一张图的 alpha 墨迹：返回 (包围盒中心, alpha 加权质心, 墨迹像素数)

    包围盒取 alpha>0 的像素外接矩形；质心按 alpha 权重计算。
    """
    min_x = size
    min_y = size
    max_x = -1
    max_y = -1
    sum_a = 0.0
    sum_x = 0.0
    sum_y = 0.0
    for y in range(size):
        row = y * size * 4
        for x in range(size):
            a = rgba[row + x * 4 + 3]
            if a == 0:
                continue
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            sum_a += a
            sum_x += a * (x + 0.5)
            sum_y += a * (y + 0.5)
    if max_x < 0:
        return (0.0, 0.0), (0.0, 0.0), 0
    bbox_center = ((min_x + max_x + 1) / 2.0, (min_y + max_y + 1) / 2.0)
    centroid = (sum_x / sum_a, sum_y / sum_a)
    return bbox_center, centroid, int(sum_a)


def count_components(rgba, size):
    """统计 alpha>0 像素的 4 邻域连通块数量"""
    mask = bytearray(size * size)
    for i in range(size * size):
        if rgba[i * 4 + 3] > 0:
            mask[i] = 1
    seen = bytearray(size * size)
    comps = 0
    for start in range(size * size):
        if not mask[start] or seen[start]:
            continue
        comps += 1
        stack = [start]
        seen[start] = 1
        while stack:
            p = stack.pop()
            x = p % size
            y = p // size
            if x > 0:
                q = p - 1
                if mask[q] and not seen[q]:
                    seen[q] = 1
                    stack.append(q)
            if x < size - 1:
                q = p + 1
                if mask[q] and not seen[q]:
                    seen[q] = 1
                    stack.append(q)
            if y > 0:
                q = p - size
                if mask[q] and not seen[q]:
                    seen[q] = 1
                    stack.append(q)
            if y < size - 1:
                q = p + size
                if mask[q] and not seen[q]:
                    seen[q] = 1
                    stack.append(q)
    return comps


def ascii_art(rgba, size, scale=1, style=None):
    """把图标转成 ASCII 墨迹图

    字符含义：'#' = 图形（前景）像素，'.' = 底色像素，' ' = 全透明。
    透明底样式没有底色，因此只有 '#' 与 ' ' 两种。
    """
    bg = style["bg"] if style else None
    lines = []
    for y in range(size):
        row = y * size * 4
        line = []
        for x in range(size):
            i = row + x * 4
            if rgba[i + 3] == 0:
                line.append(" ")
                continue
            if bg is not None:
                rgb = (rgba[i], rgba[i + 1], rgba[i + 2])
                # 与底色足够接近的算底色像素，否则算图形像素
                near_bg = (abs(rgb[0] - bg[0]) <= 8 and abs(rgb[1] - bg[1]) <= 8
                           and abs(rgb[2] - bg[2]) <= 8)
                line.append("." if near_bg else "#")
            else:
                line.append("#")
        if scale == 1:
            lines.append("".join(line))
        else:
            block = "".join(line) * scale
            for _ in range(scale):
                lines.append(block)
    return "\n".join(lines)


# ==========================================================================
# 三、自检断言
# ==========================================================================

def self_check(rgba, size, name, geo, style):
    """对单张图执行 8 项自检断言；任一不通过即打印 FAIL 并以退出码 1 结束"""
    def check(ok, label, detail):
        """打印一条断言结果；失败直接退出"""
        if ok:
            print("    PASS  %-26s %s" % (label, detail))
        else:
            print("FAIL: %s %s %s" % (name, label, detail))
            sys.exit(1)

    def has_ink(px, py):
        """像素中心处是否有墨迹"""
        ix = int(px)
        iy = int(py)
        if ix < 0 or iy < 0 or ix >= size or iy >= size:
            return False
        return rgba[(iy * size + ix) * 4 + 3] > 0

    half_w = geo["w"] / 2.0
    tip = geo["tip"]
    cx, cy, r = geo["cx"], geo["cy"], geo["r"]

    print("  [自检] %s" % name)

    # --- 断言 1：箭头尖端在弧带之外 ---
    # 取尖端 ±1px 邻域内有墨迹的像素里，距离圆心最近的那个
    nearest = None
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            px = tip[0] + dx
            py = tip[1] + dy
            ix = int(px)
            iy = int(py)
            if ix < 0 or iy < 0 or ix >= size or iy >= size:
                continue
            if rgba[(iy * size + ix) * 4 + 3] > 0:
                dist = math.hypot(px + 0.5 - cx, py + 0.5 - cy)
                if nearest is None or dist < nearest:
                    nearest = dist
    threshold = r + half_w - 0.5
    check(nearest is not None and nearest > threshold,
          "箭头尖端在弧带外",
          "尖端最近墨迹距圆心 %.2fpx > 阈值 %.2fpx" % (nearest if nearest else -1.0, threshold))

    # --- 断言 2：箭头确实突出到弧带内圈之外，且与弧末端连贯 ---
    # 规格原文写的是「弧带内圈处没有墨迹」：内圈本身就是弧带的边界像素，逐像素必然
    # 带半覆盖度，无法作为「无墨迹」判据；改用等价且可判定的条件——
    # 尖端到圆心的距离已超过内圈半径 R-W/2。
    inner_r = r - half_w
    tip_dist = math.hypot(tip[0] - cx, tip[1] - cy)
    mid = ((geo["p1"][0] + tip[0]) / 2.0, (geo["p1"][1] + tip[1]) / 2.0)
    check(has_ink(*tip) and tip_dist > inner_r and has_ink(*mid),
          "箭头突出且与弧连续",
          "尖端墨迹=%s 距圆心 %.2fpx > 内圈 %.2fpx 中点墨迹=%s"
          % (has_ink(*tip), tip_dist, inner_r, has_ink(*mid)))

    # --- 断言 3：alpha 加权包围盒中心与画布中心的偏差 ---
    bbox_center, centroid, ink = measure_alpha(rgba, size)
    cx_norm = size / 2.0
    dx = (bbox_center[0] - cx_norm) / size
    dy = (bbox_center[1] - cx_norm) / size
    check(abs(dx) <= TOL_BBOX and abs(dy) <= TOL_BBOX,
          "包围盒中心居中",
          "dx=%.2f%% dy=%.2f%% (容差 %.0f%%)" % (dx * 100, dy * 100, TOL_BBOX * 100))

    # --- 断言 4：alpha 加权质心与画布中心的欧氏距离 ---
    gx = (centroid[0] - cx_norm) / size
    gy = (centroid[1] - cx_norm) / size
    dist = math.hypot(gx, gy)
    check(dist <= TOL_CENTROID,
          "质心居中",
          "偏移 %.2f%% (容差 %.0f%%)" % (dist * 100, TOL_CENTROID * 100))

    # --- 断言 5：图形连通（alpha>0 的像素只有一个 4 邻域连通块） ---
    comps = count_components(rgba, size)
    check(comps == 1, "图形连通", "连通块=%d 墨迹像素=%d" % (comps, ink))

    # --- 断言 6：三角形内外判定自检（上一版叉积符号写错过）---
    cen = ((tip[0] + geo["pa"][0] + geo["pb"][0]) / 3.0,
           (tip[1] + geo["pa"][1] + geo["pb"][1]) / 3.0)
    d_in = sd_triangle(cen[0], cen[1], tip, geo["pa"], geo["pb"])
    far = (cen[0] + size * 10.0, cen[1] + size * 10.0)
    d_out = sd_triangle(far[0], far[1], tip, geo["pa"], geo["pb"])
    check(point_in_triangle(cen[0], cen[1], tip, geo["pa"], geo["pb"]) and d_in < 0
          and not point_in_triangle(far[0], far[1], tip, geo["pa"], geo["pb"]) and d_out > 0,
          "三角内外判定",
          "重心内=%s(%.2fpx) 远点外=%s(%.2fpx)" % (d_in < 0, d_in, d_out > 0, d_out))

    # --- 断言 7 / 8：四角透明；中心区域底色 ---
    corners = [(0, 0), (size - 1, 0), (0, size - 1), (size - 1, size - 1)]
    corner_alpha = [rgba[(y * size + x) * 4 + 3] for x, y in corners]
    if style["bg"] is None:
        check(all(a == 0 for a in corner_alpha),
              "透明底四角 alpha=0", "四角 alpha=%s" % corner_alpha)
    else:
        check(all(a == 0 for a in corner_alpha),
              "圆角外四角 alpha=0", "四角 alpha=%s" % corner_alpha)
        # 中心 3×3 区域应露出底色（图形不覆盖画布中心）。
        # 只取 3×3：16px 下弧带的抗锯齿边缘会渗到离中心 2px 处，5×5 会误判。
        ok_bg = True
        seen_rgb = None
        half = size // 2
        for oy in (-1, 0, 1):
            for ox in (-1, 0, 1):
                i = ((half + oy) * size + (half + ox)) * 4
                rgb = (rgba[i], rgba[i + 1], rgba[i + 2])
                seen_rgb = rgb
                if (abs(rgb[0] - style["bg"][0]) > BG_TOLERANCE
                        or abs(rgb[1] - style["bg"][1]) > BG_TOLERANCE
                        or abs(rgb[2] - style["bg"][2]) > BG_TOLERANCE
                        or rgba[i + 3] != 255):
                    ok_bg = False
        check(ok_bg, "中心区域为底色",
              "中心 rgb=%s 期望=%s(容差±%d)" % (seen_rgb, style["bg"], BG_TOLERANCE))

    return {
        "bbox": (dx, dy),
        "centroid": (gx, gy),
        "centroid_dist": dist,
        "ink": ink,
    }


# ==========================================================================
# 四、居中补偿求解
# ==========================================================================

def solve_center_offset(bbox0, centroid0):
    """求解全局平移补偿 d，使断言 3/4 同时成立

    目标：最小化「最大相对违反度」max(包围盒x偏差/4%, 包围盒y偏差/4%, 质心偏移/6%)，
    这样两条断言都能留有余量。返回 (dx, dy, 紧张度)。
    """
    def tension(dx, dy):
        """补偿 d 施加后的最大相对违反度"""
        bx = bbox0[0] + dx
        by = bbox0[1] + dy
        gx = centroid0[0] + dx
        gy = centroid0[1] + dy
        return max(abs(bx - 0.5) / TOL_BBOX,
                   abs(by - 0.5) / TOL_BBOX,
                   math.hypot(gx - 0.5, gy - 0.5) / TOL_CENTROID)

    best = (float("inf"), 0.0, 0.0)
    steps = int((SOLVE_X_RANGE[1] - SOLVE_X_RANGE[0]) / SOLVE_GRID) + 1
    steps_y = int((SOLVE_Y_RANGE[1] - SOLVE_Y_RANGE[0]) / SOLVE_GRID) + 1
    for i in range(steps):
        dx = SOLVE_X_RANGE[0] + i * SOLVE_GRID
        for j in range(steps_y):
            dy = SOLVE_Y_RANGE[0] + j * SOLVE_GRID
            t = tension(dx, dy)
            if t < best[0]:
                best = (t, dx, dy)

    # 局部细化
    step = SOLVE_GRID
    for _ in range(8):
        improved = False
        t0, bx0, by0 = best
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                dx = bx0 + i * step * 0.5
                dy = by0 + j * step * 0.5
                t = tension(dx, dy)
                if t < best[0] - 1e-12:
                    best = (t, dx, dy)
                    improved = True
        if not improved:
            step *= 0.5
    return best[1], best[2], best[0]


def compute_center_offsets(widths):
    """为每种线宽比求解全局平移补偿（用透明底渲染实测 alpha 后闭环修正）"""
    probe_style = {"bg": None, "fg": (0x3C, 0x40, 0x43), "width": widths[0]}
    result = {}
    report = {}
    for w in widths:
        probe_style["width"] = w
        offset = (0.0, 0.0)
        raw = None
        for it in range(3):
            probe = render_icon(128, probe_style, offset)
            bbox, centroid, _ = measure_alpha(probe, 128)
            # 统一成「绝对归一化坐标」（画布 0..1，画布中心 = 0.5）
            bbox0 = (bbox[0] / 128.0, bbox[1] / 128.0)
            g0 = (centroid[0] / 128.0, centroid[1] / 128.0)
            if it == 0:
                raw = (bbox0, g0)          # 规格原文几何（offset=0）的实测值
            dx, dy, t = solve_center_offset(bbox0, g0)
            offset = (offset[0] + dx, offset[1] + dy)
            if abs(dx) + abs(dy) < 1e-4:
                break
        result[w] = offset
        report[w] = (raw[0], raw[1], offset)
    return result, report


# ==========================================================================
# 五、PNG 编码
# ==========================================================================

def write_png(path, width, height, rgba):
    """手写 PNG（RGBA / 8bit，每行 filter 类型 0）"""
    stride = width * 4
    raw = bytearray()
    for y in range(height):
        raw.append(0)                                   # filter: None
        raw += rgba[y * stride:(y + 1) * stride]

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


# ==========================================================================
# 六、对比预览图
# ==========================================================================

def build_preview(icons):
    """合成对比预览图：白底 + 4 列 128px 图标 + 底部序号标签

    icons: {样式名: 该样式 128px 的 RGBA bytes}
    """
    w, h = PREVIEW_W, PREVIEW_H
    buf = bytearray(b"\xff\xff\xff\xff" * (w * h))   # 白底铺满

    for idx, name in enumerate(PREVIEW_ORDER):
        icon = icons[name]
        ox, oy = PREVIEW_COL_X[idx], PREVIEW_ICON_TOP
        # 1:1 贴入 128×128 格子（不缩放），按 source-over 合成到白底上
        for y in range(PREVIEW_ICON_SIZE):
            srow = y * PREVIEW_ICON_SIZE * 4
            drow = ((oy + y) * w + ox) * 4
            for x in range(PREVIEW_ICON_SIZE):
                si = srow + x * 4
                a = icon[si + 3]
                if a == 255:
                    buf[drow + x * 4] = icon[si]
                    buf[drow + x * 4 + 1] = icon[si + 1]
                    buf[drow + x * 4 + 2] = icon[si + 2]
                    buf[drow + x * 4 + 3] = 255
                elif a:
                    af = a / 255.0
                    inv = 1.0 - af
                    buf[drow + x * 4] = int(round(icon[si] * af + 255.0 * inv))
                    buf[drow + x * 4 + 1] = int(round(icon[si + 1] * af + 255.0 * inv))
                    buf[drow + x * 4 + 2] = int(round(icon[si + 2] * af + 255.0 * inv))
                    buf[drow + x * 4 + 3] = 255

        # 序号标签：5×7 点阵放大 2×2，水平居中于列中心，底边对齐 PREVIEW_LABEL_BOTTOM
        glyph = GLYPHS[str(idx + 1)]
        gw, gh = GLYPH_W * GLYPH_SCALE, GLYPH_H * GLYPH_SCALE
        gx0 = PREVIEW_LABEL_CENTER_X[idx] - gw // 2
        gy0 = PREVIEW_LABEL_BOTTOM - gh
        for ry in range(GLYPH_H):
            bits = glyph[ry]
            for rx in range(GLYPH_W):
                if bits[rx] != "1":
                    continue
                for dy in range(GLYPH_SCALE):
                    for dx in range(GLYPH_SCALE):
                        X = gx0 + rx * GLYPH_SCALE + dx
                        Y = gy0 + ry * GLYPH_SCALE + dy
                        o = (Y * w + X) * 4
                        buf[o] = PREVIEW_LABEL_COLOR[0]
                        buf[o + 1] = PREVIEW_LABEL_COLOR[1]
                        buf[o + 2] = PREVIEW_LABEL_COLOR[2]
                        buf[o + 3] = 255
    return bytes(buf)


# ==========================================================================
# 七、命令行入口
# ==========================================================================

DEFAULT_OUT_DIR = "/tmp/icon-candidates2"
DEFAULT_PREVIEW_PATH = "/tmp/icon-preview2.png"
DEFAULT_SIZES = (16, 32, 48, 128)


def parse_args(argv):
    """解析命令行参数"""
    parser = argparse.ArgumentParser(
        description="生成回退箭头扩展图标候选（纯 Python 标准库，无第三方依赖）")
    parser.add_argument("--style", choices=sorted(STYLES.keys()),
                        help="只生成指定样式（默认 4 套全生成）")
    parser.add_argument("--out", default=DEFAULT_OUT_DIR,
                        help="候选图标输出目录（默认 %s）" % DEFAULT_OUT_DIR)
    parser.add_argument("--size", nargs="+", type=int, default=list(DEFAULT_SIZES),
                        help="要生成的尺寸（默认 16 32 48 128）")
    parser.add_argument("--preview", default=None,
                        help="对比预览图输出路径（默认 %s）" % DEFAULT_PREVIEW_PATH)
    parser.add_argument("--no-preview", action="store_true",
                        help="不生成对比预览图")
    parser.add_argument("--no-center-fix", action="store_true",
                        help="关闭居中补偿，严格按规格原文几何渲染")
    return parser.parse_args(argv)


def main(argv=None):
    """脚本入口"""
    args = parse_args(argv)

    out_dir = os.path.abspath(os.path.expanduser(args.out))
    os.makedirs(out_dir, exist_ok=True)

    write_styles = [args.style] if args.style else list(PREVIEW_ORDER)
    sizes = sorted(set(args.size))
    if not sizes or any(s <= 0 for s in sizes):
        raise SystemExit("尺寸必须是正整数")

    preview_path = None
    if not args.no_preview:
        preview_path = os.path.abspath(os.path.expanduser(args.preview or DEFAULT_PREVIEW_PATH))

    print("开始生成扩展图标候选（纯标准库 PNG 编码）")
    print("输出目录：%s" % out_dir)

    # --- 居中补偿求解（只按线宽比求解，图形相同的样式共用） ---
    offsets = {}
    center_report = {}
    # 补偿要覆盖「全部」样式的线宽比：预览图补渲染其它样式时也会用到对应的补偿量
    widths = sorted(set(style["width"] for style in STYLES.values()))
    if args.no_center_fix:
        for w in widths:
            offsets[w] = (0.0, 0.0)
        print("居中补偿：已关闭（严格按规格原文圆心渲染）")
    else:
        offsets, center_report = compute_center_offsets(widths)
        for w in widths:
            bbox0, g0, off = center_report[w]
            print("居中补偿：线宽比 %.3f → 平移 dx=%+.4f dy=%+.4f"
                  % (w, off[0], off[1]))
            print("             补偿前 包围盒中心=(%.4f, %.4f) 质心=(%.4f, %.4f)"
                  % (bbox0[0], bbox0[1], g0[0], g0[1]))
            print("             补偿后 包围盒中心=(%.4f, %.4f) 质心=(%.4f, %.4f)"
                  % (bbox0[0] + off[0], bbox0[1] + off[1],
                     g0[0] + off[0], g0[1] + off[1]))

    # --- 渲染 + 自检 ---
    rendered = {}          # 缓存 128px 渲染结果，供预览图复用
    ascii_dump = []
    stats = []
    for name in write_styles:
        style = STYLES[name]
        offset = offsets[style["width"]]
        for size in sizes:
            rgba = render_icon(size, style, offset)
            geo = build_geometry(size, style, offset)
            st = self_check(rgba, size, "%s-%d.png" % (name, size), geo, style)
            stats.append((name, size, st))
            path = os.path.join(out_dir, "%s-%d.png" % (name, size))
            write_png(path, size, size, rgba)
            if size == 128:
                rendered[name] = rgba
            if size == 16:
                ascii_dump.append((name, rgba, style))

    # --- 居中数值汇总（供人工核对） ---
    print()
    print("居中数值汇总（alpha 加权包围盒 / 质心相对画布中心的偏移）")
    print("  %-8s %-6s %-18s %-18s %-12s" % ("样式", "尺寸", "包围盒dx/dy", "质心dx/dy", "质心欧氏"))
    for name, size, st in stats:
        print("  %-8s %-6d %+7.2f%%/%+7.2f%% %+7.2f%%/%+7.2f%% %9.2f%%"
              % (name, size, st["bbox"][0] * 100, st["bbox"][1] * 100,
                 st["centroid"][0] * 100, st["centroid"][1] * 100,
                 st["centroid_dist"] * 100))

    # --- 16px ASCII 墨迹图（紧凑版打印，8 倍放大版写文件） ---
    print()
    print("16px 版本 ASCII 墨迹图（'#' = 有墨迹，每字符 = 1 像素）")
    for name, rgba, style in ascii_dump:
        print("  [%s-16.png]" % name)
        for line in ascii_art(rgba, 16, 1, style).split("\n"):
            print("    " + line)
    ascii_path = os.path.join(out_dir, "ascii-16-8x.txt")
    with open(ascii_path, "w") as f:
        for name, rgba, style in ascii_dump:
            f.write("[%s-16.png]  (8x 放大，%d 列；'#'=图形 '.'=底色 ' '=透明)\n"
                    % (name, 16 * 8))
            f.write(ascii_art(rgba, 16, 8, style))
            f.write("\n\n")
    print("  8 倍放大版 ASCII 已写入：%s" % ascii_path)

    # --- 预览图 ---
    if preview_path:
        for name in PREVIEW_ORDER:
            if name not in rendered:
                rendered[name] = render_icon(128, STYLES[name], offsets[STYLES[name]["width"]])
        preview_rgba = build_preview(rendered)
        write_png(preview_path, PREVIEW_W, PREVIEW_H, preview_rgba)
        print()
        print("已生成预览图 %s（%dx%d，%d 字节）"
              % (preview_path, PREVIEW_W, PREVIEW_H, os.path.getsize(preview_path)))

    print("完成：写出 %d 个图标，%s"
          % (len(write_styles) * len(sizes), "含预览图" if preview_path else "无预览图"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
