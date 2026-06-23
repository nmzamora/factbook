/**
 * FactBook — Frontend Application
 * ================================
 * Responsibilities:
 *   1. Fetch the full country list from the API on page load
 *   2. Render the sidebar list with flag thumbnails, names, regions
 *   3. Handle sidebar search (client-side filter) and region pills
 *   4. On country selection, fetch full detail from the API and render
 *      the main panel: hero header, stat cards, flag image, and climate
 *   5. Drive an interactive Leaflet.js map that flies to each country
 *
 * API base:        http://localhost:8000
 * Flags:           https://flagcdn.com  (FIPS 10-4 → ISO 3166-1 alpha-2
 *                  translation via flagCdnUrl())
 * Map tile layer:  OpenStreetMap (via Leaflet.js)
 * Geocoding:       https://restcountries.com  (lat/lng + bounding box)
 */

'use strict';

/* ------------------------------------------------------------------ */
/*  CONFIG                                                              */
/* ------------------------------------------------------------------ */

const API_BASE = 'http://localhost:8000';

// Base URL where CIA attachment files are served from (kept for future use).
const ATTACHMENTS_BASE = 'http://localhost:8000';

// FlagCDN base — SVG format: crisp at any resolution, no width param needed
const FLAG_CDN_BASE = 'https://flagcdn.com';

// REST Countries API — used to resolve lat/lng for the Leaflet map
// REST Countries API — used to resolve lat/lng for the Leaflet map
const REST_COUNTRIES_BASE = 'https://restcountries.com/v3.1';

// Globals for Chart.js and state
let currentIsoCode = null;
let currentCountryName = null;
let historyChartInstance = null;
let demographicsChartInstance = null;
let worldGlobe = null;

function sanitizeDataString(str) {
  if (!str) return '';
  // Step 1: Use Regex to strip everything from the word "note" to the end of the string
  let cleanText = str.replace(/(note|note 1|note 2|major-language sample|the indispensable source).*$/is, '');
  return cleanText.trim();
}

function parseChartData(rawString) {
  if (!rawString) return null;
  const str = sanitizeDataString(rawString);
  if (!str) return null;
  
  const regex = /([^,%0-9]+?)\s*(<|~)?\s*([\d.]+)\s*%/g;
  let labels = [];
  let data = [];
  let match;
  let usedEstimation = false;
  let totalPercentage = 0;
  
  while ((match = regex.exec(str)) !== null) {
    let label = match[1].replace(/^(?:and|with|other|includes)\s+/i, '').trim();
    // Remove semicolons and trailing/leading punctuation
    label = label.replace(/^[;:.-\s]+|[;:.-\s]+$/g, '');
    
    // Filter out blank, undefined, or overly long labels
    if (label && label !== 'undefined' && label.length <= 50) {
      let modifier = match[2];
      let val = parseFloat(match[3]);
      if (modifier === '<') val = val / 2;
      
      labels.push(label);
      data.push(val);
      totalPercentage += val;
    }
  }
  
  // Estimation logic (when no percentages are found)
  if (labels.length === 0) {
    let clauses = str.split(';');
    let candidateParts = [];
    
    for (let clause of clauses) {
      let lowerClause = clause.toLowerCase();
      if (lowerClause.includes('not available') || 
          lowerClause.includes('data on ethnicity') ||
          lowerClause.includes('no statistical data') ||
          lowerClause.includes('unknown') ||
          lowerClause.includes('unspecified')) {
          continue; 
      }
      
      let cleanClause = clause;
      const introWords = ['cited', 'includes', 'comprises', 'consists of', 'composed of', 'such as', ':'];
      for (let word of introWords) {
        let idx = cleanClause.toLowerCase().indexOf(word);
        if (idx !== -1) {
          cleanClause = cleanClause.substring(idx + word.length);
          break; 
        }
      }
      
      let parts = cleanClause.split(/(?:,|\band\b)/i)
        .map(p => p.trim())
        .filter(p => p.length > 0 && p.length <= 40); 
      
      candidateParts.push(...parts);
    }
    
    if (candidateParts.length > 0) {
      const estimatedValue = parseFloat((100 / candidateParts.length).toFixed(1));
      for (let p of candidateParts) {
        let label = p.replace(/^(?:with|other|includes|cited)\s+/i, '').trim();
        label = label.replace(/^[;:.-\s]+|[;:.-\s]+$/g, '');
        
        let lower = label.toLowerCase();
        if (lower === 'current' || lower === 'reliable' || lower === 'data' || lower === 'note' || lower.includes('ethnic groups')) {
            continue;
        }
        
        label = label.replace(/\s*ethnicities/i, '').trim();
        
        if (label && label !== 'undefined' && label.length <= 40) {
          labels.push(label);
          data.push(estimatedValue);
        }
      }
      if (labels.length > 0) {
        usedEstimation = true;
        totalPercentage = 100;
      }
    }
  } else {
    if (totalPercentage < 80 || totalPercentage > 120) {
      usedEstimation = true;
    }
  }
  
  // Combine ambiguous categories
  let finalLabels = [];
  let finalData = [];
  let otherSum = 0;
  
  for (let i = 0; i < labels.length; i++) {
    let lowerLabel = labels[i].toLowerCase();
    if (lowerLabel === 'other' || 
        lowerLabel === 'unspecified' || 
        lowerLabel === 'unknown' ||
        lowerLabel === 'various' ||
        lowerLabel === 'other/unspecified' ||
        lowerLabel === 'none' ||
        lowerLabel.startsWith('other and') ||
        lowerLabel.startsWith('other (')) {
      otherSum += data[i];
    } else {
      finalLabels.push(labels[i]);
      finalData.push(data[i]);
    }
  }
  
  if (otherSum > 0) {
    finalLabels.push('Other / Unspecified');
    finalData.push(parseFloat(otherSum.toFixed(1)));
  }
  
  return { labels: finalLabels, data: finalData, usedEstimation, rawText: str };
}

function renderHorizontalBarChart(instance, canvasId, fallbackId, disclaimerId, rawData, color) {
  const canvas = document.getElementById(canvasId);
  const fallback = document.getElementById(fallbackId);
  const disclaimer = document.getElementById(disclaimerId);
  
  if (!canvas || !fallback || !disclaimer) return instance;
  
  if (instance) {
    instance.destroy();
    instance = null;
  }
  
  disclaimer.style.display = 'none';
  disclaimer.textContent = '';
  
  if (!rawData) {
    canvas.style.display = 'none';
    fallback.style.display = 'block';
    fallback.textContent = "No data available.";
    return instance;
  }
  
  const parsed = parseChartData(rawData);
  
  if (!parsed || parsed.labels.length === 0) {
    canvas.style.display = 'none';
    fallback.style.display = 'block';
    fallback.textContent = sanitizeDataString(rawData);
    return instance;
  }
  
  if (parsed.usedEstimation) {
    disclaimer.style.display = 'block';
    disclaimer.textContent = "Note: Exact percentages are unavailable in the source data. Chart displays estimated or unweighted representation.";
  }
  
  canvas.style.display = 'block';
  fallback.style.display = 'none';
  
  const ctx = canvas.getContext('2d');
  instance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: parsed.labels,
      datasets: [{
        data: parsed.data,
        backgroundColor: color,
        borderWidth: 1,
        borderColor: 'var(--fb-surface)'
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function(context) {
              return parsed.usedEstimation ? ` ${context.label}` : ` ${context.label}: ${context.raw}%`;
            }
          }
        }
      },
      scales: {
        x: {
          max: 100,
          beginAtZero: true,
          grid: { color: 'rgba(200, 200, 200, 0.2)' }
        },
        y: {
          grid: { display: false },
          ticks: {
            font: { size: 14 },
            color: document.documentElement.getAttribute('data-bs-theme') === 'light' ? '#212529' : '#f8f9fa'
          }
        }
      }
    }
  });
  
  return instance;
}

/* ------------------------------------------------------------------ */
/*  FLAG CDN — FIPS 10-4 → ISO 3166-1 alpha-2 TRANSLATION             */
/* ------------------------------------------------------------------ */
/*
 * The CIA World Factbook encodes countries with FIPS 10-4 codes (stored
 * in flag_image_path as e.g. "/attachments/flags/AG-flag.jpg").
 * FlagCDN uses ISO 3166-1 alpha-2 codes (e.g. "dz" for Algeria).
 *
 * This dictionary maps every FIPS code that DIFFERS from its ISO
 * equivalent.  Codes that are identical in both systems (e.g. "fr",
 * "de", "jp") are not listed — the lowercase fallback handles them.
 *
 * Sources: FIPS 10-4 publication + ISO 3166-1; verified against the
 * 243 codes actually present in this database.
 */
