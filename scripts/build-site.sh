#!/usr/bin/env bash
# Build the website into <out>: the pages in site/, every look zipped for download (looks/),
# and every look's files for the preview page (preview/templates/sets/ + preview/looks.json).
# Used by .github/workflows/pages.yml. To try the site locally:
#
#   scripts/build-site.sh _site && npx serve _site
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:?usage: build-site.sh <output folder>}"
rm -rf "$out"
mkdir -p "$out"
out="$(cd "$out" && pwd)"

cp -R "$root/site/." "$out/"

# GitHub Pages lets browsers keep files for 10 minutes: give the preview's scripts and styles
# this build's version, so a new version loads at once
version="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || date +%s)"
sed -i.bak -e "s#src=\"app.js\"#src=\"app.js?v=$version\"#" -e "s#href=\"preview.css\"#href=\"preview.css?v=$version\"#" "$out/preview/index.html"
sed -i.bak -e "s#from './feeds.js'#from './feeds.js?v=$version'#" -e "s#from './sim.js'#from './sim.js?v=$version'#" -e "s#from './vendor/fflate.js'#from './vendor/fflate.js?v=$version'#" "$out/preview/app.js"
rm -f "$out/preview/"*.bak
"$root/scripts/zip-looks.sh" "$out/looks" > /dev/null

# Looks with "hideOnWebsite": true in set.json (iof, cz) aren't offered here: no download, no
# preview. The app still has them, and releases still attach their zips.
hidden=()
for meta in "$root"/templates/sets/*/set.json; do
  node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf-8")).hideOnWebsite === true ? 0 : 1)' "$meta" \
    && hidden+=("$(basename "$(dirname "$meta")")")
done
node - "$out/looks/looks.json" ${hidden[@]+"${hidden[@]}"} <<'NODE'
const fs = require('fs');
const [file, ...hidden] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
data.looks = data.looks.filter((l) => !hidden.includes(l.id));
fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
NODE
for id in ${hidden[@]+"${hidden[@]}"}; do rm -f "$out/looks/$id.zip"; done

# The preview loads graphics straight from the look folders, as the app serves them
mkdir -p "$out/preview/templates"
cp -R "$root/templates/sets" "$out/preview/templates/sets"
for id in ${hidden[@]+"${hidden[@]}"}; do rm -rf "$out/preview/templates/sets/$id"; done
node - "$out/preview/templates/sets" "$out/preview/looks.json" <<'NODE'
const fs = require('fs');
const path = require('path');
const [dir, target] = process.argv.slice(2);
const looks = fs.readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_') && fs.existsSync(path.join(dir, d.name, 'set.json')))
  .map((d) => {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, d.name, 'set.json'), 'utf-8'));
    const graphics = fs.readdirSync(path.join(dir, d.name))
      .filter((g) => fs.existsSync(path.join(dir, d.name, g, `${g}.ograf.json`)))
      .map((g) => {
        const m = JSON.parse(fs.readFileSync(path.join(dir, d.name, g, `${g}.ograf.json`), 'utf-8'));
        return { folder: g, kind: m.v_olgrafik_kind || '', name: m.name || g, main: m.main || 'graphic.js', desk: m.v_olgrafik_desk, schema: m.schema };
      });
    return { id: d.name, name: meta.name || d.name, description: meta.description || '', colors: meta.colors || [], approvedEventsOnly: meta.approvedEventsOnly === true, graphics };
  })
  .sort((a, b) => (b.id === 'standard') - (a.id === 'standard') || a.name.localeCompare(b.name));
fs.writeFileSync(target, JSON.stringify({ looks }, null, 2) + '\n');
console.log(`preview: ${looks.length} looks`);
NODE
echo "site built in $out"
