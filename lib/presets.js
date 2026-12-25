'use strict';

const { loadDotEnv, parseJsonEnv } = require('./env');
loadDotEnv();

const API_VERSION = process.env.META_API_VERSION || 'v22.0';
const DEFAULT_SPONSOR_PAGE = process.env.DEFAULT_SPONSOR_PAGE || '';
const DEFAULT_LINK = process.env.DEFAULT_DEST_URL || 'https://example.com/product';

const DRIVE_ROOTS = {
  AT: process.env.DRIVE_ROOT_AT || '',
  MT: process.env.DRIVE_ROOT_MT || ''
};

const DEFAULT_OFFERS = { AT: [], MT: [] };
const KNOWN_AT_ROOTS = [];

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'm4v', 'avi', 'wmv', 'flv', 'mkv', 'webm']);

const CANON_LANGS = {
  english: 'English', eng: 'English', en: 'English',
  hindi: 'Hindi', hin: 'Hindi', hi: 'Hindi',
  kannada: 'Kannada', kanada: 'Kannada', kannad: 'Kannada', kan: 'Kannada', kn: 'Kannada',
  tamil: 'Tamil', tam: 'Tamil', ta: 'Tamil',
  telugu: 'Telugu', tel: 'Telugu', te: 'Telugu',
  marathi: 'Marathi', mar: 'Marathi', mr: 'Marathi',
  bengali: 'Bengali', ben: 'Bengali', bangla: 'Bengali', bn: 'Bengali',
  gujarati: 'Gujarati', guj: 'Gujarati', gu: 'Gujarati',
  malayalam: 'Malayalam', mal: 'Malayalam', ml: 'Malayalam',
  punjabi: 'Punjabi', pun: 'Punjabi', pa: 'Punjabi',
  odia: 'Odia', oriya: 'Odia', or: 'Odia',
  bhojpuri: 'Bhojpuri', bho: 'Bhojpuri', bhoj: 'Bhojpuri',
  haryanvi: 'Haryanvi', haryanavi: 'Haryanvi', har: 'Haryanvi',
  assamese: 'Assamese', asm: 'Assamese',
  marwari: 'Marwari', marwadi: 'Marwari', marvari: 'Marwari', marwar: 'Marwari'
};

// Ad Accounts loaded strictly from .env (META_ACCOUNTS_JSON) or added via Settings UI
const rawEnvAccounts = parseJsonEnv('META_ACCOUNTS_JSON', {});
const DEFAULT_ACCOUNTS = {};
for (const [k, v] of Object.entries(rawEnvAccounts || {})) {
  if (!v || typeof v !== 'object') continue;
  const key = String(v.name || k).trim().toUpperCase();
  DEFAULT_ACCOUNTS[key] = {
    ...v,
    name: key,
    partnerSponsor: v.partnerSponsor || DEFAULT_SPONSOR_PAGE
  };
}

const KNOWN_ACCOUNT_PIXELS = parseJsonEnv('KNOWN_ACCOUNT_PIXELS_JSON', {});

const VALUE_RULE_CACHE = parseJsonEnv('VALUE_RULE_CACHE_JSON', {});

const LOCATION_PRESETS = [
  'PAN India', 'APTS', 'South 4 States', 'Tier 1 Cities',
  'Uttar Pradesh', 'Maharashtra', 'West Bengal', 'Bihar', 'Karnataka',
  'Gujarat', 'Rajasthan', 'Madhya Pradesh', 'Delhi Main', 'Delhi UP', 'Delhi HR', 'Delhi', 'Punjab', 'Haryana',
  'Tamil Nadu', 'Kerala', 'Odisha', 'Assam', 'Goa', 'Chhattisgarh', 'Jharkhand', 'Uttarakhand'
];

const LOCATION_EXPANSIONS = {
  'PAN INDIA': 'India',
  APTS: 'Andhra Pradesh, Telangana',
  'DELHI MAIN': 'Delhi',
  'DELHI UP': 'Delhi, Uttar Pradesh',
  'DELHI HR': 'Delhi, Haryana',
  'SOUTH 4 STATES': 'Karnataka, Tamil Nadu, Kerala, Andhra Pradesh, Telangana',
  'TIER 1 CITIES': 'Mumbai, Bangalore, Delhi, Hyderabad, Chennai, Kolkata, Pune, Ahmedabad'
};

