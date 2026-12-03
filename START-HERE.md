# SiteTrackerPro — UI source package

This is the maintained SiteTrackerPro app: the React front end with the
navy / cerulean / gold theme and IBM Plex typography, plus its Node backend.

## The theme lives in three files

    frontend/src/design.css        <- colour tokens, type scale, components
    frontend/src/trimble.css       <- component shapes (flat cards, borders)
    frontend/src/workstation.css   <- command bar, GIS workspace, telemetry

design.css `:root` is the single source of colour. Change a value there and
every screen follows. The type tokens are `--font-sans`, `--font-mono`,
`--text-ui`, `--text-nav`, `--text-panel`, `--text-workspace`, `--text-data`,
`--text-micro`.

## Run just the front end

    cd frontend
    npm ci
    npm start                  # http://localhost:3000

It proxies API calls to http://127.0.0.1:3001 (see `proxy` in package.json).
To point it at a hosted API instead, run:

    REACT_APP_API_URL=https://your-api.example.com npm run build

Production build output goes to `frontend/build/`.

## Run the backend too (optional)

    cd backend
    npm ci
    cp .env.example .env       # then fill in the database + JWT_SECRET
    npm start                  # http://127.0.0.1:3001

Requires PostgreSQL 12+ and the schema in `database/`. `.env` files are NOT
included in this package — create your own from `.env.example`.

## Note

`frontend/src` is the only part needed for the look and feel. The 3D BIM,
CAD/DXF, GIS and terrain screens also call the backend for conversions,
storage and analysis; without it those panels show their empty/error states.