const FIPS_TO_ISO = {
  // A ----------------------------------------------------------------
  AA: 'aw',  // Aruba
  AC: 'ag',  // Antigua and Barbuda
  AG: 'dz',  // Algeria
  AJ: 'az',  // Azerbaijan
  AN: 'ad',  // Andorra
  AQ: 'as',  // American Samoa
  AS: 'au',  // Australia
  AT: 'au',  // Ashmore & Cartier Islands (no ISO; AU flag as fallback)
  AU: 'at',  // Austria
  AV: 'ai',  // Anguilla
  AX: 'gb',  // Akrotiri (UK Sovereign Base Area)
  AY: 'aq',  // Antarctica
  // B ----------------------------------------------------------------
  BA: 'bh',  // Bahrain
  BC: 'bw',  // Botswana
  BD: 'bm',  // Bermuda
  BF: 'bs',  // Bahamas
  BG: 'bd',  // Bangladesh
  BH: 'bz',  // Belize
  BK: 'ba',  // Bosnia and Herzegovina
  BL: 'bo',  // Bolivia
  BM: 'mm',  // Burma (Myanmar)
  BN: 'bj',  // Benin
  BO: 'by',  // Belarus
  BP: 'sb',  // Solomon Islands
  BQ: 'ht',  // Navassa Island (disputed; Haiti flag as fallback)
  BU: 'bg',  // Bulgaria
  BX: 'bn',  // Brunei
  BY: 'bi',  // Burundi
  // C ----------------------------------------------------------------
  CB: 'kh',  // Cambodia
  CD: 'td',  // Chad
  CE: 'lk',  // Sri Lanka
  CF: 'cg',  // Congo, Republic of the
  CG: 'cd',  // Congo, Democratic Republic of the
  CH: 'cn',  // China
  CI: 'cl',  // Chile
  CJ: 'ky',  // Cayman Islands
  CK: 'cc',  // Cocos (Keeling) Islands
  CN: 'km',  // Comoros
  CQ: 'mp',  // Northern Mariana Islands
  CR: 'au',  // Coral Sea Islands (Australian territory; AU flag as fallback)
  CS: 'cr',  // Costa Rica
  CT: 'cf',  // Central African Republic
  CW: 'ck',  // Cook Islands
  // D ----------------------------------------------------------------
  DA: 'dk',  // Denmark
  DO: 'dm',  // Dominica
  DR: 'do',  // Dominican Republic
  DX: 'gb',  // Dhekelia (UK Sovereign Base Area)
  // E ----------------------------------------------------------------
  EE: 'eu',  // European Union
  EI: 'ie',  // Ireland
  EK: 'gq',  // Equatorial Guinea
  EN: 'ee',  // Estonia (old FIPS 10-4 code; ISO uses EE)
  ES: 'sv',  // El Salvador
  EZ: 'cz',  // Czechia (Czech Republic)
  // F ----------------------------------------------------------------
  FP: 'pf',  // French Polynesia
  FS: 'tf',  // French Southern and Antarctic Lands
  // G ----------------------------------------------------------------
  GA: 'gm',  // The Gambia (FIPS GA; ISO uses GM)
  GB: 'ga',  // Gabon
  GG: 'ge',  // Georgia
  GJ: 'gd',  // Grenada
  GK: 'gg',  // Guernsey
  GM: 'de',  // Germany
  GQ: 'gu',  // Guam
  GV: 'gn',  // Guinea
  GZ: 'ps',  // Gaza Strip / Palestine (FIPS GZ; ISO uses PS)
  // H ----------------------------------------------------------------
  HA: 'ht',  // Haiti
  HO: 'hn',  // Honduras
  // I ----------------------------------------------------------------
  IC: 'is',  // Iceland
  IP: 'cp',  // Clipperton Island (French territory; flagcdn uses 'cp')
  IS: 'il',  // Israel
  IV: 'ci',  // Côte d'Ivoire
  IZ: 'iq',  // Iraq
  // J ----------------------------------------------------------------
  JA: 'jp',  // Japan
  JN: 'sj',  // Jan Mayen (ISO: Svalbard and Jan Mayen)
  // K ----------------------------------------------------------------
  KN: 'kp',  // Korea, North
  KR: 'ki',  // Kiribati
  KS: 'kr',  // Korea, South
  KT: 'cx',  // Christmas Island
  KU: 'kw',  // Kuwait
  KV: 'xk',  // Kosovo (ISO user-assigned code)
  // L ----------------------------------------------------------------
  LE: 'lb',  // Lebanon
  LG: 'lv',  // Latvia
  LH: 'lt',  // Lithuania
  LI: 'lr',  // Liberia
  LO: 'sk',  // Slovakia
  LS: 'li',  // Liechtenstein
  LT: 'ls',  // Lesotho
  // M ----------------------------------------------------------------
  MA: 'mg',  // Madagascar
  MC: 'mo',  // Macau
  MG: 'mn',  // Mongolia
  MH: 'ms',  // Montserrat
  MI: 'mw',  // Malawi
  MJ: 'me',  // Montenegro
  MN: 'mc',  // Monaco
  MO: 'ma',  // Morocco
  MP: 'mu',  // Mauritius
  MU: 'om',  // Oman
  // N ----------------------------------------------------------------
  NE: 'nu',  // Niue
  NG: 'ne',  // Niger
  NH: 'vu',  // Vanuatu
  NI: 'ng',  // Nigeria
  NN: 'sx',  // Sint Maarten
  NS: 'sr',  // Suriname
  NU: 'ni',  // Nicaragua
  // O ----------------------------------------------------------------
  OD: 'ss',  // South Sudan
  // P ----------------------------------------------------------------
  PA: 'py',  // Paraguay
  PC: 'pn',  // Pitcairn Islands
  PM: 'pa',  // Panama
  PO: 'pt',  // Portugal
  PP: 'pg',  // Papua New Guinea
  PS: 'pw',  // Palau
  PU: 'gw',  // Guinea-Bissau
  // R ----------------------------------------------------------------
  RI: 'rs',  // Serbia
  RM: 'mh',  // Marshall Islands
  RN: 'mf',  // Saint Martin (French part)
  RP: 'ph',  // Philippines
  RQ: 'pr',  // Puerto Rico
  RS: 'ru',  // Russia
  // S ----------------------------------------------------------------
  SB: 'pm',  // Saint Pierre and Miquelon
  SC: 'kn',  // Saint Kitts and Nevis
  SE: 'sc',  // Seychelles
  SF: 'za',  // South Africa
  SG: 'sn',  // Senegal  ← FIPS SG ≠ ISO SG (which is Singapore)
  SN: 'sg',  // Singapore ← FIPS SN ≠ ISO SN (which is Senegal)
  SP: 'es',  // Spain
  ST: 'lc',  // Saint Lucia
  SU: 'sd',  // Sudan
  SV: 'sj',  // Svalbard (ISO: Svalbard and Jan Mayen)
  SW: 'se',  // Sweden
  SX: 'gs',  // South Georgia and the South Sandwich Islands
  SZ: 'ch',  // Switzerland
  // T ----------------------------------------------------------------
  TB: 'bl',  // Saint Barthélemy
  TD: 'tt',  // Trinidad and Tobago
  TI: 'tj',  // Tajikistan
  TK: 'tc',  // Turks and Caicos Islands
  TL: 'tk',  // Tokelau
  TN: 'to',  // Tonga   ← FIPS TN ≠ ISO TN (which is Tunisia)
  TO: 'tg',  // Togo    ← FIPS TO ≠ ISO TO (which is Tonga)
  TP: 'st',  // São Tomé and Príncipe
  TS: 'tn',  // Tunisia ← FIPS TS ≠ ISO TS
  TT: 'tl',  // Timor-Leste
  TU: 'tr',  // Turkey (Türkiye)
  TX: 'tm',  // Turkmenistan
  // U ----------------------------------------------------------------
  UC: 'cw',  // Curaçao
  UK: 'gb',  // United Kingdom  ← the most critical mapping
  UM: 'um',  // US Pacific Island Wildlife Refuges (ISO UM; same code)
  UP: 'ua',  // Ukraine
  UV: 'bf',  // Burkina Faso
  // V ----------------------------------------------------------------
  VI: 'vg',  // British Virgin Islands ← FIPS VI ≠ ISO VI (US Virgin Is.)
  VM: 'vn',  // Vietnam
  VQ: 'vi',  // US Virgin Islands
  VT: 'va',  // Vatican City (Holy See)
  // W ----------------------------------------------------------------
  WA: 'na',  // Namibia
  WQ: 'us',  // Wake Island (US territory; US flag as fallback)
  WZ: 'sz',  // Eswatini (Swaziland)
  // Y ----------------------------------------------------------------
  YM: 'ye',  // Yemen
  // Z ----------------------------------------------------------------
  ZA: 'zm',  // Zambia
  ZI: 'zw',  // Zimbabwe
};

/**
 * Convert a FIPS 10-4 country code to its ISO 3166-1 alpha-2 equivalent.
 * Falls back to the lowercased FIPS code if no mapping is defined.
 *
 * @param {string} fipsCode  e.g. "AG", "UK", "RS"
 * @returns {string}         ISO alpha-2 in lowercase, e.g. "dz", "gb", "ru"
 */
function fipsToIso(fipsCode) {
  const upper = fipsCode.toUpperCase();
  return FIPS_TO_ISO[upper] ?? fipsCode.toLowerCase();
}

/**
 * Given a raw CIA flag_image_path (e.g. "/attachments/flags/AG-flag.jpg"),
 * extract the FIPS code, translate it to ISO 3166-1, and return the
 * corresponding FlagCDN PNG URL.
 *
 * Returns null if the path is null/empty or the code cannot be parsed.
 *
 * @param {string|null} flagPath  DB value from flag_image_path column
 * @returns {string|null}         e.g. "https://flagcdn.com/w320/dz.png"
 */
function flagCdnUrl(flagPath) {
  if (!flagPath) return null;
  // Extract the 2-letter FIPS code: "/attachments/flags/AG-flag.jpg" → "AG"
  const match = flagPath.match(/\/([A-Z0-9]{1,3})-flag\.(?:jpg|png|svg)/i);
  if (!match) return null;
  const isoCode = fipsToIso(match[1]);
  return `${FLAG_CDN_BASE}/${isoCode}.svg`;
}

