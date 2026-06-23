"""
FactBook – Database Layer
SQLite initialisation and query helpers for the 'countries' table.
"""

import sqlite3
from pathlib import Path

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# Database file lives one level above this script (project root)
DB_PATH = Path(__file__).parent.parent / "factbook.db"


# ---------------------------------------------------------------------------
# Connection helper
# ---------------------------------------------------------------------------

def get_connection() -> sqlite3.Connection:
    """
    Open and return a new SQLite connection with row-factory set so that
    results can be accessed as dictionaries.

    Returns:
        sqlite3.Connection: A ready-to-use database connection.
    """
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row   # enables dict-style column access
    return conn


# ---------------------------------------------------------------------------
# Schema initialisation
# ---------------------------------------------------------------------------

def init_db() -> None:
    """
    Create the 'countries' table if it does not already exist.

    Schema
    ------
    id              INTEGER  Primary key, auto-incremented.
    name            TEXT     Country name (unique, not null).
    region          TEXT     Geographic / geopolitical region (e.g. 'Europe').
    population      INTEGER  Estimated total population (whole number).
    economy_gdp     REAL     GDP at official exchange rate in current USD
                             (raw value, e.g. 3162000000000 for France).
    climate         TEXT     Climate description (plain text, HTML stripped).
    flag_image_path TEXT     Relative attachment path to the flag image
                             (e.g. '/attachments/flags/FR-flag.jpg').
    map_image_path  TEXT     Relative attachment path to the locator-map image
                             (e.g. '/attachments/locator-maps/FR-locator-map.jpg').
    ethnic_groups   TEXT     Ethnic groups text (plain text).
    languages       TEXT     Languages text (plain text).
    capital         TEXT     Capital city name (plain text).
    religions       TEXT     Religions text (plain text).
    """
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS countries (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                name            TEXT    NOT NULL UNIQUE,
                region          TEXT,
                population      INTEGER,
                economy_gdp     REAL,
                gdp_per_capita  REAL,
                area_land INTEGER,
                area_water INTEGER,
                climate TEXT,
                date_founded TEXT,
                head_of_state TEXT,
                flag_image_path TEXT,
                map_image_path TEXT,
                ethnic_groups TEXT,
                languages TEXT,
                capital TEXT,
                religions TEXT
            )
        """)
        conn.commit()
    print(f"[database] Database ready at: {DB_PATH}")


# ---------------------------------------------------------------------------
# Query helpers
# ---------------------------------------------------------------------------

def get_all_countries() -> list[dict]:
    """
    Retrieve summary data for every country in the database.

    Returns:
        list[dict]: A list of country records (all columns).
    """
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT id, name, region, population, economy_gdp, gdp_per_capita, area_land, area_water, climate, "
            "flag_image_path, map_image_path, ethnic_groups, languages "
            "FROM countries ORDER BY name ASC"
        ).fetchall()
    return [dict(row) for row in rows]


def get_country_by_name(name: str) -> dict | None:
    """
    Retrieve a single country record by name (case-insensitive).

    Args:
        name (str): The country name to search for.

    Returns:
        dict | None: The country record, or None if not found.
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM countries WHERE LOWER(name) = LOWER(?)",
            (name,),
        ).fetchone()
    return dict(row) if row else None


def get_country_by_id(country_id: int) -> dict | None:
    """
    Retrieve a single country record by its primary key ID.

    Args:
        country_id (int): The integer primary key.

    Returns:
        dict | None: The full country record, or None if not found.
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM countries WHERE id = ?",
            (country_id,),
        ).fetchone()
    return dict(row) if row else None


def get_countries_by_region(region: str) -> list[dict]:
    """
    Retrieve summary data for all countries within a specific region.

    Matching is case-insensitive and uses a LIKE pattern so that partial
    region names (e.g. 'asia') will match 'East N Southeast Asia'.

    Args:
        region (str): Region name or substring to filter on.

    Returns:
        list[dict]: Matching country records ordered alphabetically by name.
    """
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT id, name, region, flag_image_path "
            "FROM countries "
            "WHERE LOWER(region) LIKE LOWER(?) "
            "ORDER BY name ASC",
            (f"%{region}%",),
        ).fetchall()
    return [dict(row) for row in rows]


def get_distinct_regions() -> list[str]:
    """
    Return a sorted list of all distinct region values in the database.

    Returns:
        list[str]: Unique region labels, alphabetically sorted.
    """
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT DISTINCT region FROM countries "
            "WHERE region IS NOT NULL "
            "ORDER BY region ASC"
        ).fetchall()
    return [row["region"] for row in rows]


def insert_country(
    name: str,
    region: str | None = None,
    population: int | None = None,
    economy_gdp: float | None = None,
    climate: str | None = None,
    head_of_state: str | None = None,
    flag_image_path: str | None = None,
    map_image_path: str | None = None,
    ethnic_groups: str | None = None,
    languages: str | None = None,
) -> int:
    """
    Insert a new country record into the database.

    Args:
        name            (str):        Country name (must be unique).
        region          (str | None): Geographic region.
        population      (int | None): Estimated total population.
        economy_gdp     (float|None): GDP at official exchange rate (current USD).
        climate         (str | None): Climate description (plain text).
        head_of_state   (str | None): Head of state description.
        flag_image_path (str | None): Relative path to flag image attachment.
        map_image_path  (str | None): Relative path to locator-map image attachment.
        ethnic_groups   (str | None): Ethnic groups string.
        languages       (str | None): Languages string.

    Returns:
        int: The row ID of the newly inserted record.

    Raises:
        sqlite3.IntegrityError: If a country with that name already exists.
    """
    with get_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO countries
                (name, region, population, economy_gdp, climate, head_of_state,
                 flag_image_path, map_image_path, ethnic_groups, languages)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (name, region, population, economy_gdp, climate, head_of_state,
             flag_image_path, map_image_path, ethnic_groups, languages),
        )
        conn.commit()
    return cursor.lastrowid
