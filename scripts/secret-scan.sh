#!/usr/bin/env bash
# secret-scan.sh — 公开仓库脱敏自检
#
# 用法：bash scripts/secret-scan.sh [要扫描的目录，默认仓库根目录]
# 退出码：0 干净 / 1 有命中
#
# 检查项：
#   1. 公网 IPv4 地址（本机回环与内网段除外）
#   2. 真实邮箱（example.com / example.org / example.net 以及 git@github.com 除外）
#   3. 常见密钥前缀与私钥块
#   4. root 直登与常见绝对路径（/root/、/home/<user>/、/opt/<app>）
#   5. 不应入库的文件：DEVLOG.md、db.json、.env、*.pem、*.key、*.tar.gz、ops/ 目录
#   6. 大于 400KB 的图片（避免素材原图或缩略图误入；docs/screenshots 除外）

set -uo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$ROOT" || { echo "无法进入目录: $ROOT" >&2; exit 2; }

EXCLUDES=(
  --exclude-dir=.git
  --exclude-dir=node_modules
  --exclude-dir=data
  --exclude-dir=dist
  --exclude=secret-scan.sh
  --exclude=secret-scan.yml
)
FOUND=0

report() {
  local title="$1" out="$2"
  [ -z "$out" ] && return
  FOUND=1
  printf '\n✗ %s\n' "$title"
  local n
  n=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
  printf '%s\n' "$out" | sed -n '1,15p' | sed 's/^/    /'
  [ "$n" -gt 15 ] && printf '    ... 共 %s 处\n' "$n"
}

# 1. 公网 IPv4
out=$(grep -rnE --binary-files=without-match '([0-9]{1,3}\.){3}[0-9]{1,3}' . "${EXCLUDES[@]}" 2>/dev/null \
  | grep -vE '(127\.0\.0\.1|0\.0\.0\.0|255\.255\.255\.255|192\.168\.|(^|[^0-9])10\.|172\.(1[6-9]|2[0-9]|3[01])\.)' \
  | grep -vE '(version|Version|v )[0-9]' || true)
report "疑似公网 IP 地址（确认是否为真实服务器 IP）" "$out"

# 2. 邮箱
out=$(grep -rnE --binary-files=without-match '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+' . "${EXCLUDES[@]}" 2>/dev/null \
  | grep -vE '@(example\.(com|org|net)|users\.noreply\.github\.com)|git@github\.com' || true)
report "疑似真实邮箱（仅允许 example.com / example.org / example.net）" "$out"

# 3. 密钥
out=$(grep -rnE --binary-files=without-match \
  'LTAI[0-9A-Za-z]{12,}|AKIA[0-9A-Z]{16}|ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{20,}|sk-[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----' \
  . "${EXCLUDES[@]}" 2>/dev/null || true)
report "疑似密钥 / 私钥" "$out"

# 4. root 直登与绝对路径
out=$(grep -rnE --binary-files=without-match 'root@[0-9]|/root/|/home/[a-z0-9_-]+/|/opt/[a-z0-9_-]+' . "${EXCLUDES[@]}" 2>/dev/null || true)
report "疑似真实的 root 登录方式或服务器路径" "$out"

# 5. 不应入库的文件
out=$(find . \( -path ./.git -o -path ./node_modules \) -prune -o \
  \( -name 'DEVLOG.md' -o -name 'db.json' -o -name '.env' -o -name '*.pem' -o -name '*.key' \
     -o -name '*.tar.gz' -o -name 'codes.log' -o -name '.env.*' ! -name '*.example' \) -print 2>/dev/null)
out2=$(find . \( -path ./.git -o -path ./node_modules \) -prune -o -type d -name 'ops' -print 2>/dev/null)
[ -n "$out2" ] && out="${out}${out:+$'\n'}${out2}"
report "不应进入公开仓库的文件" "$out"

# 6. 大图检查
out=$(find . \( -path ./.git -o -path ./docs/screenshots \) -prune -o \
  -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp' -o -iname '*.gif' -o -iname '*.avif' \) \
  -size +400k -print 2>/dev/null || true)
report "大于 400KB 的图片（素材原图/缩略图不应入仓；仅 docs/screenshots 允许）" "$out"

if [ "$FOUND" -eq 1 ]; then
  printf '\n扫描未通过：请处理以上问题。若确属文档示例，改写为占位符。\n'
  exit 1
fi

printf '✓ secret-scan 通过：未发现疑似敏感信息\n'
exit 0
