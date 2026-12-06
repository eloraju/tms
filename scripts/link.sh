#!/bin/sh
# Installs this checkout's binary as `tms` on PATH. A symlink, so `bun run build` updates it.
set -eu
dir="${TMS_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$dir"
ln -sf "$(cd "$(dirname "$0")/.." && pwd)/dist/tms" "$dir/tms"
echo "linked $dir/tms -> $(readlink "$dir/tms")"
case ":$PATH:" in
  *":$dir:"* | *":$dir/:"*) ;;
  *) echo "warning: $dir is not on PATH" >&2 ;;
esac
found="$(command -v tms || true)"
if [ "$found" != "$dir/tms" ]; then
  echo "warning: \`tms\` resolves to ${found:-nothing}, not $dir/tms; it comes earlier on PATH" >&2
fi