const IN_REGION_KEYS = {
  'ANDHRA PRADESH': '1724', 'TELANGANA': '4100', 'UTTAR PRADESH': '1754',
  'MAHARASHTRA': '1735', 'TAMIL NADU': '1744', 'KARNATAKA': '1738',
  'KERALA': '1733', 'GUJARAT': '1729', 'RAJASTHAN': '1743',
  'MADHYA PRADESH': '1753', 'BIHAR': '1752', 'ODISHA': '1740',
  'PUNJAB': '1742', 'HARYANA': '1730', 'ASSAM': '1725',
  'WEST BENGAL': '1746', 'DELHI': '1728', 'JAMMU AND KASHMIR': '1732',
  'CHANDIGARH': '1726', 'JHARKHAND': '1756', 'CHHATTISGARH': '1755',
  'UTTARAKHAND': '1757', 'GOA': '1751', 'HIMACHAL PRADESH': '1731'
};

const IN_CITY_KEYS = {
  MUMBAI: '1020323', BENGALURU: '1017930', BANGALORE: '1017930',
  DELHI: '1023040', HYDERABAD: '1027234', CHENNAI: '1021534',
  KOLKATA: '1028759', PUNE: '1021095', AHMEDABAD: '1016412'
};

function makeLocationSlug(name) {
  return 'loc_' + String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

const envCustomLocations = parseJsonEnv('CUSTOM_LOCATIONS_JSON', null);
const DEFAULT_LOCATIONS = (Array.isArray(envCustomLocations) && envCustomLocations.length)
  ? envCustomLocations
  : LOCATION_PRESETS.map(name => {
    const up = name.toUpperCase();
    const expanded = LOCATION_EXPANSIONS[up] || name;
    let kind = 'state';
    if (up === 'PAN INDIA') kind = 'country';
    else if (LOCATION_EXPANSIONS[up]) kind = 'cluster';
    return {
      id: makeLocationSlug(name),
      name,
      kind,
      placesText: expanded,
      radiusKm: 40,
      geoItems: [],
      builtIn: true
    };
  });

const envCustomIgPresets = parseJsonEnv('CUSTOM_IG_PRESETS_JSON', null);
// All 36 Master IG Presets (MT + AT)
const MASTER_IG_PRESETS = (Array.isArray(envCustomIgPresets) && envCustomIgPresets.length)
  ? envCustomIgPresets
  : [
  { name: 'Broad (No IG)', keywords: '', notes: 'Broad Audience without Interest Restrictions' },
  { name: 'MT V2', keywords: 'Tea, Milk, Dairy, Coffee', notes: 'MT Core Beverages & Dairy' },
  { name: 'MT V3', keywords: 'Tea, Milk, Dairy', notes: 'MT Tea & Dairy' },
  { name: 'MT IG2', keywords: 'Cooking, Recipes, Taste, Taste of Home, Snack Food, Supermarket, Biscuit (baked goods)', notes: 'MT Home Cooking & Snacks' },
  { name: 'MT new IG1', keywords: 'Dairy Product (DP), Biscuit, Dairy', notes: 'MT Dairy & Biscuits' },
  { name: 'MT new IG2', keywords: 'Taste, Taste of Home, Coffee', notes: 'MT Taste & Coffee' },
  { name: 'MT IG3', keywords: 'Milk, Dairy, Drive to stop diabetes 300, Healthcare and medical services', notes: 'MT Dairy & Diabetes/Healthcare' },
  { name: 'MT IG4', keywords: 'Tea, Matcha, Iced tea, Oolong, Black tea', notes: 'MT Tea Connoisseurs' },
  { name: 'MT IG5', keywords: 'Healthy diet, Human nutrition, Vitamins and nutritional supplements', notes: 'MT Nutrition & Diet' },
  { name: 'MT IG6', keywords: 'Strength training, Functional training, Fitness boot camp, Planet Fitness, Life Time Fitness, GoodLife Fitness, Vida Fitness', notes: 'MT Active Gym & Training' },
  { name: 'MT IG7', keywords: 'Sleep, Hatha yoga, Yoga Journal, Wellness, Healthy habits, Collagen', notes: 'MT Yoga & Sleep Wellness' },
  { name: 'MT IG8', keywords: 'Luxury watches, Luxury travel, Equinox Fitness, Away from family, MyFitnessPal', notes: 'MT Premium Fitness & Affluent' },
  { name: '1 Old', keywords: 'Diet Fitness, Organic food, Healthy habits, Healthy lifestyles, Healthy diet, Natural foods, Vitamins and nutritional supplements, plant-based diet, Living Healthy, healthy eating recipes, Fitness and wellness', notes: 'AT Classic IG 1 Old' },
  { name: '1 New', keywords: 'Healthy lifestyles, Vitamins and nutritional supplements, Diet Fitness, Living Healthy, Healthy habits, Plant-based diet, drive to stop diabetes 300', notes: 'AT IG 1 New (Diabetes + Diet)' },
  { name: '2', keywords: "organic food markets, nature's path organic foods, sleep, wellness, probiotics, human nutrition, health food store, healthy food, vegetarian cuisine, matcha, oolong tea, iced tea, Wellness Seekers, Healthy Eaters", notes: 'AT Organic & Gut Health' },
  { name: '3A', keywords: 'Health club (fitness), Physical exercise (fitness), MyFitnessPal (fitness), Strength training (fitness), bodybuilding and fitness (fitness), Fitness boot camp, CrossFit (fitness), CrossFit Games, Functional Fitness, Fitness and Figure competition', notes: 'AT Intense Fitness & Gyms' },
  { name: '3D', keywords: 'Hair care, Equinox Fitness, Life Time Fitness, GoodLife Fitness, Planet Fitness, anytime fitness, Vida Fitness, Lifestyle brand, Breakfast, Foodie', notes: 'AT 3D Premium Fitness & Foodie' },
  { name: '5', keywords: 'black tea, herbal tea, green tea, matcha, self care, human nutrition, collagen', notes: 'AT Tea & Self Care' },
  { name: '6', keywords: 'E-commerce, Shopping, Luxury goods, Online shopping, Engaged shoppers, Frequent travellers, Frequent international travellers, People in India who prefer high-value goods, People in Indonesia who prefer high-value goods', notes: 'AT Affluent Online Shoppers' },
  { name: '7', keywords: 'yoga, meditations', notes: 'AT Focused Yoga & Meditation' },
  { name: '8', keywords: 'Health digest, Health and wellness creators, Healthy life, Healthcare and medical services, Bubble tea, Coffee, Coffee lovers, Soup, Fruit salad, Vegetable juice, Health alternative, Healthy snacks', notes: 'AT Healthy Beverages & Creators' },
  { name: '9', keywords: 'Online shopping, People in India who prefer mid- and high-value goods, Herb, Health & wellness, Tea, Personal care, Organic food, Healthy diet, Self care, Yoga Journal, Natural product', notes: 'AT Mid/High Value Herbal Buyers' },
  { name: '10', keywords: 'Hatha yoga, Indian cuisine, Classical music, Cinema of India, Music of India, Away from family, Breaking news, Black tea, Personal care, Healthy habits, Plant-based diet', notes: 'AT Cultural & Away-from-Family' },
  { name: '9a', keywords: "culture of india (arts and culture), Nature's Path Organic Foods, Organic product (food and drink), South Indian cuisine", notes: 'AT South India & Culture' },
  { name: '9b', keywords: 'Fitness and wellness, Physical exercise, Human nutrition', notes: 'AT Core Fitness & Nutrition' },
  { name: '9a+9b', keywords: "culture of india (arts and culture), Nature's Path Organic Foods, Organic product (food and drink), South Indian cuisine, Fitness and wellness, Physical exercise, Human nutrition", notes: 'AT Combined 9a + 9b' },
  { name: '11', keywords: 'air travel, luxury vehicle, luxury travel, luxury watches, md/ceo, vice president', notes: 'AT Executives & Luxury Travel' },
  { name: 'Luxury Affluent', keywords: 'international travellers, pvr, multiplexes, flight tickets, hotels, high end devices, cars, high value fashion apparels accessories, luxury tags, footbrands, localities and societies, titles (vp, ceo)', notes: 'AT High-Value Luxury & Travellers' },
  { name: '16', keywords: 'coffee lovers, Bubble tea, Yoga Journal, Hatha yoga, Health Digest, Health and wellness creators, Healthcare and medical services, Away from family', notes: 'AT IG 16 Wellness & Beverages' },
  { name: '18', keywords: 'luxury watches, Equinox Fitness, Healthcare and medical services, Away from family', notes: 'AT IG 18 Luxury & Healthcare' },
  { name: 'P 1', keywords: "Strength training, MyFitnessPal, Fitness boot camp, Nature's Path Organic Foods, Organic food markets", notes: 'AT Performance 1' },
  { name: 'P 2', keywords: 'sleep, Healthy life, Probiotic, Healthy food, Vegetarian cuisine', notes: 'AT Performance 2' },
  { name: 'NEW 1', keywords: 'Iced tea, Probiotic (diets), Hatha yoga, Breaking news (news service), Drive to Stop Diabetes 300', notes: 'AT New 1 (Probiotic & Diabetes)' },
  { name: 'NEW 2', keywords: 'coffee lovers (coffee), Herb, Lifestyle brand, Yoga Journal, Vitamins and nutritional supplements (food supplements)', notes: 'AT New 2 (Herb & Supplements)' },
  { name: 'NEW 3', keywords: 'Bubble tea, Planet Fitness, Herbal tea, MyFitnessPal (fitness), People in India who prefer mid- and high-value goods', notes: 'AT New 3 (High-Value Herbal)' },
  { name: 'SP2', keywords: 'culture of india, Folk music, North Indian cuisine, Cinema of India, Newspapers', notes: 'AT Special 2 North India' }
  ];

const DEFAULT_AD_COPIES = parseJsonEnv('DEFAULT_AD_COPIES_JSON', {
  english: {
    lang: 'English',
    primaryText: 'Discover our featured formula today. Limited-time offer available now!',
    headline: 'Shop Now | Special Offer',
    description: 'Quality guaranteed. Fast nationwide delivery.',
    cta: 'ORDER_NOW'
  },
  hindi: {
    lang: 'Hindi',
    primaryText: 'आज ही ऑर्डर करें और विशेष ऑफर का लाभ उठाएं!',
    headline: 'अभी ऑर्डर करें | स्पेशल ऑफर',
    description: 'प्रीमियम क्वालिटी और तेज़ डिलीवरी।',
    cta: 'ORDER_NOW'
  }
});

function norm(s) { return String(s || '').trim().toLowerCase(); }
function alnum(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function canonLang(x) { return CANON_LANGS[norm(x)] || ''; }

function extractNumericId(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  const m = s.match(/(\d{6,})/);
  return m ? m[1] : s.replace(/[^0-9]/g, '');
}

function lev(a, b) {
  const m = [];
  for (let i = 0; i <= b.length; i++) m[i] = [i];
  for (let j = 0; j <= a.length; j++) m[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      m[i][j] = b.charAt(i - 1) === a.charAt(j - 1)
        ? m[i - 1][j - 1]
        : Math.min(m[i - 1][j - 1] + 1, Math.min(m[i][j - 1] + 1, m[i - 1][j] + 1));
    }
  }
  return m[b.length][a.length];
}

function formatIGGroup(rawIG) {
  const s = String(rawIG || '').trim();
  if (!s || s.toLowerCase().includes('broad')) return 'Broad';
  if (/^MT\s+/i.test(s)) return s.replace(/\s+/g, ' ');
  if (/^P\s*\d+/i.test(s)) return s.replace(/\s+/g, '').toUpperCase();
  if (/^NEW\s*\d+/i.test(s)) return s.replace(/\s+/g, '').toUpperCase();
  if (/^SP\d+/i.test(s)) return s.toUpperCase();
  if (/^Luxury/i.test(s)) return 'Luxury';
  if (/^(?:IG\s*)?1\s*Old$/i.test(s)) return 'IG1 Old';
  if (/^(?:IG\s*)?1\s*New$/i.test(s)) return 'IG1 New';
  if (/^\d+[a-z]*\s*\+\s*\d*[a-z]*$/i.test(s)) return 'IG' + s.replace(/\s+/g, '').toUpperCase();
  const m1 = s.match(/^IG\s*[-_]?\s*(\d+\w*)/i);
  if (m1) return 'IG' + m1[1].toUpperCase();
  const m2 = s.match(/^(\d+[a-zA-Z]*)$/);
  if (m2) return 'IG' + m2[1].toUpperCase();
  const m3 = s.match(/^(IG\w+)/i);
  if (m3) return m3[1].toUpperCase();
  const clean = s.split(/[-–—(]/)[0].trim();
  if (/^\d+/.test(clean)) return 'IG' + clean.replace(/\s+/g, '').toUpperCase();
  return clean;
}

function computeCampName(product, state, ig, budgetMode, campNum, attribution = '7-1-1', goalOrStrat = 'CPT') {
  const p = String(product || 'AT').trim().toUpperCase();
  const prefix = p === 'MT' ? 'MT ' : (p === 'BOTH' ? 'AT+MT ' : '');
  const st = String(state || 'PAN India').trim();
  const bm = String(budgetMode || 'ABO').trim().toUpperCase();
  const cn = campNum || 'Camp 1';
  const goalTag = /roas/i.test(String(goalOrStrat || '')) ? 'ROAS' : 'CPT';
  const attrCode = String(attribution || '7-1-1').replace(/[^0-9]/g, '') || '711';
  return `${prefix}${st} ${formatIGGroup(ig)} ${cn} ${bm} ${goalTag} ${attrCode}`.replace(/\s+/g, ' ').trim();
}

// AdSet naming intentionally never includes state names (state belongs strictly at Campaign level)
function pinAdsetName() {
  return '';
}

function computeAdsetName(product, offer, lang, setNum) {
  const rawP = String(product || 'AT').trim().toUpperCase();
  const p = rawP === 'BOTH' ? 'AT+MT' : rawP;
  const o = String(offer || '').trim();
  const l = String(lang || '').trim();
  return [p, o, l, `Series ${setNum || 1}`].filter(Boolean).join(' ');
}

function normalizeKeywordsList(kw) {
  if (Array.isArray(kw)) {
    return kw.map(x => String(x || '').trim()).filter(Boolean);
  }
  if (typeof kw === 'string') {
    return kw.split(/[,;\n]+|\s+or\s+/i).map(x => x.trim()).filter(Boolean);
  }
  return [];
}

function keywordsToString(kw) {
  return normalizeKeywordsList(kw).join(', ');
}

function buildIGLookupMap(igList) {
  const map = { 'BROAD (NO IG)': '', BROAD: '' };
  const register = (key, val) => {
    const up = String(key || '').trim().toUpperCase();
    if (!up) return;
    const strVal = Array.isArray(val) ? keywordsToString(val) : String(val || '').trim();
    map[up] = strVal;
    if (/^\d+[A-Z0-9+]*$/.test(up)) {
      map['IG' + up] = strVal;
      map['IG ' + up] = strVal;
    } else if (/^IG\s*\d+/.test(up)) {
      const bare = up.replace(/^IG\s*/, '');
      map['IG' + bare] = strVal;
      map['IG ' + bare] = strVal;
      map[bare] = strVal;
    }
    if (up === '1 OLD') { map['IG1 OLD'] = strVal; map['IG 1 OLD'] = strVal; map.IG1 = strVal; map['IG 1'] = strVal; }
    if (up === '1 NEW') { map['IG1 NEW'] = strVal; map['IG 1 NEW'] = strVal; }
  };
  (igList || MASTER_IG_PRESETS).forEach(item => {
    if (item && item.name) register(item.name, item.keywords);
  });
  return map;
}

// State → allowed ad languages (team rule, 11 Dec 2026):
//  • every state = its own language + Hindi + English
//  • SOUTH states (AP / Telangana / Karnataka / Tamil Nadu / Kerala) do NOT run Hindi
//  • "North" multi-state campaigns: Hindi, English + north languages; "South": English + south languages, no Hindi
//  • an ad / ad set with no language in its name counts as Hindi
const SOUTH_LANGS = ['english', 'telugu', 'kannada', 'tamil', 'malayalam'];
// Marwari is ONLY for Rajasthan (not Delhi, Maharashtra or North multi-state campaigns)
const NORTH_LANGS = ['hindi', 'english', 'marathi', 'bengali', 'bhojpuri', 'haryanvi', 'punjabi', 'gujarati', 'odia', 'assamese'];
const STATE_ALLOWED_LANGS = {
  'delhi main': ['hindi', 'english'],
  'delhi up': ['hindi', 'english', 'bhojpuri'],
  'delhi hr': ['hindi', 'english', 'haryanvi'],
  'delhi': ['hindi', 'english'],
  'delhi / ncr': ['hindi', 'english'],
  'ncr': ['hindi', 'english'],
  'uttar pradesh': ['hindi', 'english', 'bhojpuri'],
  'up': ['hindi', 'english', 'bhojpuri'],
  'bihar': ['hindi', 'english', 'bhojpuri'],
  'jharkhand': ['hindi', 'english', 'bhojpuri'],
  'maharashtra': ['marathi', 'hindi', 'english'],
  'west bengal': ['bengali', 'hindi', 'english'],
  'bengal': ['bengali', 'hindi', 'english'],
  'haryana': ['haryanvi', 'hindi', 'english'],
  'madhya pradesh': ['hindi', 'english'],
  'mp': ['hindi', 'english'],
  'rajasthan': ['marwari', 'hindi', 'english'],
  'uttarakhand': ['hindi', 'english'],
  'himachal pradesh': ['hindi', 'english'],
  'chhattisgarh': ['hindi', 'english'],
  'jammu & kashmir': ['hindi', 'english'],
  'punjab': ['punjabi', 'hindi', 'english'],
  'gujarat': ['gujarati', 'hindi', 'english'],
  'odisha': ['odia', 'hindi', 'english'],
  'orissa': ['odia', 'hindi', 'english'],
  'assam': ['assamese', 'hindi', 'english'],
  'goa': ['english', 'marathi', 'hindi'],
  // South — no Hindi
  'andhra pradesh': ['telugu', 'english'],
  'telangana': ['telugu', 'english'],
  'andhra pradesh & telangana': ['telugu', 'english'],
  'apts': ['telugu', 'english'],
  'karnataka': ['kannada', 'english'],
  'tamil nadu': ['tamil', 'english'],
  'tamilnadu': ['tamil', 'english'],
  'kerala': ['malayalam', 'english'],
  // multi-state campaigns
  'north india': NORTH_LANGS,
  'south india': SOUTH_LANGS,
  'pan india': ['*']
};

const META_LOCALE_BY_LANG = {
  english: 1001,
  hindi: 46,
  marathi: 81,
  telugu: 49,
  bengali: 45,
  tamil: 48,
  kannada: 75,
  malayalam: 50,
  gujarati: 67,
  punjabi: 47,
  urdu: 90
};

const DEFAULT_DESC_BY_LANG = {
  english: 'Arjuna Chhal, Ashwagandha & Green Tea blended for daily cardiovascular wellness. 50 tea bags. #ArjunaTea #HeartWellness',
  hindi: 'दैनिक हृदय स्वास्थ्य के लिए अर्जुन की छाल, अश्वगंधा और ग्रीन टी का मिश्रण। 50 टी बैग्स। #ArjunaTea #HeartWellness',
  marathi: 'दररोजच्या हृदय आरोग्यासाठी अर्जुन साल, अश्वगंधा आणि ग्रीन टी यांचे मिश्रण. ५० टी बॅग्स. #ArjunaTea #HeartWellness',
  telugu: 'ప్రతిరోజూ గుండె ఆరోగ్యం కోసం అర్జున బెరడు, అశ్వగంధ & గ్రీన్ టీ మిశ్రమం. 50 టీ బ్యాగ్స్. #ArjunaTea #HeartWellness',
  bengali: 'দৈনন্দিন হৃদযন্ত্রের সুস্থতার জন্য অর্জুন ছাল, অশ্বগন্ধা ও গ্রিন টি-র মিশ্রণ। ৫০টি টি ব্যাগ। #ArjunaTea #HeartWellness',
  tamil: 'தினசரி இதய ஆரோக்கியத்திற்காக அர்ஜுனா பட்டை, அஸ்வகந்தா & கிரீன் டீ கலவை. 50 டீ பேக்குகள். #ArjunaTea #HeartWellness',
  kannada: 'ದೈನಂದಿನ ಹೃದಯ ಆರೋಗ್ಯಕ್ಕಾಗಿ ಅರ್ಜುನ ತೊಗಟೆ, ಅಶ್ವಗಂಧ ಮತ್ತು ಗ್ರೀನ್ ಟೀ ಮಿಶ್ರಣ. 50 ಟೀ ಬ್ಯಾಗ್‌ಗಳು. #ArjunaTea #HeartWellness',
  malayalam: 'ദൈനംദിന ഹൃദയാരോഗ്യത്തിനായി അർജുന തൊലി, അശ്വഗന്ധ, ഗ്രീൻ ടീ മിശ്രിതം. 50 ടീ ബാഗുകൾ. #ArjunaTea #HeartWellness',
  gujarati: 'દૈનિક હૃદય આરોગ્ય માટે અર્જુન છાલ, અશ્વગંધા અને ગ્રીન ટીનું મિશ્રણ. 50 ટી બેગ્સ. #ArjunaTea #HeartWellness',
  punjabi: 'ਰੋਜ਼ਾਨਾ ਦਿਲ ਦੀ ਸਿਹਤ ਲਈ ਅਰਜੁਨ ਛਿੱਲ, ਅਸ਼ਵਗੰਧਾ ਅਤੇ ਗ੍ਰੀਨ ਟੀ ਦਾ ਮਿਸ਼ਰਣ। 50 ਟੀ ਬੈਗਜ਼। #ArjunaTea #HeartWellness',
  urdu: 'روزانہ دل کی صحت کے لیے ارجن کی چھال، اشوگندھا اور گرین ٹی کا مرکب۔ 50 ٹی بیگز۔ #ArjunaTea #HeartWellness'
};

let customStateLangMap = {};

function normalizeLangListInput(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,;|/\n]+/);
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    if (trimmed === '*' || /^all$/i.test(trimmed)) {
      if (!seen.has('*')) { seen.add('*'); out.push('*'); }
      continue;
    }
    const low = String(canonLang(trimmed) || trimmed).trim().toLowerCase();
    if (low && !seen.has(low)) {
      seen.add(low);
      out.push(low);
    }
  }
  return out;
}

