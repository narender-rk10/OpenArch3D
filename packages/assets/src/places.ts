/**
 * Every country, its currency, and the cities people name, so a project can be set in any place and
 * priced, shown and described in that place's money. A city is only a way to find its country: a
 * project keeps its country's region id (for example "in"), and the city is not stored.
 *
 * Currencies are ISO 4217 codes. Country names come from the runtime's own locale data
 * (`Intl.DisplayNames`), so none are spelled out here and they follow the user's language.
 * @deterministic
 */

/** ISO 3166 country code, currency, and "L" where traffic keeps left. */
const COUNTRY_ROWS = `
AD EUR|AE AED|AF AFN|AG XCD L|AL ALL|AM AMD|AO AOA|AR ARS|AT EUR|AU AUD L|AZ AZN|BA BAM|BB BBD L|BD BDT L|BE EUR|BF XOF|BG EUR|BH BHD|BI BIF|BJ XOF|
BN BND L|BO BOB|BR BRL|BS BSD L|BT BTN L|BW BWP L|BY BYN|BZ BZD|CA CAD|CD CDF|CF XAF|CG XAF|CH CHF|CI XOF|CL CLP|CM XAF|CN CNY|CO COP|CR CRC|CU CUP|
CV CVE|CY EUR L|CZ CZK|DE EUR|DJ DJF|DK DKK|DM XCD L|DO DOP|DZ DZD|EC USD|EE EUR|EG EGP|ER ERN|ES EUR|ET ETB|FI EUR|FJ FJD L|FM USD|FR EUR|GA XAF|
GB GBP L|GD XCD L|GE GEL|GH GHS|GM GMD|GN GNF|GQ XAF|GR EUR|GT GTQ|GW XOF|GY GYD L|HN HNL|HR EUR|HT HTG|HU HUF|ID IDR L|IE EUR L|IL ILS|IN INR L|
IQ IQD|IR IRR|IS ISK|IT EUR|JM JMD L|JO JOD|JP JPY L|KE KES L|KG KGS|KH KHR|KI AUD L|KM KMF|KN XCD L|KP KPW|KR KRW|KW KWD|KZ KZT|LA LAK|LB LBP|
LC XCD L|LI CHF|LK LKR L|LR LRD|LS LSL L|LT EUR|LU EUR|LV EUR|LY LYD|MA MAD|MC EUR|MD MDL|ME EUR|MG MGA|MH USD|MK MKD|ML XOF|MM MMK|MN MNT|MR MRU|
MT EUR L|MU MUR L|MV MVR L|MW MWK L|MX MXN|MY MYR L|MZ MZN L|NA NAD L|NE XOF|NG NGN|NI NIO|NL EUR|NO NOK|NP NPR L|NR AUD L|NZ NZD L|OM OMR|PA PAB|
PE PEN|PG PGK L|PH PHP|PK PKR L|PL PLN|PS ILS|PT EUR|PW USD|PY PYG|QA QAR|RO RON|RS RSD|RU RUB|RW RWF|SA SAR|SB SBD L|SC SCR L|SD SDG|SE SEK|SG SGD L|
SI EUR|SK EUR|SL SLE|SM EUR|SN XOF|SO SOS|SR SRD L|SS SSP|ST STN|SV USD|SY SYP|SZ SZL L|TD XAF|TG XOF|TH THB L|TJ TJS|TL USD L|TM TMT|TN TND|TO TOP L|
TR TRY|TT TTD L|TV AUD L|TW TWD|TZ TZS L|UA UAH|UG UGX L|US USD|UY UYU|UZ UZS|VA EUR|VC XCD L|VE VES|VN VND|VU VUV|WS WST L|XK EUR|YE YER|ZA ZAR L|
ZM ZMW L|ZW ZWG L|
HK HKD L|MO MOP L|PR USD|GU USD|VI USD L|VG USD L|KY KYD L|BM BMD L|GI GIP|JE GBP L|GG GBP L|IM GBP L|FO DKK|GL DKK|NC XPF|PF XPF|AW AWG|CW ANG|SX ANG|
TC USD L|AI XCD L|MS XCD L|FK FKP L|SH SHP L|GP EUR|MQ EUR|RE EUR|GF EUR|YT EUR|AS USD|MP USD
`;

export interface Country {
  /** Lower-case ISO 3166 code, which is also the project's region id. */
  id: string;
  name: string;
  currency: string;
  /** Which side of the road traffic keeps. */
  drivesOn: 'left' | 'right';
}

const names = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
const currencyNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'currency' }) : null;
const safe = (get: () => string | undefined, fallback: string) => {
  try {
    return get() || fallback;
  } catch {
    return fallback;
  }
};

