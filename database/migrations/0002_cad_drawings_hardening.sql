-- ==================== CAD DRAWINGS HARDENING ====================
-- Version: 0002
-- Adds database-level validation and list-performance indexes for cad_drawings.
-- Safe to run more than once.

-- Allowed values match backend/cad-drawing.js. A bad direct insert is refused instead of
-- leaving a row the CAD editor cannot open.
ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_units_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_units_check
  CHECK (units IN ('unitless', 'in', 'ft', 'mm', 'cm', 'm'));

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_source_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_source_check
  CHECK (source IN ('native', 'dxf', 'stproj'));

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_entity_count_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_entity_count_check
  CHECK (entity_count >= 0);

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_name_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_name_check
  CHECK (char_length(btrim(name)) BETWEEN 1 AND 160);

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_crs_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_crs_check
  CHECK (crs IS NULL OR crs ~ '^EPSG:[0-9]{4,6}$');

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_layers_array_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_layers_array_check
  CHECK (jsonb_typeof(layers) = 'array');

ALTER TABLE cad_drawings DROP CONSTRAINT IF EXISTS cad_drawings_entities_array_check;
ALTER TABLE cad_drawings ADD CONSTRAINT cad_drawings_entities_array_check
  CHECK (jsonb_typeof(entities) = 'array');

-- JSONB element validation. The backend normalises documents before they reach SQL; this
-- trigger protects the table from scripts and manual inserts that skip that step.
CREATE OR REPLACE FUNCTION cad_drawings_validate_jsonb()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(NEW.layers) AS layer
     WHERE jsonb_typeof(layer) <> 'object'
        OR jsonb_typeof(layer->'name') <> 'string'
        OR btrim(layer->>'name') = ''
  ) THEN
    RAISE EXCEPTION 'cad_drawings.layers must be an array of layer objects with a name'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(NEW.entities) AS entity
     WHERE jsonb_typeof(entity) <> 'object'
        OR jsonb_typeof(entity->'type') <> 'string'
        OR jsonb_typeof(entity->'layer') <> 'string'
        OR btrim(entity->>'layer') = ''
        OR entity->>'type' NOT IN ('line', 'polyline', 'circle', 'arc', 'point', 'text')
  ) THEN
    RAISE EXCEPTION 'cad_drawings.entities must be an array of supported CAD entities with a layer'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cad_drawings_validate_jsonb ON cad_drawings;
CREATE TRIGGER trg_cad_drawings_validate_jsonb
  BEFORE INSERT OR UPDATE ON cad_drawings
  FOR EACH ROW EXECUTE FUNCTION cad_drawings_validate_jsonb();

-- The drawing list for a project is ordered by updated_at DESC, id DESC. This composite
-- index answers both the filter and the sort; the original project_id index stays for
-- older deployments that expect it.
CREATE INDEX IF NOT EXISTS idx_cad_drawings_project_updated
  ON cad_drawings (project_id, updated_at DESC, id DESC);
