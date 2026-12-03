'use strict';

/**
 * The Nefas Silk reference project.
 *
 * Why it exists: every module in SiteTrackerPro is only convincing with real records behind it,
 * and a presenter should never have to type coordinates on stage. This module writes one
 * complete, realistic Addis Ababa project — control network, earthworks, GIS workspace, footprint
 * polygon, georeferencing fit, take-off, progress, risk checks and activity history — into the
 * tables the application already has.
 *
 * It deliberately introduces no schema of its own. Anything the current product cannot store
 * (a supplier invoice register, VAT/WHT fields, a Ministry of Revenue audit) is simply not seeded.
 *
 * Seeding is idempotent: a second run finds the project by name for the same account, clears its
 * child records and writes the same fixture again, so a rehearsal never leaves duplicates behind.
 */

const { calculateEarthworksVolumes } = require('./earthworks');

const DEMO_PROJECT = Object.freeze({
  name: 'NEFAS SILK MIXED-USE G+6',
  description:
    'G+6 commercial and residential mixed-use building in Nefas Silk Lafto (Lebu/Jemo corridor), ' +
    'Addis Ababa. Reference project for the full lifecycle: survey control, terrain, cut & fill, ' +
    'GIS footprint, georeferencing, take-off, progress and payment assurance.',
  location: 'Addis Ababa, Nefas Silk Lafto',
  budget: 85000000,
  timeline: '18 months',
  crs: 'EPSG:32637'
});

// The 60 m × 40 m building pad. Longitude spans 111,320·cos(8.9485°) ≈ 110,050 m per degree,
// so 60 m is 0.000545°; latitude 40 m is 0.000362°. Both edges are derived, not eyeballed.
const CONTROL_POINTS = Object.freeze([
  {
    name: 'NSL-BM-01',
    latitude: 8.9485,
    longitude: 38.7324,
    benchmarkElevation: 2355.0,
    groundLevel: 2350.0,
    floorLevel: 2351.0,
    foundationDepth: 2.5,
    buildingFootprint: 2400,
    isBenchmark: true
  },
  {
    name: 'NSL-BM-02',
    latitude: 8.9485,
    longitude: 38.732945,
    benchmarkElevation: 2355.0,
    isBenchmark: false
  },
  {
    name: 'NSL-BM-03',
    latitude: 8.948862,
    longitude: 38.7324,
    benchmarkElevation: 2355.0,
    isBenchmark: false
  }
]);

const VERTICAL_DATUM = 'Project benchmark as recorded';

const SITE_POLYGON = Object.freeze({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        name: 'Nefas Silk G+6 Building Pad',
        subcity: 'Nefas Silk Lafto',
        area_m2: 2400,
        target_elevation_m: 2351.0
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [38.7324, 8.9485],
            [38.732945, 8.9485],
            [38.732945, 8.948862],
            [38.7324, 8.948862],
            [38.7324, 8.9485]
          ]
        ]
      }
    }
  ]
});

// Model space is local metres: BM-01 at the origin, BM-02 along +east, BM-03 along +north.
const ALIGNMENT = Object.freeze([
  { name: 'NSL-BM-01', modelEast: 0, modelNorth: 0, modelUp: 0 },
  { name: 'NSL-BM-02', modelEast: 60, modelNorth: 0, modelUp: 0 },
  { name: 'NSL-BM-03', modelEast: 0, modelNorth: 40, modelUp: 0 }
]);

const TAKEOFF = Object.freeze([
  { component: 'Substructure — OPC 42.5R cement', materialType: 'Dangote OPC 42.5R Cement', quantity: 4500, unit: 'Quintal', rate: 1750 },
  { component: 'Substructure — 16 mm rebar', materialType: '16mm Deformed Rebar Steel', quantity: 105000, unit: 'Kg', rate: 118 },
  { component: 'Substructure — washed sand', materialType: 'Washed River Sand (Meki/Awash)', quantity: 1800, unit: 'm3', rate: 1450 },
  { component: 'Substructure — 02 aggregate', materialType: 'Crushed Basalt Aggregate 02', quantity: 2200, unit: 'm3', rate: 1650 }
]);

const BOQ_TOTAL = 26505000; // 7,875,000 + 12,390,000 + 2,610,000 + 3,630,000
const BUDGET_FORECAST = Object.freeze({ materials: 42500000, labor: 21250000, equipment: 12750000, contingency: 8500000 });
const PHYSICAL_PROGRESS = 18.0;
const BUDGET_SPENT = 15300000; // 18% of 85,000,000

