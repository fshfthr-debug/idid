'use strict';

const CATALOG = [
  ['excavator_20t', '20 t tracked excavator', 12],
  ['excavator_30t', '30 t tracked excavator', 18],
  ['bulldozer_d6', 'D6-class bulldozer', 19],
  ['wheel_loader', 'Wheel loader', 15],
  ['motor_grader', 'Motor grader', 17],
  ['vibratory_roller', 'Vibratory soil roller', 10],
  ['backhoe_loader', 'Backhoe loader', 8],
  ['dump_truck_10t', '10 t dump truck', 16],
  ['dump_truck_20t', '20 t dump truck', 22],
  ['water_tanker', 'Water tanker truck', 12],
  ['fuel_bowser', 'Fuel bowser', 9],
  ['concrete_mixer', 'Transit concrete mixer', 12],
  ['concrete_pump', 'Concrete pump', 18],
  ['mobile_crane_25t', '25 t mobile crane', 16],
  ['tower_crane', 'Tower crane', 20],
  ['forklift_5t', '5 t forklift', 6],
  ['asphalt_paver', 'Asphalt paver', 17],
  ['generator_100kva', '100 kVA generator', 15]
];

function evaluateFleetAlerts(machineCode, daily) {
  const alerts = [];
  if (daily.hours > 12) {
    alerts.push({ code: 'excessive_daily_hours', message: `Daily operation totals ${daily.hours.toFixed(2)} hours, exceeding 12 hours.` });
  }
  if (machineCode.startsWith('dump_truck_') && daily.trips > 14) {
    alerts.push({ code: 'impossible_dump_truck_trips', message: 'Daily dump-truck trips exceed 14.' });
  }
  if ((daily.expectedFuel > 0 && daily.diesel > daily.expectedFuel * 1.25)
    || (daily.expectedFuel === 0 && daily.diesel > 0)) {
    alerts.push({ code: 'diesel_siphoning_review', message: 'Recorded diesel is more than 25% above expected burn; investigate before alleging siphoning.' });
  }
  return alerts;
}

