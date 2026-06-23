"""
FactBook – Open-Source CIA World Factbook Replacement
FastAPI Application Entry Point

Run locally with:
    uvicorn backend.main:app --reload --port 8000

Interactive docs available at:
    http://127.0.0.1:8000/docs   (Swagger UI)
    http://127.0.0.1:8000/redoc  (ReDoc)
"""

from __future__ import annotations

import sys
import os
import logging
from pathlib import Path as FSPath
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, HTTPException, Path, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

# ---------------------------------------------------------------------------
# Ensure `database` is importable regardless of launch working directory.
# Works when run as:  uvicorn backend.main:app   (from project root)
#              or:   uvicorn main:app            (from backend/)
# ---------------------------------------------------------------------------
sys.path.insert(0, str(FSPath(__file__).parent.resolve()))

from database import (
    init_db,
    get_all_countries,
    get_country_by_id,
    get_country_by_name,
    get_countries_by_region,
    get_distinct_regions,
)


# ---------------------------------------------------------------------------
# Pydantic response models
# ---------------------------------------------------------------------------

class CountrySummary(BaseModel):
    """
    Compact country record returned in list endpoints.
    Contains only the fields needed for sidebar / index rendering.
    """

    id: int = Field(..., description="Unique integer primary key.")
    name: str = Field(..., description="Country or territory name.")
    region: Optional[str] = Field(None, description="Geographic region label.")
    population: Optional[int] = Field(None, description="Estimated total population.")
    economy_gdp: Optional[float] = Field(None, description="GDP at official exchange rate in current USD.")
    gdp_per_capita: Optional[float] = Field(None, description="Real GDP per capita in current USD.")
    area_land: Optional[float] = Field(None, description="Land area in sq km.")
    area_water: Optional[float] = Field(None, description="Water area in sq km.")
    flag_image_path: Optional[str] = Field(
        None,
        description="Relative path to the flag image (e.g. '/attachments/flags/FR-flag.jpg').",
    )


class CountryDetail(BaseModel):
    """
    Full country record returned by the single-country endpoint.
    Includes all columns from the 'countries' table.
    """

    id: int = Field(..., description="Unique integer primary key.")
    name: str = Field(..., description="Country or territory name.")
    region: Optional[str] = Field(None, description="Geographic region label.")
    population: Optional[int] = Field(
        None,
        description="Estimated total population (None for uninhabited territories / oceans).",
    )
    economy_gdp: Optional[float] = Field(
        None,
        description=(
            "GDP at official exchange rate in current USD "
            "(e.g. 3162000000000.0 for France). "
            "None for territories without a standalone economy."
        ),
    )
    gdp_per_capita: Optional[float] = Field(
        None,
        description="Real GDP per capita in current USD.",
    )
    area_land: Optional[float] = Field(
        None,
        description="Land area in sq km.",
    )
    area_water: Optional[float] = Field(
        None,
        description="Water area in sq km.",
    )
    climate: Optional[str] = Field(
        None,
        description="Plain-text climate description (HTML stripped, max 500 chars).",
    )
    date_founded: Optional[str] = Field(
        None,
        description="Year the nation was founded or its most recent constitution was established.",
    )
    head_of_state: Optional[str] = Field(
        None,
        description="Head of state (e.g. President, Monarch).",
    )
    flag_image_path: Optional[str] = Field(
        None,
        description="Relative path to the flag image attachment.",
    )
    map_image_path: Optional[str] = Field(
        None,
        description="Relative path to the locator-map image attachment.",
    )
    ethnic_groups: Optional[str] = Field(
        None,
        description="Ethnic groups description string.",
    )
    languages: Optional[str] = Field(
        None,
        description="Languages description string.",
    )
    capital: Optional[str] = Field(
        None,
        description="Capital city name.",
    )
    religions: Optional[str] = Field(
        None,
        description="Religions description string.",
    )


class CountryListResponse(BaseModel):
    """Envelope returned by GET /api/countries."""

    count: int = Field(..., description="Total number of countries in the result set.")
    region_filter: Optional[str] = Field(
        None,
        description="The region filter applied, or null if none was used.",
    )
    countries: list[CountrySummary]


class RegionsResponse(BaseModel):
    """Envelope returned by GET /api/regions."""

    count: int
    regions: list[str]


