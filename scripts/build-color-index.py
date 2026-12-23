#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build-color-index.py — 给「取色器」页面生成服设配色索引（src/color-index.js）

用法：python3 scripts/build-color-index.py [--limit N] [--no-cache]

做什么：
  1. 拉线上 /api/assets，筛出已发布的服设（module=outfit）
  2. 下载每张的 600px 缩略图（缓存在 .cache/color-thumbs/，唯一 id 不重复下）
  3. 在 OKLab 感知色空间里量化 + 贪心合并，提取最多 8 个代表色及其面积占比
     · 近白底（纸张 / 留白）会被剔除，不让米白背景抢走配色板
     · 选簇时按「面积 × (1 + 1.6×彩度)」排序，小面积但鲜明的点缀色也能留下
     · 合并半径 0.072（OKLab ΔE）：同色系深浅合并，红/橙/黄仍分得开
  4. 写出 window.LIB_COLOR_INDEX = { assetId: [[hex, weight], ...] }

占比口径：该色占「参与统计的非背景像素」的比例（sum≈1），前端匹配函数直接用它。
图片取色失败的条目会回退到库里存的 color 主色（单簇），并在结尾列出。
"""
import argparse
import concurrent.futures
import json
import math
import os
import pathlib
import re
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
CACHE_DIR = ROOT / '.cache'
THUMB_DIR = CACHE_DIR / 'color-thumbs'
OUT_JS = ROOT / 'src' / 'color-index.js'
API_URL = os.environ.get('LIB_API_URL', 'https://julycreator.com/api/assets')

SAMPLE = 100          # 采样边长（100×100 = 1 万个像素）
MAX_CLUSTERS = 8      # 每张图最多保留几簇
MERGE_R = 0.072       # 合并半径（OKLab ΔE）
SAT_BOOST = 1.6       # 选簇排序时的彩度加成
MIN_WEIGHT = 0.004    # 占比低于 0.4% 的碎色不保留
BG_L = 0.82           # 近白底判定：亮度 >
BG_C = 0.03           # …且彩度 <


# ---------------- 色彩换算（sRGB ↔ OKLab） ----------------
def _srgb_to_lin(v):
    v = v / 255.0
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def rgb_to_oklab(r, g, b):
    r, g, b = _srgb_to_lin(r), _srgb_to_lin(g), _srgb_to_lin(b)
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_ = l ** (1 / 3) if l > 0 else 0.0
    m_ = m ** (1 / 3) if m > 0 else 0.0
    s_ = s ** (1 / 3) if s > 0 else 0.0
    return (0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
            1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
            0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_)


def oklab_to_rgb(L, a, b):
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    b_ = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s

    def gam(v):
        v = max(0.0, min(1.0, v))
        return 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return tuple(int(round(gam(x) * 255)) for x in (r, g, b_))


def hex_of(rgb):
    return '#%02X%02X%02X' % rgb


def normalize_hex(s):
    s = str(s or '').strip().lstrip('#')
    if re.fullmatch(r'[0-9a-fA-F]{3}', s):
        s = s[0] * 2 + s[1] * 2 + s[2] * 2
    if not re.fullmatch(r'[0-9a-fA-F]{6}', s):
        return ''
    return '#' + s.upper()


# ---------------- 配色提取 ----------------
def extract_palette(path):
    """返回 [[hex, weight], ...]；读取失败返回 None。"""
    try:
        from PIL import Image
        im = Image.open(path).convert('RGB').resize((SAMPLE, SAMPLE), Image.LANCZOS)
        raw = im.tobytes()
    except Exception:
        return None

    bins = {}
    kept = 0
    total = SAMPLE * SAMPLE
    for i in range(0, len(raw), 3):
        r, g, b = raw[i], raw[i + 1], raw[i + 2]
        L, a, bb = rgb_to_oklab(r, g, b)
        C = math.hypot(a, bb)
        if L > 0.94:
            continue
        if L > BG_L and C < BG_C:      # 近白纸底 / 留白
            continue
        kept += 1
        key = (round(L * 30), round(a * 70), round(bb * 70))
        o = bins.get(key)
        if o is None:
            bins[key] = [1, L, a, bb]
        else:
            o[0] += 1; o[1] += L; o[2] += a; o[3] += bb

    if not kept:
        return None

    cells = [(v[0], v[1] / v[0], v[2] / v[0], v[3] / v[0]) for v in bins.values()]
    # 面积 + 彩度加成：小面积但鲜明的颜色优先成簇，不被米白灰调淹没
    cells.sort(key=lambda c: -(c[0] * (1 + SAT_BOOST * math.hypot(c[2], c[3]))))

    merged = []
    for n, L, a, b in cells:
        best = None
        bd = 1e9
        for m in merged:
            d = math.sqrt((L - m['L']) ** 2 + (a - m['a']) ** 2 + (b - m['b']) ** 2)
            if d < MERGE_R and d < bd:
                bd = d
                best = m
        if best is not None:
            w = best['n'] + n
            best['L'] = (best['L'] * best['n'] + L * n) / w
            best['a'] = (best['a'] * best['n'] + a * n) / w
            best['b'] = (best['b'] * best['n'] + b * n) / w
            best['n'] = w
        else:
            merged.append({'n': n, 'L': L, 'a': a, 'b': b})

    merged.sort(key=lambda c: -c['n'])
    tot = sum(c['n'] for c in merged)
    out = []
    for c in merged[:MAX_CLUSTERS]:
        w = c['n'] / tot
        if w < MIN_WEIGHT and len(out) >= 3:
            continue
        out.append([hex_of(oklab_to_rgb(c['L'], c['a'], c['b'])), round(w, 3)])
    return out or None


def download(url, dst, timeout=25):
    if dst.exists() and dst.stat().st_size > 500:
        return dst
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (july-lib color index)'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
    if len(data) < 500:
        raise ValueError('too small')
    tmp = dst.with_suffix(dst.suffix + '.tmp')
    tmp.write_bytes(data)
    tmp.replace(dst)
    return dst


def fetch_assets(timeout=20):
    req = urllib.request.Request(API_URL, headers={'Accept': 'application/json',
                                                   'User-Agent': 'Mozilla/5.0 (july-lib color index)'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read().decode('utf-8'))
    return d.get('assets') or []


def _worker(args):
    """子进程：对单张缩略图取色"""
    aid, path, color = args
    pal = extract_palette(path) if path else None
    if not pal:
        hx = normalize_hex(color)
        pal = [[hx, 1.0]] if hx else None
        return aid, pal, 'fallback'
    return aid, pal, 'ok'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0, help='只处理前 N 件（调试用）')
    ap.add_argument('--workers', type=int, default=min(8, os.cpu_count() or 4))
    args = ap.parse_args()

    t0 = time.time()
    THUMB_DIR.mkdir(parents=True, exist_ok=True)

    try:
        assets = fetch_assets()
    except Exception as e:
        print(f'✗ 拉取 {API_URL} 失败：{e}', file=sys.stderr)
        return 1

    outfits = [a for a in assets
               if a.get('module') == 'outfit' and a.get('status', 'published') == 'published' and a.get('id')]
    outfits.sort(key=lambda a: a['id'])
    if args.limit:
        outfits = outfits[:args.limit]
    print(f'服设 {len(outfits)} 件（总资源 {len(assets)} 件）')

    # 1) 下载缩略图
    local = {}
    fails = []
    def _dl(a):
        url = a.get('thumb') or a.get('web')
        if not url:
            return a['id'], None
        dst = THUMB_DIR / (a['id'] + '.webp')
        try:
            return a['id'], str(download(url, dst))
        except Exception as e:
            fails.append((a['id'], str(e)))
            return a['id'], None

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for aid, p in ex.map(_dl, outfits):
            local[aid] = p
    got = sum(1 for v in local.values() if v)
    print(f'缩略图缓存就绪 {got}/{len(outfits)}（{time.time() - t0:.1f}s）')

    # 2) 并行取色
    jobs = [(a['id'], local.get(a['id']), a.get('color')) for a in outfits]
    index = {}
    fallbacks = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=max(1, args.workers)) as ex:
        for aid, pal, kind in ex.map(_worker, jobs, chunksize=8):
            if pal:
                index[aid] = pal
            else:
                fails.append((aid, 'no palette'))
            if kind == 'fallback':
                fallbacks.append(aid)

    # 3) 写 JS
    lines = [
        '/* ============================================================',
        '   color-index.js — 服设配色索引（自动生成，请勿手改）',
        '   ------------------------------------------------------------',
        '   由 scripts/build-color-index.py 生成，数据来自 /api/assets 的服设缩略图。',
        '   每件：[[主色 hex, 占比], ...]；占比 = 该色占非背景像素的比例。',
        '   前端（A13-取色器）用它做 OKLab 色差匹配；新上传的素材',
        '   若不在索引里，前端会回退到接口返回的 palette / color 字段。',
        f'   生成时间：{time.strftime("%Y-%m-%d %H:%M")} · {len(index)} 件',
        '   ============================================================ */',
        'window.LIB_COLOR_INDEX = ' + json.dumps(index, ensure_ascii=False, separators=(',', ':')) + ';',
        '',
    ]
    OUT_JS.write_text('\n'.join(lines), encoding='utf-8')
    avg = sum(len(v) for v in index.values()) / max(1, len(index))
    print(f'已写入 {OUT_JS.relative_to(ROOT)}：{len(index)} 件 · 平均 {avg:.1f} 簇 · {OUT_JS.stat().st_size / 1024:.0f} KB')
    if fallbacks:
        print(f'! 取色失败回退主色 {len(fallbacks)} 件：{", ".join(fallbacks[:8])}{" …" if len(fallbacks) > 8 else ""}')
    if fails:
        print(f'! 下载/读取失败 {len(fails)} 条（前 8）：')
        for f in fails[:8]:
            print('   ', f)
    print(f'总用时 {time.time() - t0:.1f}s')
    return 0


if __name__ == '__main__':
    sys.exit(main())