function syncLocationLanguages(locations) {
  const next = {};
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      if (!loc || !loc.name || !Array.isArray(loc.languages) || !loc.languages.length) continue;
      const cleaned = normalizeLangListInput(loc.languages);
      if (cleaned.length) {
        next[String(loc.name).trim().toLowerCase()] = cleaned;
      }
    }
  }
  customStateLangMap = next;
  return customStateLangMap;
}

function getEffectiveStateLangMap() {
  return { ...STATE_ALLOWED_LANGS, ...customStateLangMap };
}

function getAllowedLangsForState(state, { onlyMetaLocales = false } = {}) {
  const raw = String(state || '').split('||')[0].trim().toLowerCase();
  const langMap = getEffectiveStateLangMap();
  let list = [];
  if (raw && langMap[raw]) {
    list = langMap[raw].slice();
  } else if (raw && raw !== 'unmapped' && raw !== 'pan india') {
    const matchedKeys = Object.keys(langMap)
      .filter(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && raw.includes(k))
      .sort((a, b) => b.length - a.length);
    const seen = new Set();
    for (const k of matchedKeys) {
      for (const l of langMap[k]) {
        if (!seen.has(l)) { seen.add(l); list.push(l); }
      }
    }
  }
  if (!list.length || list.includes('*')) {
    list = ['hindi', 'english'];
  }
  const out = [];
  const seenCanon = new Set();
  for (const l of list) {
    if (l === '*') continue;
    const c = canonLang(l) || l;
    const low = c.toLowerCase();
    if (onlyMetaLocales && !META_LOCALE_BY_LANG[low]) continue;
    if (!seenCanon.has(low)) {
      seenCanon.add(low);
      out.push(c);
    }
  }
  return out;
}

