'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const errors = [];
const checks = [];

function pass(msg) {
  checks.push(msg);
}

function fail(msg) {
  errors.push(msg);
}

function existsExactCase(targetPath) {
  const rel = path.relative(ROOT, targetPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = ROOT;
  for (const part of parts) {
    if (!fs.existsSync(cur)) return false;
    const entries = fs.readdirSync(cur);
    if (!entries.includes(part)) return false;
    cur = path.join(cur, part);
  }
  return fs.existsSync(cur);
}

function readUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(dirRel, predicate) {
  const out = [];
  const start = path.join(ROOT, dirRel);
  if (!fs.existsSync(start)) return out;
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', '.git', 'tools'].includes(entry.name)) continue;
        visit(full);
      } else if (!predicate || predicate(full)) {
        out.push(full);
      }
    }
  };
  visit(start);
  return out;
}

function checkJsSyntax(code, label) {
  const tmpFile = path.join(
    os.tmpdir(),
    `cognition-syntax-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`
  );
  try {
    fs.writeFileSync(tmpFile, code, 'utf8');
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
  } catch (err) {
    const stderr = err.stderr ? err.stderr.toString('utf8').trim() : err.message;
    fail(`JS syntax error in ${label}: ${stderr}`);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  }
}

function extractBlock(content, openPattern, closeTag) {
  const re = new RegExp(`<${openPattern}\\b[^>]*>([\\s\\S]*?)<\\/${closeTag}>`, 'g');
  const matches = [];
  let m;
  while ((m = re.exec(content)) !== null) {
    matches.push(m[1]);
  }
  return matches;
}

function checkStyleCompliance(cssText, fileLabel, fileAbsPath) {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const forbidden = [
    { re: /position\s*:\s*sticky\b/i, msg: 'position: sticky is unsupported' },
    { re: /\bword-break\s*:/i, msg: 'word-break is unsupported' },
    { re: /\bfont-variant\s*:/i, msg: 'font-variant is unsupported' },
    { re: /\banimation-play-state\s*:/i, msg: 'animation-play-state is unsupported' },
    { re: /\bperspective\s*:/i, msg: 'perspective is unsupported' },
    {
      re: /\b(rotateX|rotateY|rotateZ|translateZ|translate3d|scale3d|matrix3d)\s*\(/i,
      msg: '3D transform is unsupported',
    },
    {
      re: /calc\(\s*[^)]*%\s*[+-]\s*[^)]*(px|vh|vw|em|rem)\b|calc\(\s*[^)]*(px|vh|vw|em|rem)\s*[+-]\s*[^)]*%/i,
      msg: 'cross-unit calc(% +/- px) is unsupported',
    },
    { re: /::placeholder|::-webkit-scrollbar/i, msg: 'browser pseudo-element is unsupported' },
    { re: /:not\s*\(/i, msg: ':not() selector is outside confirmed WXSS subset' },
  ];

  for (const rule of forbidden) {
    if (rule.re.test(stripped)) {
      fail(`WXSS violation in ${fileLabel}: ${rule.msg}`);
    }
  }

  // Verify @import is not used in .ink files (real-device AIUI runtime requires inline styles)
  const importRe = /@import\s+['"]([^'"]+)['"]\s*;/g;
  let im;
  while ((im = importRe.exec(stripped)) !== null) {
    if (fileLabel.endsWith('.ink')) {
      fail(`Avoid @import "${im[1]}" inside ${fileLabel}; inline styles directly in <style>`);
    }
    const rawTarget = im[1];
    const resolved = rawTarget.startsWith('/')
      ? path.join(ROOT, rawTarget.slice(1))
      : path.resolve(path.dirname(fileAbsPath), rawTarget);
    if (!existsExactCase(resolved)) {
      fail(`Missing or case-mismatched @import "${rawTarget}" in ${fileLabel}`);
    }
  }
}

