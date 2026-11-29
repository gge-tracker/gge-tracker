import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import subsetFont from 'subset-font';

const fontAwesome = 'node_modules/@fortawesome/fontawesome-free';
const output = 'src/generated/font-awesome';
const scanned = ['src/app', 'src/index.html'];
const fonts = ['fa-solid-900', 'fa-regular-400', 'fa-brands-400'];
const iconRule = /^((?:\.fa-[\da-z-]+,?)+){--fa:"([^"]+)"}$/;

// Font Awesome 7 writes a glyph as a hex escape ("\\30 "), an escaped character ("\\$") or the character itself.
function codepointOf(value) {
  const hex = value.match(/^\\([\da-f]{1,6}) ?$/i);
  if (hex) return Number.parseInt(hex[1], 16);
  const character = value.startsWith('\\') ? value.slice(1) : value;
  return [...character].length === 1 ? character.codePointAt(0) : null;
}

function sourceFiles(entry) {
  if (!readdirSync(path.dirname(entry)).includes(path.basename(entry))) return [];
  if (entry.endsWith('.html') || entry.endsWith('.ts')) return [entry];
  return readdirSync(entry, { withFileTypes: true }).flatMap((child) =>
    child.isDirectory() || /\.(html|ts)$/.test(child.name) ? sourceFiles(path.join(entry, child.name)) : [],
  );
}

function usedClasses() {
  const used = new Set();
  for (const file of scanned.flatMap(sourceFiles)) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\bfa-[\da-z-]+/g)) used.add(`.${match[0]}`);
  }
  return used;
}

function topLevelRules(css) {
  const rules = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < css.length; index++) {
    if (css[index] === '{') depth++;
    if (css[index] === '}' && --depth === 0) {
      rules.push(css.slice(start, index + 1));
      start = index + 1;
    }
  }
  return rules;
}

function keptFontFamilies(banner) {
  const major = banner.match(/Font Awesome Free (\d+)\./)[1];
  return new Set([`"Font Awesome ${major} Free"`, `"Font Awesome ${major} Brands"`]);
}

function keptFontFace(rule, families) {
  const family = rule.match(/font-family:("[^"]+")/)?.[1];
  if (!families.has(family)) return null;
  return rule.replace(/src:url\(\.\.\/webfonts\/([\da-z-]+)\.woff2\)[^;}]*/, 'src:url(./$1.woff2) format("woff2")');
}

const used = usedClasses();
const css = readFileSync(`${fontAwesome}/css/all.min.css`, 'utf8');
const banner = css.slice(0, css.indexOf('*/') + 2);
const families = keptFontFamilies(banner);
const codepoints = new Set();
const kept = [];
for (const rule of topLevelRules(css.slice(banner.length)).map((r) => r.trim())) {
  const icon = rule.match(iconRule);
  const codepoint = icon ? codepointOf(icon[2]) : null;
  if (codepoint !== null) {
    const selectors = icon[1].split(',').filter((selector) => used.has(selector));
    if (selectors.length === 0) continue;
    codepoints.add(codepoint);
    kept.push(`${selectors.join(',')}{--fa:"${icon[2]}"}`);
  } else if (rule.startsWith('@font-face')) {
    const fontFace = keptFontFace(rule, families);
    if (fontFace) kept.push(fontFace);
  } else {
    kept.push(rule);
  }
}

mkdirSync(output, { recursive: true });
writeFileSync(`${output}/font-awesome.css`, `${banner}\n${kept.join('')}\n`);
const text = String.fromCodePoint(...codepoints);
let before = 0;
let after = 0;
for (const font of fonts) {
  const original = readFileSync(`${fontAwesome}/webfonts/${font}.woff2`);
  const subset = await subsetFont(original, text, { targetFormat: 'woff2' });
  writeFileSync(`${output}/${font}.woff2`, subset);
  before += original.length;
  after += subset.length;
}
console.log(
  `font-awesome: ${codepoints.size} icons, fonts ${Math.round(before / 1024)} KB -> ${Math.round(after / 1024)} KB`,
);
