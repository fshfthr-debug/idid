-- ==================== SITETRACKERPRO v3.0 ENHANCED DATABASE SCHEMA ====================
-- This schema includes all original tables PLUS new 3D, earthworks, and materials tables

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  full_name VARCHAR(255),
  company VARCHAR(255),
  -- viewer reads, analyst edits project data, admin also deletes and manages accounts.
  -- Enforced by verifyToken() in the backend; see ensureSchema() for the migration.
  role VARCHAR(20) NOT NULL DEFAULT 'viewer',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Projects table
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  budget DECIMAL(15,2),
  location VARCHAR(255),
  latitude NUMERIC(10,8),
  longitude NUMERIC(11,8),
  timeline VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- BIM Models table
CREATE TABLE IF NOT EXISTS bim_models (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  file_name VARCHAR(255),
  file_path VARCHAR(500),
  file_type VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- BIM Components table
CREATE TABLE IF NOT EXISTS bim_components (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  component_name VARCHAR(255),
  material_type VARCHAR(100),
  quantity DECIMAL(10,2),
  unit VARCHAR(50),
  phase VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== NEW: SURVEYING & EARTHWORKS TABLES ====================

-- Surveying Control Points table (NEW)
CREATE TABLE IF NOT EXISTS surveying_control_points (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(120),
  latitude DECIMAL(10,8),
  longitude DECIMAL(11,8),
  benchmark_elevation DECIMAL(10,2),
  is_benchmark BOOLEAN DEFAULT FALSE,
  vertical_datum VARCHAR(80),
  ground_level DECIMAL(10,2),
  floor_level DECIMAL(10,2),
  foundation_depth DECIMAL(10,2),
  building_footprint DECIMAL(10,2),
  status VARCHAR(20) NOT NULL DEFAULT 'submitted',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Append-only audit trail for control-point statuses. Actor names and emails are
-- snapshotted so the history remains readable after an account is renamed/deleted.
CREATE TABLE IF NOT EXISTS control_point_status_history (
  id SERIAL PRIMARY KEY,
  control_point_id INTEGER REFERENCES surveying_control_points(id) ON DELETE SET NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  from_status VARCHAR(20),
  to_status VARCHAR(20) NOT NULL,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_by_name VARCHAR(255),
  changed_by_email VARCHAR(255),
  source VARCHAR(20) NOT NULL DEFAULT 'status',
  note VARCHAR(500),
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_control_point_status_history_point
  ON control_point_status_history(control_point_id, changed_at DESC);

-- Earthworks Calculations table (NEW)
CREATE TABLE IF NOT EXISTS earthworks_calculations (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  cut_volume DECIMAL(15,2),
  fill_volume DECIMAL(15,2),
  net_volume DECIMAL(15,2),
  calculated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== NEW: MATERIALS DATABASE TABLES ====================

-- Ethiopian Materials Standards table (NEW)
CREATE TABLE IF NOT EXISTS materials_ethiopian_standards (
  id SERIAL PRIMARY KEY,
  material_type VARCHAR(255) NOT NULL,
  category VARCHAR(100),
  unit VARCHAR(50),
  standard_quantity DECIMAL(10,2),
  cost DECIMAL(10,2),
  notes TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Custom Materials table (NEW)
CREATE TABLE IF NOT EXISTS materials_custom (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material_type VARCHAR(255),
  category VARCHAR(100),
  unit VARCHAR(50),
  quantity DECIMAL(10,2),
  cost DECIMAL(10,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== RATE BUILD-UP (BOM PRICING) ====================

-- One editable rate per material + unit, per project. The rate is the price of one
-- unit (ETB per m3, ETB per kg, ...), so quantity * rate gives the line amount.
CREATE TABLE IF NOT EXISTS project_material_rates (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material_type VARCHAR(255) NOT NULL,
  unit VARCHAR(50) NOT NULL,
  rate DECIMAL(15,2),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, material_type, unit)
);

-- Daily market observations; verified Kobo quotes have twice the weight in the regional view.
CREATE TABLE IF NOT EXISTS supplier_daily_prices (
  id BIGSERIAL PRIMARY KEY,
  source VARCHAR(40) NOT NULL,
  source_record_id VARCHAR(160),
  material_type VARCHAR(255) NOT NULL,
  region VARCHAR(120) NOT NULL,
  unit VARCHAR(50) NOT NULL,
  price_etb NUMERIC(15,2) NOT NULL CHECK (price_etb > 0),
  supplier_name VARCHAR(255),
  supplier_phone VARCHAR(40),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  in_stock BOOLEAN NOT NULL DEFAULT FALSE,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_record_id)
);

CREATE TABLE IF NOT EXISTS project_material_invoices (
  id BIGSERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  supplier_name VARCHAR(255),
  supplier_phone VARCHAR(40),
  material_type VARCHAR(255) NOT NULL,
  unit VARCHAR(50),
  quantity NUMERIC(15,3) NOT NULL DEFAULT 0,
  unit_price_etb NUMERIC(15,2) NOT NULL DEFAULT 0,
  total_amount_etb NUMERIC(15,2) NOT NULL CHECK (total_amount_etb >= 0),
  payment_terms VARCHAR(20) NOT NULL DEFAULT 'cash',
  invoice_number VARCHAR(120),
  invoice_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  evidence_sha256 VARCHAR(64),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supplier_prices_lookup ON supplier_daily_prices (material_type, region, unit, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_prices_phone ON supplier_daily_prices (supplier_phone, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_invoices_supplier_date ON project_material_invoices (supplier_phone, invoice_date DESC);

CREATE OR REPLACE VIEW v_regional_price_stats WITH (security_invoker = true) AS
WITH recent AS (
  SELECT material_type, region, unit, price_etb::double precision AS price, verified
    FROM supplier_daily_prices
   WHERE observed_at >= NOW() - INTERVAL '14 days'
     AND price_etb > 0
),
weighted AS (
  SELECT material_type, region, unit, price, verified, FALSE AS extra_weight FROM recent
  UNION ALL
  SELECT material_type, region, unit, price, verified, TRUE AS extra_weight FROM recent WHERE verified
),
medians AS (
  SELECT material_type, region, unit,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS median_price,
         COUNT(*)::integer AS weighted_sample_count,
         COUNT(*) FILTER (WHERE verified AND NOT extra_weight)::integer AS verified_sample_count
    FROM weighted
   GROUP BY material_type, region, unit
)
SELECT m.material_type, m.region, m.unit, m.median_price,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY ABS(w.price - m.median_price)) AS mad_price,
       m.weighted_sample_count, m.verified_sample_count
  FROM medians m
  JOIN weighted w USING (material_type, region, unit)
 GROUP BY m.material_type, m.region, m.unit, m.median_price,
          m.weighted_sample_count, m.verified_sample_count;

-- ==================== 3D MODEL CACHE TABLE (NEW) ====================

-- 3D Model Cache table (NEW)
-- NOTE: this was originally named `3d_model_cache`, which is not a legal
-- PostgreSQL identifier (unquoted names cannot begin with a digit), so the whole
-- schema failed to load. Renamed to model_cache_3d; no code referenced the old name.
CREATE TABLE IF NOT EXISTS model_cache_3d (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  model_data TEXT,
  model_format VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== ORIGINAL TABLES ====================

-- Bill of Materials table
CREATE TABLE IF NOT EXISTS bom (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  components TEXT,
  total_cost DECIMAL(15,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Budget Forecast table
CREATE TABLE IF NOT EXISTS budget_forecast (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  materials DECIMAL(15,2),
  labor DECIMAL(15,2),
  equipment DECIMAL(15,2),
  contingency DECIMAL(15,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Delivery Schedule table
CREATE TABLE IF NOT EXISTS delivery_schedule (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  phase VARCHAR(100),
  week INTEGER,
  material VARCHAR(255),
  lead_time_days INTEGER,
  scheduled_delivery DATE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Project Progress table
CREATE TABLE IF NOT EXISTS project_progress (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  progress_percent DECIMAL(5,2),
  budget_spent DECIMAL(15,2),
  notes TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Fraud Detections table
CREATE TABLE IF NOT EXISTS fraud_detections (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  fraud_score DECIMAL(5,2),
  recommendation VARCHAR(50),
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Deliveries table
CREATE TABLE IF NOT EXISTS deliveries (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material VARCHAR(255),
  quantity DECIMAL(10,2),
  delivery_date DATE,
  status VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Workers table
CREATE TABLE IF NOT EXISTS workers (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(255),
  role VARCHAR(100),
  hire_date DATE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Safety Incidents table
CREATE TABLE IF NOT EXISTS safety_incidents (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  description TEXT,
  incident_date DATE,
  severity VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Rental prices are entered from current local quotes; we do not seed fabricated ETB rates.
CREATE TABLE IF NOT EXISTS machinery_catalog (
  id SERIAL PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  fuel_burn_lph NUMERIC(8,2) NOT NULL CHECK (fuel_burn_lph > 0),
  hourly_rate_etb NUMERIC(15,2),
  daily_rate_etb NUMERIC(15,2),
  rate_source VARCHAR(120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_machinery_logs (
  id BIGSERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  machinery_id INTEGER NOT NULL REFERENCES machinery_catalog(id),
  work_date DATE NOT NULL,
  operator_name VARCHAR(160),
  hours_worked NUMERIC(6,2) NOT NULL CHECK (hours_worked >= 0),
  dump_truck_trips INTEGER NOT NULL DEFAULT 0 CHECK (dump_truck_trips >= 0),
  diesel_litres NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (diesel_litres >= 0),
  expected_diesel_litres NUMERIC(10,2) NOT NULL,
  alerts JSONB NOT NULL DEFAULT '[]'::jsonb,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_machinery_logs ON project_machinery_logs(project_id, work_date DESC);

-- Activity Logs table
CREATE TABLE IF NOT EXISTS activity_logs (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  user_id INTEGER REFERENCES users(id),
  action VARCHAR(255),
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== INDEXES ====================

CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_bim_models_project_id ON bim_models(project_id);
CREATE INDEX IF NOT EXISTS idx_bim_components_project_id ON bim_components(project_id);
CREATE INDEX IF NOT EXISTS idx_surveying_project_id ON surveying_control_points(project_id);
CREATE INDEX IF NOT EXISTS idx_earthworks_project_id ON earthworks_calculations(project_id);
CREATE INDEX IF NOT EXISTS idx_materials_custom_project_id ON materials_custom(project_id);
CREATE INDEX IF NOT EXISTS idx_rates_project_id ON project_material_rates(project_id);
CREATE INDEX IF NOT EXISTS idx_fraud_project_id ON fraud_detections(project_id);
CREATE INDEX IF NOT EXISTS idx_progress_project_id ON project_progress(project_id);

-- ==================== GIS & GEOSPATIAL INTELLIGENCE ====================
-- Geographic data is stored as GeoJSON in JSONB. PostGIS is deliberately not required:
-- it is GPL-2.0 server-side software, and the existing schema has no geometry columns, so
-- the module keeps geometry portable (exportable as GeoJSON) instead.

CREATE TABLE IF NOT EXISTS gis_datasets (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(200) NOT NULL,
  source VARCHAR(120) NOT NULL,
  source_query JSONB,
  licence VARCHAR(120),
  attribution TEXT,
  crs VARCHAR(40) NOT NULL DEFAULT 'EPSG:4326',
  geometry_type VARCHAR(60),
  feature_count INTEGER,
  bbox JSONB,
  geojson JSONB NOT NULL,
  processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gis_alignment_points (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  control_point_id INTEGER NOT NULL REFERENCES surveying_control_points(id) ON DELETE CASCADE,
  model_east DOUBLE PRECISION NOT NULL,
  model_north DOUBLE PRECISION NOT NULL,
  model_up DOUBLE PRECISION,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, control_point_id)
);

CREATE INDEX IF NOT EXISTS idx_gis_alignment_points_project ON gis_alignment_points(project_id);

CREATE TABLE IF NOT EXISTS gis_georeferencing (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  crs VARCHAR(40),
  vertical_datum VARCHAR(80),
  anchor_lat NUMERIC(10,8),
  anchor_lon NUMERIC(11,8),
  anchor_elevation NUMERIC(12,3),
  model_origin_east NUMERIC(15,4),
  model_origin_north NUMERIC(15,4),
  model_origin_up NUMERIC(12,4),
  rotation_deg NUMERIC(9,4),
  scale NUMERIC(12,8),
  z_offset NUMERIC(12,4),
  notes TEXT,
  verified_by VARCHAR(160),
  north_reference VARCHAR(8) DEFAULT 'grid',
  convergence_deg NUMERIC(9,6),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Cached Overpass/Nominatim responses: the public APIs are shared resources.
CREATE TABLE IF NOT EXISTS gis_osm_cache (
  query_hash VARCHAR(64) PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS gis_saved_queries (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  categories JSONB NOT NULL,
  bbox JSONB NOT NULL,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gis_datasets_project ON gis_datasets(project_id);
CREATE INDEX IF NOT EXISTS idx_gis_saved_queries_project ON gis_saved_queries(project_id);
-- ==================== DEM / TERRAIN SURVEYS ====================
-- Metadata only. The GeoTIFF itself lives on the uploads volume; no raster bytes in JSONB.
CREATE TABLE IF NOT EXISTS terrain_surveys (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  original_name VARCHAR(255) NOT NULL,
  storage_key VARCHAR(512) NOT NULL,
  preview_key VARCHAR(512),
  file_bytes BIGINT,
  sha256 VARCHAR(64),
  crs VARCHAR(40),
  epsg INTEGER,
  vertical_datum VARCHAR(80),
  width INTEGER,
  height INTEGER,
  pixel_size_x NUMERIC(18,10),
  pixel_size_y NUMERIC(18,10),
  bounds JSONB,
  band_count INTEGER,
  data_type VARCHAR(40),
  no_data_value DOUBLE PRECISION,
  z_min DOUBLE PRECISION,
  z_max DOUBLE PRECISION,
  z_mean DOUBLE PRECISION,
  preview_width INTEGER,
  preview_height INTEGER,
  status VARCHAR(20) NOT NULL DEFAULT 'processing',
  error_message TEXT,
  source VARCHAR(120),
  licence VARCHAR(120),
  attribution TEXT,
  processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_terrain_project ON terrain_surveys(project_id);

-- Saved GIS workspaces (map views) and their ordered layer stacks. Additive: no changes to other modules.
CREATE TABLE IF NOT EXISTS gis_projects (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  description TEXT,
  working_crs VARCHAR(40) NOT NULL DEFAULT 'EPSG:4326',
  vertical_datum VARCHAR(80),
  view_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gis_layers (
  id SERIAL PRIMARY KEY,
  gis_project_id INTEGER NOT NULL REFERENCES gis_projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  kind VARCHAR(24) NOT NULL,
  dataset_id INTEGER REFERENCES gis_datasets(id) ON DELETE SET NULL,
  terrain_id INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  source_ref JSONB,
  style JSONB NOT NULL DEFAULT '{}'::jsonb,
  opacity NUMERIC(4,3) NOT NULL DEFAULT 1,
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  z_index INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gis_projects_project ON gis_projects(project_id);
CREATE INDEX IF NOT EXISTS idx_gis_layers_workspace ON gis_layers(gis_project_id, z_index);

CREATE TABLE IF NOT EXISTS gis_annotations (
  id SERIAL PRIMARY KEY,
  gis_project_id INTEGER NOT NULL REFERENCES gis_projects(id) ON DELETE CASCADE,
  text VARCHAR(240) NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  color VARCHAR(16) NOT NULL DEFAULT '#b54708',
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gis_annotations_workspace ON gis_annotations(gis_project_id);

CREATE INDEX IF NOT EXISTS idx_gis_cache_expiry ON gis_osm_cache(expires_at);


-- ==================== SEED DATA: ETHIOPIAN MATERIALS ====================

INSERT INTO materials_ethiopian_standards (material_type, category, unit, standard_quantity, cost, notes) VALUES
-- Foundation Materials
('Cement (Type I OPC)', 'Foundation', 'Kg', 300, 1500, 'Per m³ concrete'),
('Sand (Foundation Grade)', 'Foundation', 'M³', 0.5, 250, 'Per m³ concrete'),
('Gravel (Coarse Aggregate)', 'Foundation', 'M³', 0.7, 300, 'Per m³ concrete'),
('Rebar Steel (Y12)', 'Foundation', 'Kg', 50, 100, 'Per m³ concrete'),
('Blinding Concrete (100mm)', 'Foundation', 'M³', 0.1, 1200, 'Foundation preparation'),
('PCC Base Course', 'Foundation', 'Kg', 200, 150, 'Foundation base'),
('Form Work Lumber', 'Foundation', 'M³', 0.15, 5000, 'Temporary support'),

-- Structural Materials
('Cement for Structure', 'Structural', 'Bags', 8, 500, 'Per m³ (1 bag = 50kg)'),
('M Sand (Concrete)', 'Structural', 'M³', 0.43, 300, 'Per m³ concrete'),
('Coarse Aggregate (20mm)', 'Structural', 'M³', 0.67, 350, 'Per m³ concrete'),
('Structural Steel Beams', 'Structural', 'Kg', 50, 100, 'Per m² floor area'),
('Column Rebar (Y16)', 'Structural', 'Kg', 30, 100, 'Per m³ concrete'),
('Beam Rebar (Y12)', 'Structural', 'Kg', 20, 100, 'Per m³ concrete'),
('Slab Rebar (Y10)', 'Structural', 'Kg', 8, 100, 'Per m² slab'),
('Steel Reinforcement Mesh', 'Structural', 'Kg', 5, 100, 'Per m² slab'),

-- Masonry Materials
('Burnt Clay Bricks', 'Masonry', 'Units', 400, 0.5, 'Per m² wall (225×115×75mm)'),
('Cement Mortar', 'Masonry', 'M³', 0.1, 2000, 'Per m² brickwork'),
('Sand for Mortar', 'Masonry', 'M³', 0.08, 200, 'Per m² brickwork'),
('CMU Blocks (400×200×200)', 'Masonry', 'Units', 12, 30, 'Per m² wall'),
('Plaster Sand', 'Masonry', 'M³', 0.03, 250, 'Per m² wall'),
('Plaster Cement', 'Masonry', 'Kg', 20, 1500, 'Per m² wall'),

-- MEP Materials
('Copper Pipe (DN20)', 'MEP', 'Meter', 0.6, 200, 'Water supply per m² floor'),
('PVC Pipe (50mm)', 'MEP', 'Meter', 0.4, 100, 'Sanitary drainage per m² floor'),
('Electrical Cable (2.5mm²)', 'MEP', 'Meter', 2.0, 50, 'Power wiring per m² floor'),
('Electrical Conduit (25mm)', 'MEP', 'Meter', 0.8, 60, 'Protection tubing per m² floor'),
('Distribution Board (63A)', 'MEP', 'Units', 1, 3000, 'Per 400m² floor'),
('Light Outlets', 'MEP', 'Units', 1, 500, 'Per 12-15 m² floor'),
('Power Outlets', 'MEP', 'Units', 1, 400, 'Per 15-20 m² floor'),
('Switches', 'MEP', 'Units', 1, 200, 'Per 30 m² floor'),
('Water Meter', 'MEP', 'Units', 1, 1500, 'Per building'),
('Sanitary Fixtures Set', 'MEP', 'Sets', 1, 8000, 'Per 50m² (toilet+sink)'),

-- Finish Materials
('Ceramic Tiles (Floor)', 'Finishes', 'M²', 1.05, 2000, 'Floor tiles (5% waste)'),
('Ceramic Tiles (Wall)', 'Finishes', 'M²', 1.05, 1500, 'Wall tiles (5% waste)'),
('Paint (Emulsion)', 'Finishes', 'Liters', 0.1, 800, 'Per m² (2 coats)'),
('Wood Flooring (Parquet)', 'Finishes', 'M²', 1.0, 5000, 'Wooden flooring'),
('Door Frame (Wood)', 'Finishes', 'Units', 1, 3000, 'Per 30m² floor'),
('Wooden Door', 'Finishes', 'Units', 1, 4000, 'Per 25m² floor'),
('Aluminum Window Frame', 'Finishes', 'M²', 0.15, 2000, 'Per m² floor area'),
('Clear Glass', 'Finishes', 'M²', 0.15, 1500, 'For windows per m² floor'),
('Suspended Ceiling Material', 'Finishes', 'M²', 1.0, 800, 'Plaster or acoustic'),

-- Roofing Materials
('Mild Steel Roof Trusses', 'Roofing', 'Kg', 30, 100, 'Per m² roof area'),
('Corrugated GI Sheets', 'Roofing', 'M²', 1.1, 1200, 'Roofing sheets (10% overlap)'),
('Fasteners/Screws', 'Roofing', 'Kg', 0.5, 500, 'Per m² roofing'),
('Ridge Caps', 'Roofing', 'Meter', 0.3, 300, 'Per m² roof area'),
('Concrete Roofing Tiles', 'Roofing', 'Units', 7, 200, 'Per m² if tile roof'),
('Bituminous Waterproofing', 'Roofing', 'M²', 1.1, 600, 'For flat roofs'),

-- Safety Materials
('Fire Extinguisher (ABC)', 'Safety', 'Units', 1, 1500, 'Per 1,000m² building'),
('Emergency Exit Signage', 'Safety', 'Units', 2, 500, 'Per floor'),
('Steel Handrails', 'Safety', 'Meter', 1, 2000, 'Per 3 meters stairs'),
('Safety Paint (Yellow)', 'Safety', 'Liters', 0.05, 800, 'Hazard markings per 100m²'),
('Safety Sand Bins', 'Safety', 'Units', 2, 800, 'Per floor (safety equipment')
ON CONFLICT DO NOTHING;

-- ==================== VIEWS ====================

CREATE OR REPLACE VIEW project_summary AS
SELECT 
  p.id,
  p.name,
  p.budget,
  COUNT(DISTINCT bd.id) as bim_models,
  COUNT(DISTINCT fd.id) as fraud_alerts,
  COUNT(DISTINCT wp.id) as progress_updates
FROM projects p
LEFT JOIN bim_models bd ON p.id = bd.project_id
LEFT JOIN fraud_detections fd ON p.id = fd.project_id
LEFT JOIN project_progress wp ON p.id = wp.project_id
GROUP BY p.id, p.name, p.budget;

CREATE OR REPLACE VIEW fraud_alert_summary AS
SELECT 
  project_id,
  COUNT(*) as total_alerts,
  COUNT(CASE WHEN recommendation = 'BLOCK_PAYMENT' THEN 1 END) as blocked_payments,
  AVG(fraud_score) as avg_fraud_score
FROM fraud_detections
GROUP BY project_id;

-- ==================== FUNCTION ====================

CREATE OR REPLACE FUNCTION calculate_project_variance()
RETURNS TABLE (
  project_id INTEGER,
  variance_percent DECIMAL,
  status VARCHAR
) AS $$
BEGIN
  RETURN QUERY
  SELECT 
    p.id,
    ROUND((ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials) * 100, 2) as variance,
    CASE 
      WHEN ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials < 0.05 THEN 'On Budget'
      WHEN ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials < 0.15 THEN 'Minor Variance'
      ELSE 'Major Variance'
    END as status
  FROM projects p
  LEFT JOIN budget_forecast bf ON p.id = bf.project_id
  LEFT JOIN project_progress pp ON p.id = pp.project_id
  GROUP BY p.id, bf.materials;
END;
$$ LANGUAGE plpgsql;

-- ==================== CAD DRAWINGS ====================
-- 2D CAD drawings (CAD Foundation v1). Entities and layers are kept as JSONB documents;
-- geometry stays in drawing units exactly as drawn or imported. crs is NULL for local
-- coordinates and never inferred. The same table is created on boot by cad-drawings.js.
CREATE TABLE IF NOT EXISTS cad_drawings (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  units VARCHAR(16) NOT NULL DEFAULT 'unitless',
  crs VARCHAR(40),
  layers JSONB NOT NULL DEFAULT '[]'::jsonb,
  entities JSONB NOT NULL DEFAULT '[]'::jsonb,
  entity_count INTEGER NOT NULL DEFAULT 0,
  source VARCHAR(16) NOT NULL DEFAULT 'native',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cad_drawings_project ON cad_drawings(project_id);

-- ==================== END OF SCHEMA ====================
