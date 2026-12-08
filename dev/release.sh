#!/bin/bash
# Run from anywhere inside the GitHub repo. Bumps the version, rebuilds the iPhone script and writes manifest.json.
# Then commit and push to main: GitHub Actions builds the Windows and Mac downloads and every widget updates itself.
#   bash dev/release.sh            -> fix release, 1.0.1 -> 1.0.2 (announced in Discord if widget files changed)
#   BUMP=minor bash dev/release.sh -> new feature, 1.0.2 -> 1.1.0
#   ANNOUNCE=no bash dev/release.sh -> quiet release
set -e
cd "$(dirname "$0")/.."
V=$(( $(node -p "require('./manifest.json').version") + 1 ))
# display version like 1.0.1: BUMP=patch (default, fixes) | minor (new features) | major (big overhauls)
SV=$(node -e "const n=(require('./manifest.json').name||'1.0.0').split('.').map(Number), k=process.argv[1]; const r=k==='major'?[n[0]+1,0,0]:k==='minor'?[n[0],n[1]+1,0]:[n[0],n[1],n[2]+1]; console.log(r.join('.'))" "${BUMP:-patch}")
printf '{ "name": "stock-widget", "productName": "Stock Widget", "version": "%s", "main": "main.js" }\n' "$SV" > package.json
python3 mobile/build.py . "$V"
python3 - "$V" "$SV" <<'PY'
import hashlib, json, os, re, sys
v, sv = int(sys.argv[1]), sys.argv[2]
ok = re.compile(r'^(main\.js|preload\.js|package\.json|src/[A-Za-z0-9_.-]+\.(html|css|js)|assets/[A-Za-z0-9_.-]+\.(png|ico))$')
files = []
for top in ['main.js', 'preload.js', 'package.json', 'src', 'assets']:
    paths = [top] if os.path.isfile(top) else [os.path.join(top, n) for n in sorted(os.listdir(top))]
    for p in paths:
        rel = p.replace(os.sep, '/')
        if os.path.isfile(p) and ok.match(rel):
            files.append({"path": rel, "sha256": hashlib.sha256(open(p, 'rb').read()).hexdigest()})
files.sort(key=lambda f: f["path"])
json.dump({"version": v, "name": sv, "files": files}, open('manifest.json', 'w'), indent=2)
PY
echo "${ANNOUNCE:-yes}" > release-tools/announce.txt
echo "Ready: $SV (build $V). Now: git add -A && git commit -m \"Midnight Market $SV: <what changed>\" && git push"
