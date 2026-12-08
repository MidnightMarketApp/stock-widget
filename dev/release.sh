#!/bin/bash
# Run from anywhere inside the GitHub repo. Bumps the version, rebuilds the iPhone script and writes manifest.json.
# Then commit and push to main: GitHub Actions builds the Windows and Mac downloads and every widget updates itself.
#   bash dev/release.sh            -> normal release (announced in Discord if widget files changed)
#   ANNOUNCE=no bash dev/release.sh -> quiet release
set -e
cd "$(dirname "$0")/.."
V=$(( $(node -p "require('./manifest.json').version") + 1 ))
printf '{ "name": "stock-widget", "productName": "Stock Widget", "version": "1.%s.0", "main": "main.js" }\n' "$V" > package.json
python3 mobile/build.py . "$V"
python3 - "$V" <<'PY'
import hashlib, json, os, re, sys
v = int(sys.argv[1])
ok = re.compile(r'^(main\.js|preload\.js|package\.json|src/[A-Za-z0-9_.-]+\.(html|css|js)|assets/[A-Za-z0-9_.-]+\.(png|ico))$')
files = []
for top in ['main.js', 'preload.js', 'package.json', 'src', 'assets']:
    paths = [top] if os.path.isfile(top) else [os.path.join(top, n) for n in sorted(os.listdir(top))]
    for p in paths:
        rel = p.replace(os.sep, '/')
        if os.path.isfile(p) and ok.match(rel):
            files.append({"path": rel, "sha256": hashlib.sha256(open(p, 'rb').read()).hexdigest()})
files.sort(key=lambda f: f["path"])
json.dump({"version": v, "files": files}, open('manifest.json', 'w'), indent=2)
PY
echo "${ANNOUNCE:-yes}" > release-tools/announce.txt
echo "Ready: v$V. Now: git add -A && git commit -m \"Midnight Market v$V: <what changed>\" && git push"
