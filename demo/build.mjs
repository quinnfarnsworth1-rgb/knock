// Builds the clickable demo from the app's own index.html.
// Run: node demo/build.mjs
//
// Every build puts its files under a fresh folder named after their contents (b<hash>/...),
// so a viewer that cached an older build can never mix old and new files together.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = ['styles.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'demo/setup.js', 'demo/demo.js', 'demo/world.js', 'demo/demo.css'];
for (const f of fs.readdirSync(path.join(root, 'js'))) if (f.endsWith('.js') && f !== 'scott.js') sources.push('js/' + f);

const hash = crypto.createHash('sha256');
for (const f of sources.sort()) hash.update(f).update(fs.readFileSync(path.join(root, f)));
const dir = 'b' + hash.digest('hex').slice(0, 10);

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const appBody = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));

// index.html's four script tags, swapped for each build. In the real app demo/setup.js
// carries data-practice (it only runs in practice mode); in the demo builds it always runs.
const TAGS = {
  setup: '<script src="demo/setup.js" data-practice></script>',
  leaflet: '<script src="vendor/leaflet/leaflet.js"></script>',
  main: '<script type="module" src="js/main.js"></script>',
  demo: '<script type="module" src="demo/demo.js"></script>',
};
function swapScripts(src, swaps) {
  let out = src.replace(/<!-- Practice mode:[^>]*-->\n?/, '');
  for (const [k, tag] of Object.entries(TAGS)) {
    if (!out.includes(tag)) throw new Error(`index.html no longer has ${tag}; update demo/build.mjs`);
    out = out.replace(tag, () => swaps[k]);
  }
  return out;
}
let body = swapScripts(appBody, {
  setup: `<script src="${dir}/demo/setup.js"></script>`,
  leaflet: `<script src="${dir}/vendor/leaflet/leaflet.js"></script>`,
  main: `<script type="module" src="${dir}/js/main.js"></script>`,
  demo: `<script type="module" src="${dir}/demo/demo.js"></script>`,
});
if (!body.includes(`${dir}/demo/setup.js`) || !body.includes(`${dir}/demo/demo.js`)) throw new Error('script tags not found in index.html');

// Runs before anything else: if a file fails to load or the demo doesn't start,
// say so on screen (instead of a blank page) so a screenshot shows what went wrong.
const guard = `<style>#boot-error{position:fixed;z-index:99999;left:12px;right:12px;top:12px;background:#fff;color:#111;border:2px solid #e03131;border-radius:14px;padding:14px;font:15px/1.4 -apple-system,system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.25)}#boot-error b{display:block;font-size:17px;margin-bottom:6px}#boot-error pre{white-space:pre-wrap;font:12px/1.4 ui-monospace,Menlo,monospace;background:#f6f7f9;border-radius:8px;padding:8px;margin:8px 0;max-height:40vh;overflow:auto}#boot-error button{font:inherit;font-weight:700;border:0;border-radius:10px;padding:10px 14px;background:#14213d;color:#fff}</style>
<script>
(function () {
  var problems = [];
  function note(t) { if (problems.length < 12) problems.push(String(t).slice(0, 300)); }
  window.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) note('Could not load ' + (t.src || t.href).split('/').slice(-2).join('/'));
    else note((e.message || 'Error') + (e.filename ? ' (' + e.filename.split('/').slice(-2).join('/') + ':' + e.lineno + ')' : ''));
  }, true);
  window.addEventListener('unhandledrejection', function (e) { note('Promise: ' + (e.reason && (e.reason.message || e.reason))); });
  setTimeout(function () {
    var k = window.__knock;
    if (k && k.S && k.S.houses && k.S.houses.size) return;
    var box = document.createElement('div');
    box.id = 'boot-error';
    var b = document.createElement('b'); b.textContent = 'The demo didn\\'t start';
    var p = document.createElement('div'); p.textContent = 'Please screenshot this and send it to Claude.';
    var pre = document.createElement('pre');
    pre.textContent = (problems.length ? problems.join('\\n') : 'No error was reported.') + '\\n' + navigator.userAgent + '\\nbuild ${dir}';
    var again = document.createElement('button'); again.textContent = 'Try again'; again.onclick = function () { location.reload(); };
    box.append(b, p, pre, again);
    document.body.append(box);
  }, 12000);
})();
</script>`;

const page = `<title>Knock App Demo</title>
<meta name="description" content="Clickable demo of the Knock door-knocking app on a sample neighbourhood.">
${guard}
<link rel="stylesheet" href="${dir}/vendor/leaflet/leaflet.css">
<link rel="stylesheet" href="${dir}/styles.css">
<link rel="stylesheet" href="${dir}/demo/demo.css">
${body.trim()}
`;
fs.writeFileSync(path.join(root, 'demo', 'knock-demo.html'), page);

