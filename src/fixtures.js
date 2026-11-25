// Fictional report factory: "Helio-Cell 7" is a made-up home battery; every host ends in .example.
// Output is RAW (untrusted-shaped) data; the app always runs it through normalise().
const HOSTS = ['volt-ledger', 'gridnotes', 'homewatt', 'kilowatt-review', 'solarhearth', 'cellbench', 'ampere-guide', 'storeright', 'terrawatt-news', 'powerpages', 'stackhouse', 'lumen-lab', 'ohmwise'];
const TITLES = ['Helio-Cell 7 buyer guide', 'Lab report: Helio-Cell 7 efficiency', 'Installer notes on the Helio-Cell 7', 'Warranty terms explained', 'Price tracker: home batteries', 'Owner survey results', 'Standards body listing', 'Retailer listing', 'Long-term capacity test', 'Grid-tied storage overview'];
const TIERS = ['primary', 'authoritative', 'secondary', 'unclassified', 'secondary', 'unclassified'];

export const makeSources = (n) => Array.from({ length: n }, (_, i) => ({
  id: `s${i + 1}`, url: `https:${'//'}${HOSTS[i % HOSTS.length]}${i >= HOSTS.length ? i : ''}.example/helio-cell-7/${i + 1}`,
  title: `${TITLES[i % TITLES.length]}${i >= TITLES.length ? ` (${i + 1})` : ''}`, publisher: HOSTS[i % HOSTS.length],
  host: `${HOSTS[i % HOSTS.length]}${i >= HOSTS.length ? i : ''}.example`, accessedAt: '2026-11-24T10:00:00.000Z',
  pageAge: i % 4 === 3 ? null : `${(i % 11) + 1} ${(i % 11) + 1 === 1 ? 'month' : 'months'} ago`, tier: TIERS[i % TIERS.length],
}));

const CLAIM_TEXT = [
  'The Helio-Cell 7 is a stackable home battery sold in three capacities: 5, 10 and 15 kilowatt-hours.',
  'Independent bench tests measure round-trip efficiency at 92 to 94 percent across all three sizes.',
  'The 10 kWh Plus is the best value, costing less per stored kilowatt-hour than the S or the Max.',
  'The Helio-Cell 7 S stores 5 kWh.', 'The Helio-Cell 7 Plus stores 10 kWh.', 'The Helio-Cell 7 Max stores 15 kWh.',
  'The S carries a 10 year warranty.', 'The Plus carries a 12 year warranty.', 'The Max carries a 12 year warranty.',
  'The S costs 3,900 pounds installed.', 'The Plus costs 5,600 pounds installed.', 'The Plus costs 5,900 pounds installed.', 'The Max costs 7,800 pounds installed.',
  'The S reaches 92 percent round-trip efficiency.', 'The Plus reaches 93 percent round-trip efficiency.', 'The Max reaches 94 percent round-trip efficiency.',
  'After 3,000 cycles the cells still hold 80 percent of their original capacity.',
  'For most households the 10 kWh Plus is the sensible choice: it covers an evening of use without paying for idle capacity.',
  'Prices were checked in the last month and installers add their own fitting charges.',
  'Owners praise the quiet operation and the app, but several report slow firmware updates.',
  'The Max needs a reinforced wall mount, which adds to the installation cost.',
  'A cheaper rival stores the same energy but is rated for only half the cycles.',
  'Grid-export rules differ by region, so savings depend on the local tariff.',
  'Reported savings range from 180 to 420 pounds a year for a typical household.',
  'The home battery market is forecast to grow from 4.1 billion pounds in 2024 to 9.8 billion pounds in 2030.',
];
const SUPPORT = { 0: 'corroborated', 1: 'corroborated', 10: 'conflicted', 11: 'conflicted', 13: 'corroborated' };
const PATTERN = [2, 1, 2, 3, 1, 2];

