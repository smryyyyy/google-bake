#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""make_icon.py —— 把 AI 生成的高分主图处理成 Chrome 扩展所需的 16/32/48/128 PNG 图标

设计取舍
--------
AI 主图（H3-Image）提供「深色方块 + 白色回转箭头」的素材，但模型的输出有两个硬伤，
都由脚本按几何方式补齐（只做缩放/平移/遮罩，不改箭头造型本身）：

  1) 底板没有真正的 alpha 通道。模型输出不了透明通道，所谓的「透明背景」会被画成
     棋盘格图案；与其去抠那份假透明，不如让底板本来就是不透明的纯色方块。
  2) 圆角只占边长约 5%，缩到 16px 会塌成方角。这里按每个尺寸单独重算圆角
     （半径 = 边长 × 22%，与旧图标一致），并内缩 0.4px 保证 16px 下四角严格透明。
  3) 箭头偏小且不一定居中。脚本用连通域精确取出箭头包围盒，把箭头整体放大到
     占画布 --arrow-scale 的比例，再居中贴回纯色底板。

处理链路
--------
1) 读入主图（RGB）
2) 连通域取白色箭头 → 裁剪 → 等比放大到目标占比 → 居中贴到纯色底板
3) LANCZOS 缩放到各尺寸（纯 RGB，无 alpha 渗色；reducing_gap 提升大比例降采样质量）
4) 叠圆角矩形遮罩（8×8 超采样求覆盖率）→ 得到 RGBA，四角严格透明
5) 写 PNG + 自检（四角 alpha=0、中心有墨迹、箭头包围盒与占比）

用法
----
  python3 scripts/make_icon.py --master /tmp/newicon/master2.png --out /tmp/newicon/out
  python3 scripts/make_icon.py --master ... --out icons     # 直接落版到扩展 icons/ 目录