function createMachineryModule({ app, pool, verifyToken, requireAdmin, requireProjectAccess, audit, serverError }) {
  const reportError = serverError || ((res, where, err) => {
    console.error(`${where} failed:`, err.message || err);
    if (!res.headersSent) res.status(500).json({ error: 'The machinery operation failed.' });
  });
  const asyncHandler = (fn) => (req, res) => fn(req, res).catch(err => reportError(res, `${req.method} ${req.path}`, err));

  async function ensureMachinerySchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS machinery_catalog (
        id SERIAL PRIMARY KEY,
        code VARCHAR(80) NOT NULL UNIQUE,
        name VARCHAR(160) NOT NULL,
        fuel_burn_lph NUMERIC(8,2) NOT NULL CHECK (fuel_burn_lph > 0),
        hourly_rate_etb NUMERIC(15,2),
        daily_rate_etb NUMERIC(15,2),
        rate_source VARCHAR(120),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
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
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_project_machinery_logs ON project_machinery_logs(project_id, work_date DESC)');
    for (const [code, name, burn] of CATALOG) {
      await pool.query(
        `INSERT INTO machinery_catalog (code, name, fuel_burn_lph, rate_source)
         VALUES ($1, $2, $3, 'Local ETB rental rate required')
         ON CONFLICT (code) DO NOTHING`,
        [code, name, burn]
      );
    }
  }

  app.get('/api/machinery/catalog', verifyToken, asyncHandler(async (_req, res) => {
    const result = await pool.query('SELECT * FROM machinery_catalog ORDER BY name');
    res.json(result.rows);
  }));

  app.patch('/api/machinery/catalog/:id', verifyToken, requireAdmin, asyncHandler(async (req, res) => {
    const hourly = req.body.hourlyRateEtb === '' || req.body.hourlyRateEtb == null ? null : Number(req.body.hourlyRateEtb);
    const daily = req.body.dailyRateEtb === '' || req.body.dailyRateEtb == null ? null : Number(req.body.dailyRateEtb);
    if ((hourly !== null && (!Number.isFinite(hourly) || hourly < 0))
      || (daily !== null && (!Number.isFinite(daily) || daily < 0))) {
      return res.status(400).json({ error: 'Rental rates must be non-negative ETB numbers or empty.' });
    }
    const result = await pool.query(
      `UPDATE machinery_catalog
          SET hourly_rate_etb = $2, daily_rate_etb = $3,
              rate_source = 'Administrator-entered local quote', updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [req.params.id, hourly, daily]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Machinery catalog item not found.' });
    res.json(result.rows[0]);
  }));

  app.get('/api/machinery/:projectId/logs', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT l.*, c.code, c.name AS machinery_name
         FROM project_machinery_logs l
         JOIN machinery_catalog c ON c.id = l.machinery_id
        WHERE l.project_id = $1
        ORDER BY l.work_date DESC, l.id DESC LIMIT 200`,
      [req.projectId]
    );
    res.json(result.rows);
  }));

  app.post('/api/machinery/:projectId/logs', verifyToken, requireProjectAccess(req => req.params.projectId), asyncHandler(async (req, res) => {
    const machineId = Number(req.body.machineryId);
    const hours = Number(req.body.hoursWorked);
    const trips = Number(req.body.dumpTruckTrips || 0);
    const diesel = Number(req.body.dieselLitres || 0);
    const date = String(req.body.workDate || '');
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (!Number.isInteger(machineId) || machineId <= 0 || !Number.isFinite(hours) || hours < 0
      || !Number.isInteger(trips) || trips < 0 || !Number.isFinite(diesel) || diesel < 0
      || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime())
      || parsedDate.toISOString().slice(0, 10) !== date) {
      return res.status(400).json({ error: 'Provide a machine, work date, non-negative hours, trip count and diesel litres.' });
    }
    const machineResult = await pool.query('SELECT * FROM machinery_catalog WHERE id = $1', [machineId]);
    const machine = machineResult.rows[0];
    if (!machine) return res.status(404).json({ error: 'Machinery catalog item not found.' });

    const expectedFuel = Number((Number(machine.fuel_burn_lph) * hours).toFixed(2));
    const priorActivity = await pool.query(
      `SELECT COALESCE(SUM(hours_worked), 0)::numeric AS hours,
              COALESCE(SUM(dump_truck_trips), 0)::integer AS trips,
              COALESCE(SUM(diesel_litres), 0)::numeric AS diesel,
              COALESCE(SUM(expected_diesel_litres), 0)::numeric AS expected_diesel
         FROM project_machinery_logs
        WHERE project_id = $1 AND machinery_id = $2 AND work_date = $3`,
      [req.projectId, machineId, date]
    );
    const dailyHours = Number(priorActivity.rows[0].hours) + hours;
    const dailyTrips = Number(priorActivity.rows[0].trips) + trips;
    const dailyDiesel = Number(priorActivity.rows[0].diesel) + diesel;
    const dailyExpectedFuel = Number(priorActivity.rows[0].expected_diesel) + expectedFuel;
    const alerts = evaluateFleetAlerts(machine.code, {
      hours: dailyHours,
      trips: dailyTrips,
      diesel: dailyDiesel,
      expectedFuel: dailyExpectedFuel
    });

    const result = await pool.query(
      `INSERT INTO project_machinery_logs
        (project_id, machinery_id, work_date, operator_name, hours_worked, dump_truck_trips,
         diesel_litres, expected_diesel_litres, alerts, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [req.projectId, machineId, date, String(req.body.operatorName || '').slice(0, 160) || null,
        hours, trips, diesel, expectedFuel, JSON.stringify(alerts), req.userId]
    );
    if (audit && audit.record) {
      await audit.record(pool, {
        action: audit.ACTIONS && audit.ACTIONS.MACHINERY_LOG ? audit.ACTIONS.MACHINERY_LOG : 'machinery.log',
        projectId: Number(req.projectId),
        actorId: req.userId,
        targetType: 'project_machinery_log',
        targetId: result.rows[0].id,
        summary: `Recorded ${machine.name} fleet activity`,
        detail: {
          hours,
          trips,
          dieselLitres: diesel,
          expectedFuel,
          dailyHours,
          dailyTrips,
          dailyDiesel,
          dailyExpectedFuel,
          alerts
        },
        req
      });
    }
    res.status(201).json({ ...result.rows[0], machinery_name: machine.name });
  }));

  return { ensureMachinerySchema, catalog: CATALOG };
}

module.exports = createMachineryModule;
module.exports.CATALOG = CATALOG;
module.exports.evaluateFleetAlerts = evaluateFleetAlerts;