function buildClaims(nSources, texts) {
  let ptr = 0;
  return texts.map((text, k) => {
    const last = k === texts.length - 1;
    const take = last ? Math.max(1, nSources - ptr) : PATTERN[k % PATTERN.length];
    const sourceIds = k === 17 ? [] : Array.from({ length: take }, (_, j) => `s${((ptr + j) % Math.max(nSources, 1)) + 1}`);
    if (k !== 17) ptr += take;
    const support = SUPPORT[k] || (sourceIds.length > 1 ? 'corroborated' : 'single_source');
    return { id: `c${k + 1}`, text, kind: k === 17 ? 'inference' : 'fact', sourceIds, basisClaimIds: k === 17 ? ['c3', 'c11'] : [], support, asOf: '2026-10', quote: text.slice(0, 80) };
  });
}

const base = (n, kind, title) => ({ id: `b${n}`, kind, title, status: 'ready', error: null, retryable: false, skipReason: null });
const SUBJECTS = ['Helio-Cell 7 S', 'Helio-Cell 7 Plus', 'Helio-Cell 7 Max'];

function buildBlocks() {
  return [
    { ...base(1, 'summary', 'Summary'), claimIds: ['c1', 'c2', 'c3'] },
    { ...base(2, 'findings', 'Key findings'), findings: [
      { id: 'f1', headline: 'Three capacities from one stackable design', claimIds: ['c1'] },
      { id: 'f2', headline: 'Efficiency holds at 92 to 94 percent', claimIds: ['c2'] },
      { id: 'f3', headline: 'The Plus is the best value per kilowatt-hour', claimIds: ['c3'] },
      { id: 'f4', headline: 'Cells keep 80 percent after 3,000 cycles', claimIds: ['c17'] },
    ] },
    { ...base(3, 'comparison', 'Compare the three'), subjects: SUBJECTS, rows: [
      { attribute: 'Capacity', cells: [{ text: '5 kWh', claimId: 'c4' }, { text: '10 kWh', claimId: 'c5' }, { text: '15 kWh', claimId: 'c6' }] },
      { attribute: 'Warranty', cells: [{ text: '10 years', claimId: 'c7' }, { text: '12 years', claimId: 'c8' }, { text: '12 years', claimId: 'c9' }] },
      { attribute: 'Price', cells: [{ text: '£3,900', claimId: 'c10' }, { text: '£5,600 or £5,900', claimId: 'c11' }, { text: '£7,800', claimId: 'c13' }] },
      { attribute: 'Efficiency', cells: [{ text: '92%', claimId: 'c14' }, { text: '93%', claimId: 'c15' }, null] },
    ] },
    { ...base(4, 'numbers', 'Headline figure'), numberIds: ['n1', 'n2'] },
    { ...base(5, 'chart', 'Installed price'), chartKind: 'bar', unit: 'GBP', series: [{ label: 'Price', points: [
      { x: 'S', y: 3900, numberId: 'n3' }, { x: 'Plus', y: 5600, numberId: 'n4' }, { x: 'Max', y: 7800, numberId: 'n5' }] }] },
    { ...base(6, 'chart', 'Capacity retention'), chartKind: 'line', unit: '%', series: [{ label: 'Retention', points: [
      { x: '0', y: 100, numberId: 'n6' }, { x: '600', y: 97, numberId: 'n7' }, { x: '1200', y: 94, numberId: 'n8' },
      { x: '1800', y: 90, numberId: 'n9' }, { x: '2400', y: 85, numberId: 'n10' }, { x: '3000', y: 80, numberId: 'n11' }] }] },
    { ...base(7, 'proscons', 'For and against'), subjects: [{ name: 'Plus', pros: ['c3', 'c8'], cons: ['c12', 'c20'] }] },
    { ...base(8, 'limitations', 'Limits of this report'), items: [{ code: 'regional', text: 'Grid-export rules differ by region, so savings depend on the local tariff.' }] },
    { ...base(9, 'recommendation', 'Recommendation'), claimIds: ['c18'], caveatClaimIds: ['c19'] },
    { ...base(10, 'notes', 'Owner experience'), claimIds: ['c20', 'c21'] },
    { ...base(11, 'notes', 'Competition'), claimIds: ['c22'] },
    { ...base(12, 'notes', 'Savings'), claimIds: ['c23', 'c24'] },
    { ...base(13, 'media', 'Source media'), items: [{ sourceId: 's2', caption: 'Bench test chart' }] },
  ];
}