/** Language of an ad / ad set name; nothing found = Hindi (team rule). */
function langOrHindi(lang) {
  const raw = String(lang || '').trim();
  if (!raw || /^(unknown|other|unclassified|\?)$/i.test(raw)) return 'Hindi';
  return canonLang(raw) || raw;
}

function isLangAllowedForState(lang, state) {
  const l = String(langOrHindi(lang)).trim().toLowerCase();
  if (l === 'english') return true; // English is allowed everywhere
  const s = String(state || '').trim().toLowerCase();
  if (!s || s === 'unmapped' || s === 'pan india') return true; // no state in the name → only root + language decide
  const langMap = getEffectiveStateLangMap();
  if (langMap[s]) {
    const allowed = langMap[s];
    return allowed.includes('*') || allowed.includes(l);
  }
  const matchedKeys = Object.keys(langMap)
    .filter(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && s.includes(k))
    .sort((a, b) => b.length - a.length);
  if (!matchedKeys.length) return true;
  const combined = new Set();
  for (const k of matchedKeys) {
    for (const langName of langMap[k]) combined.add(langName);
  }
  return combined.has('*') || combined.has(l);
}

function isMultiOrUnsureCampaign({ campaignName = '', state = '', allStates = [] } = {}) {
  const s = String(state || '').trim().toLowerCase();
  const cName = String(campaignName || '');
  const statesList = Array.isArray(allStates) && allStates.length
    ? allStates
    : (s && s !== 'unmapped' ? [state] : []);
  if (!s || s === 'unmapped' || s === 'pan india' || s === 'north india' || s === 'south india') return true;
  if (statesList.length !== 1) return true;
  if (statesList.some(x => /^(?:north india|south india|pan india|unmapped)$/i.test(String(x || '').trim()))) return true;
  if (/\b(?:south|pan\s*india|multi\s*state|all\s*states?)\b/i.test(cName)) return true;
  if (/\bnorth\b/i.test(cName) && !/\bnorth\s+bengal\b/i.test(cName)) return true;
  const langMap = getEffectiveStateLangMap();
  const single = String(statesList[0] || s).trim().toLowerCase();
  if (langMap[single]) return false;
  const matchedKeys = Object.keys(langMap).filter(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && single.includes(k));
  return matchedKeys.length === 0;
}