# ---------------------------------------------------------------------------
# Lifespan: initialise the database on startup
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Ensure the database schema exists before accepting requests."""
    init_db()
    yield
    # Add cleanup logic here if needed (e.g. connection pool teardown)


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

app = FastAPI(
    title="FactBook API",
    description=(
        "An open-source replacement for the CIA World Factbook. "
        "Provides searchable country data covering demographics, economy, "
        "geography, and climate for every nation and territory on Earth."
    ),
    version="0.2.0",
    lifespan=lifespan,
    # Group endpoints cleanly in the Swagger UI
    openapi_tags=[
        {"name": "Health",    "description": "Service status endpoints."},
        {"name": "Countries", "description": "Query the country database."},
        {"name": "Regions",   "description": "Enumerate available regions."},

    ],

)



# ---------------------------------------------------------------------------
# CORS Middleware
# ---------------------------------------------------------------------------

# Read allowed origins from environment variable, default to permissive for dev.
raw_origins = os.getenv("ALLOWED_ORIGINS", "*")
allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]

if allowed_origins == ["*"]:
    logging.warning("API is running with permissive CORS allow_origins=['*']. Do not use this in production!")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=(allowed_origins != ["*"]),
    allow_methods=["GET"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Routes — Health
# ---------------------------------------------------------------------------

@app.get(
    "/",
    tags=["Health"],
    summary="Health check",
)
async def root() -> dict:
    """
    Confirm the API is running.

    Returns basic service metadata. Useful for monitoring and smoke tests.
    """
    return {
        "service": "FactBook API",
        "version": "0.2.0",
        "status":  "ok",
        "docs":    "/docs",
    }


# ---------------------------------------------------------------------------
# Routes — Regions
# ---------------------------------------------------------------------------

@app.get(
    "/api/regions",
    response_model=RegionsResponse,
    tags=["Regions"],
    summary="List all regions",
)
async def list_regions() -> RegionsResponse:
    """
    Return every distinct region label present in the database.

    Useful for populating region filter drop-downs in the frontend.

    **Example response**
    ```json
    {
      "count": 12,
      "regions": ["Africa", "Antarctica", "Australia Oceania", "..."]
    }
    ```
    """
    regions = get_distinct_regions()
    return RegionsResponse(count=len(regions), regions=regions)


# ---------------------------------------------------------------------------
# Routes — Countries
# ---------------------------------------------------------------------------

@app.get(
    "/api/countries",
    response_model=CountryListResponse,
    tags=["Countries"],
    summary="List all countries (with optional region filter)",
)
async def list_countries(
    region: Optional[str] = Query(
        default=None,
        description=(
            "Case-insensitive substring filter on the region field. "
            "E.g. `?region=europe` matches 'Europe', `?region=asia` matches "
            "'East N Southeast Asia', 'Central Asia', and 'South Asia'."
        ),
        min_length=1,
        max_length=100,
    ),
) -> CountryListResponse:
    """
    Return a summary list of all countries in the database.

    Each record contains the fields most useful for rendering a sidebar or
    search index: **id**, **name**, **region**, and **flag_image_path**.

    ### Optional filtering
    Pass `?region=<value>` to narrow results to a specific region.
    Matching is case-insensitive and supports partial strings.

    | Example query              | Matches                                             |
    |----------------------------|-----------------------------------------------------|
    | `/api/countries`           | All 260 countries/territories                       |
    | `/api/countries?region=europe` | All entries in the 'Europe' region              |
    | `/api/countries?region=asia`   | Central Asia, East N Southeast Asia, South Asia |

    **Example response**
    ```json
    {
      "count": 55,
      "region_filter": "europe",
      "countries": [
        { "id": 42, "name": "France", "region": "Europe",
          "flag_image_path": "/attachments/flags/FR-flag.jpg" },
        ...
      ]
    }
    ```
    """
    if region:
        rows = get_countries_by_region(region)
    else:
        # Return the summary columns + numeric stats for ranking
        all_rows = get_all_countries()
        rows = [
            {
                "id":              r["id"],
                "name":            r["name"],
                "region":          r["region"],
                "flag_image_path": r["flag_image_path"],
                "population":      r["population"],
                "economy_gdp":     r["economy_gdp"],
                "gdp_per_capita":  r["gdp_per_capita"],
                "area_land":       r["area_land"],
                "area_water":      r["area_water"],
            }
            for r in all_rows
        ]

    return CountryListResponse(
        count=len(rows),
        region_filter=region,
        countries=[CountrySummary(**r) for r in rows],
    )


@app.get(
    "/api/countries/{country_id}",
    response_model=CountryDetail,
    tags=["Countries"],
    summary="Get full details for a single country by ID",
    responses={
        404: {"description": "No country with the given ID exists."},
    },
)
async def get_country(
    country_id: int = Path(
        ...,
        description="The integer primary key of the country (from the /api/countries list).",
        ge=1,
    ),
) -> CountryDetail:
    """
    Return the **complete record** for a single country, identified by its
    integer primary key.

    Includes all database columns:
    - `id`, `name`, `region`
    - `population` — total estimated population (may be `null` for oceans, etc.)
    - `economy_gdp` — GDP at official exchange rate in current USD (may be `null`)
    - `climate` — plain-text climate description (may be `null`)
    - `flag_image_path` — relative path to the flag image attachment
    - `map_image_path` — relative path to the locator-map image attachment

    ### Path parameter
    `country_id` must be a positive integer. Obtain valid IDs from the
    `/api/countries` list endpoint.

    **Example request:** `GET /api/countries/42`

    **Example response**
    ```json
    {
      "id": 42,
      "name": "France",
      "region": "Europe",
      "population": 68512806,
      "economy_gdp": 3162000000000.0,
      "climate": "metropolitan France: generally cool winters and mild summers...",
      "flag_image_path": "/attachments/flags/FR-flag.jpg",
      "map_image_path": "/attachments/locator-maps/FR-locator-map.jpg"
    }
    ```

    **Raises:** `404 Not Found` if no country with `country_id` exists.
    """
    country = get_country_by_id(country_id)
    if country is None:
        raise HTTPException(
            status_code=404,
            detail=f"Country with id={country_id} not found.",
        )
    return CountryDetail(**country)


# ---------------------------------------------------------------------------
# Legacy / convenience route — look up by name (kept for backwards compat)
# ---------------------------------------------------------------------------

@app.get(
    "/api/countries/by-name/{name}",
    response_model=CountryDetail,
    tags=["Countries"],
    summary="Get full details for a country by name (case-insensitive)",
    responses={
        404: {"description": "No country with the given name exists."},
    },
)
async def get_country_by_name_route(name: str) -> CountryDetail:
    """
    Return the complete record for a single country looked up by **name**.

    Matching is case-insensitive and exact (not a substring search), so
    `France`, `france`, and `FRANCE` all return the same record.

    This is a convenience endpoint; prefer `/api/countries/{id}` in
    production code as it avoids ambiguity with countries that have
    punctuation or special characters in their names.

    **Raises:** `404 Not Found` if no country with that name exists.
    """
    country = get_country_by_name(name)
    if country is None:
        raise HTTPException(
            status_code=404,
            detail=f"Country '{name}' not found.",
        )
    return CountryDetail(**country)
