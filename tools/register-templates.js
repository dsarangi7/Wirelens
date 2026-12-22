/* Register generated sibling templates after rebuilding a rack JSON.
 * Run from the repo root. For a drawing-only layout pass a sibling model's GLB. */
const fs = require('node:fs');
const path = require('node:path');
const [file, sibling] = process.argv.slice(2);
if (!file) throw Error('Usage: node tools/register-templates.js rack.json [sibling.glb]');
const rack = JSON.parse(fs.readFileSync(file, 'utf8'));
const models = sibling ? [{ url: sibling }] : rack.models || [rack.model];
const templates = {};
for (const model of models) {
  if (!model?.url) throw Error('Drawing-only rack needs a sibling GLB');
  const url = model.url.replaceAll('\\', '/');
  if (path.resolve(path.dirname(url)) !== path.resolve(path.dirname(file))) throw Error('Use models in the rack directory');
  for (const kind of new Set(rack.parts.map(p => p.kind))) {
    if (!['module', 'ssc', 'msm', 'acdp', 'jb'].includes(kind)) continue;
    const template = url.replace(/\.glb$/i, '-' + kind + '.glb');
    if (fs.existsSync(template)) templates[kind] = template;
  }
}
rack.templates = templates;
fs.writeFileSync(file, JSON.stringify(rack));
console.log(file, Object.keys(templates).join(', '));