/**
 * Campaign-aware language rule:
 *  1. English is always allowed everywhere.
 *  2. For multi-state (North, South, North+South, MH+UP, etc.), PAN India, or unsure/unmapped campaigns:
 *     scan the ad sets already running in the campaign and allow ONLY those languages (+ English).
 *     If the campaign has 0 ad sets yet, fall back to the state map across its matched states.
 *  3. For clear single-state campaigns (UP, Maharashtra, APTS, KA, TN, KL, etc.): preserve the state rule.
 */
function isLangAllowedForCampaign({ lang, campaignName = '', state = '', allStates = [], scannedLangs = [] } = {}) {
  const l = String(langOrHindi(lang)).trim().toLowerCase();
  if (l === 'english') return true;
  const scanned = new Set(
    (Array.isArray(scannedLangs) ? scannedLangs : [])
      .map(x => String(langOrHindi(x)).trim().toLowerCase())
      .filter(Boolean)
  );
  const unsureOrMulti = isMultiOrUnsureCampaign({ campaignName, state, allStates });
  if (unsureOrMulti) {
    if (scanned.size > 0) return scanned.has(l);
    if (Array.isArray(allStates) && allStates.length) {
      return allStates.some(stName => isLangAllowedForState(l, stName));
    }
    return isLangAllowedForState(l, state);
  }
  const single = (Array.isArray(allStates) && allStates.length === 1) ? allStates[0] : state;
  return isLangAllowedForState(l, single || state);
}