function checkImportsAndAssets(codeText, fileLabel, fileAbsPath) {
  const importRe = /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(codeText)) !== null) {
    const spec = m[1];
    if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
      const resolved = spec.startsWith('/')
        ? path.join(ROOT, spec.slice(1))
        : path.resolve(path.dirname(fileAbsPath), spec);
      if (!existsExactCase(resolved)) {
        fail(`Broken or case-mismatched module import "${spec}" in ${fileLabel}`);
      }
    }
  }

  // Verify packaged /assets/... string references exist with exact case
  const assetRe = /['"](\/assets\/[^'"]+)['"]/g;
  let am;
  while ((am = assetRe.exec(codeText)) !== null) {
    const assetRel = am[1].slice(1);
    const assetAbs = path.join(ROOT, assetRel);
    if (!existsExactCase(assetAbs)) {
      fail(`Missing or case-mismatched asset "${am[1]}" referenced in ${fileLabel}`);
    }
  }
}

function checkForbiddenRuntimePatterns(codeText, fileLabel) {
  const stripped = codeText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  if (/\b(App|Page|Widget|Component)\s*\(/.test(stripped)) {
    fail(`Forbidden legacy registration call (App/Page/Widget/Component) in ${fileLabel}`);
  }
  if (/speechSynthesis\s*\.\s*speak\s*\(/.test(stripped)) {
    fail(`Forbidden speechSynthesis.speak() call in ${fileLabel}`);
  }
  if (/window\s*\.\s*open\s*\([^)]*pages\//.test(stripped)) {
    fail(`Forbidden window.open() targeting a Page in ${fileLabel}`);
  }
  if (/(上键|下键|返回键|按键兜底)/.test(stripped)) {
    fail(`Forbidden non-glasses button wording ("上键/下键/返回键/按键兜底") in ${fileLabel}`);
  }
}

function checkTemplateHandlers(templateText, setupCode, isComponent, fileLabel) {
  if (/\bwx:(if|elif|else|for|key)\b/.test(templateText)) {
    fail(`Forbidden WeChat directive (wx:*) in ${fileLabel}; use ink:*`);
  }
  if (/\bonclick\s*=/.test(templateText)) {
    fail(`Forbidden DOM onclick attribute in ${fileLabel}; use bindtap`);
  }
  // Reject color emoji in UI copy
  if (/[\u{1F300}-\u{1FAFF}]/u.test(templateText)) {
    fail(`Color emoji detected in UI template ${fileLabel}`);
  }
  // Reject non-glasses physical button wording in templates
  const forbiddenWording = /(上键|下键|返回键|按键兜底)/;
  if (forbiddenWording.test(templateText)) {
    fail(`Forbidden non-glasses button wording ("上键/下键/返回键/按键兜底") in ${fileLabel}`);
  }

  const handlerRe = /\b(?:bind|catch)[a-zA-Z0-9_-]+\s*=\s*["']([a-zA-Z0-9_$]+)["']/g;
  let hm;
  while ((hm = handlerRe.exec(templateText)) !== null) {
    const fnName = hm[1];
    const methodDefRe = new RegExp(`(?:^|[,{\\s])(?:async\\s+)?${fnName}\\s*\\(`);
    const propDefRe = new RegExp(`(?:^|[,{\\s])${fnName}\\s*:\\s*(?:async\\s+)?(?:function|\\()`);
    if (!methodDefRe.test(setupCode) && !propDefRe.test(setupCode)) {
      fail(`Template handler "${fnName}" not found in <script setup> of ${fileLabel}`);
    }
    if (isComponent && !/methods\s*:\s*\{/.test(setupCode)) {
      fail(`Component ${fileLabel} binds "${fnName}" but lacks methods: { ... }`);
    }
  }

  // Ensure custom component tags use kebab-case attributes
  const customTagRe = /<(game-intro|game-result)\b([^>]*)>/g;
  let cm;
  while ((cm = customTagRe.exec(templateText)) !== null) {
    const attrs = cm[2];
    const attrNameRe = /\s([a-zA-Z0-9_:-]+)\s*=/g;
    let am;
    while ((am = attrNameRe.exec(attrs)) !== null) {
      const attrName = am[1];
      if (/[A-Z]/.test(attrName)) {
        fail(`Custom component <${cm[1]}> in ${fileLabel} uses camelCase attribute "${attrName}"; use kebab-case`);
      }
    }
  }

  // Verify root identifiers in {{...}} bindings exist in data/properties or ink:for scope
  const declaredKeys = new Set(['item', 'index', 'true', 'false', 'null', 'undefined']);
  const blockKey = isComponent ? 'properties' : 'data';
  const blockMatch = setupCode.match(new RegExp(`${blockKey}\\s*:\\s*\\{`));
  if (blockMatch) {
    let depth = 1;
    let idx = blockMatch.index + blockMatch[0].length;
    let blockBody = '';
    while (idx < setupCode.length && depth > 0) {
      const ch = setupCode[idx];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      if (depth > 0) blockBody += ch;
      idx += 1;
    }
    // Extract top-level keys inside data: { ... } or properties: { ... }
    let d = 0;
    let token = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < blockBody.length; i += 1) {
      const ch = blockBody[i];
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      if (inSingle || inDouble) continue;
      if (ch === '{' || ch === '[' || ch === '(') {
        d += 1;
        token = '';
        continue;
      }
      if (ch === '}' || ch === ']' || ch === ')') {
        d -= 1;
        token = '';
        continue;
      }
      if (d === 0) {
        if (ch === ':') {
          const clean = token.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
          const keyMatch = clean.match(/([a-zA-Z_$][a-zA-Z0-9_$]*)$/);
          if (keyMatch) declaredKeys.add(keyMatch[1]);
          token = '';
        } else if (ch === ',') {
          token = '';
        } else {
          token += ch;
        }
      }
    }
  }

  const exprRe = /\{\{([\s\S]*?)\}\}/g;
  let em;
  while ((em = exprRe.exec(templateText)) !== null) {
    const expr = em[1].replace(/'[^']*'|"[^"]*"/g, ' ');
    const identRe = /(?<![.\w$])([a-zA-Z_$][a-zA-Z0-9_$]*)/g;
    let idm;
    while ((idm = identRe.exec(expr)) !== null) {
      const ident = idm[1];
      if (!declaredKeys.has(ident)) {
        fail(`Template binding "{{${em[1].trim()}}}" in ${fileLabel} references undeclared key "${ident}"`);
      }
    }
  }
}

function validateWavFile(absPath) {
  const buf = fs.readFileSync(absPath);
  const rel = path.relative(ROOT, absPath);
  if (buf.length < 1000) {
    fail(`Audio asset too small (${buf.length} bytes): ${rel}`);
    return;
  }
  const riff = buf.toString('ascii', 0, 4);
  const wave = buf.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    fail(`Invalid RIFF/WAVE header in ${rel}`);
  }
}

// 1. Required root files
for (const reqFile of ['AGENTS.md', 'app.json', 'app.js', '.aixignore', 'styles/theme.wxss']) {
  if (!existsExactCase(path.join(ROOT, reqFile))) {
    fail(`Missing required root file: ${reqFile}`);
  }
}
pass('Required root files verified');

// 2. .aixignore checks
if (existsExactCase(path.join(ROOT, '.aixignore'))) {
  const ignoreLines = readUtf8('.aixignore')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!ignoreLines.includes('PROJECT_PLAN.md')) {
    fail('.aixignore must exclude PROJECT_PLAN.md');
  }
  if (!ignoreLines.includes('tools/')) {
    fail('.aixignore must exclude tools/');
  }
  if (ignoreLines.includes('*.md') || ignoreLines.includes('AGENTS.md')) {
    fail('.aixignore must NOT exclude AGENTS.md (avoid blanket *.md)');
  }
  pass('.aixignore exclusions verified');
}

// 3. app.json contract
let appJson = null;
try {
  appJson = JSON.parse(readUtf8('app.json'));
} catch (err) {
  fail(`app.json is not valid JSON: ${err.message}`);
}

if (appJson) {
  if ('workers' in appJson) {
    fail('app.json contains removed "workers" field');
  }
  if (!Array.isArray(appJson.pages) || appJson.pages.length === 0) {
    fail('app.json.pages must be a non-empty array');
  } else {
    if (appJson.pages[0] !== 'pages/home/index') {
      fail(`app.json.pages[0] must be "pages/home/index", got "${appJson.pages[0]}"`);
    }
    for (const route of appJson.pages) {
      const inkPath = path.join(ROOT, `${route}.ink`);
      const hasInk = existsExactCase(inkPath);
      const multiExts = ['.json', '.wxml', '.wxss', '.js'].filter((ext) =>
        existsExactCase(path.join(ROOT, `${route}${ext}`))
      );
      if (!hasInk && multiExts.length !== 4) {
        fail(`Page route "${route}" does not resolve to a valid .ink or 4-file Page`);
      }
      if (hasInk && multiExts.length > 0) {
        fail(`Page route "${route}" mixes .ink and multi-file Page files (${multiExts.join(', ')})`);
      }
    }
  }
  if (
    !Array.isArray(appJson.permissions) ||
    appJson.permissions.length !== 1 ||
    appJson.permissions[0] !== 'RECORD_AUDIO'
  ) {
    fail(
      `app.json.permissions must be strictly ["RECORD_AUDIO"], got ${JSON.stringify(
        appJson.permissions
      )}`
    );
  }
  pass('app.json schema, routes, and minimal permissions verified');
}

// 4. Validate app.js and all modules/*.js
const jsFiles = [path.join(ROOT, 'app.js'), ...walkFiles('modules', (f) => f.endsWith('.js'))];
for (const absPath of jsFiles) {
  if (!fs.existsSync(absPath)) continue;
  const rel = path.relative(ROOT, absPath);
  const code = fs.readFileSync(absPath, 'utf8');
  checkJsSyntax(code, rel);
  checkImportsAndAssets(code, rel, absPath);
  checkForbiddenRuntimePatterns(code, rel);
  if (rel === 'app.js' && !/export\s+default\s+\{/.test(code)) {
    fail('app.js must use export default { ... }');
  }
}
pass(`Syntax, imports, and rules verified for ${jsFiles.length} JS files`);

// 5. Validate styles/theme.wxss
if (existsExactCase(path.join(ROOT, 'styles/theme.wxss'))) {
  checkStyleCompliance(
    readUtf8('styles/theme.wxss'),
    'styles/theme.wxss',
    path.join(ROOT, 'styles/theme.wxss')
  );
  pass('styles/theme.wxss WXSS compliance verified');
}

// 6. Validate all .ink files (pages + components)
const inkFiles = [
  ...walkFiles('pages', (f) => f.endsWith('.ink')),
  ...walkFiles('components', (f) => f.endsWith('.ink')),
];

for (const absPath of inkFiles) {
  const rel = path.relative(ROOT, absPath);
  const content = fs.readFileSync(absPath, 'utf8');
  const isComponentPath = rel.startsWith(`components${path.sep}`);

  const defs = extractBlock(content, 'script\\s+def', 'script');
  const setups = extractBlock(content, 'script\\s+setup', 'script');
  const pages = extractBlock(content, 'page', 'page');
  const widgets = extractBlock(content, 'widget', 'widget');
  const templates = extractBlock(content, 'template', 'template');
  const styles = extractBlock(content, 'style', 'style');

  if (defs.length !== 1) fail(`${rel} must contain exactly one <script def> block`);
  if (setups.length !== 1) fail(`${rel} must contain exactly one <script setup> block`);
  if (styles.length !== 1) fail(`${rel} must contain exactly one <style> block`);

  let defJson = null;
  if (defs.length === 1) {
    try {
      defJson = JSON.parse(defs[0]);
    } catch (err) {
      fail(`Invalid JSON in <script def> of ${rel}: ${err.message}`);
    }
  }

  const isComponent = Boolean(defJson?.component === true);
  if (isComponentPath) {
    if (!isComponent) fail(`Component ${rel} must declare "component": true in <script def>`);
    if (templates.length !== 1 || pages.length !== 0 || widgets.length !== 0) {
      fail(`Component ${rel} must have exactly one <template> root (no <page>/<widget>)`);
    }
  } else {
    if (pages.length !== 1 || widgets.length !== 0 || templates.length !== 0) {
      fail(`Page ${rel} must have exactly one <page> root (no <widget>/<template>)`);
    }
  }

  if (defJson?.usingComponents) {
    for (const [tag, target] of Object.entries(defJson.usingComponents)) {
      if (!target.endsWith('/index')) {
        fail(`usingComponents["${tag}"] in ${rel} must explicitly include "/index" (got "${target}")`);
      }
      const compAbs = target.startsWith('/')
        ? path.join(ROOT, `${target.slice(1)}.ink`)
        : path.resolve(path.dirname(absPath), `${target}.ink`);
      if (!existsExactCase(compAbs)) {
        fail(`usingComponents["${tag}"] -> "${target}" in ${rel} does not resolve to an .ink file`);
      }
    }
  }

  if (setups.length === 1) {
    const setupCode = setups[0];
    checkJsSyntax(setupCode, `${rel} <script setup>`);
    if (!/export\s+default\s+\{/.test(setupCode)) {
      fail(`<script setup> in ${rel} must use export default { ... }`);
    }
    checkImportsAndAssets(setupCode, rel, absPath);
    checkForbiddenRuntimePatterns(setupCode, rel);

    const uiMarkup = isComponent ? templates[0] || '' : pages[0] || '';
    checkTemplateHandlers(uiMarkup, setupCode, isComponent, rel);
  }

  if (styles.length === 1) {
    checkStyleCompliance(styles[0], rel, absPath);
  }

  // Page-specific product redline checks
  if (rel === path.join('pages', 'song', 'index.ink')) {
    const setupStripped = (setups[0] || '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    if (/\benableWorldAwareness\s*\(/.test(setupStripped)) {
      fail('pages/song/index.ink must NOT call enableWorldAwareness()');
    }
    if (!/<timed-text\b/.test(content)) {
      fail('pages/song/index.ink must use <timed-text> to highlight matched keyword in feedback');
    }
  }
}
pass(`Validated ${inkFiles.length} .ink Pages and Components`);

// 7. Validate all WAV assets
const wavFiles = walkFiles('assets', (f) => f.endsWith('.wav'));
if (wavFiles.length === 0) {
  fail('No WAV audio assets found under assets/');
} else {
  for (const wav of wavFiles) {
    validateWavFile(wav);
  }
  pass(`Validated ${wavFiles.length} RIFF/WAVE audio assets`);
}

// 8. Simulate AIX package manifest using .aixignore
{
  const ignorePatterns = readUtf8('.aixignore')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const isIgnored = (relPosix) => {
    for (const pat of ignorePatterns) {
      if (pat.endsWith('/')) {
        const prefix = pat.slice(0, -1);
        if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) return true;
      } else if (pat.startsWith('*.')) {
        if (relPosix.endsWith(pat.slice(1))) return true;
      } else if (relPosix === pat || path.posix.basename(relPosix) === pat) {
        return true;
      }
    }
    return false;
  };

  const allFiles = [];
  const collectAll = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relPosix = path.relative(ROOT, full).split(path.sep).join('/');
      if (isIgnored(relPosix)) continue;
      if (entry.isDirectory()) collectAll(full);
      else allFiles.push(relPosix);
    }
  };
  collectAll(ROOT);

  for (const mustInclude of [
    'AGENTS.md',
    'app.json',
    'app.js',
    'styles/theme.wxss',
    'pages/home/index.ink',
    'pages/attention/index.ink',
    'pages/memory/index.ink',
    'pages/direction/index.ink',
    'pages/song/index.ink',
  ]) {
    if (!allFiles.includes(mustInclude)) {
      fail(`Package manifest missing required file: ${mustInclude}`);
    }
  }
  if (allFiles.some((f) => f === 'PROJECT_PLAN.md' || f.startsWith('tools/'))) {
    fail('Package manifest accidentally includes PROJECT_PLAN.md or tools/');
  }
  pass(`Simulated AIX package manifest verified (${allFiles.length} packaged runtime files)`);
}

if (errors.length > 0) {
  console.error(`\n[VALIDATE FAILED] ${errors.length} issue(s) found:\n`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
} else {
  console.log('[VALIDATE PASSED]');
  for (const item of checks) {
    console.log(`  ✓ ${item}`);
  }
}