/* ------------------------------------------------------------------ */
/*  STATE                                                               */
/* ------------------------------------------------------------------ */

/** @type {Array<{id:number, name:string, region:string|null, flag_image_path:string|null}>} */
let allCountries  = [];
let activeId      = null;   // currently selected country ID
let religionsChartInstance = null;
let activeRegion  = null;   // active region filter pill, null = "All"

/** @type {import('leaflet').Map|null} Leaflet map instance, created lazily */
let leafletMap    = null;



/* ------------------------------------------------------------------ */
/*  DOM REFS                                                            */
/* ------------------------------------------------------------------ */

const dom = {
  // Nav
  navSearch:       document.getElementById('nav-search'),
  navCountryCount: document.getElementById('nav-country-count'),
  sidebarCountryCount: document.getElementById('sidebar-country-count'),

  // Sidebar
  sidebarSearch:   document.getElementById('sidebar-search'),
  countryListWrap: document.getElementById('country-list-wrap'),
  countryList:     document.getElementById('country-list'),
  countryListEmpty:document.getElementById('country-list-empty'),
  regionFilterWrap:document.getElementById('region-filter-wrap'),

  // Main panels
  errorBanner:     document.getElementById('error-banner'),
  landingContainer:document.getElementById('landingContainer'),
  dashboardContainer: document.getElementById('dashboardContainer'),
  rankingsContainer: document.getElementById('rankingsContainer'),
  detailPanel:     document.getElementById('detail-panel'),
  sidebar:         document.getElementById('sidebar'),
  mobileMenuBtn:   document.getElementById('mobile-menu-btn'),
  mobileMenuCloseBtn: document.getElementById('mobile-menu-close'),

  // Detail — hero
  detailFlagImg:   document.getElementById('detail-flag-img'),
  detailCountryName: document.getElementById('detail-country-name'),
  detailRegionBadge: document.getElementById('detail-region-badge'),
  detailCapitalBadge: document.getElementById('detail-capital-badge'),
  detailReligionBadge: document.getElementById('detail-religion-badge'),
  detailFoundedBadge: document.getElementById('detail-founded-badge'),

  // Detail — stat cards
  statPopulation:  document.getElementById('stat-population'),
  statGdp:         document.getElementById('stat-gdp'),
  statRegion:      document.getElementById('stat-region'),
  statHeadOfState: document.getElementById('stat-head-of-state'),
  statClimate:     null,   // removed from HTML — stat card dropped in favour of full Climate card

  // Detail — panel cards
  flagCard:           document.getElementById('flag-card-body'),
  climateText:        document.getElementById('climate-text'),

  // Wikipedia Overview card
  wikiExtract:        document.getElementById('wiki-extract'),
  wikiLink:           document.getElementById('wiki-link'),

  // Modal dynamic content
  modalPopCountry:    document.getElementById('modal-population-country'),
  modalPopValue:      document.getElementById('modal-population-value'),
  modalGdpCountry:    document.getElementById('modal-gdp-country'),
  modalGdpValue:      document.getElementById('modal-gdp-value'),

  // Flag zoom modal
  modalFlagImg:       document.getElementById('modal-flag-image'),
  modalFlagCountry:   document.getElementById('modal-flag-country'),
};


/* ------------------------------------------------------------------ */
/*  UTILITIES                                                           */
/* ------------------------------------------------------------------ */

/**
 * Format a raw population integer as a compact human-readable string.
 * @param {number|null} n
 * @returns {string}
 */
function formatPopulation(n) {
  if (n == null) return null;
  if (n >= 1e9)  return (n / 1e9).toFixed(2) + ' B';
  if (n >= 1e6)  return (n / 1e6).toFixed(1) + ' M';
  if (n >= 1e3)  return (n / 1e3).toFixed(1) + ' K';
  return n.toLocaleString();
}

/**
 * Format a raw GDP float (current USD) into a concise string.
 * @param {number|null} gdp
 * @returns {string}
 */
function formatGdp(gdp) {
  if (gdp == null) return null;
  if (gdp >= 1e12) return '$' + (gdp / 1e12).toFixed(2) + ' T';
  if (gdp >= 1e9)  return '$' + (gdp / 1e9).toFixed(1) + ' B';
  if (gdp >= 1e6)  return '$' + (gdp / 1e6).toFixed(1) + ' M';
  return '$' + gdp.toLocaleString();
}

/**
 * Resolve a CIA attachment path to a full URL.
 * Used for non-flag assets such as locator maps.
 * For flags, use flagCdnUrl() instead.
 *
 * @param {string|null} path  e.g. "/attachments/locator-maps/FR-locator-map.jpg"
 * @returns {string|null}
 */
function attachmentUrl(path) {
  if (!path) return null;
  return ATTACHMENTS_BASE + path;
}

/**
 * Show the persistent error banner with a message.
 * @param {string} msg
 */
function showError(msg) {
  dom.errorBanner.textContent = '⚠ ' + msg;
  dom.errorBanner.style.display = 'block';
}

function hideError() {
  dom.errorBanner.style.display = 'none';
}

/**
 * Set a stat card value; if value is null/undefined, show italic placeholder.
 * @param {HTMLElement} el
 * @param {string|null} value
 */
function setStatValue(el, value) {
  if (value == null) {
    el.innerHTML = '<span class="stat-null">N/A</span>';
  } else {
    el.textContent = value;
    el.classList.remove('stat-null');
  }
}

/**
 * Decode HTML entities in a string (e.g. &rsquo; → ’, &amp; → &).
 * Uses a <textarea> element so no script content can execute.
 *
 * @param {string|null} str
 * @returns {string|null}
 */
function decodeHtmlEntities(str) {
  if (!str) return str;
  const el = document.createElement('textarea');
  el.innerHTML = str;
  return el.value;
}

/**
 * Safely set a badge's icon and text to prevent XSS.
 * @param {HTMLElement} el
 * @param {string} iconHtml
 * @param {string|null} text
 */
function setSafeBadge(el, iconHtml, text) {
  if (!text) {
    el.innerHTML = '';
    el.style.display = 'none';
    return;
  }
  el.innerHTML = iconHtml;
  el.appendChild(document.createTextNode(text));
  // If it's the region badge it uses default display (or inline-flex), but let's standardize on inline-flex
  el.style.display = 'inline-flex';
}


/* ------------------------------------------------------------------ */
/*  SKELETON LOADERS                                                    */
/* ------------------------------------------------------------------ */

function renderSkeletons(count = 8) {
  dom.countryList.innerHTML = Array.from({ length: count }, () => `
    <li class="country-item" aria-hidden="true">
      <div class="ci-flag-fallback skeleton" style="border:none;background:unset;"></div>
      <div class="ci-text" style="flex:1;">
        <div class="skeleton mb-1" style="height:11px;width:55%;border-radius:4px;"></div>
        <div class="skeleton"      style="height:9px; width:38%;border-radius:4px;"></div>
      </div>
    </li>
  `).join('');
}


/* ------------------------------------------------------------------ */
/*  SIDEBAR LIST RENDERING                                              */
/* ------------------------------------------------------------------ */

/**
 * Build a single sidebar list-item element for a country.
 * @param {{id:number, name:string, region:string|null, flag_image_path:string|null}} country
 * @returns {HTMLLIElement}
 */
function buildCountryItem(country) {
  const li = document.createElement('li');
  li.className = 'country-item';
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', 'false');
  li.dataset.id = country.id;
  li.dataset.name = country.name.toLowerCase();

  // Translate FIPS path → FlagCDN ISO URL for the sidebar thumbnail
  const isOcean = country.region === 'Oceans' || (country.name && country.name.includes('Ocean'));
  const flagUrl = isOcean ? null : flagCdnUrl(country.flag_image_path);
  
  let iconHtml = '';
  if (isOcean) {
    iconHtml = `<div class="ci-flag-fallback" style="background:transparent;border:none;" aria-hidden="true"><i class="fa-solid fa-water text-info" style="font-size:1.25rem;"></i></div>`;
  } else if (flagUrl) {
    iconHtml = `<img class="ci-flag"
               src="${flagUrl}"
               alt="Flag of ${country.name}"
               loading="lazy"
               onerror="this.replaceWith(makeFallbackFlag())">`;
  } else {
    iconHtml = `<div class="ci-flag-fallback" aria-hidden="true"><i class="bi bi-flag"></i></div>`;
  }

  li.innerHTML = `
    ${iconHtml}
    <div class="ci-text">
      <div class="ci-name">${country.name}</div>
      <div class="ci-region">${country.region ?? 'Unknown region'}</div>
    </div>
  `;

  li.addEventListener('click', () => selectCountry(country.id, li));
  return li;
}

/** Create a flag fallback element (used in onerror handler). */
window.makeFallbackFlag = function () {
  const div = document.createElement('div');
  div.className = 'ci-flag-fallback';
  div.setAttribute('aria-hidden', 'true');
  div.innerHTML = '<i class="bi bi-flag"></i>';
  return div;
};

/**
 * Render (or re-render) the sidebar country list based on current filters.
 * @param {string} searchTerm - live text from the sidebar search input
 */