/**
 * Product of a CAMPAIGN (team rule): every MT campaign has "MT" (or Milk Tea) in its name;
 * every other campaign is AT, even when "AT" is not written.
 */
function campaignProduct(campaignName) {
  const n = String(campaignName || '');
  return /(?:^|[^A-Za-z])(?:MT|Milk\s*Tea|Milktea|Milti)(?:[^A-Za-z]|$)/i.test(n) ? 'MT' : 'AT';
}

/** Product written on an AD SET / AD name ('' when the name names neither). */
function ownProductOfName(name) {
  const n = String(name || '').trim();
  if (!n) return '';
  if (/^(?:AT|Arjuna?\s*Tea|Arjuna)(?:[\s_\-|]|$)/i.test(n)) return 'AT';
  if (/^(?:MT|Milk\s*Tea|Milktea|Milti)(?:[\s_\-|]|$)/i.test(n)) return 'MT';
  const at = /(?:^|[^A-Za-z])AT(?:[^A-Za-z]|$)/.test(n) || /\b(?:Arjuna?\s*Tea|Arjuna)\b/i.test(n);
  const mt = /(?:^|[^A-Za-z])MT(?:[^A-Za-z]|$)/.test(n) || /\b(?:Milk\s*Tea|Milktea|Milti)\b/i.test(n);
  if (at && !mt) return 'AT';
  if (mt && !at) return 'MT';
  return '';
}