// Tables that hang off a project, in an order the foreign keys accept. Tables an older database
// has not created yet are skipped, exactly as DELETE /api/projects/:id does.
const CHILD_TABLES = Object.freeze([
  'gis_projects',
  'gis_alignment_points',
  'gis_georeferencing',
  'gis_saved_queries',
  'gis_datasets',
  'terrain_surveys',
  'control_point_status_history',
  'surveying_control_points',
  'bim_components',
  'bim_models',
  'model_cache_3d',
  'earthworks_calculations',
  'materials_custom',
  'project_material_rates',
  'bom',
  'budget_forecast',
  'delivery_schedule',
  'project_progress',
  'fraud_detections',
  'deliveries',
  'workers',
  'safety_incidents',
  'activity_logs'
]);

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

async function wipeChildRecords(client, projectId) {
  for (const table of CHILD_TABLES) {
    try {
      await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [projectId]);
    } catch (err) {
      if (err.code !== '42P01') throw err; // undefined_table: feature not in this database yet
    }
  }
}

/**
 * Writes the whole reference project inside one transaction.
 *
 * @param {object} options
 * @param {import('pg').Pool} options.pool
 * @param {number} options.userId       the signed-in account that will own the project
 * @param {object} [options.actor]      snapshot fields for the audit trail
 * @param {object} [options.audit]      the audit module (backend/audit.js); optional
 */
