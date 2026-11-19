import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { designFontFamilies, designFontRoles, fontFamiliesFor, titleWebFontFamilies } from '../src/data/typography.ts';

const roles = designFontRoles.flatMap(({ roles }) => roles);
const supported = new Set(roles.map(({ id }) => id));
assert.equal(supported.size, roles.length, 'Each typography role has a unique name.');
const families = new Set(designFontFamilies.flatMap(({ fonts }) => fonts.map(([id]) => id)));
for (const { fonts } of titleWebFontFamilies) {
  for (const [id] of fonts) {
    assert.ok(!families.has(id), id + ' is unique across the font catalogue.');
    families.add(id);
    const asset = join('public', 'fonts', 'city-title', id);
    assert.equal(readFileSync(asset + '.woff2').subarray(0, 4).toString(), 'wOF2');
    assert.match(readFileSync(asset + '.OFL.txt', 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/i);
  }
}
for (const role of roles) {
  assert.equal(fontFamiliesFor(role).some(({ label }) => label === titleWebFontFamilies[0].label), 'glyph' in role);
}
const root = readFileSync(join('src', 'styles', 'world.css'), 'utf8');
const used = new Set();
for (const { id, defaultFamily } of roles) {
  assert.ok(families.has(defaultFamily), id + ' has a listed default family.');
  assert.ok(root.includes('--font-' + id + ':'), id + ' has a shared font token.');
}
for (const path of readdirSync('src', { recursive: true }).filter((file) => /\.(css|astro)$/.test(file))) {
  const code = readFileSync(join('src', path), 'utf8');
  const styles = path.endsWith('.css') ? [code] : [...code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  for (const style of styles) {
    for (const [, declaration] of style.matchAll(/(?:^|[{;]\s*)font(?:-family)?:\s*([^;}\n]+)/gm)) {
      if (/^inherit\s*$/.test(declaration)) continue;
      const token = /var\(--(?:font-([a-z-]+)|(mono))\)/.exec(declaration);
      const role = token?.[1] ?? (token?.[2] === 'mono' ? 'monospace' : '');
      assert.ok(supported.has(role), path + ' uses a selectable family for ' + declaration);
      used.add(role);
    }
  }
}
for (const { id } of roles) {
  if (id !== 'chinese') assert.ok(used.has(id), id + ' styles a real part of the site.');
}
assert.ok(root.includes('var(--font-chinese)'));
console.log('Typography tests passed: ' + roles.length + ' design roles and shared CSS font assignments.');
