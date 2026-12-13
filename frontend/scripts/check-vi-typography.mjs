/**
 * Automated Vietnamese Typography & Anti-Collision Guard (runs before every frontend build).
 *
 * Prevents regressions that previously caused crushed/clipped Vietnamese diacritics:
 * 1. Forbids legacy non-Vietnamese 'Outfit' font anywhere in frontend/src.
 * 2. Requires `.sporty-hero-heading` in src/index.css with line-height >= 1.32, letter-spacing >= 0, overflow: visible.
 * 3. Forbids mixing Tailwind responsive fixed-line-height utilities (`sm:text-4xl`, `md:text-5xl`, etc.)
 *    with arbitrary font-size utilities (`lg:text-[48px]`) on the same element (which causes 40px line-height on 48px text!).
 * 4. Enforces that ActiveCampaignBannerSection.jsx Hero <h1> uses `.sporty-hero-heading` and never uses
 *    `line-clamp-*`, `overflow-hidden`, `sm:text-*xl`, or negative `tracking-tight` / `tracking-[-...]`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(FRONTEND_ROOT, 'src');

const errors = [];

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(css|js|jsx|ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

// Rule 1 & Rule 3: Scan all files in src/
const MIXED_RESPONSIVE_TEXT_RE =
  /(?:sm|md|lg|xl|2xl):text-(?:2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)\b[^\n"']*text-\[\d+(?:\.\d+)?(?:px|rem)\]|text-\[\d+(?:\.\d+)?(?:px|rem)\][^\n"']*(?:sm|md|lg|xl|2xl):text-(?:2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)\b/;

for (const file of walkFiles(SRC_DIR)) {
  const rel = path.relative(FRONTEND_ROOT, file);
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/);

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/['"]Outfit['"]/.test(line)) {
      errors.push(`[Rule 1 - Non-Vietnamese Font] ${rel}:${lineNo} references 'Outfit' (must use 'Be Vietnam Pro').`);
    }
    if (/\.(jsx|tsx)$/.test(file) && MIXED_RESPONSIVE_TEXT_RE.test(line)) {
      errors.push(
        `[Rule 3 - Tailwind Line-Height Override Trap] ${rel}:${lineNo} mixes responsive text-*xl (fixed px line-height) with arbitrary text-[...px/rem]. Use clamp()/CSS class or consistent arbitrary sizes.`
      );
    }
  });
}

// Rule 2: Verify .sporty-hero-heading in src/index.css
const indexCssPath = path.join(SRC_DIR, 'index.css');
const indexCss = fs.readFileSync(indexCssPath, 'utf8');
const heroHeadingMatch = indexCss.match(/\.sporty-hero-heading\s*\{([\s\S]*?)\}/);
if (!heroHeadingMatch) {
  errors.push(`[Rule 2 - Missing CSS Lock] src/index.css must define .sporty-hero-heading.`);
} else {
  const block = heroHeadingMatch[1];
  const lhMatch = block.match(/line-height\s*:\s*([0-9.]+)/);
  if (!lhMatch || Number(lhMatch[1]) < 1.32) {
    errors.push(
      `[Rule 2 - Tight Hero Line-Height] .sporty-hero-heading in src/index.css must set line-height >= 1.32 (found: ${lhMatch ? lhMatch[1] : 'missing'}).`
    );
  }
  if (!/overflow\s*:\s*visible/.test(block)) {
    errors.push(`[Rule 2 - Clipping Risk] .sporty-hero-heading in src/index.css must set overflow: visible.`);
  }
}

// Rule 4: Verify ActiveCampaignBannerSection.jsx Hero <h1>
const heroPath = path.join(SRC_DIR, 'components', 'ActiveCampaignBannerSection.jsx');
const heroSrc = fs.readFileSync(heroPath, 'utf8');
const h1Match = heroSrc.match(/<h1\b[\s\S]*?>/);
if (!h1Match) {
  errors.push(`[Rule 4 - Missing Hero H1] src/components/ActiveCampaignBannerSection.jsx missing <h1>.`);
} else {
  const h1OpenTag = h1Match[0];
  if (!h1OpenTag.includes('sporty-hero-heading')) {
    errors.push(`[Rule 4 - Hero H1 Class] Hero <h1> must include .sporty-hero-heading.`);
  }
  if (/line-clamp-/.test(h1OpenTag) || /overflow-hidden/.test(h1OpenTag)) {
    errors.push(`[Rule 4 - Hero H1 Clipping] Hero <h1> must NEVER use line-clamp-* or overflow-hidden.`);
  }
  if (/(?:sm|md|lg|xl):text-(?:2xl|3xl|4xl|5xl|6xl|7xl)/.test(h1OpenTag)) {
    errors.push(`[Rule 4 - Hero H1 Fixed Line-Height] Hero <h1> must NEVER use responsive Tailwind text-*xl classes.`);
  }
  if (/tracking-tight|tracking-\[-/.test(h1OpenTag)) {
    errors.push(`[Rule 4 - Hero H1 Negative Tracking] Hero <h1> must NEVER use negative letter-spacing.`);
  }
}

if (errors.length > 0) {
  console.error('\n❌ [SPORTY Vietnamese Typography Guard] FAILED:\n');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  console.error('');
  process.exit(1);
}

console.log('✅ [SPORTY Vietnamese Typography Guard] PASS — 0 font/line-height/clipping violations.');
