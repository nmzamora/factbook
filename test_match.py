import json
import re

with open('frontend/static/data/countries.geojson') as f:
    geojson = json.load(f)

# Hardcode FIPS_TO_ISO for the test
fips_to_iso = {
  'AA': 'aw', 'AC': 'ag', 'AG': 'dz', 'AJ': 'az', 'AN': 'ad', 'AQ': 'as', 'AS': 'au', 'AT': 'au',
  'AU': 'at', 'AV': 'ai', 'AX': 'gb', 'AY': 'aq', 'BA': 'bh', 'BC': 'bw', 'BD': 'bm', 'BF': 'bs',
  'BG': 'bd', 'BH': 'bz', 'BK': 'ba', 'BL': 'bo', 'BM': 'mm', 'BN': 'bj', 'BO': 'by', 'BP': 'sb',
  'BQ': 'ht', 'BX': 'bn', 'BY': 'bi', 'CB': 'kh', 'CD': 'td', 'CE': 'lk', 'CF': 'cg', 'CG': 'cd',
  'CH': 'cn', 'CI': 'cl', 'CJ': 'ky', 'CK': 'cc', 'CN': 'km', 'LH': 'lt', 'LI': 'lr', 'LO': 'sk',
  'LS': 'li', 'LT': 'ls', 'MA': 'mg', 'MC': 'mo', 'MG': 'mn', 'MH': 'ms', 'MI': 'mw', 'MJ': 'me',
  'MN': 'mc', 'MO': 'ma', 'MP': 'mu', 'MU': 'om', 'NE': 'nu', 'NG': 'ne', 'NH': 'vu', 'NI': 'ng',
  'NN': 'sx', 'NS': 'sr', 'NU': 'ni', 'OD': 'ss', 'PA': 'py', 'PC': 'pn', 'PM': 'pa', 'PO': 'pt',
  'PP': 'pg', 'PS': 'pw', 'PU': 'gw', 'RI': 'rs', 'RM': 'mh', 'RN': 'mf', 'RP': 'ph', 'RQ': 'pr',
  'RS': 'ru', 'SB': 'pm', 'SC': 'kn', 'SE': 'sc', 'SF': 'za', 'SG': 'sn', 'SN': 'sg', 'SP': 'es',
  'ST': 'lc', 'SU': 'sd', 'SV': 'sj', 'SW': 'se', 'SX': 'gs', 'SZ': 'ch', 'TB': 'bl', 'TD': 'tt',
  'TI': 'tj', 'TK': 'tc', 'TL': 'tk', 'TN': 'to', 'TO': 'tg', 'TP': 'st', 'TS': 'tn', 'TT': 'tl',
  'TU': 'tr', 'TX': 'tm', 'UC': 'cw', 'UK': 'gb', 'UM': 'um', 'UP': 'ua', 'UV': 'bf', 'VI': 'vg',
  'VM': 'vn', 'VQ': 'vi', 'VT': 'va', 'WA': 'na', 'WQ': 'us', 'WZ': 'sz', 'YM': 'ye', 'ZA': 'zm',
  'ZI': 'zw'
}

import urllib.request
req = urllib.request.urlopen("http://localhost:8000/api/countries")
all_countries = json.loads(req.read())["countries"]

success = 0
failed = 0

for feature in geojson['features']:
    props = feature['properties']
    iso_a2 = props.get('ISO_A2')
    if not iso_a2:
        continue
    iso_a2 = iso_a2.lower()
    
    possible_fips = [iso_a2]
    for fips, iso in fips_to_iso.items():
        if iso == iso_a2:
            possible_fips.append(fips.lower())
            
    found = None
    for c in all_countries:
        path = c.get('flag_image_path')
        if not path:
            continue
        m = re.search(r'([a-zA-Z0-9]{2})-flag\.(gif|jpg)$', path, re.I)
        if m:
            if m.group(1).lower() in possible_fips:
                found = c
                break
                
    if not found:
        # Fallback
        name = props.get('ADMIN') or props.get('NAME')
        if name:
            for c in all_countries:
                if c.get('name').lower() == name.lower():
                    found = c
                    break
                    
    if found:
        success += 1
    else:
        failed += 1
        print(f"Failed: {props.get('ISO_A2')} ({props.get('ADMIN')})")

print(f"Success: {success}, Failed: {failed}")
