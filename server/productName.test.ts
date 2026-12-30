/** @jest-environment node */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');

/** History, and what the old name still means: the light itself, and the Cast channel. */
const NOT_CHECKED = /^(CHANGELOG\.md|docs\/archive\/|docs\/production-move\.md|docs\/moving-to-norsona\.md|AGENTS\.md|docs\/Aurora genre|server\/database\/(index|schemaMigrations)\.ts|server\/config\/formerNames|server\/productName\.test\.ts)/;
const THE_LIGHT = /Coming from Aurora 1\.0\.0|from Aurora to Norsona|docs\/Aurora genre and style redesign|Aurora (bloom|covers?|fill|spectrum|effect)\b|Aurora-spectrum/g;

it('calls the product Norsona everywhere', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT }).toString().split('\0').filter(Boolean);
  const found = files.filter((file) => !NOT_CHECKED.test(file) && /\.(tsx?|m?js|json|html|md|mdx|css|ya?ml|kt|xml|py|sh)$/.test(file))
    .flatMap((file) => {
      const full = path.join(ROOT, file);
      if (!fs.existsSync(full)) return [];
      return fs.readFileSync(full, 'utf8').split('\n').flatMap((line, index) =>
        /\bAurora\b|NorthernLights/.test(line.replace(THE_LIGHT, '')) ? [`${file}:${index + 1}: ${line.trim().slice(0, 120)}`] : []);
    });
  expect(found).toEqual([]);
});