async function seedNefasSilkDemo({ pool, userId, actor = {}, audit = null }) {
  if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) {
    throw new TypeError('A valid user id is required to own the demo project.');
  }

  const ownerId = Number(userId);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT id FROM projects WHERE user_id = $1 AND name = $2 ORDER BY id DESC LIMIT 1',
      [ownerId, DEMO_PROJECT.name]
    );
    const reused = existing.rows.length > 0;
    let project;

    if (reused) {
      const projectId = existing.rows[0].id;
      await wipeChildRecords(client, projectId);
      project = (await client.query(
        `UPDATE projects
            SET description = $1, budget = $2, location = $3, timeline = $4, updated_at = CURRENT_TIMESTAMP
          WHERE id = $5 AND user_id = $6
          RETURNING *`,
        [DEMO_PROJECT.description, DEMO_PROJECT.budget, DEMO_PROJECT.location, DEMO_PROJECT.timeline, projectId, ownerId]
      )).rows[0];
    } else {
      project = (await client.query(
        `INSERT INTO projects (user_id, name, description, budget, location, timeline)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [ownerId, DEMO_PROJECT.name, DEMO_PROJECT.description, DEMO_PROJECT.budget, DEMO_PROJECT.location, DEMO_PROJECT.timeline]
      )).rows[0];
    }

    // ---- Stage 2: survey control network, verified -------------------------
    const controlPoints = [];
    for (const point of CONTROL_POINTS) {
      const inserted = await client.query(
        `INSERT INTO surveying_control_points
           (project_id, name, latitude, longitude, benchmark_elevation, ground_level, floor_level,
            foundation_depth, building_footprint, is_benchmark, vertical_datum, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'verified')
         RETURNING *`,
        [
          project.id,
          point.name,
          point.latitude,
          point.longitude,
          point.benchmarkElevation,
          point.groundLevel ?? null,
          point.floorLevel ?? null,
          point.foundationDepth ?? null,
          point.buildingFootprint ?? null,
          point.isBenchmark === true,
          VERTICAL_DATUM
        ]
      );
      const row = inserted.rows[0];
      controlPoints.push(row);

      await client.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source)
         VALUES ($1, $2, NULL, 'submitted', $3, $4, $5, 'created')`,
        [row.id, project.id, actor.id ?? ownerId, actor.name ?? null, actor.email ?? null]
      );
      await client.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source, note)
         VALUES ($1, $2, 'submitted', 'verified', $3, $4, $5, 'status', $6)`,
        [
          row.id,
          project.id,
          actor.id ?? ownerId,
          actor.name ?? null,
          actor.email ?? null,
          'Verified against the Nefas Silk control network.'
        ]
      );
    }

    // ---- Stage 2 (continued): the analytical earthworks balance -----------
    // Ground 2350 m, finished floor 2351 m: 1 m of fill over the pad, plus the 2.5 m
    // foundation excavation over the same 2,400 m² footprint.
    const volumes = calculateEarthworksVolumes({
      buildingFootprint: 2400,
      foundationDepth: 2.5,
      fillDepth: 1
    });
    const earthworks = (await client.query(
      `INSERT INTO earthworks_calculations (project_id, cut_volume, fill_volume, net_volume)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [project.id, volumes.cutVolume, volumes.fillVolume, volumes.netVolume]
    )).rows[0];

    // ---- Stage 3: GIS workspace, footprint polygon, georeferencing ---------
    const workspace = (await client.query(
      `INSERT INTO gis_projects (project_id, name, description, working_crs, vertical_datum, view_state, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        project.id,
        'Nefas Silk G+6 Workspace',
        'Saved map view for the Nefas Silk pad: survey control, site footprint and the project DEM.',
        DEMO_PROJECT.crs,
        VERTICAL_DATUM,
        JSON.stringify({ center: [38.7324, 8.9485], zoom: 18 }),
        ownerId
      ]
    )).rows[0];

    const dataset = (await client.query(
      `INSERT INTO gis_datasets
         (project_id, name, source, source_query, licence, attribution, crs, geometry_type,
          feature_count, bbox, geojson, processing_history)
       VALUES ($1,$2,$3,$4,$5,$6,'EPSG:4326','Polygon',$7,$8,$9,$10)
       RETURNING *`,
      [
        project.id,
        'Nefas Silk G+6 Pad',
        'Survey control network',
        JSON.stringify({ control_points: CONTROL_POINTS.map(point => point.name) }),
        'Project data',
        'SiteTrackerPro demo fixture',
        SITE_POLYGON.features.length,
        JSON.stringify([38.7324, 8.9485, 38.732945, 8.948862]),
        JSON.stringify(SITE_POLYGON),
        JSON.stringify([
          {
            at: new Date().toISOString(),
            action: 'import',
            source: 'Survey control network',
            featureCount: SITE_POLYGON.features.length,
            note: '60 m × 40 m building pad derived from NSL-BM-01/02/03 (EPSG:4326).'
          }
        ])
      ]
    )).rows[0];

    await client.query(
      `INSERT INTO gis_layers (gis_project_id, name, kind, dataset_id, source_ref, style, opacity, visible, z_index)
       VALUES ($1, $2, 'dataset', $3, $4, $5, 1, TRUE, 1)`,
      [
        workspace.id,
        'Nefas Silk G+6 Pad',
        dataset.id,
        JSON.stringify({ crs: 'EPSG:4326' }),
        JSON.stringify({ color: '#39d98a', weight: 2, fillOpacity: 0.18 })
      ]
    );

    const pointByName = new Map(controlPoints.map(point => [point.name, point]));
    for (const pair of ALIGNMENT) {
      const point = pointByName.get(pair.name);
      await client.query(
        `INSERT INTO gis_alignment_points (project_id, control_point_id, model_east, model_north, model_up)
         VALUES ($1, $2, $3, $4, $5)`,
        [project.id, point.id, pair.modelEast, pair.modelNorth, pair.modelUp]
      );
    }

    const georeferencing = (await client.query(
      `INSERT INTO gis_georeferencing
         (project_id, crs, vertical_datum, anchor_lat, anchor_lon, anchor_elevation,
          model_origin_east, model_origin_north, model_origin_up, rotation_deg, scale, z_offset,
          notes, verified_by, north_reference, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'grid',CURRENT_TIMESTAMP)
       ON CONFLICT (project_id) DO UPDATE SET
         crs = EXCLUDED.crs, vertical_datum = EXCLUDED.vertical_datum,
         anchor_lat = EXCLUDED.anchor_lat, anchor_lon = EXCLUDED.anchor_lon,
         anchor_elevation = EXCLUDED.anchor_elevation,
         model_origin_east = EXCLUDED.model_origin_east, model_origin_north = EXCLUDED.model_origin_north,
         model_origin_up = EXCLUDED.model_origin_up, rotation_deg = EXCLUDED.rotation_deg,
         scale = EXCLUDED.scale, z_offset = EXCLUDED.z_offset, notes = EXCLUDED.notes,
         verified_by = EXCLUDED.verified_by, north_reference = EXCLUDED.north_reference,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        project.id,
        DEMO_PROJECT.crs,
        VERTICAL_DATUM,
        CONTROL_POINTS[0].latitude,
        CONTROL_POINTS[0].longitude,
        CONTROL_POINTS[0].benchmarkElevation,
        0,
        0,
        0,
        0,
        1,
        0,
        'Local model metres anchored at NSL-BM-01; alignment pairs resolve at 0.00 m residual.',
        actor.name || actor.email || null
      ]
    )).rows[0];

    // ---- Stage 4: take-off, rates, budget, progress -----------------------
    for (const item of TAKEOFF) {
      await client.query(
        `INSERT INTO bim_components (project_id, component_name, material_type, quantity, unit, phase)
         VALUES ($1, $2, $3, $4, $5, 'Substructure')`,
        [project.id, item.component, item.materialType, item.quantity, item.unit]
      );
      await client.query(
        `INSERT INTO project_material_rates (project_id, material_type, unit, rate, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (project_id, material_type, unit) DO UPDATE SET rate = EXCLUDED.rate, updated_at = NOW()`,
        [project.id, item.materialType, item.unit, item.rate]
      );
    }

    const bom = (await client.query(
      `INSERT INTO bom (project_id, components, total_cost) VALUES ($1, $2, $3) RETURNING *`,
      [
        project.id,
        JSON.stringify(TAKEOFF.map(item => ({
          material: item.materialType,
          quantity: item.quantity,
          unit: item.unit,
          rate: item.rate,
          amount: round2(item.quantity * item.rate)
        }))),
        BOQ_TOTAL
      ]
    )).rows[0];

    const forecast = (await client.query(
      `INSERT INTO budget_forecast (project_id, materials, labor, equipment, contingency)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [project.id, BUDGET_FORECAST.materials, BUDGET_FORECAST.labor, BUDGET_FORECAST.equipment, BUDGET_FORECAST.contingency]
    )).rows[0];

    const progress = (await client.query(
      `INSERT INTO project_progress (project_id, progress_percent, budget_spent, notes)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [
        project.id,
        PHYSICAL_PROGRESS,
        BUDGET_SPENT,
        'Substructure 18% complete: excavation, blinding and the first lift of foundation concrete.'
      ]
    )).rows[0];

    // ---- Stage 4 (continued): payment assurance ---------------------------
    // Two checks, using the columns the Risk & fraud screen already reads: one clean delivery
    // at the market price, and one inflated cement claim that must be blocked.
    const marketPrice = 1750;
    const invoicedPrice = 2480;
    const priceVariance = (invoicedPrice - marketPrice) / marketPrice; // +41.7%
    const quantityVariance = 0;
    const timingWeeks = 3.5;

    await client.query(
      `INSERT INTO fraud_detections (project_id, fraud_score, recommendation, details)
       VALUES ($1, $2, 'APPROVE', $3)`,
      [
        project.id,
        8.5,
        JSON.stringify({
          qtyVariance: 0,
          priceVariance: -0.034,
          datesDiff: 0,
          excessClaimed: 0,
          totalPoints: 8.5,
          threshold: 70,
          factors: [
            { key: 'price', label: 'Price against market', measured: 0, unit: '%', points: 0, withinTolerance: true, explanation: 'Invoiced 3.4% below the Addis Ababa benchmark — no overcharge to flag.' },
            { key: 'quantity', label: 'Quantity against take-off', measured: 0, unit: '%', points: 0, withinTolerance: true, explanation: 'Delivered quantity matches the approved take-off.' },
            { key: 'timing', label: 'Delivery against schedule', measured: 0, unit: 'weeks', points: 8.5, withinTolerance: true, explanation: 'Delivered on the scheduled date.' }
          ],
          invoice: {
            supplier: 'Kality Steel & Cement Trading PLC',
            material: 'Dangote OPC 42.5R Cement',
            quantity: 600,
            unit: 'Quintal',
            unitPrice: 1760,
            benchmarkPrice: marketPrice
          }
        })
      ]
    );

    const blocked = (await client.query(
      `INSERT INTO fraud_detections (project_id, fraud_score, recommendation, details)
       VALUES ($1, $2, 'BLOCK_PAYMENT', $3)
       RETURNING *`,
      [
        project.id,
        82.0,
        JSON.stringify({
          qtyVariance: quantityVariance,
          priceVariance,
          datesDiff: timingWeeks,
          excessClaimed: round2(500 * (invoicedPrice - marketPrice)),
          totalPoints: 82,
          threshold: 70,
          factors: [
            { key: 'price', label: 'Price against market', measured: 41.7, unit: '%', points: 66, withinTolerance: false, explanation: '500 Quintals invoiced at 2,480 ETB against a 1,750 ETB Addis Ababa benchmark.' },
            { key: 'quantity', label: 'Quantity against take-off', measured: 0, unit: '%', points: 0, withinTolerance: true, explanation: 'Quantity matches the approved take-off; the price does not.' },
            { key: 'timing', label: 'Delivery against schedule', measured: 3.5, unit: 'weeks', points: 16, withinTolerance: false, explanation: 'Invoice dated three and a half weeks after the recorded delivery.' }
          ],
          invoice: {
            supplier: 'Selam Building Materials Supply',
            material: 'Dangote OPC 42.5R Cement',
            quantity: 500,
            unit: 'Quintal',
            unitPrice: invoicedPrice,
            benchmarkPrice: marketPrice
          }
        })
      ]
    )).rows[0];

    // ---- Stage 4 (continued): the project history the screens read ---------
    const activity = [
      ['project.created', 'Project created: NEFAS SILK MIXED-USE G+6 · 85,000,000 ETB · 18 months.'],
      ['survey.verified', 'Control network NSL-BM-01/02/03 verified; 60 m × 40 m pad staked.'],
      ['earthworks.saved', `Earthworks balance saved: cut ${volumes.cutVolume} m³, fill ${volumes.fillVolume} m³.`],
      ['gis.workspace', 'GIS workspace saved with the site footprint and 3-point georeferencing alignment.'],
      ['boq.baseline', 'Baseline take-off and rates saved for the four substructure materials.'],
      ['assurance.blocked', 'Cement invoice blocked at 82.0% risk: 41.7% above the market benchmark.']
    ];
    for (const [action, details] of activity) {
      await client.query(
        `INSERT INTO activity_logs (project_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
        [project.id, ownerId, action, details]
      );
    }

    await client.query('COMMIT');

    if (audit && typeof audit.record === 'function') {
      await audit.record(pool, {
        actorId: ownerId,
        actorEmail: actor.email || null,
        actorName: actor.name || null,
        actorRole: 'admin',
        action: 'demo.seed',
        targetType: 'project',
        targetId: project.id,
        projectId: project.id,
        summary: `${reused ? 'Reset' : 'Created'} the Nefas Silk reference project`,
        detail: { name: DEMO_PROJECT.name, reused, controlPoints: CONTROL_POINTS.length, earthworks: volumes, blockedPayment: blocked.id }
      });
    }

    return {
      reused,
      project,
      controlPoints,
      earthworks,
      workspace,
      dataset,
      georeferencing,
      alignmentPairs: ALIGNMENT.length,
      bom,
      budgetForecast: forecast,
      progress,
      blockedPayment: blocked,
      takeoff: TAKEOFF.map(item => ({ ...item, amount: round2(item.quantity * item.rate) })),
      totals: {
        budget: DEMO_PROJECT.budget,
        boq: BOQ_TOTAL,
        budgetSpent: BUDGET_SPENT,
        physicalProgress: PHYSICAL_PROGRESS,
        cutVolume: volumes.cutVolume,
        fillVolume: volumes.fillVolume,
        netVolume: volumes.netVolume
      }
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * What the guided tour shows for a project. Every number is read from the tables the
 * application already writes, so a step can only be complete because the data exists.
 */
async function tourStatus({ db, projectId }) {
  const id = Number(projectId);
  const safe = async (sql, params = [id]) => {
    try {
      const result = await db.query(sql, params);
      return result.rows;
    } catch (err) {
      if (err.code === '42P01') return [];
      throw err;
    }
  };

  const project = (await safe('SELECT id, name, budget, location, timeline, created_at FROM projects WHERE id = $1', [id]))[0] || null;
  if (!project) return null;

  const [controlPoints, terrain, workspaces, datasets, earthworks, georeferencing, alignment, takeoff, bomRows, progressRows, fraud, auditEvents] = await Promise.all([
    safe('SELECT id, name, status FROM surveying_control_points WHERE project_id = $1'),
    safe('SELECT id, status FROM terrain_surveys WHERE project_id = $1'),
    safe('SELECT id, name FROM gis_projects WHERE project_id = $1'),
    safe('SELECT id, name FROM gis_datasets WHERE project_id = $1'),
    safe('SELECT id FROM earthworks_calculations WHERE project_id = $1'),
    safe('SELECT project_id FROM gis_georeferencing WHERE project_id = $1'),
    safe('SELECT id FROM gis_alignment_points WHERE project_id = $1'),
    safe('SELECT id FROM bim_components WHERE project_id = $1'),
    safe('SELECT id FROM bom WHERE project_id = $1'),
    safe('SELECT id, progress_percent FROM project_progress WHERE project_id = $1'),
    safe('SELECT id, fraud_score, recommendation FROM fraud_detections WHERE project_id = $1'),
    safe('SELECT id FROM audit_events WHERE project_id = $1')
  ]);

  const verifiedBenchmarks = controlPoints.filter(point => String(point.status).toLowerCase() === 'verified').length;
  const terrainReady = terrain.filter(survey => survey.status === 'ready').length;
  const blockedPayments = fraud.filter(alert => String(alert.recommendation).toUpperCase() === 'BLOCK_PAYMENT').length;
  const latestProgress = progressRows.length
    ? Math.max(...progressRows.map(row => Number(row.progress_percent) || 0))
    : 0;

  const steps = [
    {
      id: 'project',
      title: 'Create project',
      hint: 'Name, location, budget and timeline. The rest of the workspace follows this record.',
      done: Boolean(project),
      screen: 'project-details',
      evidence: project.location || 'No location recorded'
    },
    {
      id: 'survey',
      title: 'Verify survey benchmarks',
      hint: 'Create NSL-BM-01/02/03 in Field survey, then set each one to Verified.',
      done: verifiedBenchmarks >= 3,
      screen: 'surveying',
      evidence: `${verifiedBenchmarks} verified of ${controlPoints.length || 3} control points`
    },
    {
      id: 'terrain',
      title: 'Attach terrain DEM',
      hint: 'Open Map intelligence and use “Addis Ababa baseline” to clip the Copernicus DEM to the site.',
      done: terrainReady > 0,
      screen: 'gis',
      evidence: terrainReady > 0 ? `${terrainReady} terrain survey ready` : 'No terrain survey yet'
    },
    {
      id: 'map',
      title: 'Map, cut & fill, georeferencing',
      hint: 'Save the site polygon, run the earthworks balance, then fit the three alignment pairs.',
      done: workspaces.length > 0 && datasets.length > 0 && earthworks.length > 0 && georeferencing.length > 0 && alignment.length >= 3,
      screen: 'gis',
      evidence: `${datasets.length} dataset(s) · ${earthworks.length ? 'cut & fill saved' : 'no balance'} · ${alignment.length}/3 alignment pairs`
    },
    {
      id: 'commercial',
      title: 'BOM & progress',
      hint: 'Seed or import the take-off, price the rates, then record physical progress.',
      done: takeoff.length > 0 && bomRows.length > 0 && progressRows.length > 0,
      screen: 'quantity-survey',
      evidence: `${takeoff.length} take-off line(s) · ${latestProgress.toFixed(1)}% physical progress`
    },
    {
      id: 'assurance',
      title: 'Risk & fraud, audit trail',
      hint: 'Run a payment check on Risk & fraud, then read the decisions back in Audit trail.',
      done: blockedPayments > 0 && auditEvents.length > 0,
      screen: 'fraud',
      evidence: `${fraud.length} check(s) · ${blockedPayments} blocked · ${auditEvents.length} audit event(s)`
    }
  ];

  const done = steps.filter(step => step.done).length;

  return {
    project,
    steps,
    completed: done,
    total: steps.length,
    percent: Math.round((done / steps.length) * 100),
    stats: {
      verifiedBenchmarks,
      terrainReady,
      datasets: datasets.length,
      alignmentPairs: alignment.length,
      takeoffLines: takeoff.length,
      physicalProgress: latestProgress,
      fraudChecks: fraud.length,
      blockedPayments,
      auditEvents: auditEvents.length
    }
  };
}

module.exports = {
  DEMO_PROJECT,
  CONTROL_POINTS,
  SITE_POLYGON,
  seedNefasSilkDemo,
  tourStatus
};