function renderCountryList(searchTerm = '') {
  const term = searchTerm.toLowerCase().trim();

  const filtered = allCountries.filter(c => {
    const matchesSearch = !term ||
      c.name.toLowerCase().includes(term) ||
      (c.region ?? '').toLowerCase().includes(term);

    const matchesRegion = !activeRegion ||
      (c.region ?? '').toLowerCase() === activeRegion.toLowerCase();

    return matchesSearch && matchesRegion;
  });

  dom.countryList.innerHTML = '';

  if (filtered.length === 0) {
    dom.countryListEmpty.style.display = 'block';
    return;
  }

  dom.countryListEmpty.style.display = 'none';

  const fragment = document.createDocumentFragment();
  filtered.forEach(c => fragment.appendChild(buildCountryItem(c)));
  dom.countryList.appendChild(fragment);

  // Restore active state if the active item is still in the filtered list
  if (activeId != null) {
    const activeEl = dom.countryList.querySelector(`[data-id="${activeId}"]`);
    if (activeEl) {
      activeEl.classList.add('active');
      activeEl.setAttribute('aria-selected', 'true');
    }
  }
}


/* ------------------------------------------------------------------ */
/*  REGION PILLS                                                        */
/* ------------------------------------------------------------------ */

/**
 * Build the region filter pills from the set of regions in the loaded data.
 */
function buildRegionPills() {
  const regions = [...new Set(allCountries.map(c => c.region).filter(Boolean))].sort();

  // "All" pill
  const allPill = document.createElement('button');
  allPill.className = 'region-pill active';
  allPill.textContent = 'All';
  allPill.dataset.region = '';
  allPill.addEventListener('click', () => setActiveRegion('', allPill));
  dom.regionFilterWrap.appendChild(allPill);

  regions.forEach(region => {
    const pill = document.createElement('button');
    pill.className = 'region-pill';
    pill.textContent = region;
    pill.dataset.region = region;
    pill.addEventListener('click', () => setActiveRegion(region, pill));
    dom.regionFilterWrap.appendChild(pill);
  });
}

/**
 * Activate a region filter pill and re-render the list.
 * @param {string} region - empty string means "All"
 * @param {HTMLElement} pillEl
 */
function setActiveRegion(region, pillEl) {
  activeRegion = region || null;
  dom.regionFilterWrap.querySelectorAll('.region-pill').forEach(p => p.classList.remove('active'));
  pillEl.classList.add('active');
  renderCountryList(dom.sidebarSearch.value);
}


/* ------------------------------------------------------------------ */
/*  COUNTRY LIST — FETCH (from /api/countries)                         */
/* ------------------------------------------------------------------ */

/**
 * Fetch all countries from the API and populate the sidebar.
 * Shows skeleton loaders while in-flight, renders the live list on success.
 */