// The same demo as a normal web page, for running on a computer without Claude's viewer:
// npm run demo, then open http://localhost:8081/demo/ (its own port, so it never touches the real app's data).
const localBody = swapScripts(appBody, {
  setup: '<script src="setup.js"></script>',
  leaflet: '<script src="../vendor/leaflet/leaflet.js"></script>',
  main: '<script type="module" src="../js/main.js"></script>',
  demo: '<script type="module" src="demo.js"></script>',
});
const head = html.slice(html.indexOf('<head>') + 6, html.indexOf('</head>'))
  .split('\n').filter((l) => /<meta (charset|name="viewport"|name="theme-color")/.test(l)).join('\n');
fs.writeFileSync(path.join(root, 'demo', 'index.html'), `<!doctype html>
<html lang="en">
<head>
${head}
<title>Knock demo</title>
<link rel="icon" href="../icons/icon.svg" type="image/svg+xml">
${guard.replace(`build ${dir}`, 'local demo')}
<link rel="stylesheet" href="../vendor/leaflet/leaflet.css">
<link rel="stylesheet" href="../styles.css">
<link rel="stylesheet" href="demo.css">
</head>
<body>
${localBody.trim()}
</body>
</html>
`);

const files = {};
for (const f of sources) files[`${dir}/${f}`] = f;
fs.writeFileSync(path.join(root, 'demo', 'files.json'), JSON.stringify(files, null, 2));
console.log(`demo/knock-demo.html written; ${sources.length} files under ${dir}/`);
console.log('demo/index.html written. Local demo: http://localhost:8081/demo/ (while npm run demo is running)');

// ---------------------------------------------------------------------------
// One-file demo: everything (styles, map library, app, sample neighbourhood) inlined into
// demo/knock-demo-standalone.html. It opens by double-clicking, in any browser, with no
// server and no Claude viewer. The app's ES modules are packed into one plain script.
function packModules(entries) {
  const defs = new Map();
  const visit = (mod) => {
    if (defs.has(mod)) return;
    defs.set(mod, null);
    let src = fs.readFileSync(path.join(root, mod), 'utf8');
    const deps = [];
    src = src.replace(/^import \{([^}]*)\} from '([^']+)';[ \t]*$/gm, (_, names, spec) => {
      if (/\bas\b/.test(names)) throw new Error(`${mod}: "import … as" is not supported by the one-file packer`);
      const dep = path.posix.normalize(path.posix.join(path.posix.dirname(mod), spec));
      deps.push(dep);
      return `const {${names}} = __req(${JSON.stringify(dep)});`;
    });
    if (/^\s*(import|export)\s*[{*]|^export default|^\s*import\s*\(/m.test(src)) throw new Error(`${mod}: module syntax the one-file packer doesn't handle`);
    const names = [];
    src = src.replace(/^export (async function\*?|function\*?|class|const|let) ([A-Za-z_$][\w$]*)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
    if (/^export /m.test(src)) throw new Error(`${mod}: an export the one-file packer doesn't handle`);
    defs.set(mod, `${JSON.stringify(mod)}: function (__req) {\n${src}\nreturn { ${names.join(', ')} };\n}`);
    deps.forEach(visit);
  };
  entries.forEach(visit);
  return `(function () {
'use strict';
var defs = {
${[...defs.values()].join(',\n')}
};
var done = {}, busy = {};
function __req(p) {
  if (done[p]) return done[p];
  if (busy[p]) throw new Error('Circular import: ' + p);
  busy[p] = true;
  return (done[p] = defs[p](__req));
}
${entries.map((e) => `__req(${JSON.stringify(e)});`).join('\n')}
})();`;
}

const inlineJs = (code) => code.replace(/<\/script/gi, '<\\/script');
const inlineCss = (code) => code.replace(/<\/style/gi, '<\\/style');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const packed = packModules(['js/main.js', 'demo/demo.js']);
const oneBody = swapScripts(appBody, {
  setup: `<script>\n${inlineJs(read('demo/setup.js'))}\n</script>`,
  leaflet: `<script>\n${inlineJs(read('vendor/leaflet/leaflet.js'))}\n</script>`,
  main: `<script>\n${inlineJs(packed)}\n</script>`,
  demo: '',
});
const oneHead = html.slice(html.indexOf('<head>') + 6, html.indexOf('</head>'))
  .split('\n').filter((l) => /<meta (charset|name="viewport"|name="theme-color")/.test(l)).join('\n');
fs.writeFileSync(path.join(root, 'demo', 'knock-demo-standalone.html'), `<!doctype html>
<html lang="en">
<head>
${oneHead}
<title>Knock demo</title>
${guard.replace(`build ${dir}`, 'one-file demo')}
<style>
${inlineCss(read('vendor/leaflet/leaflet.css'))}
</style>
<style>
${inlineCss(read('styles.css'))}
</style>
<style>
${inlineCss(read('demo/demo.css'))}
</style>
</head>
<body>
${oneBody.trim()}
</body>
</html>
`);
console.log(`demo/knock-demo-standalone.html written (${Math.round(fs.statSync(path.join(root, 'demo', 'knock-demo-standalone.html')).size / 1024)} KB): double-click it to open the demo in any browser`);