const NUMS = [
  ['n1', 'efficiency, Plus', 'Plus', 93, '%', '93%', 'c15'], ['n2', 'cycles to 80 percent', null, 3000, 'cycles', '3,000', 'c17'],
  ['n3', 'price', 'S', 3900, 'GBP', '£3,900', 'c10'], ['n4', 'price', 'Plus', 5600, 'GBP', '£5,600', 'c11'], ['n5', 'price', 'Max', 7800, 'GBP', '£7,800', 'c13'],
  ...[100, 97, 94, 90, 85, 80].map((v, i) => [`n${6 + i}`, 'capacity retained', null, v, '%', `${v}%`, 'c17']),
  ...[4.1, 5.0, 6.1, 7.2, 8.2, 9.0, 9.8].map((v, i) => [`n${12 + i}`, 'market size', null, v, 'GBP bn', `£${v.toFixed(1)} bn`, 'c25']),
];
const numbers = () => NUMS.map(([id, label, subject, value, unit, display, claimId]) => ({ id, label, subject, value, unit, display, claimId, asOf: '2026-10' }));

const MEDIA = () => ({
  hero: { assetId: 'img.hero.report', alt: 'Abstract stacked battery cells with a rising bar chart' },
  video: { assetId: 'vid.helio.demo', posterId: 'img.poster.helio', title: 'Helio-Cell 7 explained', durationMs: 6000, sourceId: 's1', captions: [
    { fromMs: 0, toMs: 2000, text: 'Three stackable cells share one charge controller.' }, { fromMs: 2000, toMs: 4000, text: 'Round-trip efficiency holds at 92 to 94 percent.' },
    { fromMs: 4000, toMs: 6000, text: 'The 10 kWh Plus suits most households.' }] },
});
const PREVIEWS = () => [{
  sourceId: 's2', publisher: 'Gridnotes Research', nav: ['Research', 'Guides', 'Reviews', 'Events'], breadcrumb: ['Research', 'Home batteries'],
  title: 'Home Battery Storage Market Outlook, 2026 to 2032', dateIso: '2026-11-12', pages: 16, heroId: 'img.hero.preview', heroAlt: 'Abstract battery cells in cool light',
  excerptHeading: 'Executive Summary', paragraphs: [
    'The market for home batteries is expected to grow from 4.1 billion pounds in 2024 to 9.8 billion pounds in 2030, driven by falling cell prices and time-of-use tariffs.',
    'Mid-sized systems of around 10 kWh now account for most installations, because they cover an evening of use without paying for idle capacity.',
    'Installers report longer warranties and quieter units, while the main risks are regional grid-export rules and slow firmware updates.',
    'Buyers should compare cost per stored kilowatt-hour, installed price and cycle life rather than headline capacity alone.'] }];
const MARKET = () => ({ title: 'Home battery market size', unit: '£ bn', points: [2024, 2025, 2026, 2027, 2028, 2029, 2030].map((y, i) => ({ x: String(y), y: [4.1, 5.0, 6.1, 7.2, 8.2, 9.0, 9.8][i], numberId: `n${12 + i}`, label: `£${[4.1, 5.0, 6.1, 7.2, 8.2, 9.0, 9.8][i].toFixed(1)} bn` })) });

function defaultReport(nSources, texts = CLAIM_TEXT) {
  return {
    media: MEDIA(), previews: PREVIEWS(), market: MARKET(),
    schema: 1, jobId: 'job-helio7-demo', title: 'Helio-Cell 7 home battery', topic: 'Is the Helio-Cell 7 a good home battery?',
    createdAt: '2026-11-24T10:00:00.000Z', finishedAt: '2026-11-24T10:04:12.000Z', degraded: false,
    sources: makeSources(nSources), claims: buildClaims(nSources, texts), conflicts: [{ id: 'k1', subject: 'Plus installed price', claimIds: ['c11', 'c12'],
      note: 'Two retailers quote different prices.', resolution: 'unresolved', preferredClaimId: null }],
    numbers: numbers(), blocks: buildBlocks(), subtopics: [],
  };
}

