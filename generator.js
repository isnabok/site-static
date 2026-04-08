// generator.js
// Static site generator with:
// - template folders: /templates/template1, /templates/template2, ...
// - template selection from site.json
// - optional CLI override
//
// Install:
//   npm i nunjucks fs-extra slugify
//
// Run:
//   node generator.js
//   node generator.js template2
//   node generator.js --template=template2

const path = require('path');
const crypto = require('crypto');
const fs = require('fs-extra');
const nunjucks = require('nunjucks');
const slugify = require('slugify');

const ROOT = __dirname;
const INPUT_DIR = path.join(ROOT, 'content');
const TEMPLATES_ROOT = path.join(ROOT, 'templates');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');

function hash(input, len = 6) {
  return crypto.createHash('md5').update(String(input)).digest('hex').slice(0, len);
}

function safeSlug(value) {
  return slugify(String(value || ''), {
    lower: true,
    strict: true,
    trim: true,
  });
}

function createSeededRandom(seed) {
  let h = 2166136261;

  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
  }

  return function rand() {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rand, items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('pick() requires a non-empty array');
  }
  return items[Math.floor(rand() * items.length)];
}

function shuffleWithSeed(arr, rand) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function parseCliTemplateArg() {
  const args = process.argv.slice(2);

  for (const arg of args) {
    if (arg.startsWith('--template=')) {
      return arg.split('=')[1]?.trim() || null;
    }
  }

  const firstPlainArg = args.find((arg) => !arg.startsWith('--'));
  return firstPlainArg || null;
}

async function loadRawInput() {
  const inputFile = path.join(INPUT_DIR, 'site.json');
  const exists = await fs.pathExists(inputFile);

  if (!exists) {
    throw new Error(`Missing input file: ${inputFile}`);
  }

  const raw = await fs.readJson(inputFile);

  if (!raw.site || !Array.isArray(raw.pages)) {
    throw new Error('Input JSON must contain { site, pages[] }');
  }

  return raw;
}

function normalizeSite(rawSite, templateName) {
  return {
    name: rawSite.name || 'Demo site',
    brandName: rawSite.brandName || rawSite.name || 'Brand',
    domain: rawSite.domain || '',
    url: rawSite.url || '',
    language: rawSite.language || 'en',
    country: rawSite.country || '',
    theme: rawSite.theme || {},
    footerText: rawSite.footerText || '',
    navigation: Array.isArray(rawSite.navigation) ? rawSite.navigation : [],
    template: templateName,
  };
}

function normalizeBlock(block) {
  if (!block || typeof block !== 'object') {
    return { type: 'unknown' };
  }

  return {
    ...block,
    type: String(block.type || 'unknown').toLowerCase(),
  };
}

function normalizePage(page, site) {
  const slug = page.slug === '/' ? '/' : safeSlug(page.slug || page.title || 'page');
  const seedBase = `${site.domain || 'site'}|${site.language || 'en'}|${site.template}|${slug}`;
  const rand = createSeededRandom(seedBase);

  const inputBlocks = Array.isArray(page.blocks) ? page.blocks.map(normalizeBlock) : [];

  const heroBlocks = inputBlocks.filter((b) => b.type === 'hero');
  const ctaBlocks = inputBlocks.filter((b) => b.type === 'cta');
  const flexibleBlocks = inputBlocks.filter((b) => b.type !== 'hero' && b.type !== 'cta');

  const blocks = [
    ...heroBlocks,
    ...shuffleWithSeed(flexibleBlocks, rand),
    ...ctaBlocks,
  ];

  return {
    ...page,
    slug,
    urlPath: slug === '/' ? '/' : `/${slug}/`,
    seo: {
      title: page.seo?.title || page.title || 'Untitled page',
      description: page.seo?.description || '',
      canonical: page.seo?.canonical || '',
      robots: page.seo?.robots || 'index,follow',
    },
    blocks,
  };
}

function createClassSystem(site, page) {
  const seedBase = `${site.domain || 'site'}|${site.language || 'en'}|${site.template}|${page.slug}`;
  const rand = createSeededRandom(seedBase);

  function cls(name) {
    const safeName = String(name).replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
    return `${safeName} _${hash(`${seedBase}:${name}`, 5)}_${hash(`${name}:${seedBase}`, 5)}`;
  }

  return {
    seedBase,
    rand,
    cls,
    variants: {
      header: pick(rand, ['header-a', 'header-b']),
      footer: pick(rand, ['footer-a', 'footer-b']),
      hero: pick(rand, ['hero-a', 'hero-b', 'hero-c']),
      article: pick(rand, ['article-a', 'article-b']),
      faq: pick(rand, ['faq-a', 'faq-b']),
      button: pick(rand, ['btn-a', 'btn-b', 'btn-c']),
    },
  };
}

