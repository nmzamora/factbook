import json, re, sys
from pathlib import Path

def get_year(data):
    cats = data.get("categories", [])
    gov = next((c for c in cats if c["title"] == "Government"), None)
    if not gov: return None
    fields = gov.get("fields", [])
    
    # Try Constitution
    const = next((f for f in fields if f["name"] == "Constitution"), None)
    if const:
        sub = next((s for s in const.get("subfields", []) if s["name"] == "history"), None)
        if sub:
            matches = re.findall(r'\b(1[789]\d\d|20\d\d)\b', sub.get("content", ""))
            if matches:
                return matches[-1] # last year mentioned

    # Fallback to Independence
    indep = next((f for f in fields if f["name"] == "Independence"), None)
    if indep:
        matches = re.findall(r'\b(1[0-9]\d\d|20\d\d)\b', indep.get("content", ""))
        if matches:
            return matches[0] # first year mentioned
            
    return None

p = Path("backend/data/raw-cache")
for f in p.rglob("*.json"):
    with open(f) as fh:
        d = json.load(fh)
        y = get_year(d)
        print(f"{d.get('name')}: {y}")
