#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 src/ 里定稿的页面打包成可直接部署的静态站（dist/）。

用法：python3 scripts/build-dist.py
产物：dist/  —— 上传到服务器或对象存储即为新站

可选环境变量：
  SITE_URL=https://your-domain   生成 canonical / sitemap 用的站点地址
  FETCH_REMOTE=1                 构建时向线上站点拉取件数与素材清单
  KEEP_DIST=1                    不删除已有 dist/，直接覆盖写入
"""
import os
import json
import pathlib
import re
import shutil
import sys
import tarfile
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]        # 仓库根目录
SRC = ROOT / 'src'
DST = ROOT / 'dist'

# 页面改名：中文名 → ASCII（URL 友好，避免 CDN/分享时的编码问题）
PAGES = {
    'A1-首页-V3.html': 'home.html',
    'A3-顶部导航+完整筛选框.html': 'index.html',
    'A4-资源详情页.html': 'work.html',
    'A5-管理后台.html': 'admin.html',
    'A6-登录.html': 'login.html',
    'A8-我的.html': 'me.html',
    'A9-搜索结果.html': 'search.html',
    'A10-交流区.html': 'community.html',
    'A11-我的消息.html': 'inbox.html',
    'A12-合集.html': 'collections.html',
    'A13-取色器.html': 'color.html',
    '404.html': '404.html',
}

SCRIPTS = [
    'search-data.js', 'assets-api.js', 'search-core.js', 'likes.js', 'downloads.js',
    'asset-meta.js', 'recommend.js', 'motion-config.js', 'reactbits-native.js', 'lib-img.js',
    'license.js', 'license-tip.js', 'license-guide.js', 'color.js', 'auth.js',
    'inbox.js', 'bili-home.js', 'messages.js', 'circular-carousel.js', 'theme.js',
    'magic-bento-native.js', 'nav-mobile.js', 'circular-gallery-native.js',
    'print-deck-native.js',
    'color-index.js',
]

# 独立样式表（目前只有授权浮层这一套，图库与搜索页共用）
STYLES = [
    'license-tip.css',
    'magic-bento.css',
    'nav-mobile.css',
    'nav-more.css',
    'circular-gallery.css',
    'site-foot.css',
]

# 需要整目录原样带过去的静态资源（相对 src/）。
# 目前只有首页 FAQ「ComfyUI 换装」那一条用到的说明图与图文指南。
# 目录整体复制：里面的文件不参与页面改名与 meta 注入，保持独立可用。
ASSET_DIRS = [
    'assets/faq-comfyui',
]

# ---------- 站点图标 ----------
# 收藏栏只有 16px，整张插画缩下去会糊成一团，
# 所以小尺寸用「聚焦面部」的裁切版，大尺寸（iOS 主屏 / PWA）用整图。
ICONS = [
    'favicon.ico',
    'favicon-16.png',
    'favicon-32.png',
    'favicon-48.png',
    'apple-touch-icon.png',
    'icon-192.png',
    'icon-512.png',
]
MANIFEST = 'site.webmanifest'

ICON_LINKS = (
    '<link rel="icon" href="./favicon-32.png" sizes="32x32" type="image/png">\n'
    '<link rel="icon" href="./favicon-16.png" sizes="16x16" type="image/png">\n'
    '<link rel="icon" href="./favicon-48.png" sizes="48x48" type="image/png">\n'
    '<link rel="apple-touch-icon" href="./apple-touch-icon.png">\n'
    f'<link rel="manifest" href="./{MANIFEST}">'
)

# 每页的标题与描述（打包时写入，不依赖原型里的占位文案）
META = {
    'home.html': (
        '首页 · July LIB',
        '为什么做这个站：共享 AIGC 素材、分级授权、给做视频的人一份干净可用的原料。',
    ),
    'index.html': (
        'July LIB · 平面空间资产',
        '插画、壁纸、服设、OC 资产与平面空间资产的个人资源库。支持标题、标签、描述、别名与拼音检索，登录后可下载原图。',
    ),
    'work.html': (
        '资源详情 · July LIB',
        '资源规格、配色、授权条款与原图下载。',
    ),
    'admin.html': (
        '管理后台 · July LIB',
        '资源、标签、系列、用户与授权申请管理。',
    ),
    'login.html': (
        '登录 · July LIB',
        '登录后下载原图，收藏与下载记录跨设备同步。',
    ),
    'me.html': (
        '我的 · July LIB',
        '收藏与下载记录。',
    ),
    'inbox.html': (
        '我的消息 · July LIB',
        '别人回复你的留言与评论时，在这里查看。',
    ),
    'collections.html': (
        '合集 · July LIB',
        '把成组的素材打包呈现：一个合集是一组同主题的作品，可以连着看完整的一套。',
    ),
    'color.html': (
        '取色器 · July LIB',
        '选一到两种颜色，按 OKLab 感知色差与画面占比，从服设素材里找出配色最接近的作品。',
    ),
    'search.html': (
        '搜索 · July LIB',
        '按标题、标签、内容描述、别名与拼音检索全站素材。',
    ),
    '404.html': (
        '页面不存在 · July LIB',
        '这个地址没有内容，可能已经下线或链接打错了。',
    ),
}

# 原型里遗留的旧品牌名
OLD_BRAND = 'YT LIB'
NEW_BRAND = 'July LIB'

# 长名优先，避免短名被先替换掉一半
_ordered = sorted(PAGES.items(), key=lambda kv: -len(kv[0]))


def rewrite(text: str) -> str:
    for old, new in _ordered:
        text = text.replace(old, new)
    # 旧品牌名统一换成 July LIB，并清掉替换后重复的 "July LIB / July"
    text = text.replace(OLD_BRAND, NEW_BRAND)
    text = text.replace(f'{NEW_BRAND} / July', NEW_BRAND)
    text = text.replace(f'July / {NEW_BRAND}', NEW_BRAND)
    site_host = re.sub(r'^https?://', '', SITE).rstrip('/')
    if site_host and site_host != 'julycreator.com':
        text = text.replace('julycreator.com', site_host)
    return text


# ---------- SEO / 分享卡片 ----------
# 线上一律走 https://julycreator.com（www 301 到裸域）。
SITE = os.environ.get('SITE_URL', 'https://julycreator.com').rstrip('/')
OG_IMAGE = SITE + '/og.png'
# 每页的 canonical（相对站点的路径）。空串 = 不写 canonical：
#   work.html 带 ?id=、search.html 带 ?q= —— 写死指向会把这些页面折叠成一个；
#   404 页也不该有 canonical。
CANONICAL = {
    'home.html': '/',
    'work.html': '',
    'search.html': '',
    '404.html': '',
}
# 其余静态页的 canonical 默认是 '/' + 文件名
#
# robots.txt 里 Disallow 的页面（不指望收录的私有/动态页）
ROBOTS_DISALLOW = ['admin.html', 'me.html', 'inbox.html', 'login.html', 'api/']

# sitemap 里收录的公开静态页： (path, changefreq, priority)
SITEMAP_STATIC = [
    ('/', 'daily', '1.0'),
    ('/index.html', 'daily', '0.9'),
    ('/collections.html', 'weekly', '0.8'),
    ('/community.html', 'daily', '0.8'),
    ('/color.html', 'weekly', '0.7'),
]
ASSETS_URL = SITE + '/api/assets'


def apply_meta(text: str, page: str) -> str:
    """写入标题、描述、canonical、OG / Twitter 分享卡片与图标链接，替换原型里的占位标题"""
    if page not in META:
        return text
    title, desc = META[page]
    canon = CANONICAL.get(page, '/' + page)
    # 先清掉已有的图标链接，避免新旧混在一起（原型里可能写死过 favicon.svg）
    text = re.sub(r'<link rel="(?:icon|apple-touch-icon|manifest)"[^>]*>\s*', '', text)
    head = (
        f'<title>{title}</title>\n'
        f'<meta name="description" content="{desc}">\n'
        f'<meta name="theme-color" content="#141416">\n'
        + (f'<link rel="canonical" href="{SITE}{canon}">\n' if canon else '')
        + f'<meta property="og:type" content="website">\n'
        f'<meta property="og:site_name" content="{NEW_BRAND}">\n'
        f'<meta property="og:title" content="{title}">\n'
        f'<meta property="og:description" content="{desc}">\n'
        f'<meta property="og:image" content="{OG_IMAGE}">\n'
        f'<meta property="og:image:width" content="1200">\n'
        f'<meta property="og:image:height" content="630">\n'
        + (f'<meta property="og:url" content="{SITE}{canon}">\n' if canon else '')
        + f'<meta name="twitter:card" content="summary_large_image">\n'
        f'<meta name="twitter:title" content="{title}">\n'
        f'<meta name="twitter:description" content="{desc}">\n'
        f'<meta name="twitter:image" content="{OG_IMAGE}">\n'
        + ICON_LINKS
    )
    text, n = re.subn(r'<title>[^<]*</title>', head, text, count=1)
    if n == 0:
        text = text.replace('</head>', head + '\n</head>', 1)
    return text


def write_robots(dst: pathlib.Path) -> None:
    lines = ['User-agent: *', 'Allow: /']
    lines += [f'Disallow: /{p}' for p in ROBOTS_DISALLOW]
    lines += ['', f'Sitemap: {SITE}/sitemap.xml']
    (dst / 'robots.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')


def fetch_assets_for_sitemap(timeout: float = 12.0):
    """拉线上已发布资源清单给 sitemap 用；失败只影响资源条目，不阻断构建。"""
    if os.environ.get('FETCH_REMOTE') != '1':
        return []
    try:
        req = urllib.request.Request(ASSETS_URL, headers={'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read().decode('utf-8'))
        return [a for a in (data.get('assets') or []) if a.get('id') and a.get('status') == 'published']
    except Exception as e:
        print(f'  ! 拉 {ASSETS_URL} 失败（{e}）—— sitemap 只写静态页')
        return []


def write_sitemap(dst: pathlib.Path, assets) -> None:
    from datetime import datetime, timezone, timedelta
    cn = timezone(timedelta(hours=8))

    def day(ms):
        try:
            return datetime.fromtimestamp(int(ms) / 1000, cn).strftime('%Y-%m-%d')
        except Exception:
            return ''

    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for loc, freq, pri in SITEMAP_STATIC:
        out.append(f'  <url><loc>{SITE}{loc}</loc><changefreq>{freq}</changefreq><priority>{pri}</priority></url>')
    for a in sorted(assets, key=lambda x: -(x.get('createdAt') or 0)):
        lm = day(a.get('createdAt'))
        out.append(
            f'  <url><loc>{SITE}/work.html?id={a["id"]}</loc>'
            + (f'<lastmod>{lm}</lastmod>' if lm else '')
            + '<changefreq>monthly</changefreq><priority>0.6</priority></url>'
        )
    # 标签落地页 /tag/<标签>：按出现件数聚合；≥2 件的才收（1 件的近乎空壳页）
    from urllib.parse import quote as _q
    tag_cnt = {}
    for a in assets:
        for tg in (a.get('tags') or []):
            tag_cnt[tg] = tag_cnt.get(tg, 0) + 1
    for tg in sorted(tag_cnt, key=lambda x: (-tag_cnt[x], x)):
        if tag_cnt[tg] < 2 or '/' in tg:
            continue
        out.append(
            f'  <url><loc>{SITE}/tag/{_q(tg, safe="")}</loc>'
            '<changefreq>weekly</changefreq><priority>0.5</priority></url>'
        )
    out.append('</urlset>')
    (dst / 'sitemap.xml').write_text('\n'.join(out) + '\n', encoding='utf-8')


def check(text: str, name: str) -> str:
    """重写后不应残留任何旧中文页名"""
    left = [f for f in list(PAGES) if f in text]
    return '  残留旧名: ' + ', '.join(left) if left else ''


def balance(text: str) -> list:
    """标签闭合体检。

    背景：后台页曾因为 `#v-dash` 里多出两个 </div>，
    把 <main> 提前关掉，后面的 10 个 <section class="view"> 全被解析到 body 下，
    于是点任何菜单都看不到内容。这类错误肉眼极难发现，用不配对数兜住。
    """
    problems = []
    # 先去掉 <script> 内容与 HTML 注释：JS 里拼字符串也会写 '<tr>' '</div>'，
    # 直接全文件计数会误报。
    clean = re.sub(r'<script\b[^>]*>.*?</script>', '', text, flags=re.S | re.I)
    clean = re.sub(r'<!--.*?-->', '', clean, flags=re.S)
    for tag in ('div', 'section', 'main', 'nav', 'aside', 'table', 'tbody', 'thead', 'tr'):
        opens = len(re.findall(r'<%s\b' % tag, clean))
        closes = len(re.findall(r'</%s>' % tag, clean))
        if opens != closes:
            problems.append(f'<{tag}> {opens} 个 / </{tag}> {closes} 个')
    return problems


# ---------- 首页兜底数字对齐 ----------
# 首页的件数是写死的兜底值（接口挂了也要有数可看），但写死就会落后：
# 上一次快照是 1033 件 / OC 225 件，线上早就是 1233 / 257 ——
# 打开首页先看到旧数、/api/stats 回来再改，肉眼就是「数字突然变一下」。
# 构建时拉一次线上真值写进去，发布那一刻就是准的；
# 运行时还有 localStorage 缓存先顶着，接口回来只做校准。
STATS_URL = SITE + '/api/stats'


def fetch_stats(timeout: float = 8.0):
    if os.environ.get('FETCH_REMOTE') != '1':
        print('  · 未开启 FETCH_REMOTE，跳过线上件数拉取（使用模板兜底数字）')
        return None
    try:
        req = urllib.request.Request(STATS_URL, headers={'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            s = json.loads(r.read().decode('utf-8'))
        if not (s.get('total') and s.get('byModule')):
            raise ValueError('返回里没有 total / byModule')
        return s
    except Exception as e:
        print(f'  ! 拉 {STATS_URL} 失败（{e}）')
        print('    保留模板里的兜底数字，页面照常可用，只是首屏可能落后于线上')
        return None


def inject_stats(text: str, s) -> tuple:
    """把首页写死的件数换成构建时刻的真值。

    只改数字、不动结构：每处替换都带上下文定位，匹配不上就跳过（n 不增），
    宁可留旧值也不要正则跑偏把页面改坏。
    """
    if not s:
        return text, 0
    n = 0

    def sub1(pat, repl, src):
        nonlocal n
        out, k = re.subn(pat, repl, src, count=1)
        n += k
        return out

    by_mod = s.get('byModule') or {}
    total = s['total']
    deriv = s.get('derivable', 0)

    # 导航：<a href="./index.html?m=oc">OC 资产<span class="cnt">257</span></a>
    for key in ('outfit', 'oc', 'illust', 'wall', 'arch', 'other'):
        v = by_mod.get(key)
        if v is None:
            continue
        text = sub1(r'(<a href="\./[^"]*\?m=%s">[^<]*<span class="cnt">)\d+(</span>)' % key,
                    r'\g<1>%d\g<2>' % v, text)

    # Hero：已发布素材 / 可二创
    text = sub1(r'(<span data-count=")\d+(">)\d+(</span><i>件</i></b>\s*<span class="hs-lab">已发布素材)',
                lambda m: f'{m.group(1)}{total}{m.group(2)}{total}{m.group(3)}', text)
    pct0 = round(deriv / total * 100) if total else 0
    text = sub1(r'(<span data-count=")\d+(">)\d+(</span><i>%</i></b>\s*<span class="hs-lab">可二创 · )\d+( 件（A / B / C 档）)',
                lambda m: f'{m.group(1)}{pct0}{m.group(2)}{pct0}{m.group(3)}{deriv}{m.group(4)}', text)

    # 快速入口卡：{ key: 'oc', name: 'OC 资产', desc: '...', cnt: 225 }
    # 正则必须带上 key：原来不带 key，三个 key 每一轮都命中的是第一行（outfit），
    # 最终 outfit 被写成了 illust 的件数（兜底快照错，接口回来前数字会闪一下）。
    for key in ('outfit', 'oc', 'illust'):
        v = by_mod.get(key)
        if v is None:
            continue
        text = sub1(
            r"(key: '%s',\s*name: '[^']*',\s*desc: '[^']*',\s*cnt: )\d+( ?\})" % key,
            r'\g<1>%d\g<2>' % v, text)

    # var TOTAL = 1033;
    text = sub1(r'(var TOTAL = )\d+(;)', r'\g<1>%d\g<2>' % total, text)

    # var LIC_COUNT = { A: 1, B: 248, C: 694, D: 90, E: 0 };
    by_lic = s.get('byLicense') or {}
    text = sub1(r'var LIC_COUNT = \{[^}]*\};',
                lambda m: 'var LIC_COUNT = { '
                + ', '.join(f'{k}: {by_lic.get(k, 0)}' for k in ('A', 'B', 'C', 'D', 'E'))
                + ' };', text)

    # 正文两处：授权分布那句是纯文本（运行时由 paintDist() 按 LIC_COUNT 重算，
    # 所以不能往里插 <span>，一插就被 textContent 覆盖掉）；另一句带 id
    pct = round(deriv / total * 100) if total else 0
    text = sub1(r'(合计 )\d+( 件（)\d+(%）)',
                lambda m: f'{m.group(1)}{deriv}{m.group(2)}{pct}{m.group(3)}', text)
    text = sub1(r'(<span id="rdTotal">)\d+(</span>)', r'\g<1>%d\g<2>' % total, text)

    return text, n


def version_assets() -> int:
    """给页面里的 ./xxx.js / ./xxx.css 引用追加 ?v=<内容 sha1 前 8 位>。
    nginx 对 css/js 设了 max-age=600：以前改完 nav-more.css 用户最多要等 10 分钟才看到新版；
    带内容指纹后文件一变 URL 就变，浏览器立刻拉新的（HTML 本身是 no-cache）。"""
    import hashlib
    cache = {}

    def vh(rel):
        if rel not in cache:
            p = DST / rel
            cache[rel] = hashlib.sha1(p.read_bytes()).hexdigest()[:8] if p.is_file() else ''
        return cache[rel]

    pat = re.compile(r'((?:src|href)="\./([A-Za-z0-9_\-\.]+\.(?:js|css)))(?:\?[^"]*)?(")')
    n = 0
    for f in sorted(DST.glob('*.html')):
        s = f.read_text(encoding='utf-8')

        def rep(m):
            nonlocal n
            v = vh(m.group(2))
            if not v:
                return m.group(0)
            n += 1
            return f'{m.group(1)}?v={v}{m.group(3)}'
        s2 = pat.sub(rep, s)
        if s2 != s:
            f.write_text(s2, encoding='utf-8')
    return n


def build() -> int:
    if not SRC.is_dir():
        print(f'源目录不存在: {SRC}')
        return 1

    # 默认清空重建，保证不会留下上一版的残留文件。
    # KEEP_DIST=1 时跳过清理、直接覆盖写入 —— 宿主环境的安全策略会拦截
    # 「一次删几十个文件」，这时用它绕过；文件集合没变就不会有残留。
    if DST.exists() and not os.environ.get('KEEP_DIST'):
        shutil.rmtree(DST)
    DST.mkdir(parents=True, exist_ok=True)

    print(f'源: {SRC}\n目标: {DST}\n')

    stats = fetch_stats()
    if stats:
        mods = ' / '.join(f'{k} {v}' for k, v in (stats.get('byModule') or {}).items())
        print(f'  线上实时件数：总 {stats["total"]} 件；{mods}\n')

    for old, new in PAGES.items():
        src = SRC / old
        if not src.exists():
            print(f'缺失源文件: {old}')
            return 1
        text = rewrite(src.read_text(encoding='utf-8'))
        text = apply_meta(text, new)
        if new == 'home.html' and stats:
            text, injected = inject_stats(text, stats)
            print(f'  {"":<26}     首页兜底数字对齐 {injected} 处')

        (DST / new).write_text(text, encoding='utf-8')
        size = len(text.encode('utf-8')) / 1024
        print(f'  {old:<26} -> {new:<12} {size:6.1f} KB{check(text, new)}')

    for js in SCRIPTS:
        src = SRC / js
        if not src.exists():
            print(f'  跳过（不存在）: {js}')
            continue
        text = rewrite(src.read_text(encoding='utf-8'))
        (DST / js).write_text(text, encoding='utf-8')
        print(f'  {"":<26}    {js:<12} {src.stat().st_size / 1024:6.1f} KB{check(text, js)}')

    for css in STYLES:
        src = SRC / css
        if not src.exists():
            print(f'  跳过（不存在）: {css}')
            continue
        text = rewrite(src.read_text(encoding='utf-8'))
        (DST / css).write_text(text, encoding='utf-8')
        print(f'  {"":<26}    {css:<12} {src.stat().st_size / 1024:6.1f} KB')

    # ---------- 图标与清单 ----------
    for ic in ICONS:
        src_ic = SRC / ic
        if not src_ic.exists():
            print(f'缺失图标: {ic}（用 python 从原插画生成）')
            return 1
        shutil.copy2(src_ic, DST / ic)
    print(f'  {"":<26}    图标 {len(ICONS)} 个 + {MANIFEST}')

    # ---------- 分享卡片 / 爬虫文件 ----------
    og_src = SRC / 'og.png'
    if og_src.exists():
        shutil.copy2(og_src, DST / 'og.png')
    else:
        print('  ! 缺少 src/og.png —— 页面里的 og:image 会 404')
    write_robots(DST)
    sa = fetch_assets_for_sitemap()
    write_sitemap(DST, sa)
    print(f'  {"":<26}    og.png + robots.txt + sitemap.xml（{len(SITEMAP_STATIC)} 静态页 + {len(sa)} 条资源）')

    mf = SRC / MANIFEST
    if mf.exists():
        shutil.copy2(mf, DST / MANIFEST)
    else:
        print(f'缺失 {MANIFEST}')
        return 1

    # ---------- 静态资源目录（整目录复制） ----------
    for rel in ASSET_DIRS:
        src_dir = SRC / rel
        if not src_dir.is_dir():
            print(f'  跳过（不存在）: {rel}/')
            continue
        dst_dir = DST / rel
        dst_dir.mkdir(parents=True, exist_ok=True)
        n = 0
        for f in sorted(src_dir.iterdir()):
            if f.name.startswith('._') or f.name == '.DS_Store':
                continue
            if f.is_file():
                if f.suffix.lower() in ('.html', '.css', '.js', '.txt', '.md'):
                    (dst_dir / f.name).write_text(rewrite(f.read_text(encoding='utf-8')), encoding='utf-8')
                else:
                    shutil.copy2(f, dst_dir / f.name)
                n += 1
        print(f'  {"":<26}    {rel + "/":<24} {n} 个文件')
    nv = version_assets()
    print(f'  {"":<26}    静态资源加版本号 ?v= × {nv}')
    # ---------- 引用完整性校验 ----------
    print('\n引用校验：')
    pat_html = re.compile(r'(?:src|href)="(?!https?:|//|#|mailto:|data:|javascript:)([^"]+)"')
    pat_js = re.compile(r"""['"]\./([A-Za-z0-9_\-\.]+\.(?:html|js|png|css))['"]""")
    bad = []
    for f in list(DST.glob('*.html')) + list(DST.glob('*.js')):
        body = f.read_text(encoding='utf-8')
        # .js 只校验 './xxx' 形式的真实引用；HTML 标签写法可能出现在注释示例里
        refs = set(pat_js.findall(body)) if f.suffix == '.js' else \
            set(pat_html.findall(body)) | set(pat_js.findall(body))
        for ref in refs:
            # 跳过 JS 拼接出来的动态路径，例如 src="' + escA(a.img) + '"
            if "'" in ref or '+' in ref or '${' in ref:
                continue
            # 去掉查询串与锚点：站内链接 ./home.html#license 只校验 home.html 存在
            target = ref.split('?')[0].split('#')[0]
            if target and not (DST / target).exists():
                bad.append(f'{f.name} -> {target}')
    if bad:
        print('  ✗ 存在断链：')
        for b in bad:
            print('     ', b)
        return 1

    # ---------- 标签闭合校验 ----------
    unbalanced = []
    for f in DST.glob('*.html'):
        probs = balance(f.read_text(encoding='utf-8'))
        if probs:
            unbalanced.append((f.name, probs))
    if unbalanced:
        print('\n✗ 标签不配对（会破坏 DOM 结构，页面可能整块空白）：')
        for name, probs in unbalanced:
            print(f'  {name}: ' + '；'.join(probs))
        return 1
    print('  ✓ 标签闭合正常')

    total = sum(f.stat().st_size for f in DST.rglob('*') if f.is_file())
    print(f'  ✓ 全部本地引用可达\n\n合计 {len(list(DST.iterdir()))} 个文件 / {total / 1024:.0f} KB')

    # ---------- 打 tar.gz（用 python tarfile，不带 macOS 扩展属性） ----------
    tarball = ROOT / 'july-lib-site.tar.gz'
    if tarball.exists():
        tarball.unlink()
    with tarfile.open(tarball, 'w:gz') as tf:
        for p in sorted(DST.rglob('*')):
            if p.name.startswith('._') or p.name == '.DS_Store':
                continue
            # 目录也 add（tarfile 默认递归），但空目录没意义，跳过
            if p.is_dir() and not any(p.iterdir()):
                continue
            tf.add(str(p), arcname=str(p.relative_to(DST)), recursive=False)
    print(f'  ✓ 已打包 {tarball.name} ({tarball.stat().st_size / 1024:.0f} KB)')
    return 0


if __name__ == '__main__':
    sys.exit(build())
