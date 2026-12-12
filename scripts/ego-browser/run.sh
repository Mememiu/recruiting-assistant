#!/bin/sh
# 用法：sh scripts/ego-browser/run.sh <脚本名> '<JSON 参数>'
# ego-browser nodejs 不继承 shell 环境变量，通过 stdin 接收拼好参数的脚本。
set -eu
export PATH="$HOME/.local/bin:$PATH"
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
NAME="${1:-}"
ARGS="{}"
if [ "$#" -ge 2 ]; then
    ARGS="$2"
fi
node "$SCRIPT_DIR/platform.js" guard "$NAME"
case "$NAME" in
    resume-boss|resume-liepin) SCRIPT="$SCRIPT_DIR/resume.js" ;;
    *) SCRIPT="$SCRIPT_DIR/$NAME.js" ;;
esac
[ -f "$SCRIPT" ] || { echo "未知脚本: $NAME" >&2; exit 2; }

TMP=$(mktemp "${TMPDIR:-/tmp}/recruit-ego-XXXXXX")
trap 'rm -f "$TMP"' 0
node - "$SCRIPT" "$ARGS" "$NAME" > "$TMP" <<'JS'
const { readFileSync } = require('node:fs');
const [filename, input, route] = process.argv.slice(2);
const args = JSON.parse(input);
if (args === null || typeof args !== 'object' || Array.isArray(args)) {
  throw new TypeError('参数必须是 JSON 对象');
}
if (route.startsWith('resume-')) args.route = route;
const source = readFileSync(filename, 'utf8');
const literal = JSON.stringify(JSON.stringify(args));
process.stdout.write(source.replace('__ARGS__', () => `JSON.parse(${literal})`));
JS
node "$SCRIPT_DIR/platform.js" run "$NAME" < "$TMP"
