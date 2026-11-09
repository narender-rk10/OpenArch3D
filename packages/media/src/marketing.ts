import { FONT_FAMILY, fontFaces } from './fonts.js';

export type MarketingFormat = 'flyer' | 'brochure' | 'social-square' | 'social-story';
export type MarketingLanguage = 'en' | 'hi' | 'mr';
export type MarketingAudience = 'builder' | 'architect' | 'homeowner';
export type MarketingStyle = 'modern' | 'warm' | 'luxury' | 'minimal';

/** What the user or the model writes. Everything is optional, and nothing here is trusted as markup. */
export interface MarketingCopy {
  headline?: string | undefined;
  tagline?: string | undefined;
  description?: string | undefined;
  highlights?: string[] | undefined;
  price?: string | undefined;
  contactName?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  website?: string | undefined;
  /** A real-estate registration such as a RERA number, where the market requires one in advertising. */
  registrationNo?: string | undefined;
  /** What the viewer should do next, such as "Book a site visit". Adverts suggest one for the audience if empty. */
  callToAction?: string | undefined;
  language?: MarketingLanguage | undefined;
  accent?: string | undefined;
  logoDataUrl?: string | undefined;
  /** The business brief. It chooses the design and guides the writing and pictures. */
  audience?: MarketingAudience | undefined;
  style?: MarketingStyle | undefined;
  businessName?: string | undefined;
  location?: string | undefined;
  targetBuyer?: string | undefined;
  goal?: string | undefined;
}

/** What the plan itself says. These come from the compiler, and copy cannot change them. */
export interface MarketingFacts {
  title: string;
  bedrooms: number;
  bathrooms: number;
  levels: number;
  netAreaM2: number;
  rooms: { label: string; areaM2: number }[];
  plans: { name: string; svg: string }[];
}

export interface MarketingImages {
  hero?: string | undefined;
  rooms: { label: string; dataUrl: string }[];
  /** Where the pictures came from, because an advert has to say so truthfully. */
  source?: 'model' | 'ai' | 'own' | undefined;
}

interface Words {
  bedroom: string;
  bathroom: string;
  bedrooms: string;
  bathrooms: string;
  floors: string;
  area: string;
  plan: string;
  rooms: string;
  gallery: string;
  price: string;
  contact: string;
  registration: string;
  notice: string;
  planNotice: string;
  aiNotice: string;
  ownNotice: string;
  /** The call to action a video suggests for each kind of advertiser, when the user wrote none. */
  callToAction: Record<MarketingAudience, string>;
}