function createNunjucksEnv(templatesDir) {
  return nunjucks.configure(templatesDir, {
    autoescape: true,
    noCache: true,
    watch: false,
  });
}

async function cleanDist() {
  await fs.remove(DIST_DIR);
  await fs.ensureDir(DIST_DIR);
}

async function copySharedPublicAssets() {
  const exists = await fs.pathExists(PUBLIC_DIR);
  if (!exists) return;
  await fs.copy(PUBLIC_DIR, DIST_DIR, { overwrite: true });
}

async function copyTemplatePublicAssets(templateName) {
  const templatePublicDir = path.join(TEMPLATES_ROOT, templateName, 'public');
  const exists = await fs.pathExists(templatePublicDir);
  if (!exists) return;
  await fs.copy(templatePublicDir, DIST_DIR, { overwrite: true });
}

function renderBlock(env, templatesDir, block, footprint, index) {
  const partialName = `blocks/${block.type}.njk`;
  const partialPath = path.join(templatesDir, partialName);

  if (!fs.existsSync(partialPath)) {
    return `\n<!-- Missing block template: ${partialName} -->\n`;
  }

  return env.render(partialName, {
    block,
    footprint,
    index,
  });
}

function renderPage(env, templatesDir, site, page) {
  const pageTemplatePath = path.join(templatesDir, 'page.njk');

  if (!fs.existsSync(pageTemplatePath)) {
    throw new Error(`Missing page template: ${pageTemplatePath}`);
  }

  const footprint = createClassSystem(site, page);
  const blocksHtml = page.blocks
    .map((block, index) => renderBlock(env, templatesDir, block, footprint, index))
    .join('\n');

  return env.render('page.njk', {
    site,
    page,
    blocksHtml,
    footprint,
  });
}

async function writePage(page, html) {
  const dir = page.slug === '/' ? DIST_DIR : path.join(DIST_DIR, page.slug);
  await fs.ensureDir(dir);
  await fs.writeFile(path.join(dir, 'index.html'), html, 'utf8');
}

function buildSitemap(site, pages) {
  if (!site.url) return '';

  const urls = pages
    .map((page) => {
      const loc = new URL(page.urlPath, site.url).toString();
      return `  <url><loc>${loc}</loc></url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`;
}

async function writeSitemap(site, pages) {
  const xml = buildSitemap(site, pages);
  if (!xml) return;
  await fs.writeFile(path.join(DIST_DIR, 'sitemap.xml'), xml, 'utf8');
}

function buildRobots(site) {
  const sitemapUrl = site.url ? new URL('/sitemap.xml', site.url).toString() : '';
  return `User-agent: *
Allow: /
${sitemapUrl ? `Sitemap: ${sitemapUrl}` : ''}
`;
}

async function writeRobots(site) {
  await fs.writeFile(path.join(DIST_DIR, 'robots.txt'), buildRobots(site), 'utf8');
}

async function resolveTemplate(raw) {
  const cliTemplate = parseCliTemplateArg();
  const jsonTemplate = raw.site?.template ? String(raw.site.template).trim() : '';
  const templateName = cliTemplate || jsonTemplate || 'template1';

  const templatesDir = path.join(TEMPLATES_ROOT, templateName);
  const exists = await fs.pathExists(templatesDir);

  if (!exists) {
    throw new Error(`Template folder not found: ${templatesDir}`);
  }

  return { templateName, templatesDir };
}

async function loadInput() {
  const raw = await loadRawInput();
  const { templateName, templatesDir } = await resolveTemplate(raw);

  const site = normalizeSite(raw.site, templateName);
  const pages = raw.pages.map((page) => normalizePage(page, site));

  return {
    site,
    pages,
    templateName,
    templatesDir,
  };
}

async function generate() {
  console.log('Loading content...');
  const { site, pages, templateName, templatesDir } = await loadInput();

  console.log(`Using template: ${templateName}`);
  console.log(`Template dir: ${templatesDir}`);

  const env = createNunjucksEnv(templatesDir);

  console.log('Cleaning dist...');
  await cleanDist();

  console.log('Copying shared public assets...');
  await copySharedPublicAssets();

  console.log('Copying template public assets...');
  await copyTemplatePublicAssets(templateName);

  console.log(`Generating ${pages.length} page(s)...`);
  for (const page of pages) {
    const html = renderPage(env, templatesDir, site, page);
    await writePage(page, html);
    console.log(`✓ ${page.urlPath}`);
  }

  console.log('Writing sitemap.xml...');
  await writeSitemap(site, pages);

  console.log('Writing robots.txt...');
  await writeRobots(site);

  console.log('Done. Output:', DIST_DIR);
}

generate().catch((error) => {
  console.error('Build failed:', error);
  process.exit(1);
});