export const COUNTRIES: Country[] = COUNTRY_ROWS.split('|')
  .map((row) => row.trim().split(/\s+/))
  .filter((parts) => parts.length >= 2 && parts[0]!.length === 2)
  .map(([code, currency, side]) => ({
    id: code!.toLowerCase(),
    name: safe(() => names?.of(code!), code!),
    currency: currency!,
    drivesOn: side === 'L' ? ('left' as const) : ('right' as const),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** A country by its id (the region id), or undefined. */
export const countryOf = (id: string): Country | undefined => COUNTRIES.find((c) => c.id === id.toLowerCase());

/** The English name of a currency ("Indian Rupee"), or its code. */
export const currencyName = (code: string): string => safe(() => currencyNames?.of(code), code);

/** City, then its country's code. Big cities, every capital that is often asked for, and the Indian cities most projects name. */
const CITY_ROWS = `
IN: Mumbai, Delhi, New Delhi, Bengaluru, Bangalore, Hyderabad, Chennai, Kolkata, Pune, Ahmedabad, Jaipur, Surat, Lucknow, Kanpur, Nagpur, Indore, Thane, Bhopal, Visakhapatnam, Patna, Vadodara, Ghaziabad, Ludhiana, Agra, Nashik, Faridabad, Meerut, Rajkot, Kalyan, Vasai, Varanasi, Srinagar, Aurangabad, Dhanbad, Amritsar, Navi Mumbai, Prayagraj, Ranchi, Howrah, Coimbatore, Jabalpur, Gwalior, Vijayawada, Jodhpur, Madurai, Raipur, Kota, Chandigarh, Guwahati, Mysuru, Mysore, Gurugram, Gurgaon, Noida, Kochi, Thiruvananthapuram, Panaji, Goa, Dehradun, Udaipur, Bhubaneswar, Shimla, Jamshedpur, Mangaluru, Bareilly, Aligarh, Jalandhar, Tiruchirappalli, Salem, Warangal, Guntur, Bikaner, Amravati, Nanded, Kolhapur, Sangli, Ajmer, Ujjain, Siliguri, Jammu, Leh, Gandhinagar, Puducherry, Kalyan-Dombivli
US: New York, Los Angeles, Chicago, Houston, Phoenix, Philadelphia, San Antonio, San Diego, Dallas, San Jose, Austin, Jacksonville, Fort Worth, Columbus, Charlotte, San Francisco, Indianapolis, Seattle, Denver, Washington, Boston, El Paso, Nashville, Detroit, Oklahoma City, Portland, Las Vegas, Memphis, Louisville, Baltimore, Milwaukee, Albuquerque, Tucson, Fresno, Sacramento, Kansas City, Atlanta, Miami, Orlando, Tampa, Minneapolis, Cleveland, New Orleans, Honolulu, Salt Lake City, Pittsburgh, Cincinnati, St. Louis, Raleigh
GB: London, Birmingham, Manchester, Glasgow, Liverpool, Leeds, Sheffield, Edinburgh, Bristol, Cardiff, Belfast, Newcastle, Nottingham, Leicester, Southampton, Oxford, Cambridge, Brighton, Aberdeen
CA: Toronto, Montreal, Vancouver, Calgary, Edmonton, Ottawa, Winnipeg, Quebec City, Hamilton, Halifax, Victoria
AU: Sydney, Melbourne, Brisbane, Perth, Adelaide, Gold Coast, Canberra, Newcastle NSW, Hobart, Darwin
NZ: Auckland, Wellington, Christchurch, Queenstown
AE: Dubai, Abu Dhabi, Sharjah, Ajman, Ras Al Khaimah
SA: Riyadh, Jeddah, Mecca, Medina, Dammam, Khobar, NEOM
QA: Doha
KW: Kuwait City
BH: Manama
OM: Muscat
IL: Tel Aviv, Jerusalem, Haifa
TR: Istanbul, Ankara, Izmir, Antalya, Bursa
EG: Cairo, Alexandria, Giza, New Cairo
ZA: Johannesburg, Cape Town, Durban, Pretoria, Port Elizabeth, Gqeberha
NG: Lagos, Abuja, Kano, Ibadan, Port Harcourt
KE: Nairobi, Mombasa
GH: Accra, Kumasi
ET: Addis Ababa
TZ: Dar es Salaam, Dodoma, Zanzibar
UG: Kampala
MA: Casablanca, Rabat, Marrakesh, Tangier
DZ: Algiers
TN: Tunis
SN: Dakar
DE: Berlin, Hamburg, Munich, Cologne, Frankfurt, Stuttgart, Düsseldorf, Leipzig, Dortmund, Essen, Bremen, Dresden, Hanover, Nuremberg
FR: Paris, Marseille, Lyon, Toulouse, Nice, Nantes, Strasbourg, Montpellier, Bordeaux, Lille
IT: Rome, Milan, Naples, Turin, Palermo, Genoa, Bologna, Florence, Venice, Verona
ES: Madrid, Barcelona, Valencia, Seville, Zaragoza, Málaga, Bilbao
PT: Lisbon, Porto
NL: Amsterdam, Rotterdam, The Hague, Utrecht, Eindhoven
BE: Brussels, Antwerp, Ghent
AT: Vienna, Graz, Salzburg
CH: Zurich, Geneva, Basel, Bern, Lausanne
SE: Stockholm, Gothenburg, Malmö
NO: Oslo, Bergen
DK: Copenhagen, Aarhus
FI: Helsinki, Espoo, Tampere
IE: Dublin, Cork
PL: Warsaw, Kraków, Łódź, Wrocław, Poznań, Gdańsk
CZ: Prague, Brno
HU: Budapest
RO: Bucharest, Cluj-Napoca
BG: Sofia
GR: Athens, Thessaloniki
HR: Zagreb, Split
RS: Belgrade
UA: Kyiv, Kharkiv, Odesa, Lviv
RU: Moscow, Saint Petersburg, Novosibirsk, Yekaterinburg, Kazan
BY: Minsk
KZ: Almaty, Astana
UZ: Tashkent, Samarkand
GE: Tbilisi
AM: Yerevan
AZ: Baku
CN: Beijing, Shanghai, Guangzhou, Shenzhen, Chengdu, Chongqing, Tianjin, Wuhan, Hangzhou, Xi'an, Nanjing, Suzhou, Shenyang, Harbin, Qingdao, Dalian, Xiamen
HK: Hong Kong
MO: Macau
TW: Taipei, Kaohsiung, Taichung
JP: Tokyo, Osaka, Yokohama, Nagoya, Sapporo, Kobe, Kyoto, Fukuoka, Hiroshima, Sendai
KR: Seoul, Busan, Incheon, Daegu
SG: Singapore
MY: Kuala Lumpur, George Town, Johor Bahru, Putrajaya
TH: Bangkok, Chiang Mai, Phuket, Pattaya
VN: Hanoi, Ho Chi Minh City, Da Nang, Haiphong
ID: Jakarta, Surabaya, Bandung, Medan, Bali, Denpasar
PH: Manila, Quezon City, Cebu, Davao
KH: Phnom Penh
LA: Vientiane
MM: Yangon, Naypyidaw, Mandalay
BD: Dhaka, Chittagong, Khulna
LK: Colombo, Kandy
NP: Kathmandu, Pokhara
PK: Karachi, Lahore, Islamabad, Rawalpindi, Faisalabad, Peshawar
AF: Kabul
IR: Tehran, Isfahan, Mashhad
IQ: Baghdad, Erbil
JO: Amman
LB: Beirut
MX: Mexico City, Guadalajara, Monterrey, Puebla, Tijuana, Cancún
BR: São Paulo, Rio de Janeiro, Brasília, Salvador, Fortaleza, Belo Horizonte, Manaus, Curitiba, Recife, Porto Alegre
AR: Buenos Aires, Córdoba, Rosario, Mendoza
CL: Santiago, Valparaíso
CO: Bogotá, Medellín, Cali, Cartagena
PE: Lima, Cusco
VE: Caracas
EC: Quito, Guayaquil
UY: Montevideo
BO: La Paz
PY: Asunción
PA: Panama City
CR: San José
CU: Havana
DO: Santo Domingo
JM: Kingston
`;

export interface Place {
  kind: 'country' | 'city';
  /** The region id of the country the place is in. */
  id: string;
  /** What to show: "Mumbai, India" or "India". */
  label: string;
  currency: string;
}

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const CITIES: { city: string; country: string }[] = CITY_ROWS.trim()
  .split('\n')
  .flatMap((line) => {
    const [code, list] = line.split(':');
    return (list ?? '').split(',').map((city) => ({ city: city.trim(), country: code!.trim().toLowerCase() }));
  })
  .filter((c) => c.city && countryOf(c.country));

const INDEX: { place: Place; key: string; rank: number }[] = [
  ...COUNTRIES.map((c) => ({ place: { kind: 'country' as const, id: c.id, label: c.name, currency: c.currency }, key: fold(`${c.name} ${c.id} ${c.currency} ${currencyName(c.currency)}`), rank: 0 })),
  ...CITIES.map(({ city, country }) => {
    const c = countryOf(country)!;
    return { place: { kind: 'city' as const, id: c.id, label: `${city}, ${c.name}`, currency: c.currency }, key: fold(`${city} ${c.name}`), rank: 1 };
  }),
];

/**
 * Places that match what was typed: a country, a city, a currency code ("INR") or a currency name
 * ("rupee"). Names that start with the text come first, then names with it inside.
 * @deterministic
 */
export function searchPlaces(query: string, limit = 12): Place[] {
  const q = fold(query);
  if (!q) return COUNTRIES.slice(0, limit).map((c) => ({ kind: 'country', id: c.id, label: c.name, currency: c.currency }));
  const scored: { place: Place; score: number }[] = [];
  for (const entry of INDEX) {
    const at = entry.key.indexOf(q);
    if (at < 0) continue;
    const word = at === 0 || entry.key[at - 1] === ' ';
    scored.push({ place: entry.place, score: (word ? 0 : 10) + (at === 0 ? 0 : 3) + entry.rank });
  }
  return scored.sort((a, b) => a.score - b.score || a.place.label.localeCompare(b.place.label)).slice(0, limit).map((s) => s.place);
}