/** Hindi and Marathi should be checked by a native speaker before a real campaign. */
export const WORDS: Record<MarketingLanguage, Words> = {
  en: {
    bedroom: 'Bedroom',
    bathroom: 'Bathroom',
    bedrooms: 'Bedrooms',
    bathrooms: 'Bathrooms',
    floors: 'Floors',
    area: 'Floor area',
    plan: 'Floor plan',
    rooms: 'Room sizes',
    gallery: 'Inside the home',
    price: 'Price',
    contact: 'Contact',
    registration: 'Registration no.',
    notice: "Images are an artist's impression of a proposed design. Furniture is illustrative.",
    planNotice: 'Plan and areas are from a design proposal, not to scale here, and may change. Verify all details before relying on them.',
    aiNotice: 'Images are AI-generated impressions of a proposed design. Finishes, furniture and views are illustrative and may differ.',
    ownNotice: 'Images supplied by the advertiser.',
    callToAction: { builder: 'Book a site visit', architect: 'Let us design your home', homeowner: 'Take a look around' },
  },
  hi: {
    bedroom: 'बेडरूम',
    bathroom: 'बाथरूम',
    bedrooms: 'बेडरूम',
    bathrooms: 'बाथरूम',
    floors: 'मंज़िलें',
    area: 'फ़्लोर क्षेत्रफल',
    plan: 'फ़्लोर प्लान',
    rooms: 'कमरों का आकार',
    gallery: 'घर के अंदर',
    price: 'कीमत',
    contact: 'संपर्क',
    registration: 'पंजीकरण संख्या',
    notice: 'चित्र प्रस्तावित डिज़ाइन की कलात्मक प्रस्तुति हैं। फ़र्नीचर केवल उदाहरण के लिए है।',
    planNotice: 'प्लान और क्षेत्रफल डिज़ाइन प्रस्ताव से हैं, यहाँ स्केल पर नहीं हैं और बदल सकते हैं। भरोसा करने से पहले सभी विवरण जाँच लें।',
    aiNotice: 'चित्र प्रस्तावित डिज़ाइन की AI से बनी प्रस्तुति हैं। फ़िनिश, फ़र्नीचर और दृश्य केवल उदाहरण हैं और अलग हो सकते हैं।',
    ownNotice: 'चित्र विज्ञापनदाता द्वारा दिए गए हैं।',
    callToAction: { builder: 'साइट विज़िट बुक करें', architect: 'आइए आपका घर डिज़ाइन करें', homeowner: 'घर देखिए' },
  },
  mr: {
    bedroom: 'बेडरूम',
    bathroom: 'बाथरूम',
    bedrooms: 'बेडरूम',
    bathrooms: 'बाथरूम',
    floors: 'मजले',
    area: 'फ्लोअर क्षेत्रफळ',
    plan: 'फ्लोअर प्लॅन',
    rooms: 'खोल्यांचे आकार',
    gallery: 'घराच्या आत',
    price: 'किंमत',
    contact: 'संपर्क',
    registration: 'नोंदणी क्रमांक',
    notice: 'चित्रे प्रस्तावित डिझाइनचे कलात्मक सादरीकरण आहेत. फर्निचर केवळ उदाहरणासाठी आहे.',
    planNotice: 'प्लॅन आणि क्षेत्रफळ डिझाइन प्रस्तावातील आहेत, येथे प्रमाणात नाहीत आणि बदलू शकतात. विश्वास ठेवण्यापूर्वी सर्व तपशील तपासा.',
    aiNotice: 'चित्रे प्रस्तावित डिझाइनची AI ने तयार केलेली सादरीकरणे आहेत. फिनिश, फर्निचर आणि दृश्ये केवळ उदाहरणासाठी आहेत आणि वेगळी असू शकतात.',
    ownNotice: 'चित्रे जाहिरातदाराने दिली आहेत.',
    callToAction: { builder: 'साइट भेट बुक करा', architect: 'चला, तुमचे घर डिझाइन करूया', homeowner: 'घर पाहा' },
  },
};

const SQFT_PER_M2 = 10.7639;
export const DEFAULT_ACCENT = '#1f6f5c';
const SAFE_COLOR = /^#[0-9a-fA-F]{6}$/;
const SAFE_IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

/** Only a PNG or JPEG carried in the page itself, so nothing is ever fetched from outside. */
export const isSafeImage = (url: string | undefined): url is string => Boolean(url && SAFE_IMAGE.test(url));

const esc = (text: string | number) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Only data images get through, so a template can never fetch anything from the outside. */
const img = (url: string | undefined, alt: string, cls: string) => (url && SAFE_IMAGE.test(url) ? `<img class="${cls}" src="${url}" alt="${esc(alt)}">` : `<div class="${cls} no-image"></div>`);

export const formatArea = (m2: number) => `${Math.round(m2).toLocaleString('en-US')} m² · ${Math.round(m2 * SQFT_PER_M2).toLocaleString('en-US')} sq ft`;

/** Crop a plan's sheet to its drawing, and let the page size it. */
export function cropPlanSvg(svg: string, viewBox: number[]): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag
      .replace(/\s(width|height|viewBox)="[^"]*"/g, '')
      .replace('<svg', `<svg viewBox="${viewBox.join(' ')}" preserveAspectRatio="xMidYMid meet"`),
  );
}

function statItems(facts: MarketingFacts, words: Words): [string | number, string][] {
  return [
    ...(facts.bedrooms > 0 ? [[facts.bedrooms, facts.bedrooms === 1 ? words.bedroom : words.bedrooms] as [number, string]] : []),
    ...(facts.bathrooms > 0 ? [[facts.bathrooms, facts.bathrooms === 1 ? words.bathroom : words.bathrooms] as [number, string]] : []),
    ...(facts.levels > 1 ? [[facts.levels, words.floors] as [number, string]] : []),
    [formatArea(facts.netAreaM2), words.area],
  ];
}