async function loadCountryList() {
  renderSkeletons();

  try {
    const res = await fetch(`${API_BASE}/api/countries`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    /** @type {{count:number, countries: Array}} */
    const data = await res.json();
    allCountries = data.countries;

    // Update the navbar count pill
    dom.navCountryCount.textContent = `${data.count} countries`;
    if (dom.sidebarCountryCount) dom.sidebarCountryCount.textContent = `${data.count} countries`;

    // Build the region pills now that we have data
    buildRegionPills();

    // Render the full list
    renderCountryList();

    hideError();
  } catch (err) {
    dom.countryList.innerHTML = '';
    showError(`Could not load country list — is the API server running? (${err.message})`);
    console.error('[FactBook] loadCountryList error:', err);
  }
}


/* ------------------------------------------------------------------ */
/*  COUNTRY DETAIL — FETCH (from /api/countries/{id})                  */
/* ------------------------------------------------------------------ */

/**
 * Fetch and render the full detail for a country.
 * Called when the user clicks a sidebar item.
 *
 * @param {number} id - country primary key
 * @param {HTMLElement} listItemEl - the clicked <li> for active-state management
 */
async function selectCountry(id, listItemEl) {
  // Update active state in sidebar
  dom.countryList.querySelectorAll('.country-item').forEach(el => {
    el.classList.remove('active');
    el.setAttribute('aria-selected', 'false');
  });
  listItemEl.classList.add('active');
  listItemEl.setAttribute('aria-selected', 'true');
  activeId = id;

  // Close sidebar on mobile if open
  if (dom.sidebar) dom.sidebar.classList.remove('show');

  // Show detail panel with a loading skeleton, then ensure map is ready
  if (dom.landingContainer) dom.landingContainer.style.display = 'none';
  if (dom.rankingsContainer) dom.rankingsContainer.style.display = 'none';
  if (dom.dashboardContainer) dom.dashboardContainer.style.display  = 'block';
  if (dom.detailPanel) dom.detailPanel.style.display = 'block'; // Ensure detail panel is also block
  renderDetailSkeleton();
  ensureMapReady();   // lazy-init + invalidateSize (detail panel now visible)

  try {
    const res = await fetch(`${API_BASE}/api/countries/${id}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    /** @type {{id, name, region, population, economy_gdp, climate, flag_image_path, map_image_path}} */
    const country = await res.json();
    renderDetail(country);
    hideError();
  } catch (err) {
    showError(`Could not load country details. (${err.message})`);
    console.error('[FactBook] selectCountry error:', err);
  }
}


/* ------------------------------------------------------------------ */
/*  DETAIL PANEL — SKELETON                                             */
/* ------------------------------------------------------------------ */

function renderDetailSkeleton() {
  // Hero
  dom.detailFlagImg.style.display   = 'none';
  dom.detailCountryName.innerHTML   = '<span class="skeleton d-inline-block" style="width:180px;height:28px;border-radius:6px;"></span>';
  dom.detailRegionBadge.innerHTML   = '<span class="skeleton d-inline-block" style="width:90px;height:18px;border-radius:999px;"></span>';
  dom.detailCapitalBadge.style.display = 'none';
  dom.detailReligionBadge.style.display = 'none';

  // Stat values
  [dom.statPopulation, dom.statGdp, dom.statRegion].forEach(el => {
    el.innerHTML = '<span class="skeleton d-inline-block" style="width:80px;height:22px;border-radius:4px;"></span>';
  });

  // Flag card (map-container is persistent — Leaflet owns it, never touch it here)
  dom.flagCard.innerHTML    = '<div class="panel-img-placeholder"><i class="bi bi-flag"></i></div>';
  dom.climateText.innerHTML = Array(3).fill('<span class="skeleton d-block mb-2" style="height:12px;border-radius:4px;"></span>').join('');

  // Wikipedia card
  dom.wikiExtract.innerHTML = Array(4).fill('<span class="skeleton d-block mb-2" style="height:11px;border-radius:4px;"></span>').join('');
  dom.wikiLink.style.display = 'none';
  dom.wikiLink.href = '#';
}


/* ------------------------------------------------------------------ */
/*  DETAIL PANEL — RENDER LIVE DATA                                     */
/* ------------------------------------------------------------------ */

/**
 * Populate all detail-panel elements with live data from the API.
 * @param {Object} country - full country record from /api/countries/{id}
 */
function renderDetail(country) {
  // Flags → FlagCDN (FIPS → ISO translation via flagCdnUrl)
  const isOcean = country.region === 'Oceans' || (country.name && country.name.includes('Ocean'));
  const flagUrl = isOcean ? null : flagCdnUrl(country.flag_image_path);

  /* -- Hero header -------------------------------------------------- */
  if (isOcean) {
    dom.detailFlagImg.style.display = 'none';
  } else if (flagUrl) {
    dom.detailFlagImg.src           = flagUrl;
    dom.detailFlagImg.alt           = `Flag of ${country.name}`;
    dom.detailFlagImg.style.display = 'block';
    // If CDN 404s, hide the hero flag entirely rather than show a broken icon
    dom.detailFlagImg.onerror = () => { dom.detailFlagImg.style.display = 'none'; };
  } else {
    dom.detailFlagImg.style.display = 'none';
  }

  dom.detailCountryName.textContent = country.name;
  setSafeBadge(dom.detailRegionBadge, '<i class="bi bi-geo-alt-fill"></i>', country.region);
  setSafeBadge(dom.detailCapitalBadge, '<i class="fa-solid fa-landmark"></i>', country.capital);

  if (country.religions) {
    const match = country.religions.match(/(.*?)(?:\s+[\d.-]+%)?\s*\([^)]*official[^)]*\)/i);
    if (match && match[1].trim()) {
      const religionText = match[1].trim();
      const lowerRel = religionText.toLowerCase();
      let iconClass = 'fa-solid fa-cross';
      
      if (lowerRel.includes('muslim') || lowerRel.includes('islam')) {
        iconClass = 'fa-solid fa-star-and-crescent';
      } else if (lowerRel.includes('jew') || lowerRel.includes('judaism')) {
        iconClass = 'fa-solid fa-star-of-david';
      } else if (lowerRel.includes('hindu')) {
        iconClass = 'fa-solid fa-om';
      } else if (lowerRel.includes('buddhis')) {
        iconClass = 'fa-solid fa-dharmachakra';
      } else if (lowerRel.includes('shinto')) {
        iconClass = 'fa-solid fa-torii-gate';
      }

      setSafeBadge(dom.detailReligionBadge, `<i class="${iconClass}"></i>`, religionText);
    } else {
      dom.detailReligionBadge.style.display = 'none';
    }
  } else {
    dom.detailReligionBadge.style.display = 'none';
  }

  setSafeBadge(dom.detailFoundedBadge, '<i class="fa-solid fa-calendar-alt"></i>', country.date_founded);

  /* -- Stat cards --------------------------------------------------- */
  setStatValue(dom.statPopulation, formatPopulation(country.population));
  setStatValue(dom.statGdp,        formatGdp(country.economy_gdp));
  setStatValue(dom.statRegion,     country.region ?? null);
  
  if (country.head_of_state) {
    // Only retrieve the main head of state (first entity before a semicolon) and decode HTML entities
    let mainEntity = decodeHtmlEntities(country.head_of_state.split(';')[0].trim());
    
    // Anomaly fixes requested by user
    mainEntity = mainEntity.replace(/Taliban Leader/ig, "Supreme Leader");

    const match = mainEntity.match(/^(.*?)\s*(\(.*\))$/);
    let fullTitleName = mainEntity;
    let termStr = '';
    if (match) {
      fullTitleName = match[1];
      termStr = match[2];
    }
    
    // Known titles list to separate title from name
    const knownTitles = [
      "chairperson of the presidency", "supreme leader", "transition president",
      "transitional president", "sovereign council chair", "co-chiefs of state captains regent",
      "co-prince", "president of the swiss confederation", "state affairs commission president",
      "grand duke", "governor general", "acting president", "president", "prime minister", 
      "king", "queen", "emperor", "pope", "sultan", "emir", "amir", "prince", "chief minister"
    ];

    let titlePart = "";
    let namePart = fullTitleName;
    let lowerStr = fullTitleName.toLowerCase();
    
    for (let t of knownTitles) {
      if (lowerStr.startsWith(t)) {
        titlePart = fullTitleName.substring(0, t.length).trim();
        namePart = fullTitleName.substring(t.length).trim();
        break;
      }
    }
    
    // Regulate capitalization
    const formatCase = (str) => {
      return str.toLowerCase().replace(/[\p{L}\w]+/gu, (word) => {
        if (/^(i{1,3}|iv|v|vi{1,3}|ix|x|xi{1,3}|xiv|xv)$/.test(word)) return word.toUpperCase();
        return word.charAt(0).toUpperCase() + word.slice(1);
      });
    };

    titlePart = titlePart ? formatCase(titlePart) + " " : "";
    namePart = formatCase(namePart);

    // Build DOM safely
    dom.statHeadOfState.innerHTML = '';
    
    if (titlePart) {
      const titleSpan = document.createElement('span');
      titleSpan.textContent = titlePart;
      dom.statHeadOfState.appendChild(titleSpan);
    }
    
    const nameLink = document.createElement('a');
    nameLink.href = `https://en.wikipedia.org/wiki/${encodeURIComponent(namePart.replace(/\s+/g, '_'))}`;
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';
    nameLink.textContent = namePart;
    nameLink.style.color = 'var(--bs-primary)';
    nameLink.style.textDecoration = 'none';
    nameLink.style.borderBottom = '1px dashed var(--bs-primary)';
    
    nameLink.onmouseover = () => nameLink.style.borderBottomStyle = 'solid';
    nameLink.onmouseout = () => nameLink.style.borderBottomStyle = 'dashed';

    dom.statHeadOfState.appendChild(nameLink);
    
    if (termStr) {
      dom.statHeadOfState.appendChild(document.createElement('br'));
      const termSpan = document.createElement('span');
      termSpan.style.fontSize = '0.85em';
      termSpan.style.color = 'var(--fb-text-muted)';
      termSpan.style.fontWeight = '400';
      termSpan.textContent = termStr;
      dom.statHeadOfState.appendChild(termSpan);
    }

    dom.statHeadOfState.closest('.stat-card').style.display = 'flex';
  } else {
    dom.statHeadOfState.closest('.stat-card').style.display = 'none';
  }

  /* -- Flag image card ---------------------------------------------- */
  if (isOcean) {
    dom.flagCard.innerHTML = '<div class="panel-img-placeholder" style="background:var(--fb-surface-2);"><i class="fa-solid fa-water fa-3x text-info"></i></div>';
  } else if (flagUrl) {
    dom.flagCard.innerHTML = '';

    // Clickable wrapper — opens flagModal on click
    const wrap = document.createElement('div');
    wrap.className            = 'panel-img-flag-wrap';
    wrap.setAttribute('data-bs-toggle',  'modal');
    wrap.setAttribute('data-bs-target',  '#flagModal');
    wrap.setAttribute('role',            'button');
    wrap.setAttribute('tabindex',        '0');
    wrap.setAttribute('aria-label',      `View flag of ${country.name} full size`);
    // Keyboard accessibility: open modal on Enter/Space
    wrap.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') e.currentTarget.click();
    });

    const flagImg = document.createElement('img');
    flagImg.className = 'panel-img';
    flagImg.src       = flagUrl;
    flagImg.alt       = `Flag of ${country.name}`;
    flagImg.loading   = 'lazy';
    // On CDN error: replace the card body with a placeholder icon
    flagImg.onerror   = () => {
      dom.flagCard.innerHTML =
        '<div class="panel-img-placeholder"><i class="bi bi-flag"></i>' +
        '<span>Flag image unavailable</span></div>';
    };

    wrap.appendChild(flagImg);
    dom.flagCard.appendChild(wrap);

    // Sync the flag zoom modal so it shows the same image at full size
    if (dom.modalFlagImg)     dom.modalFlagImg.src            = flagUrl;
    if (dom.modalFlagImg)     dom.modalFlagImg.alt            = `Flag of ${country.name}`;
    if (dom.modalFlagCountry) dom.modalFlagCountry.textContent = `Flag of ${country.name}`;
  } else {
    dom.flagCard.innerHTML =
      '<div class="panel-img-placeholder"><i class="bi bi-flag"></i>' +
      '<span>No flag on record</span></div>';
    // Clear the modal so a stale flag isn't shown if opened
    if (dom.modalFlagImg)     dom.modalFlagImg.src            = '';
    if (dom.modalFlagCountry) dom.modalFlagCountry.textContent = 'National Flag';
  }

  /* -- Interactive Leaflet map — fly to country --------------------- */
  const isoCode = country.flag_image_path
    ? fipsToIso(country.flag_image_path.match(/\/([A-Z0-9]{1,3})-flag/i)?.[1] ?? '')
    : null;
  
  currentIsoCode = isoCode;
  currentCountryName = country.name;

  if (isoCode) flyMapToCountry(isoCode, country.name);

  /* -- Wikipedia Overview card -------------------------------------- */
  fetchWikipediaSummary(country.name);

  /* -- Populate modal header / value labels ------------------------- */
  // The old modal labels and country name spans were removed from HTML, 
  // so we skip updating dom.modalPopCountry etc. to avoid errors.
  /* -- Climate text ------------------------------------------------- */
  if (country.climate) {
    dom.climateText.textContent = decodeHtmlEntities(country.climate);
  } else {
    dom.climateText.innerHTML = '<span class="climate-null">No climate data available.</span>';
  }

  /* -- Demographics Chart ------------------------------------------- */
  demographicsChartInstance = renderHorizontalBarChart(
    demographicsChartInstance,
    'demographicsChart',
    'demographicsFallback',
    'demographicsDisclaimer',
    country.ethnic_groups,
    '#0d6efd'
  );

  /* -- Religions Block (within the shared card) -------------------- */
  const religionsContainer = document.getElementById('religionsContainer');
  if (religionsContainer) {
    if (country.religions) {
      religionsContainer.style.display = 'block';
      religionsChartInstance = renderHorizontalBarChart(
        religionsChartInstance,
        'religionsChart',
        'religionsFallback',
        'religionsDisclaimer',
        country.religions,
        '#198754' // Match success/religion green color
      );
    } else {
      religionsContainer.style.display = 'none';
    }
  }

  /* -- Languages List ----------------------------------------------- */
  const langList = document.getElementById('languagesList');
  const langFallback = document.getElementById('languagesFallback');
  
  if (langList && langFallback) {
    langList.innerHTML = '';
    langFallback.style.display = 'none';
    
    const rawLang = country.languages;
    
    if (!rawLang) {
      langList.innerHTML = '<li class="list-group-item bg-transparent px-0" style="color: var(--fb-text); border-color: var(--fb-border);">No data available.</li>';
    } else {
      let cleanLang = sanitizeDataString(rawLang);
      cleanLang = cleanLang.replace(/^[;:.-\s]+|[;:.-\s]+$/g, '');
      
      if (!cleanLang) {
        langList.innerHTML = '<li class="list-group-item bg-transparent px-0" style="color: var(--fb-text); border-color: var(--fb-border);">No data available.</li>';
      } else {
        const parts = cleanLang.split(',')
          .map(s => s.trim())
          .filter(s => s.length > 0 && s.length <= 50);
        
        for (let part of parts) {
          const match = part.match(/(.+?)\s+([\d.]+)\s*%/);
          let nameStr = part;
          let pctStr = null;
          
          if (match) {
            nameStr = match[1].trim();
            pctStr = match[2] + '%';
          }
          
          // Also strip trailing semicolons/periods on nameStr
          nameStr = nameStr.replace(/[;:.]$/g, '').trim();
          
          if (pctStr) {
            langList.innerHTML += `<li class="list-group-item d-flex justify-content-between align-items-center bg-transparent px-0" style="color: var(--fb-text); border-color: var(--fb-border);">${nameStr} <span class="badge bg-success rounded-pill">${pctStr}</span></li>`;
          } else {
            langList.innerHTML += `<li class="list-group-item bg-transparent px-0" style="color: var(--fb-text); border-color: var(--fb-border);">${nameStr}</li>`;
          }
        }
      }
    }
  }
}


