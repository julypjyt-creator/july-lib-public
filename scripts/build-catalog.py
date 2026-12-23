#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build-catalog.py — 从 db.json 生成素材授权目录（catalog/index.json）

用法：
  python3 scripts/build-catalog.py [db.json] [--out catalog/index.json]
                                   [--site https://julycreator.com]

规则（法律门禁，不要放宽）：
  · 只收录已发布（published）的素材
  · 二创（DERIVATIVE）与来源不明（sourceType 为空）的一律不收录，打印告警
  · E 档不进入目录；D 档只登记档位与站点页面链接，不提供任何直链
  · 输出字段严格匹配 catalog/schema.json
  · 不写原图地址、OSS 地址、下载密钥，downloadUrl 一律指向站点页面
"""
import argparse
import datetime
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]

SPDX = {
    'A': 'CC0-1.0',
    'B': 'CC-BY-4.0',
    'C': 'CC-BY-NC-SA-4.0',
    'D': 'LicenseRef-ARR',
}
MODULES = {'outfit', 'oc', 'illust', 'wall', 'arch', 'other'}
SOURCE_TYPES = {'ORIGINAL', 'COMMISSION', 'AI'}   # DERIVATIVE 不进开放目录


def iso_ms(ms):
    try:
        return datetime.datetime.fromtimestamp(int(ms) / 1000, datetime.timezone.utc).strftime('%Y-%m-%d')
    except Exception:
        return ''


def clean_slug(a):
    s = str(a.get('slug') or '').strip().lower()
    s = re.sub(r'[^a-z0-9-]+', '-', s).strip('-')
    if s:
        return s
    return 'asset-' + re.sub(r'[^a-z0-9]+', '-', str(a.get('id') or '').lower()).strip('-')


def build(db_path: pathlib.Path, out_path: pathlib.Path, site: str):
    db = json.loads(db_path.read_text(encoding='utf-8'))
    raw = db.get('assets') or {}
    assets = list(raw.values()) if isinstance(raw, dict) else list(raw)

    items, skipped = [], {'unpublished': 0, 'no_license': 0, 'e_tier': 0, 'no_source': 0, 'derivative': 0}
    warn = []

    for a in assets:
        if not isinstance(a, dict):
            continue
        if a.get('status') != 'published':
            skipped['unpublished'] += 1
            continue
        lic = a.get('license')
        if lic == 'E':
            skipped['e_tier'] += 1
            continue
        if lic not in SPDX:
            skipped['no_license'] += 1
            warn.append(f"未标授权档位，跳过：{a.get('title') or a.get('id')}")
            continue
        st = str(a.get('sourceType') or '').strip().upper()
        if st == 'DERIVATIVE':
            skipped['derivative'] += 1
            warn.append(f"二创作品不进开放目录：{a.get('title') or a.get('id')}")
            continue
        if st not in SOURCE_TYPES:
            skipped['no_source'] += 1
            warn.append(f"来源未标注，跳过：{a.get('title') or a.get('id')}")
            continue

        title = str(a.get('title') or '').strip()
        mod = a.get('module') if a.get('module') in MODULES else 'other'
        if mod == 'other' and a.get('module') not in MODULES:
            warn.append(f"未知模块 {a.get('module')!r}，归入 other：{title}")

        entry = {
            'id': str(a.get('id') or ''),
            'slug': clean_slug(a),
            'title': title,
            'module': mod,
            'license': lic,
            'spdx': SPDX[lic],
            'sourceType': st,
            'sourceWork': (a.get('sourceWork') or None),
            'aiAssisted': bool(a.get('ai') or a.get('aiAssisted')),
            'attributionRequired': lic in ('B', 'C'),
            'attributionText': f"{title} © July (julycreator.com)",
            'tags': [str(x) for x in (a.get('tags') or []) if str(x).strip()],
            'downloadUrl': f"{site.rstrip('/')}/work.html?id={a.get('id')}",
        }
        if a.get('w'):
            entry['width'] = int(a['w'])
        if a.get('h'):
            entry['height'] = int(a['h'])
        pub = iso_ms(a.get('createdAt'))
        if pub:
            entry['publishedAt'] = pub
        items.append(entry)

    items.sort(key=lambda x: x['id'])
    doc = {
        'version': 1,
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'items': items,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    for w in warn[:20]:
        print('  WARN ' + w)
    if len(warn) > 20:
        print(f'  WARN ... 另有 {len(warn) - 20} 条告警')
    try:
        shown = out_path.resolve().relative_to(ROOT)
    except ValueError:
        shown = out_path
    print(f'✓ 写入 {shown}：{len(items)} 条')
    print('  跳过：' + ' / '.join(f'{k} {v}' for k, v in skipped.items() if v))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('db', nargs='?', default=str(ROOT / 'server' / 'data' / 'db.json'))
    ap.add_argument('--out', default=str(ROOT / 'catalog' / 'index.json'))
    ap.add_argument('--site', default='https://julycreator.com')
    args = ap.parse_args()
    db = pathlib.Path(args.db)
    if not db.is_file():
        sys.exit(f'找不到数据文件: {db}')
    build(db, pathlib.Path(args.out), args.site)


if __name__ == '__main__':
    main()