/** The plan's numbers as short lines for a video, such as "3 Bedrooms". They come from the compiler. @deterministic */
export function factLines(facts: MarketingFacts, language: MarketingLanguage = 'en'): string[] {
  const words = WORDS[language];
  return statItems(facts, words).map(([value, label]) => (typeof value === 'number' ? `${value} ${label}` : value));
}

function stats(facts: MarketingFacts, words: Words): string {
  const items = statItems(facts, words);
  return `<div class="stats">${items.map(([value, label]) => `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`).join('')}</div>`;
}

function contact(copy: MarketingCopy, words: Words): string {
  const parts = [copy.contactName, copy.phone, copy.email, copy.website].filter((part): part is string => Boolean(part));
  const logo = copy.logoDataUrl && SAFE_IMAGE.test(copy.logoDataUrl) ? `<img class="logo" src="${copy.logoDataUrl}" alt="">` : '';
  if (parts.length === 0 && !logo && !copy.price) return '';
  return `<div class="contact">
    ${logo}
    <div class="contact-lines">${parts.map((part) => `<span>${esc(part)}</span>`).join('')}</div>
    ${copy.price ? `<div class="price"><small>${esc(words.price)}</small><b>${esc(copy.price)}</b></div>` : ''}
  </div>`;
}

function legal(copy: MarketingCopy, words: Words, withPlan: boolean, images: MarketingImages): string {
  const notice = images.source === 'own' ? words.ownNotice : images.source === 'ai' ? words.aiNotice : words.notice;
  return `<p class="legal">${copy.registrationNo ? `<b>${esc(words.registration)}: ${esc(copy.registrationNo)}.</b> ` : ''}${esc(notice)}${withPlan ? ` ${esc(words.planNotice)}` : ''}</p>`;
}