/* ------------------------------------------------------------------ */
/*  LEAFLET MAP                                                         */
/* ------------------------------------------------------------------ */

/**
 * Lazily initialise the Leaflet map the very first time it is needed.
 * Subsequent calls are no-ops and return the existing instance.
 *
 * The map is mounted into #map-container which persists for the entire
 * page lifetime — it is never destroyed or re-created.
 *
 * @returns {import('leaflet').Map}
 */
function initLeafletMap() {
  if (leafletMap) return leafletMap;

  leafletMap = L.map('map-container', {
    zoomControl:       true,
    attributionControl: true,
    // Subtle dark-ish tiles blend with our dark UI
  }).setView([20, 0], 2);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    maxZoom: 18,
  }).addTo(leafletMap);

  return leafletMap;
}

/**
 * Ensure the Leaflet map is initialised and correctly sized.
 * Must be called AFTER #detail-panel becomes visible (display:block)
 * so Leaflet can measure the container dimensions.
 */
function ensureMapReady() {
  const map = initLeafletMap();
  // A brief rAF lets the browser paint the now-visible container before
  // Leaflet measures it, preventing the "grey tiles" / half-rendered issue.
  requestAnimationFrame(() => map.invalidateSize());
}

/** @type {import('leaflet').Marker|null} Active country marker on the map */
let activeMarker = null;

/**
 * Fetch the lat/lng and area for a country from the REST Countries API,
 * then animate the Leaflet map to that location.
 *
 * Improvements over previous version:
 *   - Always calls invalidateSize() first so Leaflet re-measures after the
 *     layout shift caused by the new 3-column grid.
 *   - Places (or replaces) a labelled marker on the country centroid.
 *   - Finer zoom table covering microstates and ocean territories.
 *
 * Fire-and-forget: errors are logged but never shown to the user.
 *
 * @param {string} isoCode     ISO 3166-1 alpha-2 (e.g. "fr", "GB")
 * @param {string} countryName Display name, used in the marker popup
 */
async function flyMapToCountry(isoCode, countryName) {
  if (!isoCode) return;
  const map = initLeafletMap();

  // Clean name for Nominatim which struggles with inverted comma names
  let cleanedName = countryName;
  if (cleanedName.includes(',')) {
    if (cleanedName === "Congo, Democratic Republic of the") cleanedName = "Democratic Republic of the Congo";
    else if (cleanedName === "Congo, Republic of the") cleanedName = "Republic of the Congo";
    else if (cleanedName === "Korea, North") cleanedName = "North Korea";
    else if (cleanedName === "Korea, South") cleanedName = "South Korea";
    else if (cleanedName === "Bahamas, The") cleanedName = "The Bahamas";
    else if (cleanedName === "Gambia, The") cleanedName = "The Gambia";
    else if (cleanedName === "Micronesia, Federated States of") cleanedName = "Federated States of Micronesia";
    else if (cleanedName === "Saint Helena, Ascension, and Tristan da Cunha") cleanedName = "Saint Helena, Ascension and Tristan da Cunha";
    else cleanedName = cleanedName.split(',').reverse().join(' ').trim();
  }
  
  if (cleanedName === "Holy See (Vatican City)") cleanedName = "Vatican City";

  try {
    // OpenStreetMap Nominatim API - try with strict country code first
    let targetUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(cleanedName)}&countrycodes=${isoCode.toLowerCase()}&format=json&limit=1`;
    let res = await fetch(targetUrl, { signal: AbortSignal.timeout(6000) });
    let data = null;

    if (res.ok) {
      data = await res.json();
    }

    // Fallback: If no results (often happens with territories/islands under another country's code)
    if (!data || data.length === 0) {
      targetUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(cleanedName)}&format=json&limit=1`;
      res = await fetch(targetUrl, { signal: AbortSignal.timeout(6000) });
      if (res.ok) {
        data = await res.json();
      }
    }

    if (!data || data.length === 0) {
      console.warn(`[FactBook] No coordinates found for ${countryName} (${isoCode})`);
      return;
    }

    const location = data[0];
    const lat = parseFloat(location.lat);
    const lng = parseFloat(location.lon);

    // Nominatim returns bounds as: [southLat, northLat, westLng, eastLng]
    const bbox = location.boundingbox;

    // ── Remove previous marker ────────────────────────────────────
    if (activeMarker) {
      activeMarker.remove();
      activeMarker = null;
    }

    // ── Wait 150ms for the DOM/CSS layout to settle ───────────────
    setTimeout(() => {
      if (map) {
        map.invalidateSize();

        // Define the south-west and north-east corners for a perfect fit
        const bounds = [
          [bbox[0], bbox[2]], // South-West
          [bbox[1], bbox[3]]  // North-East
        ];

        // Let Leaflet calculate the perfect zoom automatically
        map.flyToBounds(bounds, { animate: true, duration: 1.5, maxZoom: 8 });

        setTimeout(() => {
          activeMarker = L.marker([lat, lng])
          .addTo(map)
          .bindPopup(
            `<strong style="font-size:0.85rem;">${countryName}</strong>` +
            `<br><span style="font-size:0.75rem;color:#888;">${isoCode.toUpperCase()}</span>`,
                     { closeButton: false, offset: [0, -8] }
          )
          .openPopup();
        }, 500);
      }
    }, 150);

  } catch (err) {
    if (err.name === 'AbortError') {
      console.warn(`[FactBook] Request timed out for ${countryName}`);
    } else {
      console.warn(`[FactBook] flyMapToCountry(${isoCode}) failed:`, err.message);
    }
  }
}


/* ------------------------------------------------------------------ */
/*  WIKIPEDIA OVERVIEW                                                   */
/* ------------------------------------------------------------------ */

/**
 * Fetch the Wikipedia page summary for a country and populate the
 * Overview card with the extract text and a "Read more" link.
 *
 * Uses the Wikimedia REST API (no auth required, CORS-friendly).
 * The function is fire-and-forget; errors show a graceful fallback.
 *
 * @param {string} countryName  e.g. "France", "United Kingdom"
 */