// AT (Arjuna Tea) and MT (Milk Tea) are different products that share accounts and campaigns.
// Returns 'AT' / 'MT' from the first name that clearly names one, else ''.
function productOfName(...names) {
  for (const raw of names) {
    const n = String(raw || '').trim();
    if (!n) continue;
    if (/^(?:AT|Arjuna?\s*Tea|Arjuna)(?:[\s_\-|]|$)/i.test(n)) return 'AT';
    if (/^(?:MT|Milk\s*Tea|Milktea|Milti)(?:[\s_\-|]|$)/i.test(n)) return 'MT';
    const at = /\bAT\b/.test(n) || /\b(?:Arjuna?\s*Tea|Arjuna)\b/i.test(n);
    const mt = /\bMT\b/.test(n) || /\b(?:Milk\s*Tea|Milktea|Milti)\b/i.test(n);
    if (at && !mt) return 'AT';
    if (mt && !at) return 'MT';
  }
  return '';
}

function isDualProductName(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  if (/(?:^|[^A-Za-z])(?:AT\s*[+&\/-]\s*MT|MT\s*[+&\/-]\s*AT|BOTH)(?:[^A-Za-z]|$)/i.test(n)) return true;
  const hasAt = /(?:^|[^A-Za-z])AT(?:[^A-Za-z]|$)|\b(?:Arjuna?\s*Tea|Arjuna)\b/i.test(n);
  const hasMt = /(?:^|[^A-Za-z])MT(?:[^A-Za-z]|$)|\b(?:Milk\s*Tea|Milktea|Milti)\b/i.test(n);
  return hasAt && hasMt;
}

