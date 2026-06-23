"""
FactBook – Data Ingestion Script
=================================
Reads every country JSON file from the raw CIA World Factbook cache at
``backend/data/raw-cache/<region>/<code>.json`` and upserts the extracted
records into the SQLite ``countries`` table.

Usage
-----
Run from the project root **or** from the ``backend/`` directory:

    python backend/ingest.py                # populate the database
    python backend/ingest.py --dry-run      # parse only, no DB writes

JSON structure (relevant paths)
--------------------------------
Top level
    .name       str  – country/entity name
    .region     str  – CIA region label (used as fallback; folder name preferred)
    .media[]         – list of media objects; each has {type, src}
        type "flag"         → flag_image_path
        type "locator-map"  → map_image_path

categories[] – list of category objects {id, title, fields[]}
    id "people_and_society"
        fields[name=="Population"]
            .subfields[name=="total"].value  → population (integer string)

    id "economy"
        fields[name=="GDP (official exchange rate)"]
            .content  → parsed with regex for the leading numeric value

    id "geography"
        fields[name=="Climate"]
            .content  → climate text (HTML tags stripped)
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Path setup – allow running from either project root or backend/
# ---------------------------------------------------------------------------
BACKEND_DIR = Path(__file__).parent.resolve()
sys.path.insert(0, str(BACKEND_DIR))

from database import init_db, insert_country, get_connection

RAW_CACHE_DIR = BACKEND_DIR / "data" / "raw-cache"

# Folder names to skip entirely (not geographic regions)
SKIP_FOLDERS: set[str] = {"meta"}

# Regex to strip HTML tags for plain-text climate descriptions
_HTML_TAG_RE = re.compile(r"<[^>]+>")

# Regex to extract the leading numeric value from GDP content strings like:
#   "$3.162 trillion (2024 est.)"   → 3162000000000
#   "$987.6 billion (2024 est.)"    → 987600000000
#   "$45.3 million (2024 est.)"     → 45300000
_GDP_RE = re.compile(
    r"\$\s*([\d,]+(?:\.\d+)?)\s*(trillion|billion|million)?",
    re.IGNORECASE,
)

_SCALE: dict[str, float] = {
    "trillion": 1e12,
    "billion":  1e9,
    "million":  1e6,
}


# ---------------------------------------------------------------------------
# Extraction helpers
# ---------------------------------------------------------------------------

def _strip_html(text: str) -> str:
    """Remove HTML tags and collapse whitespace."""
    return _HTML_TAG_RE.sub(" ", text).strip()


def _find_category(categories: list[dict], cat_id: str) -> dict | None:
    """Return the first category whose ``id`` matches *cat_id*, or None."""
    for cat in categories:
        if cat.get("id") == cat_id:
            return cat
    return None


def _find_field(category: dict, field_name: str) -> dict | None:
    """Return the first field in *category* whose ``name`` matches *field_name*."""
    for field in category.get("fields", []):
        if field.get("name", "").strip() == field_name:
            return field
    return None


def _find_subfield(field: dict, subfield_name: str) -> dict | None:
    """Return the first subfield in *field* whose ``name`` matches *subfield_name*."""
    for sf in field.get("subfields", []):
        if sf.get("name", "").strip().lower() == subfield_name.lower():
            return sf
    return None


def _extract_media(media_list: list[dict]) -> tuple[str | None, str | None]:
    """
    Walk the media list and return ``(flag_src, locator_map_src)``.

    Media type precedence for the map slot:
        1. ``locator-map``  (preferred – small regional context image)
        2. ``map``          (fallback – full country map)
    """
    flag_src: str | None = None
    locator_map_src: str | None = None
    map_fallback_src: str | None = None

    for item in media_list:
        media_type = item.get("type", "")
        src = item.get("src") or None
        if media_type == "flag" and flag_src is None:
            flag_src = src
        elif media_type == "locator-map" and locator_map_src is None:
            locator_map_src = src
        elif media_type == "map" and map_fallback_src is None:
            map_fallback_src = src

    return flag_src, (locator_map_src or map_fallback_src)


def _extract_population(categories: list[dict]) -> int | None:
    """
    Extract the total population integer from the ``people_and_society``
    category's ``Population`` field → ``total`` subfield → ``value`` key.

    Returns None if the field is absent, the entity has no permanent
    population (e.g. Antarctica), or the value cannot be parsed.
    """
    cat = _find_category(categories, "people_and_society")
    if cat is None:
        return None

    field = _find_field(cat, "Population")
    if field is None:
        return None

    # Prefer the structured subfield value (already a clean integer string)
    sf = _find_subfield(field, "total")
    if sf is not None:
        raw_val = sf.get("value")
        if raw_val is not None:
            try:
                return int(str(raw_val).replace(",", "").strip())
            except ValueError:
                pass

    # Fallback: parse from the human-readable content string
    # e.g. "<strong>total: </strong>68,512,806 (2025 est.)"
    content = field.get("content", "")
    # Look for a sequence of digits (with optional commas) ≥ 4 chars long
    match = re.search(r"\b([\d]{1,3}(?:,[\d]{3})+|[\d]{4,})\b", content)
    if match:
        try:
            return int(match.group(1).replace(",", ""))
        except ValueError:
            pass

    return None


def _extract_gdp(categories: list[dict]) -> float | None:
    """
    Extract GDP at official exchange rate from the ``economy`` category.

    Looks for the field named ``GDP (official exchange rate)`` and parses the
    leading dollar value from its ``content`` string.

    Returns the value in current USD (e.g. 3.162e12 for France), or None.
    """
    cat = _find_category(categories, "economy")
    if cat is None:
        return None

    field = _find_field(cat, "GDP (official exchange rate)")
    if field is None:
        return None

    content = field.get("content", "")
    match = _GDP_RE.search(content)
    if not match:
        return None

    try:
        amount = float(match.group(1).replace(",", ""))
        scale_word = (match.group(2) or "").lower()
        multiplier = _SCALE.get(scale_word, 1.0)
        return amount * multiplier
    except (ValueError, AttributeError):
        return None


def _extract_gdp_per_capita(categories: list[dict]) -> float | None:
    cat = _find_category(categories, "economy")
    if cat is None:
        return None

    field = _find_field(cat, "Real GDP per capita")
    if field is None:
        return None

    subfields = field.get("subfields", [])
    if subfields and "value" in subfields[0]:
        try:
            return float(str(subfields[0]["value"]).replace(",", "").strip())
        except ValueError:
            pass

    content = field.get("content", "")
    match = re.search(r"\$([\d,]+)", content)
    if match:
        try:
            return float(match.group(1).replace(",", ""))
        except ValueError:
            pass

    return None


def _extract_area(categories: list[dict]) -> tuple[float | None, float | None]:
    cat = _find_category(categories, "geography")
    if cat is None:
        return None, None

    field = _find_field(cat, "Area")
    if field is None:
        return None, None

    land_area = None
    water_area = None

    subfields = field.get("subfields", [])
    for sf in subfields:
        name = sf.get("name", "").strip().lower()
        if name == "land" and "value" in sf:
            try:
                land_area = float(str(sf["value"]).replace(",", "").strip())
            except ValueError:
                pass
        elif name == "water" and "value" in sf:
            try:
                water_area = float(str(sf["value"]).replace(",", "").strip())
            except ValueError:
                pass

    return land_area, water_area


def _extract_climate(categories: list[dict]) -> str | None:
    """
    Extract plain-text climate description from the ``geography`` category's
    ``Climate`` field.

    HTML tags are stripped; the result is truncated to 500 chars.
    Returns None if the field is absent or empty.
    """
    cat = _find_category(categories, "geography")
    if cat is None:
        return None

    field = _find_field(cat, "Climate")
    if field is None:
        return None

    content = field.get("content", "")
    if not content:
        return None

    plain = _strip_html(content)
    return plain[:500] if plain else None


def _extract_ethnic_groups(categories: list[dict]) -> str | None:
    """
    Extract Ethnic groups string from the ``people_and_society`` category's
    ``Ethnic groups`` field.
    """
    cat = _find_category(categories, "people_and_society")
    if cat is None:
        return None

    field = _find_field(cat, "Ethnic groups")
    if field is None:
        return None

    content = field.get("content", "")
    if not content:
        return None

    plain = _strip_html(content)
    return plain if plain else None


def _extract_languages(categories: list[dict]) -> str | None:
    """
    Extract Languages string from the ``people_and_society`` category's
    ``Languages`` field.
    """
    cat = _find_category(categories, "people_and_society")
    if cat is None:
        return None

    field = _find_field(cat, "Languages")
    if field is None:
        return None

    content = field.get("content", "")
    if not content:
        return None

    plain = _strip_html(content)
    return plain if plain else None


def _extract_capital(categories: list[dict]) -> str | None:
    cat = _find_category(categories, "government")
    if cat is None:
        return None
    field = _find_field(cat, "Capital")
    if field is None:
        return None
    subfields = field.get("subfields", [])
    for sub in subfields:
        if sub.get("name") == "name":
            return sub.get("content") or None
    return None


def _extract_religions(categories: list[dict]) -> str | None:
    cat = _find_category(categories, "people_and_society")
    if cat is None:
        return None
    field = _find_field(cat, "Religions")
    if field is None:
        return None
    content = field.get("content", "")
    if not content:
        return None
    plain = _strip_html(content)
    return plain if plain else None

def _extract_date_founded(categories: list[dict]) -> str | None:
    cat = _find_category(categories, "government")
    if cat is None:
        return None
        
    # Try Constitution -> history first
    field = _find_field(cat, "Constitution")
    if field:
        subfields = field.get("subfields", [])
        for sub in subfields:
            if sub.get("name") == "history":
                matches = re.findall(r'\b(1[0-9]\d\d|20\d\d)\b', sub.get("content", ""))
                if matches:
                    return matches[-1]

    # Fallback to Independence
    field = _find_field(cat, "Independence")
    if field:
        matches = re.findall(r'\b(1[0-9]\d\d|20\d\d)\b', field.get("content", ""))
        if matches:
            return matches[0]

    return None

def _extract_head_of_state(categories: list[dict]) -> str | None:
    cat = _find_category(categories, "government")
    if cat is None:
        return None
        
    field = _find_field(cat, "Executive branch")
    if field:
        subfields = field.get("subfields", [])
        for sub in subfields:
            if sub.get("name") == "chief of state":
                return _strip_html(sub.get("content", ""))
                
    return None


# ---------------------------------------------------------------------------
# Per-file parsing
# ---------------------------------------------------------------------------

def parse_country_file(json_path: Path, region_override: str) -> dict:
    """
    Parse a single country JSON file and return an extracted record dict.

    Args:
        json_path       (Path): Absolute path to the ``.json`` file.
        region_override (str):  Region name derived from the parent folder.

    Returns:
        dict with keys: name, region, population, economy_gdp, climate,
                        flag_image_path, map_image_path.
        Any field that cannot be extracted will be ``None``.
    """
    import json as _json

    with json_path.open(encoding="utf-8") as fh:
        data = _json.load(fh)

    categories: list[dict] = data.get("categories", [])
    media_list: list[dict] = data.get("media", [])

    name: str | None = data.get("name") or None

    # Prefer the folder-derived region for consistency; fall back to JSON value
    region: str = region_override or (data.get("region") or "Unknown")

    flag_path, map_path = _extract_media(media_list)
    area_land, area_water = _extract_area(categories)

    if name == "Gaza Strip":
        name = "Palestine"
        flag_path = "/attachments/flags/GZ-flag.jpg"
        
        # Load West Bank to merge data
        wb_path = json_path.parent / "we.json"
        if wb_path.exists():
            with wb_path.open(encoding="utf-8") as fh:
                wb_data = _json.load(fh)
            wb_cats = wb_data.get("categories", [])
            
            pop_wb = _extract_population(wb_cats) or 0
            al_wb, aw_wb = _extract_area(wb_cats)
            pop_gz = _extract_population(categories) or 0
            
            return {
                "name":            name,
                "region":          region,
                "population":      pop_gz + pop_wb,
                "economy_gdp":     _extract_gdp(categories) or _extract_gdp(wb_cats),
                "gdp_per_capita":  _extract_gdp_per_capita(categories) or _extract_gdp_per_capita(wb_cats),
                "area_land":       (area_land or 0) + (al_wb or 0),
                "area_water":      (area_water or 0) + (aw_wb or 0),
                "climate":         _extract_climate(categories) or _extract_climate(wb_cats),
                "date_founded":    _extract_date_founded(categories) or _extract_date_founded(wb_cats),
                "head_of_state":   _extract_head_of_state(categories) or _extract_head_of_state(wb_cats),
                "flag_image_path": flag_path,
                "map_image_path":  map_path or _extract_media(wb_data.get("media", []))[1],
                "ethnic_groups":   _extract_ethnic_groups(wb_cats) or _extract_ethnic_groups(categories),
                "languages":       _extract_languages(wb_cats) or _extract_languages(categories),
                "capital":         _extract_capital(wb_cats) or _extract_capital(categories),
                "religions":       _extract_religions(wb_cats) or _extract_religions(categories),
            }

    if name == "West Bank":
        return {"name": None}

    return {
        "name":            name,
        "region":          region,
        "population":      _extract_population(categories),
        "economy_gdp":     _extract_gdp(categories),
        "gdp_per_capita":  _extract_gdp_per_capita(categories),
        "area_land":       area_land,
        "area_water":      area_water,
        "climate":         _extract_climate(categories),
        "date_founded":    _extract_date_founded(categories),
        "head_of_state":   _extract_head_of_state(categories),
        "flag_image_path": flag_path,
        "map_image_path":  map_path,
        "ethnic_groups":   _extract_ethnic_groups(categories),
        "languages":       _extract_languages(categories),
        "capital":         _extract_capital(categories),
        "religions":       _extract_religions(categories),
    }


# ---------------------------------------------------------------------------
# Upsert helper
# ---------------------------------------------------------------------------

def upsert_country(record: dict) -> str:
    """
    Insert or replace a country record in the database.

    SQLite's ``INSERT OR REPLACE`` removes the old row (if any) and inserts the
    new one, effectively performing an upsert keyed on the ``name`` UNIQUE
    constraint.

    Args:
        record (dict): Extracted country record from ``parse_country_file``.

    Returns:
        str: ``'inserted'``, ``'replaced'``, or ``'skipped'``.
    """
    with get_connection() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO countries
                (name, region, population, economy_gdp, gdp_per_capita, area_land, area_water, climate, date_founded, head_of_state,
                 flag_image_path, map_image_path, ethnic_groups, languages, capital, religions)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record["name"],
                record["region"],
                record["population"],
                record["economy_gdp"],
                record["gdp_per_capita"],
                record["area_land"],
                record["area_water"],
                record["climate"],
                record["date_founded"],
                record["head_of_state"],
                record["flag_image_path"],
                record["map_image_path"],
                record["ethnic_groups"],
                record["languages"],
                record["capital"],
                record["religions"],
            ),
        )
        conn.commit()
    return "upserted"


# ---------------------------------------------------------------------------
# Main ingestion loop
# ---------------------------------------------------------------------------

def ingest(dry_run: bool = False) -> None:
    """
    Walk ``RAW_CACHE_DIR``, parse every country JSON, and populate the DB.

    Args:
        dry_run (bool): If True, parse files but skip all database writes.
    """
    if not RAW_CACHE_DIR.exists():
        print(f"[ingest] ERROR: raw-cache directory not found: {RAW_CACHE_DIR}")
        sys.exit(1)

    if not dry_run:
        init_db()

    counters = {"ok": 0, "skipped": 0, "error": 0}

    # Iterate over regional sub-folders (sorted for deterministic output)
    region_dirs = sorted(
        p for p in RAW_CACHE_DIR.iterdir()
        if p.is_dir() and p.name not in SKIP_FOLDERS
    )

    if not region_dirs:
        print("[ingest] WARNING: No region folders found inside raw-cache/")
        return

    for region_dir in region_dirs:
        # Derive a human-readable region label from the folder name
        # e.g. "east-n-southeast-asia" → "East N Southeast Asia"
        region_label = region_dir.name.replace("-", " ").title()

        json_files = sorted(region_dir.glob("*.json"))
        if not json_files:
            print(f"  [skip] {region_dir.name}/ – no JSON files found")
            continue

        print(f"\n[region] {region_label} ({len(json_files)} files)")

        for json_path in json_files:
            try:
                record = parse_country_file(json_path, region_label)

                # Skip records without a usable name
                if not record["name"]:
                    print(f"    [skip] {json_path.name} – no name field")
                    counters["skipped"] += 1
                    continue

                if dry_run:
                    pop = record["population"]
                    gdp = record["economy_gdp"]
                    print(
                        f"    [dry] {record['name']:<35} "
                        f"pop={pop!s:<12} gdp={gdp!s:<18} "
                        f"flag={'yes' if record['flag_image_path'] else 'no ':3} "
                        f"map={'yes' if record['map_image_path'] else 'no'}"
                    )
                else:
                    result = upsert_country(record)
                    print(f"    [{result}] {record['name']}")

                counters["ok"] += 1

            except Exception as exc:  # noqa: BLE001
                # Gracefully handle missing/malformed fields so one bad file
                # never aborts the entire run.
                print(f"    [ERROR] {json_path.name} – {type(exc).__name__}: {exc}")
                counters["error"] += 1

    # Summary
    mode = "DRY RUN – " if dry_run else ""
    print(
        f"\n{'=' * 55}\n"
        f"[ingest] {mode}Complete.\n"
        f"  Processed : {counters['ok']}\n"
        f"  Skipped   : {counters['skipped']}\n"
        f"  Errors    : {counters['error']}\n"
        f"{'=' * 55}"
    )


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Ingest CIA World Factbook JSON cache into the FactBook SQLite database."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Parse files and print extracted values without writing to the database.",
    )
    args = parser.parse_args()

    ingest(dry_run=args.dry_run)