async function fetchWikipediaSummary(countryName) {
  // Encode the name: Wikipedia titles use underscores, not spaces
  const title = encodeURIComponent(countryName.replace(/ /g, '_'));
  const url   = `https://en.wikipedia.org/api/rest_v1/page/summary/${title}`;

  // Show skeleton while loading
  dom.wikiExtract.innerHTML =
    Array(4).fill('<span class="skeleton d-block mb-2" style="height:11px;border-radius:4px;"></span>').join('');
  dom.wikiLink.style.display = 'none';

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(7000) });

    if (res.status === 404) {
      // Try again with a disambiguation suffix, e.g. "France_(country)"
      const res2 = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${title}_(country)`,
        { signal: AbortSignal.timeout(5000) }
      ).catch(() => null);

      if (!res2?.ok) {
        dom.wikiExtract.textContent = 'No Wikipedia summary found for this entry.';
        return;
      }
      return _renderWikiData(await res2.json());
    }

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    _renderWikiData(await res.json());

  } catch (err) {
    if (err.name === 'AbortError') {
      dom.wikiExtract.textContent = 'Wikipedia request timed out.';
    } else {
      dom.wikiExtract.textContent = 'Could not load Wikipedia summary.';
      console.warn('[FactBook] Wikipedia fetch failed:', err.message);
    }
  }
}

/**
 * Render a Wikipedia API summary response object into the Overview card.
 * @param {{extract:string, content_urls:{desktop:{page:string}}}} data
 */
function _renderWikiData(data) {
  const extract = decodeHtmlEntities(data.extract ?? '');
  const pageUrl = data.content_urls?.desktop?.page ?? null;

  if (extract) {
    dom.wikiExtract.textContent = extract;
  } else {
    dom.wikiExtract.textContent = 'No summary available.';
  }

  if (pageUrl) {
    dom.wikiLink.href         = pageUrl;
    dom.wikiLink.style.display = 'inline-flex';
  } else {
    dom.wikiLink.style.display = 'none';
  }
}


/* ------------------------------------------------------------------ */
/*  SEARCH HANDLERS                                                     */
/* ------------------------------------------------------------------ */

/**
 * Wire up both the sidebar search input and the navbar search input.
 * Both filter the same sidebar list client-side (no extra API calls).
 */
function initSearch() {
  // Sidebar search (primary)
  dom.sidebarSearch.addEventListener('input', () => {
    renderCountryList(dom.sidebarSearch.value);
    // Mirror to navbar search
    dom.navSearch.value = dom.sidebarSearch.value;
  });

  // Navbar search (mirrors to sidebar)
    dom.navSearch.addEventListener('input', (e) => {
      dom.sidebarSearch.value = e.target.value;
      renderCountryList(e.target.value);
      if (dom.sidebar) dom.sidebar.classList.add('show');
    });
  }

  // Mobile menu toggle
  if (dom.mobileMenuBtn && dom.sidebar) {
    dom.mobileMenuBtn.addEventListener('click', () => {
      dom.sidebar.classList.toggle('show');
    });
  }
  if (dom.mobileMenuCloseBtn && dom.sidebar) {
    dom.mobileMenuCloseBtn.addEventListener('click', () => {
      dom.sidebar.classList.remove('show');
    });
  }

  // Clear search------------------------------------------------------------------ */
/*  BOOTSTRAP TOOLTIPS (optional enhancement)                           */
/* ------------------------------------------------------------------ */

function initTooltips() {
  document.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(el => {
    new bootstrap.Tooltip(el, { trigger: 'hover' });
  });
}


/* ------------------------------------------------------------------ */
/*  ENTRY POINT                                                         */
/* ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', async () => {
  try { initTheme(); } catch (e) { console.error('initTheme error:', e); }
  try { initGlobe(); } catch (e) { console.error('initGlobe error:', e); }
  try { initSearch(); } catch (e) { console.error('initSearch error:', e); }
  try { initTooltips(); } catch (e) { console.error('initTooltips error:', e); }
  try { initRankings(); } catch (e) { console.error('initRankings error:', e); }
  
  try {
    await loadCountryList();
  } catch (e) {
    console.error('loadCountryList error:', e);
  }

  // Navbar reset to globe landing
  const navBrand = document.querySelector('.nav-brand');
  if (navBrand) {
    navBrand.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById('dashboardContainer').style.display = 'none';
      document.getElementById('rankingsContainer').style.display = 'none';
      document.getElementById('landingContainer').style.display = 'flex';
      
      // Clear active selection in sidebar
      document.querySelectorAll('.country-item').forEach(el => {
        el.classList.remove('active');
        el.setAttribute('aria-selected', 'false');
      });
    });
  }
});

/* ------------------------------------------------------------------ */
/*  HISTORICAL CHARTS (World Bank API + Chart.js)                       */
/* ------------------------------------------------------------------ */

/**
 * Fetch historical data from World Bank API and render a Chart.js line chart
 * @param {string} metric - 'population' or 'gdp'
 */
async function loadChart(metric) {
  const modalTitle = document.getElementById('chartModalTitle');
  const canvas = document.getElementById('historyChart');
  const chartStatus = document.getElementById('chartStatus');
  const chartSpinner = document.getElementById('chartLoadingSpinner');
  const chartStatusText = document.getElementById('chartStatusText');
  
  if (!modalTitle || !canvas || !chartStatus) return;

  const ctx = canvas.getContext('2d');
  const metricDisplay = metric === 'population' ? 'Population' : 'GDP';

  // ── Initial State (Loading) ─────────────────────────────────────
  canvas.style.display = 'none';
  chartStatus.style.display = 'block';
  chartSpinner.style.display = 'inline-block';
  chartStatusText.textContent = 'Fetching historical data...';
  modalTitle.innerHTML = `<i class="bi ${metric === 'population' ? 'bi-people-fill' : 'bi-currency-dollar'} me-2" style="color:var(--fb-accent);"></i><span>Loading...</span>`;

  // Destroy previous chart to prevent ghosting/overlaps
  if (historyChartInstance) {
    historyChartInstance.destroy();
    historyChartInstance = null;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  try {
    if (!currentIsoCode) {
      throw new Error("No ISO country code available for this region.");
    }

    // Determine indicator
    const indicator = metric === 'population' ? 'SP.POP.TOTL' : 'NY.GDP.MKTP.CD';
    const color = metric === 'population' ? '#0d6efd' : '#198754'; // Bootstrap primary/success

    const res = await fetch(`https://api.worldbank.org/v2/country/${currentIsoCode}/indicator/${indicator}?format=json&per_page=50`, {
      signal: AbortSignal.timeout(30000) // The World Bank API can sometimes take 15-20 seconds to respond
    });

    if (!res.ok) throw new Error(`World Bank API returned HTTP ${res.status}`);

    const json = await res.json();
    
    // ── Data Validation ─────────────────────────────────────────────
    if (!json[1] || !Array.isArray(json[1])) {
      throw new Error("The World Bank does not track this data for this region.");
    }

    // Parse, filter nulls, and reverse for chronological order (left-to-right)
    const rawData = json[1];
    const chartData = rawData
      .filter(item => item.value !== null)
      .map(item => ({
        year: item.date,
        value: item.value
      }))
      .reverse();

    if (chartData.length === 0) {
      throw new Error("The World Bank does not track this data for this region.");
    }

    const labels = chartData.map(d => d.year);
    const values = chartData.map(d => d.value);

    // ── Success State ───────────────────────────────────────────────
    chartStatus.style.display = 'none';
    canvas.style.display = 'block';
    
    modalTitle.innerHTML = `<i class="bi ${metric === 'population' ? 'bi-people-fill' : 'bi-currency-dollar'} me-2" style="color:var(--fb-accent);"></i>` +
                           `<span>${currentCountryName || 'Country'}</span> — ${metricDisplay} History`;

    // Initialize Chart.js
    historyChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{
          label: metricDisplay,
          data: values,
          borderColor: color,
          backgroundColor: color + '33', // 20% opacity
          borderWidth: 2,
          pointRadius: 3,
          pointHoverRadius: 6,
          fill: true,
          tension: 0.3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function(context) {
                let value = context.raw;
                if (metric === 'gdp') {
                  return '$' + formatGdp(value);
                } else {
                  return formatPopulation(value);
                }
              }
            }
          }
        },
        scales: {
          y: {
            beginAtZero: false,
            grid: { color: 'rgba(200, 200, 200, 0.2)' },
            ticks: {
              callback: function(value) {
                if (value >= 1e12) return (value / 1e12).toFixed(1) + 'T';
                if (value >= 1e9) return (value / 1e9).toFixed(1) + 'B';
                if (value >= 1e6) return (value / 1e6).toFixed(1) + 'M';
                return value;
              }
            }
          },
          x: {
            grid: { display: false }
          }
        }
      }
    });

  } catch (err) {
    // ── Error State ─────────────────────────────────────────────────
    if (err.name === 'AbortError') {
      chartStatusText.textContent = 'Request timed out. Please try again.';
    } else {
      chartStatusText.textContent = err.message;
    }
    
    chartSpinner.style.display = 'none'; // hide spinner on error
    canvas.style.display = 'none';       // keep canvas hidden
    modalTitle.innerHTML = `<i class="bi bi-exclamation-triangle-fill me-2" style="color:#dc3545;"></i><span>Data Unavailable</span>`;
    console.warn(`[FactBook] loadChart failed:`, err.message);
  }
}

// ---------------------------------------------------------------------------
// THEME TOGGLE & GLOBE INIT
// ---------------------------------------------------------------------------

function initTheme() {
  const themeToggle = document.getElementById('themeToggle');
  const themeIcon = document.getElementById('themeIcon');
  let currentTheme = localStorage.getItem('theme');
  
  if (!currentTheme) {
    currentTheme = 'dark';
    localStorage.setItem('theme', 'dark');
  }
  
  document.documentElement.setAttribute('data-bs-theme', currentTheme);
  
  if (themeIcon) {
    if (currentTheme === 'light') {
      themeIcon.classList.remove('fa-sun');
      themeIcon.classList.add('fa-moon');
    } else {
      themeIcon.classList.remove('fa-moon');
      themeIcon.classList.add('fa-sun');
    }
  }

  if (themeToggle && themeIcon) {
    themeToggle.addEventListener('click', (e) => {
      e.preventDefault();
      const newTheme = document.documentElement.getAttribute('data-bs-theme') === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-bs-theme', newTheme);
      localStorage.setItem('theme', newTheme);
      
      if (newTheme === 'light') {
        themeIcon.classList.remove('fa-sun');
        themeIcon.classList.add('fa-moon');
      } else {
        themeIcon.classList.remove('fa-moon');
        themeIcon.classList.add('fa-sun');
      }
      
      // Update chart font color to remain readable
      if (demographicsChartInstance) {
        if (demographicsChartInstance.options.scales.y.ticks) {
          demographicsChartInstance.options.scales.y.ticks.color = newTheme === 'light' ? '#212529' : '#f8f9fa';
          demographicsChartInstance.update();
        }
      }
      if (religionsChartInstance) {
        if (religionsChartInstance.options.scales.y.ticks) {
          religionsChartInstance.options.scales.y.ticks.color = newTheme === 'light' ? '#212529' : '#f8f9fa';
          religionsChartInstance.update();
        }
      }
    });
  }
}