module.exports = {
  productOfName,
  campaignProduct,
  ownProductOfName,
  isDualProductName,
  langOrHindi,
  SOUTH_LANGS,
  NORTH_LANGS,
  API_VERSION,
  DEFAULT_SPONSOR_PAGE,
  DEFAULT_LINK,
  DRIVE_ROOTS,
  KNOWN_AT_ROOTS,
  DEFAULT_OFFERS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  DEFAULT_ACCOUNTS,
  KNOWN_ACCOUNT_PIXELS,
  VALUE_RULE_CACHE,
  LOCATION_PRESETS,
  LOCATION_EXPANSIONS,
  DEFAULT_LOCATIONS,
  IN_REGION_KEYS,
  IN_CITY_KEYS,
  makeLocationSlug,
  MASTER_IG_PRESETS,
  DEFAULT_AD_COPIES,
  STATE_ALLOWED_LANGS,
  META_LOCALE_BY_LANG,
  DEFAULT_DESC_BY_LANG,
  normalizeLangListInput,
  syncLocationLanguages,
  getEffectiveStateLangMap,
  getAllowedLangsForState,
  isLangAllowedForState,
  isMultiOrUnsureCampaign,
  isLangAllowedForCampaign,
  norm,
  alnum,
  canonLang,
  extractNumericId,
  lev,
  formatIGGroup,
  computeCampName,
  computeAdsetName,
  pinAdsetName,
  normalizeKeywordsList,
  keywordsToString,
  buildIGLookupMap
};
