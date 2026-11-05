import { FONT_FAMILY, fontFaces } from './fonts.js';

export type MarketingFormat = 'flyer' | 'brochure' | 'social-square' | 'social-story';
export type MarketingLanguage = 'en' | 'hi' | 'mr';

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
  language?: MarketingLanguage | undefined;
  accent?: string | undefined;
  logoDataUrl?: string | undefined;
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
  },
};

const SQFT_PER_M2 = 10.7639;
const DEFAULT_ACCENT = '#1f6f5c';
const SAFE_COLOR = /^#[0-9a-fA-F]{6}$/;
const SAFE_IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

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

function stats(facts: MarketingFacts, words: Words): string {
  const items: [string | number, string][] = [
    ...(facts.bedrooms > 0 ? [[facts.bedrooms, facts.bedrooms === 1 ? words.bedroom : words.bedrooms] as [number, string]] : []),
    ...(facts.bathrooms > 0 ? [[facts.bathrooms, facts.bathrooms === 1 ? words.bathroom : words.bathrooms] as [number, string]] : []),
    ...(facts.levels > 1 ? [[facts.levels, words.floors] as [number, string]] : []),
    [formatArea(facts.netAreaM2), words.area],
  ];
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

function legal(copy: MarketingCopy, words: Words, withPlan: boolean): string {
  return `<p class="legal">${copy.registrationNo ? `<b>${esc(words.registration)}: ${esc(copy.registrationNo)}.</b> ` : ''}${esc(words.notice)}${withPlan ? ` ${esc(words.planNotice)}` : ''}</p>`;
}

const highlights = (copy: MarketingCopy) =>
  copy.highlights && copy.highlights.length > 0 ? `<ul class="highlights">${copy.highlights.slice(0, 6).map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : '';

const BASE_CSS = `
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{font-family:"${FONT_FAMILY}",system-ui,sans-serif;color:#1b2228;-webkit-print-color-adjust:exact;print-color-adjust:exact}
img{display:block}.no-image{background:linear-gradient(135deg,var(--accent),#14191e)}
.hero{width:100%;height:100%;object-fit:cover}
h1,h2,p{margin:0}
.stats{display:flex;gap:6mm;flex-wrap:wrap}.stat b{display:block;font-size:6mm;line-height:1.2;color:var(--accent)}.stat span{font-size:3mm;color:#55616b}
.highlights{margin:0;padding:0;list-style:none}.highlights li{padding:1.6mm 0 1.6mm 5mm;position:relative;font-size:3.6mm;line-height:1.35}
.highlights li::before{content:"";position:absolute;left:0;top:3.2mm;width:2mm;height:2mm;background:var(--accent);border-radius:50%}
.plan svg{width:100%;height:100%;display:block}.plan text{font-family:"${FONT_FAMILY}",system-ui,sans-serif}
.contact{display:flex;align-items:center;gap:6mm;background:var(--accent);color:#fff;padding:5mm 10mm}
.logo{max-height:14mm;max-width:40mm;background:#fff;padding:1.5mm;border-radius:1mm}
.contact-lines{display:flex;flex-wrap:wrap;gap:1mm 6mm;font-size:3.5mm;flex:1}
.price{text-align:right}.price small{display:block;font-size:2.8mm;opacity:.85}.price b{font-size:6.5mm}
.legal{font-size:2.3mm;line-height:1.4;color:#5f6b75}
.table{width:100%;border-collapse:collapse;font-size:3.3mm}.table td{padding:1.6mm 0;border-bottom:.2mm solid #d8dde1}.table td:last-child{text-align:right;color:#55616b}
`;

function page(copy: MarketingCopy, pageCss: string, body: string, title: string): string {
  const accent = copy.accent && SAFE_COLOR.test(copy.accent) ? copy.accent : DEFAULT_ACCENT;
  return `<!doctype html><html lang="${copy.language ?? 'en'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>${fontFaces()}:root{--accent:${accent}}${BASE_CSS}${pageCss}</style></head><body>${body}</body></html>`;
}

function flyer(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const plan = facts.plans[0];
  return page(
    copy,
    `@page{size:210mm 297mm;margin:0}
.sheet{width:210mm;height:297mm;display:flex;flex-direction:column;overflow:hidden;background:#fff}
.top{position:relative;height:118mm;flex:none}.top::after{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgba(10,14,18,.78),rgba(10,14,18,0) 62%)}
.titles{position:absolute;left:10mm;right:10mm;bottom:8mm;color:#fff;z-index:1}
h1{font-size:10.5mm;line-height:1.15;font-weight:700}.tag{font-size:4.6mm;margin-top:1.5mm;opacity:.95}
.mid{flex:1;min-height:0;padding:7mm 10mm 4mm;display:flex;flex-direction:column;gap:5mm}
.columns{flex:1;min-height:0;display:grid;grid-template-columns:${copy.highlights?.length || copy.description ? '76mm 1fr' : '1fr'};gap:7mm}
.desc{font-size:3.6mm;line-height:1.5;margin-bottom:2mm}
.plan-box{min-height:0;display:flex;flex-direction:column}.plan-box h2{font-size:3.6mm;color:#55616b;font-weight:600;margin-bottom:1.5mm}.plan{flex:1;min-height:0;border:.25mm solid #d8dde1;border-radius:1mm;padding:1.5mm}
.foot{padding:2.5mm 10mm 4mm}`,
    `<div class="sheet">
      <div class="top">${img(images.hero, headline, 'hero')}<div class="titles"><h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}</div></div>
      <div class="mid">
        ${stats(facts, words)}
        <div class="columns">
          ${copy.highlights?.length || copy.description ? `<div>${copy.description ? `<p class="desc">${esc(copy.description)}</p>` : ''}${highlights(copy)}</div>` : ''}
          ${plan ? `<div class="plan-box"><h2>${esc(words.plan)}</h2><div class="plan">${plan.svg}</div></div>` : ''}
        </div>
      </div>
      ${contact(copy, words)}
      <div class="foot">${legal(copy, words, true)}</div>
    </div>`,
    headline,
  );
}

function brochure(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words): string {
  const headline = copy.headline || facts.title;
  const css = `@page{size:210mm 297mm;margin:0}
.sheet{width:210mm;height:297mm;page-break-after:always;break-after:page;display:flex;flex-direction:column;overflow:hidden;background:#fff;position:relative}
.sheet:last-child{page-break-after:auto;break-after:auto}
.cover{background:#14191e;color:#fff}.cover-img{height:222mm;flex:none}
.cover-text{padding:10mm 12mm;flex:1;display:flex;flex-direction:column;gap:3mm;justify-content:center}
h1{font-size:13mm;line-height:1.12;font-weight:700}.tag{font-size:5mm;opacity:.9}.cover .stat b{color:#fff}.cover .stat span{color:#c5ccd2}
.inner{padding:13mm 12mm;flex:1;min-height:0;display:flex;flex-direction:column;gap:6mm}
h2{font-size:7mm;color:var(--accent);font-weight:700}
.desc{font-size:4mm;line-height:1.55}
.grid{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:4mm}
.photo{position:relative;min-height:0;border-radius:1mm;overflow:hidden}.photo img{width:100%;height:100%;object-fit:cover}
.photo span{position:absolute;left:2mm;bottom:2mm;background:rgba(16,20,24,.76);color:#fff;font-size:3mm;padding:.8mm 2mm;border-radius:.8mm}
.plan{flex:1;min-height:0;border:.25mm solid #d8dde1;border-radius:1mm;padding:2mm}
.foot{padding:0 12mm 6mm}
.closing-img{flex:1;min-height:0;border-radius:1mm;overflow:hidden}.closing-img img{width:100%;height:100%;object-fit:cover}`;
  const cover = `<section class="sheet cover"><div class="cover-img">${img(images.hero, headline, 'hero')}</div><div class="cover-text"><h1>${esc(headline)}</h1>${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}${stats(facts, words)}</div></section>`;
  const photos = images.rooms.slice(0, 6);
  const gallery = `<section class="sheet"><div class="inner"><h2>${esc(words.gallery)}</h2>${copy.description ? `<p class="desc">${esc(copy.description)}</p>` : ''}${highlights(copy)}<div class="grid">${photos
    .map((photo) => `<div class="photo">${img(photo.dataUrl, photo.label, 'room')}<span>${esc(photo.label)}</span></div>`)
    .join('')}</div></div><div class="foot">${legal(copy, words, false)}</div></section>`;
  const plans = facts.plans
    .map(
      (plan) =>
        `<section class="sheet"><div class="inner"><h2>${esc(words.plan)}${facts.plans.length > 1 ? `: ${esc(plan.name)}` : ''}</h2><div class="plan">${plan.svg}</div></div><div class="foot">${legal(copy, words, true)}</div></section>`,
    )
    .join('');
  const closing = `<section class="sheet"><div class="inner"><h2>${esc(words.rooms)}</h2><table class="table">${facts.rooms
    .map((room) => `<tr><td>${esc(room.label)}</td><td>${esc(formatArea(room.areaM2))}</td></tr>`)
    .join('')}<tr><td><b>${esc(words.area)}</b></td><td><b>${esc(formatArea(facts.netAreaM2))}</b></td></tr></table>${images.rooms.at(-1) ? `<div class="closing-img">${img(images.rooms.at(-1)!.dataUrl, images.rooms.at(-1)!.label, 'room')}</div>` : ''}</div>${contact(copy, words)}<div class="foot" style="padding-top:3mm">${legal(copy, words, true)}</div></section>`;
  return page(copy, css, cover + gallery + plans + closing, headline);
}

function social(copy: MarketingCopy, facts: MarketingFacts, images: MarketingImages, words: Words, story: boolean): string {
  const headline = copy.headline || facts.title;
  const [w, h] = story ? [1080, 1920] : [1080, 1080];
  const scale = 1080 / 210;
  return page(
    copy,
    `html,body{width:${w}px;height:${h}px;overflow:hidden}
.post{width:${w}px;height:${h}px;position:relative;background:#14191e;color:#fff}
.bg{position:absolute;inset:0}.post::after{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgba(8,11,14,.92) ${story ? '38%' : '30%'},rgba(8,11,14,0) ${story ? '68%' : '72%'})}
.text{position:absolute;left:56px;right:56px;bottom:${story ? 220 : 44}px;z-index:1;display:flex;flex-direction:column;gap:18px}
h1{font-size:${story ? 86 : 70}px;line-height:1.12;font-weight:700}.tag{font-size:36px;opacity:.94}
.facts{display:flex;flex-wrap:wrap;gap:12px 34px;font-size:30px;font-weight:600}
.row{display:flex;justify-content:space-between;align-items:flex-end;gap:24px}.who{font-size:27px;line-height:1.4}.who span{display:block}
.price b{font-size:44px;display:block}.price{text-align:right;flex:none}.price small{font-size:22px;opacity:.85}
.logo{position:absolute;right:48px;top:${story ? 180 : 48}px;z-index:1;max-height:110px;max-width:280px;background:#fff;padding:12px;border-radius:8px}
.legal{color:#d3d9de;font-size:${2.1 * scale}px;line-height:1.35}`,
    `<div class="post">
      ${img(images.hero, headline, 'hero bg')}
      ${copy.logoDataUrl && SAFE_IMAGE.test(copy.logoDataUrl) ? `<img class="logo" src="${copy.logoDataUrl}" alt="">` : ''}
      <div class="text">
        <h1>${esc(headline)}</h1>
        ${copy.tagline ? `<p class="tag">${esc(copy.tagline)}</p>` : ''}
        <div class="facts">${[
          ...(facts.bedrooms > 0 ? [`${facts.bedrooms} ${facts.bedrooms === 1 ? words.bedroom : words.bedrooms}`] : []),
          ...(facts.bathrooms > 0 ? [`${facts.bathrooms} ${facts.bathrooms === 1 ? words.bathroom : words.bathrooms}`] : []),
          formatArea(facts.netAreaM2),
        ]
          .map((fact) => `<span>${esc(fact)}</span>`)
          .join('')}</div>
        <div class="row">
          <div class="who">${[copy.contactName, copy.phone, copy.website || copy.email].filter(Boolean).map((line) => `<span>${esc(line!)}</span>`).join('')}</div>
          ${copy.price ? `<div class="price"><small>${esc(words.price)}</small><b>${esc(copy.price)}</b></div>` : ''}
        </div>
        ${legal(copy, words, false)}
      </div>
    </div>`,
    headline,
  );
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
