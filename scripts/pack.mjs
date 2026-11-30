// scripts/pack.mjs — pack src/ into one double-clickable yibichengji-alpha.html (一笔成技 alpha).
//
// NOTE: skill-fx-v1.html is the frozen v1 build. This script refuses to write it.
//
// A deliberately small bundler for this project's plain ES modules:
//   * follows relative static imports from src/app.js (including src/vfx/**)
//   * wraps every module in its own function scope (no name collisions)
//   * rewrites import / export statements to a tiny module registry
//   * inlines styles.css and the bundle into src/index.html
// No network, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const FROZEN_V1 = path.join(ROOT, 'skill-fx-v1.html');
const OUT = path.resolve(ROOT, process.argv[2] ?? 'yibichengji-alpha.html');
if (path.basename(OUT) === path.basename(FROZEN_V1) || OUT === FROZEN_V1) {
  throw new Error('pack: refusing to overwrite the frozen v1 build skill-fx-v1.html');
}

const IMPORT_RE = /(^|\n)[ \t]*import\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\3\s*;?/g;
const SIDE_IMPORT_RE = /(^|\n)[ \t]*import\s+(['"])([^'"]+)\2\s*;?/g;
const REEXPORT_RE = /(^|\n)[ \t]*export\s+(\*|\{[\s\S]*?\})\s+from\s+(['"])([^'"]+)\3\s*;?/g;

function stripComments(code) {
  // Only used for dependency scanning, never emitted.
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function resolveSpec(fromFile, spec) {
  if (!spec.startsWith('.')) throw new Error(`pack: only relative imports are supported (${spec} in ${fromFile})`);
  return path.resolve(path.dirname(fromFile), spec);
}

function parseBindings(clause) {
  // returns [{imported, local}] plus namespace / default
  const out = { named: [], ns: null, def: null };
  let rest = clause.trim();
  const ns = rest.match(/\*\s+as\s+([\w$]+)/);
  if (ns) out.ns = ns[1];
  const braces = rest.match(/\{([\s\S]*?)\}/);
  if (braces) {
    for (const part of braces[1].split(',')) {
      const p = part.trim();
      if (!p) continue;
      const [imported, local] = p.split(/\s+as\s+/).map((s) => s.trim());
      out.named.push({ imported, local: local ?? imported });
    }
  }
  const def = rest.replace(/\{[\s\S]*?\}/, '').replace(/\*\s+as\s+[\w$]+/, '').replace(/,/g, ' ').trim();
  if (def) out.def = def;
  return out;
}

const modules = new Map(); // abs path -> { id, code }
const order = [];

function load(file) {
  if (modules.has(file)) return modules.get(file).id;
  const id = path.relative(SRC, file).split(path.sep).join('/');
  const entry = { id, code: '' };
  modules.set(file, entry);
  let code = fs.readFileSync(file, 'utf8');
  const exportsList = [];
  let hoisted = [];

  code = code.replace(REEXPORT_RE, (m, lead, what, q, spec) => {
    const dep = load(resolveSpec(file, spec));
    if (what === '*') return `${lead}Object.assign(__exports, __req(${JSON.stringify(dep)}));`;
    const b = parseBindings(what);
    return lead + b.named.map((n) => `__def(${JSON.stringify(n.local)}, () => __req(${JSON.stringify(dep)})[${JSON.stringify(n.imported)}]);`).join(' ');
  });

  code = code.replace(IMPORT_RE, (m, lead, clause, q, spec) => {
    const dep = load(resolveSpec(file, spec));
    const b = parseBindings(clause);
    const mod = `__req(${JSON.stringify(dep)})`;
    const lines = [];
    if (b.ns) lines.push(`const ${b.ns} = ${mod};`);
    if (b.def) lines.push(`const ${b.def} = ${mod}.default;`);
    if (b.named.length) lines.push(`const { ${b.named.map((n) => (n.imported === n.local ? n.local : `${n.imported}: ${n.local}`)).join(', ')} } = ${mod};`);
    return lead + lines.join(' ');
  });
  code = code.replace(SIDE_IMPORT_RE, (m, lead, q, spec) => `${lead}__req(${JSON.stringify(load(resolveSpec(file, spec)))});`);

  // export declarations
  code = code.replace(/(^|\n)([ \t]*)export\s+default\s+(async\s+function\b|function\b|class\b)\s*([\w$]*)/g, (m, lead, ind, kw, name) => {
    const n = name || '__default';
    exportsList.push(['default', n]);
    return `${lead}${ind}${kw} ${n}`;
  });
  code = code.replace(/(^|\n)([ \t]*)export\s+default\s+/g, (m, lead, ind) => `${lead}${ind}__exports.default = `);
  code = code.replace(/(^|\n)([ \t]*)export\s+(async\s+function\*?|function\*?|class)\s+([\w$]+)/g, (m, lead, ind, kw, name) => {
    exportsList.push([name, name]);
    return `${lead}${ind}${kw} ${name}`;
  });
  code = code.replace(/(^|\n)([ \t]*)export\s+(const|let|var)\s+([\s\S]*?)(?==)/g, (m, lead, ind, kw, decl) => {
    const simple = decl.trim().match(/^[\w$]+$/);
    if (simple) exportsList.push([simple[0], simple[0]]);
    else for (const nm of decl.replace(/[{}\[\]]/g, ' ').split(/[\s,]+/).filter((s) => /^[\w$]+$/.test(s))) exportsList.push([nm, nm]);
    return `${lead}${ind}${kw} ${decl}`;
  });
  code = code.replace(/(^|\n)([ \t]*)export\s*\{([\s\S]*?)\}\s*;?/g, (m, lead, ind, list) => {
    for (const part of list.split(',')) {
      const p = part.trim();
      if (!p) continue;
      const [local, exported] = p.split(/\s+as\s+/).map((s) => s.trim());
      exportsList.push([exported ?? local, local]);
    }
    return lead;
  });
  if (/\bimport\.meta\b|\bimport\s*\(/.test(stripComments(code))) {
    console.warn(`pack: warning — ${id} uses import.meta or dynamic import(); not supported in the packed file`);
  }

  const getters = exportsList.map(([exp, local]) => `__def(${JSON.stringify(exp)}, () => ${local});`).join('\n');
  entry.code = `__mods[${JSON.stringify(id)}] = function (__exports, __def) {\n${getters}\n${code}\n};`;
  order.push(entry);
  return id;
}

const entryId = load(path.join(SRC, 'app.js'));

const runtime = `(() => {
'use strict';
const __mods = Object.create(null);
const __cache = Object.create(null);
function __req(id) {
  if (__cache[id]) return __cache[id];
  const ex = (__cache[id] = Object.create(null));
  const def = (name, get) => Object.defineProperty(ex, name, { get, enumerable: true });
  __mods[id](ex, def);
  return ex;
}
${order.map((m) => `// ---- ${m.id}\n${m.code}`).join('\n\n')}
__req(${JSON.stringify(entryId)});
})();`;

let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
const stamp = `<!-- 一笔成技 alpha · packed ${new Date().toISOString()} · original work · modules: ${order.map((m) => m.id).join(', ')} -->`;
html = html.replace(/<link rel="stylesheet" href="\.\/styles\.css"\s*\/?>/, () => `<style>\n${css}\n</style>`);
html = html.replace(/<script type="module" src="\.\/app\.js"><\/script>/, () => `<script>\n${runtime.replace(/<\/script/gi, '<\\/script')}\n</script>`);
html = html.replace('<!doctype html>', `<!doctype html>\n${stamp}`);
if (html.includes('./app.js') || html.includes('./styles.css')) throw new Error('pack: failed to inline app.js / styles.css');

fs.writeFileSync(OUT, html);
// Syntax check of the produced bundle.
new Function(runtime);
console.log(`packed ${order.length} modules → ${path.relative(ROOT, OUT)} (${(html.length / 1024).toFixed(1)} KB)`);