const rep = (s, n) => s.repeat(n);
const HOSTILE = [
  '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>', 'javascript:alert(1)', 'data:text/html,<b>x</b>',
  'A\u202Eevil\u202C\u200Btext\u0007with\u0000controls', rep('Z', 5000), '__proto__', 'constructor',
];

function hostile(n) {
  const r = defaultReport(n);
  r.title = HOSTILE[0]; r.topic = HOSTILE[1];
  r.sources.forEach((s, i) => { const h = HOSTILE[i % HOSTILE.length]; s.title = h; s.publisher = h; s.host = h; s.url = i % 2 ? h : `https:${'//'}ok.example/${i}`; s.tier = 'weird'; });
  r.sources[0].id = 'bad id <x>'; r.sources[1].id = '__proto__'; r.sources[2].id = 'constructor';
  r.claims.forEach((c, i) => { if (i % 3 === 0) c.text = HOSTILE[(i / 3) % HOSTILE.length]; c.support = 'bogus'; });
  r.claims[0].id = 'c 1 <b>'; r.claims[1].id = '__proto__';
  r.blocks[2].subjects = [HOSTILE[2], HOSTILE[5], HOSTILE[6]];
  r.blocks[4].series[0].points.push({ x: 'bad', y: NaN, numberId: 'n3' }, { x: 'bad2', y: Infinity, numberId: 'n3' });
  r.blocks.push({ id: 'b99', kind: 'script', title: '<script>' }, null, 7, 'x');
  r.media.video.assetId = 'https:' + '//evil.example/x.webm'; r.media.video.posterId = 'data:image/png;base64,AAAA'; r.media.hero.assetId = '../../etc/passwd';
  r.previews[0].title = HOSTILE[0]; r.previews[0].publisher = HOSTILE[1]; r.previews[0].nav = [rep('N', 500), HOSTILE[2]]; r.previews[0].heroId = 'javascript:alert(1)';
  r.market.points = Array.from({ length: 40 }, (_, i) => ({ x: `y${i}`, y: i % 3 === 0 ? NaN : i, numberId: 'n12', label: HOSTILE[i % 4] }));
  r.conflicts[0].subject = HOSTILE[2];
  return r;
}

export function makeReport(kind = 'default', { sources } = {}) {
  const n = sources ?? (kind === 'many' ? 500 : kind === 'one' ? 1 : kind === 'zero' ? 0 : 42);
  if (kind === 'hostile') return hostile(Math.max(n, 9));
  let r = defaultReport(n);
  if (kind === 'long') {
    const long = (s) => (s + ' ' + rep('and the long tail of qualifying detail ', 18)).slice(0, 600);
    r = defaultReport(n, CLAIM_TEXT.map(long));
    r.sources.forEach((s, i) => { s.title = (s.title + ' ' + rep('with a very long headline ', 9)).slice(0, 200); s.host = `${rep('long-hostname-segment', 3).slice(0, 36)}${i % 9}.example`; });
    r.blocks[2].subjects = SUBJECTS.map((s) => `${s} extended edition with long name`);
    r.blocks[1].findings.forEach((f) => { f.headline = f.headline + ' ' + rep('and more words follow ', 12); });
    r.title = 'Helio-Cell 7 home battery: a long report title that keeps going well past two lines of headline text';
  }
  if (kind === 'sparse') {
    r.blocks = [r.blocks[0], { ...r.blocks[1], findings: r.blocks[1].findings.slice(0, 1) }, r.blocks[8], r.blocks[9]];
    r.conflicts = []; r.numbers = [];
  }
  if (kind === 'noconflict') {
    r.conflicts = [];
    r.claims.forEach((c) => { if (c.support === 'conflicted') c.support = 'single_source'; });
    r.blocks = r.blocks.map((b) => (b.kind === 'limitations' ? { ...b, items: [] } : b));
  }
  if (kind === 'zero') r.claims.forEach((c) => { c.sourceIds = []; });
  if (kind === 'failed') r.blocks[1] = { ...r.blocks[1], status: 'failed', error: 'provider_error', retryable: true };
  if (kind === 'novideo') r.media.video = null;
  if (kind === 'nopreview') r.previews = [];
  if (kind === 'nomarket') r.market = null;
  return r;
}