const highlights = (copy: MarketingCopy) =>
  copy.highlights && copy.highlights.length > 0 ? `<ul class="highlights">${copy.highlights.slice(0, 6).map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : '';

const BASE_CSS = `
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{font-family:"${FONT_FAMILY}",system-ui,sans-serif;color:var(--ink);-webkit-print-color-adjust:exact;print-color-adjust:exact}
img{display:block}.no-image{background:linear-gradient(135deg,var(--accent),#14191e)}
.hero{width:100%;height:100%;object-fit:cover}
h1,h2,p{margin:0}
.stats{display:flex;gap:6mm;flex-wrap:wrap}.stat b{display:block;font-size:6mm;line-height:1.2;color:var(--accent)}.stat span{font-size:3mm;color:var(--muted)}.brand{display:flex;align-items:center;gap:2mm;font-size:3.6mm;font-weight:600}.brand-logo{max-height:9mm;max-width:34mm}
.highlights{margin:0;padding:0;list-style:none}.highlights li{padding:1.6mm 0 1.6mm 5mm;position:relative;font-size:3.6mm;line-height:1.35}
.highlights li::before{content:"";position:absolute;left:0;top:3.2mm;width:2mm;height:2mm;background:var(--accent);border-radius:50%}
.plan svg{width:100%;height:100%;display:block}.plan text{font-family:"${FONT_FAMILY}",system-ui,sans-serif}
.contact{display:flex;align-items:center;gap:6mm;background:var(--accent);color:#fff;padding:5mm 10mm}
.logo{max-height:14mm;max-width:40mm;background:#fff;padding:1.5mm;border-radius:1mm}
.contact-lines{display:flex;flex-wrap:wrap;gap:1mm 6mm;font-size:3.5mm;flex:1}
.price{text-align:right}.price small{display:block;font-size:2.8mm;opacity:.85}.price b{font-size:6.5mm}
.legal{font-size:2.3mm;line-height:1.4;color:var(--muted)}
.table{width:100%;border-collapse:collapse;font-size:3.3mm}.table td{padding:1.6mm 0;border-bottom:.2mm solid var(--line)}.table td:last-child{text-align:right;color:var(--muted)}.table tr.total td{font-weight:700;color:var(--ink)}
`;

/** Colours for each mood. A brand colour the user chose always wins over the accent here. */
const THEMES: Record<MarketingStyle, { accent: string; ink: string; paper: string; panel: string; panelInk: string; muted: string; line: string }> = {
  modern: { accent: DEFAULT_ACCENT, ink: '#1b2228', paper: '#ffffff', panel: '#14191e', panelInk: '#ffffff', muted: '#55616b', line: '#d8dde1' },
  warm: { accent: '#b5532c', ink: '#2c211a', paper: '#fbf6ee', panel: '#2c211a', panelInk: '#fbf6ee', muted: '#75655a', line: '#e4d8c8' },
  luxury: { accent: '#b4935a', ink: '#f3efe6', paper: '#14161a', panel: '#0c0d10', panelInk: '#f3efe6', muted: '#a8a496', line: '#34363b' },
  minimal: { accent: '#111111', ink: '#111111', paper: '#ffffff', panel: '#111111', panelInk: '#ffffff', muted: '#6a6a6a', line: '#dcdcdc' },
};

/** The brand colour if the user chose a valid one, or else the colour of the chosen look. */
export const accentOf = (copy: Pick<MarketingCopy, 'accent' | 'style'>): string => (copy.accent && SAFE_COLOR.test(copy.accent) ? copy.accent : THEMES[copy.style ?? 'modern'].accent);

function page(copy: MarketingCopy, pageCss: string, body: string, title: string): string {
  const theme = THEMES[copy.style ?? 'modern'];
  const accent = accentOf(copy);
  return `<!doctype html><html lang="${copy.language ?? 'en'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>${fontFaces()}:root{--accent:${accent};--ink:${theme.ink};--paper:${theme.paper};--panel:${theme.panel};--panel-ink:${theme.panelInk};--muted:${theme.muted};--line:${theme.line}}${BASE_CSS}${pageCss}</style></head><body>${body}</body></html>`;
}

const brand = (copy: MarketingCopy) => {
  const logo = copy.logoDataUrl && SAFE_IMAGE.test(copy.logoDataUrl) ? `<img class="brand-logo" src="${copy.logoDataUrl}" alt="">` : '';
  const name = copy.businessName || copy.contactName;
  return logo || name ? `<div class="brand">${logo}${name ? `<span>${esc(name)}</span>` : ''}</div>` : '';
};
const place = (copy: MarketingCopy) => (copy.location ? `<span class="place">${esc(copy.location)}</span>` : '');
const contactLines = (copy: MarketingCopy) => [copy.contactName && copy.contactName !== copy.businessName ? copy.contactName : undefined, copy.phone, copy.email, copy.website].filter((part): part is string => Boolean(part));
const roomTable = (facts: MarketingFacts, words: Words) =>
  `<table class="table">${facts.rooms.map((room) => `<tr><td>${esc(room.label)}</td><td>${esc(formatArea(room.areaM2))}</td></tr>`).join('')}<tr class="total"><td>${esc(words.area)}</td><td>${esc(formatArea(facts.netAreaM2))}</td></tr></table>`;

const A4 = `@page{size:210mm 297mm;margin:0}.sheet{width:210mm;height:297mm;display:flex;flex-direction:column;overflow:hidden;background:var(--paper);color:var(--ink);position:relative}`;

/** For builders and sellers: the picture and the price do the work. */
function flyerSale(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const plan = facts.plans[0];
  return page(
    copy,
    `${A4}
.top{position:relative;height:116mm;flex:none}
.brand-top{position:absolute;left:10mm;top:8mm;background:var(--paper);padding:2mm 4mm;border-radius:1mm;z-index:1}
.tag-price{position:absolute;right:0;bottom:-7mm;background:var(--accent);color:#fff;padding:3mm 10mm 3mm 7mm;z-index:1;text-align:right}.tag-price small{display:block;font-size:2.8mm;opacity:.9}.tag-price b{font-size:8mm;line-height:1.1}
.heads{padding:7mm 10mm 3mm;flex:none}h1{font-size:10mm;line-height:1.12;font-weight:700;max-width:140mm}.tag{font-size:4.4mm;margin-top:1.5mm;color:var(--muted)}.place{display:block;font-size:3.4mm;font-weight:600;color:var(--accent);margin-bottom:1.5mm}
.strip{display:flex;gap:9mm;padding:3mm 10mm;flex:none;border-top:.25mm solid var(--line);border-bottom:.25mm solid var(--line)}.strip .stats{gap:9mm}
.columns{flex:1;min-height:0;display:grid;grid-template-columns:76mm 1fr;grid-template-rows:minmax(0,1fr);gap:7mm;padding:5mm 10mm}.words{min-height:0;overflow:hidden}
.plan-box{min-height:0;display:flex;flex-direction:column}.plan-box h2{font-size:3.4mm;color:var(--muted);font-weight:600;margin-bottom:1.5mm}.plan{flex:1;min-height:0;border:.25mm solid var(--line);border-radius:1mm;padding:1.5mm;background:#fff}
.contact{flex:none}.foot{padding:2mm 10mm 4mm;flex:none}`,
    `<div class="sheet">
      <div class="top">${img(images.hero, headline, 'hero')}${brand(copy) ? `<div class="brand-top">${brand(copy)}</div>` : ''}${copy.price ? `<div class="tag-price"><small>${esc(words.price)}</small><b>${esc(copy.price)}</b></div>` : ''}</div>
      <div class="heads">${place(copy)}<h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}</div>
      <div class="strip">${stats(facts, words)}</div>
      <div class="columns"><div class="words">${copy.highlights?.length ? highlights(copy) : copy.description ? `<p class="desc">${esc(copy.description)}</p>` : ''}</div>${plan ? `<div class="plan-box"><h2>${esc(words.plan)}</h2><div class="plan">${plan.svg}</div></div>` : ''}</div>
      ${contact({ ...copy, price: undefined, logoDataUrl: undefined, contactName: copy.contactName || copy.businessName }, words)}
      <div class="foot">${legal(copy, words, true, images)}</div>
    </div>`,
    headline,
  );
}

/** For architects: an editorial sheet where the plan matters as much as the picture. */
function flyerStudio(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const plan = facts.plans[0];
  return page(
    copy,
    `${A4}.sheet{padding:11mm 12mm 6mm;gap:5mm}
.head{display:flex;justify-content:space-between;align-items:center;border-bottom:.3mm solid var(--ink);padding-bottom:2.5mm;font-size:3.2mm;letter-spacing:.05em}.place{color:var(--muted)}
.picture{height:108mm;flex:none;overflow:hidden}
.title{display:grid;grid-template-columns:1fr 62mm;gap:8mm;align-items:end}h1{font-size:11mm;line-height:1.1;font-weight:400;letter-spacing:-.01em}.tag{font-size:3.7mm;line-height:1.45;color:var(--muted)}
.body{flex:1;min-height:0;display:grid;grid-template-columns:1fr 62mm;grid-template-rows:minmax(0,1fr);gap:8mm}.plan-box{min-height:0;display:flex;flex-direction:column}.plan{flex:1;min-height:0}
h2{font-size:3mm;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:2mm}
.table{font-size:3mm}.table td{padding:1.1mm 0;border-bottom:.15mm solid var(--line)}.table tr.total td{font-weight:700;border-bottom:0}.side{min-height:0;overflow:hidden}
.foot{display:flex;flex-wrap:wrap;gap:1mm 6mm;font-size:3.1mm;border-top:.3mm solid var(--ink);padding-top:2.5mm}`,
    `<div class="sheet">
      <div class="head">${brand(copy) || '<span></span>'}${place(copy)}</div>
      <div class="picture">${img(images.hero, headline, 'hero')}</div>
      <div class="title"><h1>${esc(headline)}</h1><p class="tag">${esc(copy.tagline || copy.description || '')}</p></div>
      <div class="body">${plan ? `<div class="plan-box"><h2>${esc(words.plan)}</h2><div class="plan">${plan.svg}</div></div>` : '<div></div>'}<div class="side"><h2>${esc(words.rooms)}</h2>${roomTable(facts, words)}</div></div>
      <div class="foot">${contactLines(copy).map((line) => `<span>${esc(line)}</span>`).join('')}</div>
      ${legal(copy, words, true, images)}
    </div>`,
    headline,
  );
}

/** For homeowners: a friendly page to share with family, without any selling. */
function flyerHome(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const plan = facts.plans[0];
  return page(
    copy,
    `${A4}.sheet{padding:12mm 12mm 6mm;gap:6mm}
.heads{text-align:center;flex:none}h1{font-size:10.5mm;line-height:1.12;font-weight:700}.tag{font-size:4.2mm;color:var(--muted);margin-top:1.5mm}.place{font-size:3.4mm;color:var(--accent);font-weight:600}
.picture{height:92mm;flex:none;border-radius:5mm;overflow:hidden}
.chips{display:flex;justify-content:center}.chips .stats{gap:4mm;justify-content:center}.chips .stat{background:var(--line);padding:2mm 5mm;border-radius:6mm;text-align:center}.chips .stat b{font-size:4.6mm;color:var(--ink)}
.columns{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:minmax(0,1fr);gap:7mm}.columns>div{min-height:0;overflow:hidden}.plan-box{display:flex;flex-direction:column}.plan-box h2{font-size:3.4mm;color:var(--muted);font-weight:600;margin-bottom:1.5mm}.plan{flex:1;min-height:0;background:#fff;border-radius:3mm;padding:2mm}
.desc{font-size:3.7mm;line-height:1.5;margin-bottom:2mm}.table{font-size:3.1mm}.table tr.total td{font-weight:700}`,
    `<div class="sheet">
      <div class="heads">${place(copy)}<h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}</div>
      <div class="picture">${img(images.hero, headline, 'hero')}</div>
      <div class="chips">${stats(facts, words)}</div>
      <div class="columns"><div>${copy.description ? `<p class="desc">${esc(copy.description)}</p>` : ''}${copy.highlights?.length ? highlights(copy) : roomTable(facts, words)}</div>${plan ? `<div class="plan-box"><h2>${esc(words.plan)}</h2><div class="plan">${plan.svg}</div></div>` : ''}</div>
      ${legal(copy, words, true, images)}
    </div>`,
    headline,
  );
}

function flyer(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  if (copy.audience === 'architect') return flyerStudio(copy, facts, images, words);
  if (copy.audience === 'homeowner') return flyerHome(copy, facts, images, words);
  return flyerSale(copy, facts, images, words);
}

function brochure(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const photos = images.rooms.slice(0, 6);
  const css = `${A4}.sheet{page-break-after:always;break-after:page}.sheet:last-child{page-break-after:auto;break-after:auto}
.cover{background:var(--panel);color:var(--panel-ink)}.cover-img{height:216mm;flex:none;position:relative}
.cover-brand{position:absolute;left:12mm;top:10mm;background:var(--paper);color:var(--ink);padding:2mm 4mm;border-radius:1mm}
.cover-text{padding:9mm 12mm;flex:1;display:flex;flex-direction:column;gap:3mm;justify-content:center}.place{font-size:3.6mm;color:var(--accent);font-weight:600}
h1{font-size:13mm;line-height:1.12;font-weight:700}.tag{font-size:4.8mm;opacity:.9}.cover .stat b{color:var(--panel-ink)}.cover .stat span{color:var(--panel-ink);opacity:.75}
.inner{padding:13mm 12mm 6mm;flex:1;min-height:0;display:flex;flex-direction:column;gap:6mm}
h2{font-size:7mm;color:var(--accent);font-weight:700}
.desc{font-size:4mm;line-height:1.55}
.grid{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:4mm}
.photo{position:relative;min-height:0;border-radius:1mm;overflow:hidden}.photo img,.photo .room{width:100%;height:100%;object-fit:cover}
.photo span{position:absolute;left:2mm;bottom:2mm;background:rgba(16,20,24,.76);color:#fff;font-size:3mm;padding:.8mm 2mm;border-radius:.8mm}
.plan{flex:1;min-height:0;border:.25mm solid var(--line);border-radius:1mm;padding:2mm;background:#fff}
.strip{height:62mm;flex:none;display:grid;grid-template-columns:1fr 1fr;gap:4mm}
.foot{padding:0 12mm 6mm}
.closing-img{flex:1;min-height:0;border-radius:1mm;overflow:hidden}.closing-img img{width:100%;height:100%;object-fit:cover}`;
  const photoBox = (photo: { label: string; dataUrl: string }) => `<div class="photo">${img(photo.dataUrl, photo.label, 'room')}<span>${esc(photo.label)}</span></div>`;
  const cover = `<section class="sheet cover"><div class="cover-img">${img(images.hero, headline, 'hero')}${brand(copy) ? `<div class="cover-brand">${brand(copy)}</div>` : ''}</div><div class="cover-text">${place(copy)}<h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}${stats(facts, words)}</div></section>`;
  const gallery = `<section class="sheet"><div class="inner"><h2>${esc(words.gallery)}</h2>${copy.description ? `<p class="desc">${esc(copy.description)}</p>` : ''}${highlights(copy)}<div class="grid">${photos.map(photoBox).join('')}</div></div><div class="foot">${legal(copy, words, false, images)}</div></section>`;
  // A plan page keeps its drawing large, with pictures below instead of empty paper.
  const plans = facts.plans
    .map((plan, index) => {
      const strip = photos.slice(index * 2, index * 2 + 2);
      return `<section class="sheet"><div class="inner"><h2>${esc(words.plan)}${facts.plans.length > 1 ? `: ${esc(plan.name)}` : ''}</h2><div class="plan">${plan.svg}</div>${strip.length ? `<div class="strip">${strip.map(photoBox).join('')}</div>` : ''}</div><div class="foot">${legal(copy, words, true, images)}</div></section>`;
    })
    .join('');
  const closing = `<section class="sheet"><div class="inner"><h2>${esc(words.rooms)}</h2>${roomTable(facts, words)}${images.rooms.at(-1) ? `<div class="closing-img">${img(images.rooms.at(-1)!.dataUrl, images.rooms.at(-1)!.label, 'room')}</div>` : ''}</div>${contact({ ...copy, contactName: copy.contactName || copy.businessName }, words)}<div class="foot" style="padding-top:3mm">${legal(copy, words, true, images)}</div></section>`;
  return page(copy, css, cover + gallery + plans + closing, headline);
}

function social(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words, story: boolean): string {
  const headline = copy.headline || facts.title;
  const [w, h] = story ? [1080, 1920] : [1080, 1080];
  const scale = 1080 / 210;
  // The picture stays clear of text. A story leaves room at both ends for the app's own buttons.
  const pictureHeight = story ? 1060 : 610;
  return page(
    copy,
    `html,body{width:${w}px;height:${h}px;overflow:hidden}
.post{width:${w}px;height:${h}px;display:flex;flex-direction:column;background:var(--panel);color:var(--panel-ink);position:relative}
.picture{height:${pictureHeight}px;flex:none;position:relative}
.brand-chip{position:absolute;left:48px;top:${story ? 150 : 40}px;background:var(--paper);color:var(--ink);padding:12px 22px;border-radius:8px;font-size:28px;font-weight:600}.brand-logo{max-height:64px;max-width:240px}.brand{display:flex;align-items:center;gap:14px}
.text{flex:1;min-height:0;padding:${story ? '56px 56px 210px' : '34px 56px 26px'};display:flex;flex-direction:column;justify-content:space-between;gap:${story ? 26 : 12}px}
.place{font-size:${story ? 32 : 25}px;font-weight:600;color:var(--accent);filter:brightness(1.35)}
h1{font-size:${story ? 84 : 58}px;line-height:1.1;font-weight:700}.tag{font-size:${story ? 38 : 28}px;opacity:.92;margin-top:8px}
.facts{display:flex;flex-wrap:wrap;gap:10px 30px;font-size:${story ? 34 : 27}px;font-weight:600}
.row{display:flex;justify-content:space-between;align-items:flex-end;gap:24px}.who{font-size:${story ? 30 : 24}px;line-height:1.35}.who span{display:block}
.price b{font-size:${story ? 58 : 42}px;display:block;line-height:1.1}.price{text-align:right;flex:none}.price small{font-size:22px;opacity:.85}
.legal{color:var(--panel-ink);opacity:.72;font-size:${2.1 * scale}px;line-height:1.3}`,
    `<div class="post">
      <div class="picture">${img(images.hero, headline, 'hero')}${brand(copy) ? `<div class="brand-chip">${brand(copy)}</div>` : ''}</div>
      <div class="text">
        <div>${place(copy)}<h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}</div>
        <div class="facts">${[
          ...(facts.bedrooms > 0 ? [`${facts.bedrooms} ${facts.bedrooms === 1 ? words.bedroom : words.bedrooms}`] : []),
          ...(facts.bathrooms > 0 ? [`${facts.bathrooms} ${facts.bathrooms === 1 ? words.bathroom : words.bathrooms}`] : []),
          formatArea(facts.netAreaM2),
        ]
          .map((fact) => `<span>${esc(fact)}</span>`)
          .join('')}</div>
        <div class="row">
          <div class="who">${[copy.phone, copy.website || copy.email].filter(Boolean).map((line) => `<span>${esc(line!)}</span>`).join('')}</div>
          ${copy.price ? `<div class="price"><small>${esc(words.price)}</small><b>${esc(copy.price)}</b></div>` : ''}
        </div>
        ${legal(copy, words, false, images)}
      </div>
    </div>`,
    headline,
  );
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = `(\\d+|${Object.keys(NUMBER_WORDS).join('|')})`;

/**
 * Find words that contradict the plan, such as "3 BHK" on a two-bedroom home, before they are
 * printed. An area may be the whole home or any single room.
 * @deterministic
 */
export function copyProblems(copy: MarketingCopy, facts: MarketingFacts): string[] {
  const text = [copy.headline, copy.tagline, copy.description, copy.callToAction, ...(copy.highlights ?? [])].filter(Boolean).join(' . ');
  const problems: string[] = [];
  const countOf = (raw: string) => NUMBER_WORDS[raw.toLowerCase()] ?? Number(raw);
  const check = (pattern: string, actual: number, what: string) => {
    for (const match of text.matchAll(new RegExp(`(?:^|[^\\d.,])${COUNT}[\\s-]*${pattern}`, 'gi'))) {
      const said = countOf(match[1]!);
      if (said !== actual) problems.push(`The text says "${match[0].replace(/^[^\dA-Za-z]+/, '')}", but the plan has ${actual} ${what}.`);
    }
  };
  check('(?:bhk|bed(?:room)?s?\\b|बेडरूम)', facts.bedrooms, facts.bedrooms === 1 ? 'bedroom' : 'bedrooms');
  check('(?:bath(?:room)?s?\\b|toilets?\\b|बाथरूम)', facts.bathrooms, facts.bathrooms === 1 ? 'bathroom' : 'bathrooms');
  check('(?:floors?\\b|stor(?:e)?(?:y|ies|eys)\\b)', facts.levels, facts.levels === 1 ? 'floor' : 'floors');
  const areas = [facts.netAreaM2, ...facts.rooms.map((room) => room.areaM2)];
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(m²|m2|sq\.?\s?m\b|sqm\b|sq\.?\s?ft\b|sft\b|square\s+(?:feet|foot|met(?:er|re)s?)\b)/gi)) {
    const value = Number(match[1]!.replace(/,/g, ''));
    const m2 = /ft|sft|feet|foot/i.test(match[2]!) ? value / SQFT_PER_M2 : value;
    if (!areas.some((area) => Math.abs(area - m2) <= Math.max(1, area * 0.1))) problems.push(`The text says "${match[0]}", which matches no area in the plan.`);
  }
  return [...new Set(problems)];
}

/** Build one marketing piece as a self-contained page, with every user string escaped. @deterministic */
export function marketingHtml(format: MarketingFormat, copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages): string {
  const words = WORDS[copy.language ?? 'en'];
  if (format === 'flyer') return flyer(copy, facts, images, words);
  if (format === 'brochure') return brochure(copy, facts, images, words);
  return social(copy, facts, images, words, format === 'social-story');
}

export const SOCIAL_SIZE: Record<'social-square' | 'social-story', [number, number]> = {
  'social-square': [1080, 1080],
  'social-story': [1080, 1920],
};
