# FactBook Explorer

FactBook Explorer is a beautiful, modern interactive 3D globe and statistics dashboard built around the public data provided by the CIA World Factbook.

## Architecture

- **Frontend:** Vanilla HTML, CSS, and JS utilizing `globe.gl` and `three.js` for the 3D interactive globe.
- **Backend:** FastAPI for serving API endpoints, driven by a local SQLite database.
- **Data Ingestion:** A standalone Python script that crawls the raw CIA Factbook JSON files and builds a robust, queryable SQLite database.

## Local Development

Because this application relies on a FastAPI python server to serve the SQLite database securely, it cannot be hosted entirely as static files (e.g., GitHub Pages) without additional architecture changes. 

To run this locally or on a standard Virtual Private Server (VPS):

### 1. Install Dependencies
Ensure you have Python 3.10+ installed.
```bash
pip install -r requirements.txt
```

### 2. Ingest the Data
Build the local `factbook.db` SQLite database by parsing the raw JSON files.
*(Note: You will need the `backend/data/raw-cache` folder populated with the Factbook JSON if not already present).*
```bash
cd backend
python ingest.py
```

### 3. Run the Server
Launch the FastAPI backend using `uvicorn`.
```bash
python -m uvicorn main:app --reload
```
By default, the server will host the frontend at `http://localhost:8000`.

## Deployment Notes
If you intend to host this on a static provider like GitHub Pages, you will need to either:
1. Export the SQLite database into static `.json` files and point the frontend to fetch those directly.
2. Host the FastAPI backend separately on a provider like Render, Heroku, or Railway, and configure the CORS policy (`ALLOWED_ORIGINS`) to accept requests from your GitHub Pages domain.