"""

import argparse
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import label

DEFAULT_SIZES = (16, 32, 48, 128)
CORNER_RATIO = 0.22            # 圆角半径 = 边长 × 22%（与旧图标一致）
RECT_INSET = 0.4               # 圆角矩形内缩（像素），保证小尺寸下四角严格透明
ARROW_LIGHT = 200              # 亮度 > 此值算白色箭头像素
ARROW_SCALE = 0.62             # 箭头包围盒宽度占画布宽度的目标比例
SS = 8                         # 圆角遮罩超采样倍数


def luminance(arr):
    """RGB 数组 → 亮度数组（Rec.601）"""
    return (arr[:, :, 0].astype(np.float32) * 0.299
            + arr[:, :, 1].astype(np.float32) * 0.587
            + arr[:, :, 2].astype(np.float32) * 0.114)


def arrow_bbox(rgb, threshold=ARROW_LIGHT):
    """白色箭头：取最大连通块的包围盒与亮度加权质心（忽略噪点与底色高光）"""
    lum = luminance(rgb)
    mask = lum > threshold
    lab, n = label(mask)
    if n == 0:
        raise SystemExit("主图里找不到白色箭头（亮度 > %d）" % threshold)
    counts = np.bincount(lab.ravel())
    counts[0] = 0
    keep = int(np.argmax(counts))
    ys, xs = np.nonzero(lab == keep)
    bbox = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
    w = lum[ys, xs]
    centroid = (float((xs * w).sum() / w.sum()), float((ys * w).sum() / w.sum()))
    return bbox, centroid


def plate_color(rgb):
    """底板颜色：取四角 8×8 区域的中位数"""
    h, w = rgb.shape[:2]
    patches = [rgb[0:8, 0:8].reshape(-1, 3), rgb[0:8, w - 8:w].reshape(-1, 3),
               rgb[h - 8:h, 0:8].reshape(-1, 3), rgb[h - 8:h, w - 8:w].reshape(-1, 3)]
    return tuple(int(v) for v in np.median(np.concatenate(patches), axis=0))


def compose_arrow(rgb, scale=ARROW_SCALE, margin=0.02, threshold=ARROW_LIGHT):
    """把箭头放大到占画布 scale 比例并居中贴到纯色底板上，返回新 RGB 数组"""
    bbox, _ = arrow_bbox(rgb, threshold)
    h, w = rgb.shape[:2]
    bg = plate_color(rgb)

    m = int(round(margin * max(bbox[2] - bbox[0], bbox[3] - bbox[1])))
    x0 = max(bbox[0] - m, 0)
    x1 = min(bbox[2] + 1 + m, w)
    y0 = max(bbox[1] - m, 0)
    y1 = min(bbox[3] + 1 + m, h)

    crop = Image.fromarray(rgb[y0:y1, x0:x1], mode="RGB")
    k = (scale * w) / crop.size[0]
    new = crop.resize((max(1, int(round(crop.size[0] * k))),
                       max(1, int(round(crop.size[1] * k)))), Image.LANCZOS)

    canvas = Image.new("RGB", (w, h), bg)
    canvas.paste(new, ((w - new.size[0]) // 2, (h - new.size[1]) // 2))
    return np.array(canvas)


def rounded_alpha(size, radius_ratio=CORNER_RATIO, ss=SS, inset=RECT_INSET):
    """圆角矩形遮罩的 alpha 覆盖率（0..255），8×8 超采样求覆盖率，四角严格为 0"""
    r = radius_ratio * size
    n = size * ss
    xs = (np.arange(n) + 0.5) / ss
    ys = (np.arange(n) + 0.5) / ss
    gx, gy = np.meshgrid(xs, ys)
    half = size / 2.0
    qx = np.abs(gx - half) - (half - r)
    qy = np.abs(gy - half) - (half - r)
    d = (np.sqrt(np.maximum(qx, 0.0) ** 2 + np.maximum(qy, 0.0) ** 2)
         + np.minimum(np.maximum(qx, qy), 0.0) - r + inset)
    cov = np.clip(0.5 - d, 0.0, 1.0)
    cov = cov.reshape(size, ss, size, ss).mean(axis=(1, 3))
    return np.round(cov * 255).astype(np.uint8)


def build_icons(rgb, out_dir, sizes=DEFAULT_SIZES, radius_ratio=CORNER_RATIO):
    """缩放 + 叠圆角遮罩 + 写出 PNG，返回写出的路径列表"""
    os.makedirs(out_dir, exist_ok=True)
    base = Image.fromarray(rgb, mode="RGB")
    written = []
    for size in sizes:
        small = base.resize((size, size), Image.LANCZOS, reducing_gap=3.0)
        arr = np.array(small)
        alpha = rounded_alpha(size, radius_ratio)
        rgba = np.dstack([arr, alpha])
        path = os.path.join(out_dir, "icon-%d.png" % size)
        Image.fromarray(rgba, mode="RGBA").save(path, "PNG", optimize=True)
        written.append(path)
    return written


def self_check(out_dir, sizes=DEFAULT_SIZES, threshold=ARROW_LIGHT):
    """自检：四角必须严格透明、中心必须有墨迹、箭头必须可检出"""
    print()
    print("自检：")
    ok = True
    for size in sizes:
        p = os.path.join(out_dir, "icon-%d.png" % size)
        a = np.array(Image.open(p).convert("RGBA"))
        corners = [int(a[0, 0, 3]), int(a[0, -1, 3]), int(a[-1, 0, 3]), int(a[-1, -1, 3])]
        lum = luminance(a[:, :, :3])
        bright = np.nonzero(lum > threshold)
        if len(bright[0]):
            x0, x1 = int(bright[1].min()), int(bright[1].max())
            y0, y1 = int(bright[0].min()), int(bright[0].max())
            span = "箭头bbox=(%d,%d)-(%d,%d) 占宽 %.0f%%" % (x0, y0, x1, y1, 100.0 * (x1 - x0 + 1) / size)
        else:
            span = "未检出箭头"
        good = max(corners) == 0 and a[size // 2, size // 2, 3] > 0 and len(bright[0]) > 0
        ok = ok and good
        print("  icon-%-3d 四角alpha=%s 中心alpha=%d %s %s"
              % (size, corners, int(a[size // 2, size // 2, 3]),
                 "OK" if good else "!! 需检查", span))
    return ok


def main(argv=None):
    ap = argparse.ArgumentParser(description="AI 主图 → Chrome 扩展多尺寸 PNG 图标")
    ap.add_argument("--master", required=True, help="AI 生成的高分辨率主图路径")
    ap.add_argument("--out", default="icons", help="输出目录（默认 icons）")
    ap.add_argument("--sizes", nargs="+", type=int, default=list(DEFAULT_SIZES),
                    help="输出尺寸（默认 16 32 48 128）")
    ap.add_argument("--corner-ratio", type=float, default=CORNER_RATIO,
                    help="圆角半径比例（默认 0.22）")
    ap.add_argument("--arrow-scale", type=float, default=ARROW_SCALE,
                    help="箭头占画布宽度比例（默认 0.62）")
    args = ap.parse_args(argv)

    if not os.path.isfile(args.master):
        raise SystemExit("主图不存在：%s" % args.master)

    rgb = np.array(Image.open(args.master).convert("RGB"))
    print("主图：%s  %dx%d" % (args.master, rgb.shape[1], rgb.shape[0]))

    bbox, centroid = arrow_bbox(rgb)
    print("箭头原始包围盒=%s 质心=(%.1f, %.1f) 底色=%s"
          % (bbox, centroid[0], centroid[1], plate_color(rgb)))

    rgb = compose_arrow(rgb, args.arrow_scale)
    bbox, centroid = arrow_bbox(rgb)
    print("放大居中后：包围盒=%s 质心=(%.1f, %.1f)"
          % (bbox, centroid[0], centroid[1]))

    out_dir = os.path.abspath(os.path.expanduser(args.out))
    sizes = sorted(set(args.sizes))
    for path in build_icons(rgb, out_dir, sizes, args.corner_ratio):
        print("写出：%s（%d 字节）" % (path, os.path.getsize(path)))

    if not self_check(out_dir, sizes):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
