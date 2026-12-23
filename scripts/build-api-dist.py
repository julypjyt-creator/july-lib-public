#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
打登录服务的部署包。

只收代码，不收 .env（那是服务器上的机密）和 data/（用户数据）。
用 tarfile 而不是 tar 命令，避免 macOS 把 ._* 元数据写进包。

    python3 scripts/build-api-dist.py
    → dist-api/july-lib-api.tar.gz
"""

import glob
import os
import sys
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "server")
OUT_DIR = os.path.join(ROOT, "dist-api")
OUT = os.path.join(OUT_DIR, "july-lib-api.tar.gz")

# 服务端所有 .js 一律打包 —— 以前这里是手写清单，
# 新增模块（比如 risk.js）忘了加就会在服务器上 require 失败，整个服务起不来。
# 所以改成自动收集：只要在 server/ 下，就一定进包。
JS = sorted(os.path.basename(p) for p in glob.glob(os.path.join(SRC, "*.js")))

INCLUDE = JS + [
    ".env.example",
    "july-lib-api.service",
    "install-api.sh",
]

# 额外再放一份到包根：解压后包根目录就有 install-api.sh，
# 不用先猜它在 server/ 下面。踩过这个坑。
EXTRA = [("install-api.sh", "install-api.sh")]

SKIP_EXT = (".pyc", ".log", ".swp")
SKIP_DIR = {"data", "node_modules", "__pycache__", ".git"}


def main():
    if not os.path.isdir(SRC):
        sys.exit("找不到 server/ 目录")

    missing = [f for f in INCLUDE if not os.path.exists(os.path.join(SRC, f))]
    if missing:
        sys.exit("缺少文件: " + ", ".join(missing))

    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(OUT):
        os.remove(OUT)

    n = 0
    with tarfile.open(OUT, "w:gz") as tar:
        for name in INCLUDE:
            path = os.path.join(SRC, name)
            info = tar.gettarinfo(path, arcname="server/" + name)
            info.uid = info.gid = 0
            info.uname = info.gname = "root"
            info.mtime = 1796000000  # 固定时间戳，包可复现
            info.mode = 0o755 if name == "install-api.sh" else 0o644
            with open(path, "rb") as f:
                tar.addfile(info, f)
            n += 1

        for src, arc in EXTRA:
            path = os.path.join(SRC, src)
            info = tar.gettarinfo(path, arcname=arc)
            info.uid = info.gid = 0
            info.uname = info.gname = "root"
            info.mtime = 1796000000
            info.mode = 0o755
            with open(path, "rb") as f:
                tar.addfile(info, f)
            n += 1

    size = os.path.getsize(OUT)
    print(f"✓ {OUT}")
    print(f"  {n} 个文件 / {size / 1024:.1f} KB")
    print()
    print("上传后执行（先设置 DEPLOY_HOST / DEPLOY_USER）：")
    print("  scp july-lib-api.tar.gz ${DEPLOY_USER:-deploy}@${DEPLOY_HOST}:/tmp/")
    print("  ssh ${DEPLOY_USER:-deploy}@${DEPLOY_HOST}")
    print("  sudo bash /tmp/server/install-api.sh /tmp/july-lib-api.tar.gz")


if __name__ == "__main__":
    main()
