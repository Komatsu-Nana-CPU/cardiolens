#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
figkit.py —— 用 Pillow 手写论文插图（本机没有 matplotlib）

设计取向与界面一致：白底、发丝线、衬线/黑体标签、低饱和配色。
所有图先按 3 倍超采样绘制，再用 LANCZOS 缩小，得到抗锯齿的清晰线条。
"""
import os

from PIL import Image, ImageDraw, ImageFont

if os.name == 'nt':
    _windir = os.environ.get('WINDIR') or os.environ.get('SystemRoot') or ''
    FONT_DIRS = [os.path.join(_windir, 'Fonts')] if _windir else []
else:
    FONT_DIRS = ['/usr/share/fonts/truetype', '/usr/share/fonts/opentype', '/Library/Fonts']
_FONTS = {}


def font(name, size):
    key = (name, size)
    if key in _FONTS:
        return _FONTS[key]
    cands = {
        'hei': ['msyh.ttc', 'msyhbd.ttc', 'simhei.ttf'],
        'song': ['simsun.ttc', 'msyh.ttc'],
        'times': ['times.ttf', 'georgia.ttf'],
        'mono': ['consola.ttf', 'cour.ttf'],
    }[name]
    for font_dir in FONT_DIRS:
        for c in cands:
            p = os.path.join(font_dir, c)
            if os.path.exists(p):
                try:
                    f = ImageFont.truetype(p, size)
                    _FONTS[key] = f
                    return f
                except Exception:
                    continue
    f = ImageFont.load_default()
    _FONTS[key] = f
    return f


INK = (27, 26, 23)
INK2 = (69, 67, 60)
GRAY = (122, 119, 109)
LIGHT = (196, 190, 176)
GRID = (228, 224, 215)
ACCENT = (46, 106, 86)
ACCENT_L = (150, 186, 170)
CLAY = (171, 83, 48)
BLUE = (58, 92, 122)
WARN = (169, 118, 31)
WHITE = (255, 255, 255)

SERIES = [ACCENT, CLAY, BLUE, WARN, GRAY, (117, 82, 129)]

SS = 3  # 超采样倍数


class Fig:
    def __init__(self, w, h, ss=SS, bg=WHITE):
        self.w, self.h, self.ss = w, h, ss
        self.img = Image.new('RGB', (w * ss, h * ss), bg)
        self.d = ImageDraw.Draw(self.img)

    # ---------------- 基础图元 ----------------
    def line(self, pts, color=INK, width=1, dash=None, joint=True):
        s = self.ss
        if not joint:
            for i in range(len(pts) - 1):
                self._dash_line(pts[i], pts[i + 1], color, width, dash)
            return
        if dash:
            for i in range(len(pts) - 1):
                self._dash_line(pts[i], pts[i + 1], color, width, dash)
        else:
            self.d.line([(x * s, y * s) for x, y in pts], fill=color, width=max(1, int(width * s)))

    def _dash_line(self, a, b, color, width, dash):
        s = self.ss
        if not dash:
            self.d.line([(a[0] * s, a[1] * s), (b[0] * s, b[1] * s)],
                        fill=color, width=max(1, int(width * s)))
            return
        dx, dy = b[0] - a[0], b[1] - a[1]
        dist = (dx * dx + dy * dy) ** 0.5
        if dist < 1e-9:
            return
        ux, uy = dx / dist, dy / dist
        t = 0.0
        on, off = dash
        while t < dist:
            t2 = min(dist, t + on)
            self.d.line([(int((a[0] + ux * t) * s), int((a[1] + uy * t) * s)),
                         (int((a[0] + ux * t2) * s), int((a[1] + uy * t2) * s))],
                        fill=color, width=max(1, int(width * s)))
            t = t2 + off

    def rect(self, x, y, w, h, fill=None, outline=INK, width=1, radius=0):
        s = self.ss
        box = [x * s, y * s, (x + w) * s, (y + h) * s]
        ifradius = radius * s
        if fill or outline:
            if radius:
                self.d.rounded_rectangle(box, radius=ifradius, fill=fill,
                                         outline=outline, width=max(1, int(width * s)))
            else:
                self.d.rectangle(box, fill=fill, outline=outline,
                                 width=max(1, int(width * s)) if outline else 0)

    def text(self, x, y, txt, size=11, color=INK, fname='hei', anchor='la', bold=False):
        sc = self.ss
        f = font(('hei' if not bold else 'hei'), int(round(size * sc)))
        self.d.text((x * sc, y * sc), txt, font=f, fill=color, anchor=anchor)

    def text_multi(self, x, y, lines, size=11, color=INK, dy=None, anchor='la'):
        dy = dy or size * 1.6
        for i, ln in enumerate(lines):
            self.text(x, y + i * dy, ln, size=size, color=color, anchor=anchor)

    def arrow(self, x1, y1, x2, y2, color=INK, width=1, head=5):
        s = self.ss
        self.line([(x1, y1), (x2, y2)], color, width)
        import math
        ang = math.atan2(y2 - y1, x2 - x1)
        p1 = (x2 - head * math.cos(ang - 0.45), y2 - head * math.sin(ang - 0.45))
        p2 = (x2 - head * math.cos(ang + 0.45), y2 - head * math.sin(ang + 0.45))
        self.d.polygon([(x2 * s, y2 * s), (p1[0] * s, p1[1] * s), (p2[0] * s, p2[1] * s)], fill=color)

    def save(self, path, pad=0):
        out = self.img.resize((self.w, self.h), Image.LANCZOS)
        if pad:
            canvas = Image.new('RGB', (self.w + 2 * pad, self.h + 2 * pad), WHITE)
            canvas.paste(out, (pad, pad))
            out = canvas
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        out.save(path, 'PNG')
        return path


class Axes:
    """直角坐标系：数据坐标 -> 像素坐标"""

    def __init__(self, fig, left, top, width, height, xlim, ylim,
                 xlabel='', ylabel='', xticks=None, yticks=None,
                 xticklabels=None, yticklabels=None, grid=True, frame=True,
                 xlabel_size=10, ylabel_size=10):
        self.f = fig
        self.x0, self.y0 = left, top
        self.w, self.h = width, height
        self.xlim, self.ylim = xlim, ylim
        self.xticks = xticks
        self.yticks = yticks
        self.xticklabels = xticklabels
        self.yticklabels = yticklabels
        if grid:
            self.draw_grid()
        if frame:
            self.draw_frame()
        self.draw_ticks()
        if xlabel:
            fig.text(left + width / 2, top + height + 26, xlabel, xlabel_size, GRAY, anchor='ma')
        if ylabel:
            # 竖排：逐字旋转太麻烦，用水平文字放在左上方
            fig.img_ylabel = None
            fig.text(left - 8, top - 16, ylabel, ylabel_size, GRAY, anchor='ls')

    # 坐标变换
    def X(self, v):
        a, b = self.xlim
        return self.x0 + (v - a) / (b - a) * self.w if b != a else self.x0

    def Y(self, v):
        a, b = self.ylim
        return self.y0 + self.h - (v - a) / (b - a) * self.h if b != a else self.y0

    def draw_grid(self):
        if self.yticks:
            for t in self.yticks:
                y = self.Y(t)
                self.f.line([(self.x0, y), (self.x0 + self.w, y)], GRID, 0.7, dash=(2, 3), joint=False)
        if self.xticks:
            for t in self.xticks:
                x = self.X(t)
                self.f.line([(x, self.y0), (x, self.y0 + self.h)], GRID, 0.7, dash=(2, 3), joint=False)

    def draw_frame(self):
        self.f.line([(self.x0, self.y0), (self.x0 + self.w, self.y0)], LIGHT, 0.9)
        self.f.line([(self.x0, self.y0 + self.h), (self.x0 + self.w, self.y0 + self.h)], LIGHT, 0.9)
        self.f.line([(self.x0, self.y0), (self.x0, self.y0 + self.h)], LIGHT, 0.9)
        self.f.line([(self.x0 + self.w, self.y0), (self.x0 + self.w, self.y0 + self.h)], LIGHT, 0.9)

    def draw_ticks(self):
        if self.yticks:
            for i, t in enumerate(self.yticks):
                y = self.Y(t)
                lab = self.yticklabels[i] if self.yticklabels else fmt(t)
                self.f.text(self.x0 - 6, y, lab, 9, GRAY, anchor='rm')
        if self.xticks:
            for i, t in enumerate(self.xticks):
                x = self.X(t)
                lab = self.xticklabels[i] if self.xticklabels else fmt(t)
                self.f.text(x, self.y0 + self.h + 5, lab, 9, GRAY, anchor='ma')

    # 绘图
    def plot(self, xs, ys, color=ACCENT, width=1.4, dash=None, marker=None, ms=2.4):
        pts = [(self.X(x), self.Y(y)) for x, y in zip(xs, ys)]
        self.f.line(pts, color, width, dash, joint=not dash)
        if marker == 'o' or marker:
            for (x, y) in pts:
                r = ms
                self.f.d.ellipse([(x - r) * self.f.ss, (y - r) * self.f.ss,
                                  (x + r) * self.f.ss, (y + r) * self.f.ss], fill=color)

    def bars(self, xs, ys, width_px=10, color=ACCENT, base=0):
        y0 = self.Y(base)
        for x, y in zip(xs, ys):
            cx = self.X(x)
            self.f.rect(cx - width_px / 2, min(y0, self.Y(y)), width_px, abs(y0 - self.Y(y)),
                        fill=color, outline=None)

    def hbars(self, ys, xs, height_px=10, color=ACCENT, base=0):
        x0 = self.X(base)
        for y, x in zip(ys, xs):
            cy = self.Y(y)
            self.f.rect(min(x0, self.X(x)), cy - height_px / 2, abs(self.X(x) - x0), height_px,
                        fill=color, outline=None)

    def scatter(self, xs, ys, color=ACCENT, r=2.2):
        for x, y in zip(xs, ys):
            cx, cy = self.X(x), self.Y(y)
            self.f.d.ellipse([(cx - r) * self.f.ss, (cy - r) * self.f.ss,
                              (cx + r) * self.f.ss, (cy + r) * self.f.ss], fill=color)

    def band(self, xs, lo, hi, color=ACCENT):
        pts = [(self.X(x), self.Y(v)) for x, v in zip(xs, hi)] + \
              [(self.X(x), self.Y(v)) for x, v in zip(reversed(xs), reversed(lo))]
        self.f.d.polygon([(x * self.f.ss, y * self.f.ss) for x, y in pts],
                         fill=blend(color, WHITE, 0.86))

    def hline(self, y, color=LIGHT, width=0.9, dash=(3, 3)):
        self.f.line([(self.x0, self.Y(y)), (self.x0 + self.w, self.Y(y))], color, width, dash, joint=False)

    def vline(self, x, color=LIGHT, width=0.9, dash=(3, 3)):
        self.f.line([(self.X(x), self.y0), (self.X(x), self.y0 + self.h)], color, width, dash, joint=False)

    def legend(self, items, x=None, y=None, size=9, cols=1):
        x = self.x0 + self.w - 4 if x is None else x
        y = self.y0 + 6 if y is None else y
        for i, (label, color) in enumerate(items):
            cx = x if cols == 1 else x + (i % cols) * 90
            cy = y + (i // cols) * 14 if cols > 1 else y + i * 13
            self.f.line([(cx - 46, cy), (cx - 32, cy)], color, 1.6)
            self.f.text(cx - 28, cy, label, size, INK2, anchor='lm')


def blend(c1, c2, t):
    return tuple(int(c1[i] * (1 - t) + c2[i] * t) for i in range(3))


def fmt(v):
    if v == int(v):
        return str(int(v))
    if abs(v) >= 100:
        return '%.0f' % v
    if abs(v) >= 1:
        return '%.1f' % v
    return '%.2f' % v


def nice_ticks(lo, hi, n=5):
    span = hi - lo
    if span <= 0:
        return [lo]
    raw = span / n
    mag = 10 ** (len(str(int(abs(raw)))) - 1) if abs(raw) >= 1 else 10 ** -1
    step = min([1, 2, 2.5, 5, 10], key=lambda m: abs(m * mag - raw)) * mag
    start = (int(lo / step)) * step
    out = []
    v = start
    while v <= hi + 1e-9:
        if v >= lo - 1e-9:
            out.append(round(v, 6))
        v += step
    return out


# --------------------------------------------------------------------------
# 复合图：热力图 / 混淆矩阵 / 框图
# --------------------------------------------------------------------------
def heatmap(path, matrix, row_labels, col_labels, title='', cell_size=34,
            vmin=None, vmax=None, fmt_str='{:.2f}', cmap='sage', note=''):
    rows, cols = len(matrix), len(matrix[0])
    pad_l, pad_t, pad_r, pad_b = 96, 34, 18, 62
    w = pad_l + cols * cell_size + pad_r
    h = pad_t + rows * cell_size + pad_b
    f = Fig(w, h)
    if title:
        f.text(w / 2, 10, title, 11, INK, anchor='ma')
    vals = [v for r in matrix for v in r]
    vmin = min(vals) if vmin is None else vmin
    vmax = max(vals) if vmax is None else vmax
    base = ACCENT if cmap == 'sage' else CLAY
    for i in range(rows):
        for j in range(cols):
            v = matrix[i][j]
            t = 0 if vmax == vmin else (v - vmin) / (vmax - vmin)
            bg = blend(WHITE, base, 0.08 + 0.72 * t)
            x, y = pad_l + j * cell_size, pad_t + i * cell_size
            f.rect(x, y, cell_size, cell_size, fill=bg, outline=WHITE, width=1)
            txt = fmt_str.format(v)
            fg = WHITE if t > 0.55 else INK
            f.text(x + cell_size / 2, y + cell_size / 2, txt, 9, fg, anchor='mm')
    for i, lab in enumerate(row_labels):
        f.text(pad_l - 8, pad_t + i * cell_size + cell_size / 2, lab, 9.5, INK2, anchor='rm')
    for j, lab in enumerate(col_labels):
        f.text(pad_l + j * cell_size + cell_size / 2, pad_t + rows * cell_size + 6, lab, 9.5,
               INK2, anchor='ma')
    if note:
        f.text(w / 2, h - 16, note, 9, GRAY, anchor='ma')
    return f.save(path)


def diagram(path, boxes, arrows, w, h, title=''):
    """boxes: [(x,y,w,h,line1,line2,...)]  arrows: [(x1,y1,x2,y2,label)]"""
    f = Fig(w, h)
    if title:
        f.text(w / 2, 8, title, 11, INK, anchor='ma')
    for b in boxes:
        x, y, bw, bh = b[:4]
        lines = [t for t in b[4:] if t]
        f.rect(x, y, bw, bh, fill=(252, 250, 245), outline=LIGHT, width=1, radius=3)
        cy = y + bh / 2 - (len(lines) - 1) * 8
        for i, ln in enumerate(lines):
            size = 10 if i == 0 else 8.6
            col = INK if i == 0 else GRAY
            f.text(x + bw / 2, cy + i * 16, ln, size, col, anchor='mm')
    for a in arrows:
        x1, y1, x2, y2 = a[:4]
        f.arrow(x1, y1, x2, y2, LIGHT if len(a) < 5 else INK, 0.9, 4)
        if len(a) >= 5 and a[4]:
            f.text((x1 + x2) / 2, (y1 + y2) / 2 - 4, a[4], 8, GRAY, anchor='mb')
    return f.save(path)


def matrix_plot(path, mat, row_labels, col_labels, w=420, h=210,
                xlabel='', ylabel='', cmap='sage', title='', note=''):
    """二维矩阵热力图 + 色标（用于 DP 打分矩阵、相似度矩阵）"""
    f = Fig(w, h)
    left, top = 92, 26
    cw, ch = w - left - 74, h - top - 52
    rows, cols = len(mat), len(mat[0])
    vals = [v for r in mat for v in r]
    lo, hi = min(vals), max(vals)
    base = ACCENT if cmap == 'sage' else CLAY
    f.text(w / 2, 8, title, 10, INK, anchor='ma') if title else None
    for i in range(rows):
        for j in range(cols):
            v = mat[i][j]
            t = 0 if hi == lo else (v - lo) / (hi - lo)
            f.rect(left + j * cw / cols, top + i * ch / rows,
                   cw / cols + 0.5, ch / rows + 0.5,
                   fill=blend(WHITE, base, 0.04 + 0.8 * t), outline=None)
    if xlabel:
        f.text(left + cw / 2, top + ch + 26, xlabel, 9.5, GRAY, anchor='ma')
    if ylabel:
        f.text(left - 30, top + ch / 2, ylabel, 9.5, GRAY, anchor='rm')
    # 色标
    bx = left + cw + 14
    steps = 40
    for k in range(steps):
        t = k / (steps - 1)
        f.rect(bx, top + ch - (k + 1) * ch / steps, 10, ch / steps + 0.6,
               fill=blend(WHITE, base, 0.04 + 0.8 * t), outline=None)
    f.text(bx + 14, top, '%.1f' % hi, 8, GRAY, anchor='lm')
    f.text(bx + 14, top + ch, '%.1f' % lo, 8, GRAY, anchor='lm')
    if note:
        f.text(w / 2, h - 10, note, 8.5, GRAY, anchor='ma')
    return f.save(path)