function initGlobe() {
  const globeViz = document.getElementById('globeViz');
  if (!globeViz || typeof Globe === 'undefined') return;
  
  const width = globeViz.clientWidth || window.innerWidth * 0.7;
  const height = globeViz.clientHeight || window.innerHeight * 0.8;

  worldGlobe = Globe()(globeViz)
    .width(width)
    .height(height)
    .globeImageUrl('//unpkg.com/three-globe/example/img/earth-dark.jpg')
    .backgroundColor('rgba(0,0,0,0)');

  // Enable auto-rotation
  worldGlobe.controls().autoRotate = true;
  worldGlobe.controls().autoRotateSpeed = 0.5;

  let hoverD = null;
  const colorPalette = [
    'rgba(13, 110, 253, 0.8)', // Blue
    'rgba(25, 135, 84, 0.8)',  // Green
    'rgba(220, 53, 69, 0.8)',  // Red
    'rgba(255, 193, 7, 0.8)',  // Yellow
    'rgba(13, 202, 240, 0.8)', // Cyan
    'rgba(102, 16, 242, 0.8)', // Purple
    'rgba(253, 126, 20, 0.8)', // Orange
    'rgba(32, 201, 151, 0.8)', // Teal
  ];

  window.addEventListener('resize', () => {
    if (worldGlobe && globeViz) {
      worldGlobe.width(globeViz.clientWidth || window.innerWidth * 0.7);
      worldGlobe.height(globeViz.clientHeight || window.innerHeight * 0.8);
    }
  });

  // Load local geojson instead of CDN to guarantee availability
  fetch('../static/data/countries.geojson')
    .then(res => res.json())
    .then(countries => {
      worldGlobe.polygonsData(countries.features);
    })
    .catch(err => {
      console.error('Failed to load globe polygons:', err);
      // If polygons fail to load, the globe will still show but without clickable areas.
    });
    
  worldGlobe
    .polygonAltitude(d => d === hoverD ? 0.06 : 0.01)
    .polygonCapColor(d => {
      if (d === hoverD) return 'rgba(255, 255, 255, 0.9)'; // Highlight
      const name = d.properties.ADMIN || d.properties.NAME || '';
      let sum = 0;
      for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
      return colorPalette[sum % colorPalette.length];
    })
    .polygonSideColor(() => 'rgba(0,0,0,0.2)')
    .polygonStrokeColor(() => 'rgba(255, 255, 255, 0.3)')
    .polygonLabel(polygon => {
      const name = polygon.properties.ADMIN || polygon.properties.NAME || 'Unknown';
      return `<div class="globe-tooltip" style="background: var(--fb-surface); color: var(--fb-text); padding: 5px 10px; border-radius: 4px; border: 1px solid var(--fb-border); box-shadow: 0 4px 6px rgba(0,0,0,0.3); font-family: var(--fb-font-sans);">${name}</div>`;
    })
    .onPolygonHover(d => {
      hoverD = d;
      worldGlobe.polygonAltitude(worldGlobe.polygonAltitude())
                .polygonCapColor(worldGlobe.polygonCapColor());
      worldGlobe.controls().autoRotate = (d === null);
    })
    .onPolygonClick(polygon => {
      if (!polygon || !polygon.properties || !polygon.properties.ISO_A2) return;
      const isoA2 = polygon.properties.ISO_A2.toLowerCase();
      
      // Collect any FIPS codes that map to this ISO
      const possibleFipsList = [];
      for (const [fips, iso] of Object.entries(FIPS_TO_ISO)) {
        if (iso === isoA2) possibleFipsList.push(fips.toLowerCase());
      }
      
      // Add the ISO code itself UNLESS it is already used as a FIPS code for a DIFFERENT country
      const isoAsFipsUpper = isoA2.toUpperCase();
      if (!FIPS_TO_ISO[isoAsFipsUpper] || FIPS_TO_ISO[isoAsFipsUpper] === isoA2) {
        if (!possibleFipsList.includes(isoA2)) {
          possibleFipsList.push(isoA2);
        }
      }
      
      let foundCountry = allCountries.find(c => {
        if (!c.flag_image_path) return false;
        const match = c.flag_image_path.match(/([a-zA-Z0-9]{2})-flag\.(gif|jpg)$/i);
        if (match) {
          return possibleFipsList.includes(match[1].toLowerCase());
        }
        return false;
      });
      
      // Fallback by name with fuzzy matching
      if (!foundCountry) {
        const name = polygon.properties.ADMIN || polygon.properties.NAME;
        if (name) {
          const pName = name.toLowerCase();
          foundCountry = allCountries.find(c => {
            const cName = c.name.toLowerCase();
            return cName === pName || cName.includes(pName) || pName.includes(cName);
          });
        }
      }
      
      if (foundCountry) {
        // Sync sidebar active state and fetch full details
        const sidebarItems = document.querySelectorAll('.country-item');
        let matchedEl = null;
        sidebarItems.forEach(el => {
          if (parseInt(el.dataset.id) === foundCountry.id) {
            matchedEl = el;
          }
        });
        
        if (matchedEl) {
          matchedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          selectCountry(foundCountry.id, matchedEl);
        } else {
          selectCountry(foundCountry.id, document.createElement('li'));
        }
      }
    });
}

/* ------------------------------------------------------------------ */
/*  RANKINGS PAGE LOGIC                                                 */
/* ------------------------------------------------------------------ */

const tabSortStates = {
  population: { field: 'population', asc: false },
  economy_gdp: { field: 'economy_gdp', asc: false },
  gdp_per_capita: { field: 'gdp_per_capita', asc: false },
  area_land: { field: 'area_land', asc: false },
  area_water: { field: 'area_water', asc: false }
};

function initRankings() {
  const navRankingsLink = document.getElementById('nav-rankings-link');
  if (navRankingsLink) {
    navRankingsLink.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById('landingContainer').style.display = 'none';
      document.getElementById('dashboardContainer').style.display = 'none';
      document.getElementById('rankingsContainer').style.display = 'block';
      
      // Clear sidebar active states
      document.querySelectorAll('.country-item').forEach(el => {
        el.classList.remove('active');
        el.setAttribute('aria-selected', 'false');
      });
      
      // Render all tables once
      renderAllRankings();
    });
  }

  // Setup header click handlers
  document.querySelectorAll('.sortable-header').forEach(th => {
    th.addEventListener('click', () => {
      const tabKey = th.getAttribute('data-tab');
      const sortField = th.getAttribute('data-field');
      
      if (tabSortStates[tabKey].field === sortField) {
        tabSortStates[tabKey].asc = !tabSortStates[tabKey].asc;
      } else {
        tabSortStates[tabKey].field = sortField;
        tabSortStates[tabKey].asc = (sortField === 'name') ? true : false; 
      }
      
      renderAllRankings();
    });
  });
}

function formatNumber(num) {
  if (num === null || num === undefined) return '-';
  return Number(num).toLocaleString();
}

function renderAllRankings() {
  if (!allCountries) return;

  // Filter out Oceans and World
  const entities = [...allCountries].filter(c => 
    c.name !== 'World' && 
    c.region !== 'Oceans'
  );

  const configs = [
    { id: 'tbody-population', tabKey: 'population', primaryField: 'population', prefix: '', suffix: '' },
    { id: 'tbody-gdp', tabKey: 'economy_gdp', primaryField: 'economy_gdp', prefix: '$', suffix: '' },
    { id: 'tbody-gdp-capita', tabKey: 'gdp_per_capita', primaryField: 'gdp_per_capita', prefix: '$', suffix: '' },
    { id: 'tbody-area-land', tabKey: 'area_land', primaryField: 'area_land', prefix: '', suffix: '' },
    { id: 'tbody-area-water', tabKey: 'area_water', primaryField: 'area_water', prefix: '', suffix: '' },
  ];

  configs.forEach(conf => {
    const tbody = document.getElementById(conf.id);
    if (!tbody) return;

    // Filter to only those that have a valid number for the primary field
    let sorted = entities.filter(c => {
      const v = c[conf.primaryField];
      return v !== null && v !== undefined && v !== -Infinity;
    });

    const sortState = tabSortStates[conf.tabKey];

    // Sort
    sorted.sort((a, b) => {
      if (sortState.field === 'name') {
        const strA = String(a.name).toLowerCase();
        const strB = String(b.name).toLowerCase();
        if (strA < strB) return sortState.asc ? -1 : 1;
        if (strA > strB) return sortState.asc ? 1 : -1;
        return 0;
      }

      const valA = a[sortState.field] || 0;
      const valB = b[sortState.field] || 0;
      if (valA < valB) return sortState.asc ? -1 : 1;
      if (valA > valB) return sortState.asc ? 1 : -1;
      return 0;
    });

    tbody.innerHTML = '';
    
    // We only rank based on primary field, and rank goes 1..N down the rendered list 
    let rank = 1;
    for (const c of sorted) {
      const tr = document.createElement('tr');
      tr.style.cursor = 'pointer';
      tr.addEventListener('click', () => {
        document.getElementById('rankingsContainer').style.display = 'none';
        document.getElementById('dashboardContainer').style.display = 'block';
        const sidebarItems = document.querySelectorAll('.country-item');
        let matchedEl = null;
        sidebarItems.forEach(el => {
          if (parseInt(el.dataset.id) === c.id) {
            matchedEl = el;
          }
        });
        if (matchedEl) {
          matchedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          selectCountry(c.id, matchedEl);
        } else {
          selectCountry(c.id, document.createElement('li'));
        }
      });

      const flagUrl = c.flag_image_path ? flagCdnUrl(c.flag_image_path) : 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

      tr.innerHTML = `
        <td class="text-muted">${sortState.asc && sortState.field !== 'name' ? (sorted.length - rank + 1) : rank++}</td>
        <td>
          <div style="display:flex; align-items:center;">
            <img src="${flagUrl}" style="width:28px; height:auto; margin-right:12px; border:1px solid var(--fb-border); border-radius:3px;" alt="">
            <span class="country-name-cell">${c.name}</span>
          </div>
        </td>
        <td class="text-end">${conf.prefix}${formatNumber(c[conf.primaryField])}${conf.suffix}</td>
      `;
      tbody.appendChild(tr);
    }

    // Update icons for this tab
    const headers = document.querySelectorAll(`th[data-tab="${conf.tabKey}"] i.bi`);
    headers.forEach(icon => {
      icon.className = 'bi bi-arrow-down-up ms-1 text-muted';
      icon.style.color = '';
    });
    
    const activeIcon = document.querySelector(`th[data-tab="${conf.tabKey}"][data-field="${sortState.field}"] i.bi`);
    if (activeIcon) {
      activeIcon.className = sortState.asc ? 'bi bi-arrow-up ms-1' : 'bi bi-arrow-down ms-1';
      activeIcon.style.color = 'var(--fb-accent)';
      activeIcon.style.setProperty('color', 'var(--fb-accent)', 'important');
    }
  });
}
