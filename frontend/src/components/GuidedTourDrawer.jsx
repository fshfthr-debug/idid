import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
const tr = (_k, fb) => fb || _k;

const API_URL = process.env.REACT_APP_API_URL || '';

// The six stages of a SiteTrackerPro project, in the order the screens are used. Each one reads
// its completion state from the backend (GET /api/demo-tour/:projectId), so a tick only appears
// when the underlying records actually exist — the guide is a report, not a checklist.
const STEP_ICONS = {
  project: 'building',
  survey: 'compass',
  terrain: 'mountain',
  map: 'map',
  commercial: 'clipboard',
  assurance: 'shield'
};

export default function GuidedTourDrawer({
  open,
  onClose,
  token,
  activeProject,
  onNavigate,
  onDemoSeeded
}) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [role, setRole] = useState('');
  const [projectOverride, setProjectOverride] = useState(null);

  const projectId = projectOverride?.id || activeProject?.id || '';

  const loadStatus = useCallback(async (id) => {
    const target = id || projectId;
    if (!target || !token) {
      setStatus(null);
      return;
    }
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/demo-tour/${target}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setStatus(response.data);
      setError('');
    } catch (err) {
      setStatus(null);
      setError(err.response?.data?.error || tr('The guide could not read this project. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => {
    if (!open) return;
    setNote('');
    setError('');
    setProjectOverride(null);
    loadStatus();
  }, [open, loadStatus]);

  useEffect(() => {
    if (!open || !token) return undefined;
    let cancelled = false;
    axios.get(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setRole(response.data?.role || ''); })
      .catch(() => { if (!cancelled) setRole(''); });
    return () => { cancelled = true; };
  }, [open, token]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const runDemo = async () => {
    if (!token) return;
    setSeeding(true);
    setError('');
    setNote('');
    try {
      const response = await axios.post(`${API_URL}/api/admin/seed-demo-project`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const created = response.data?.project || null;
      if (created) {
        setProjectOverride(created);
        if (onDemoSeeded) onDemoSeeded(created);
        await loadStatus(created.id);
      }
      const terrain = response.data?.terrain;
      setNote(
        terrain?.attached
          ? tr('Demo project loaded, including the Addis Ababa terrain clip.')
          : tr('Demo project loaded. Terrain DEM not attached: {reason} Open Map intelligence and use “Addis Ababa baseline” once the GeoTIFF is stored.')
            .replace('{reason}', terrain?.error || tr('the baseline DEM is not in storage yet.'))
      );
    } catch (err) {
      setError(err.response?.data?.error || tr('The demo project could not be created. Check that you are signed in as an admin.'));
    } finally {
      setSeeding(false);
    }
  };

  if (!open) return null;

  const isAdmin = role === 'admin';
  const steps = status?.steps || [];
  const percent = status?.percent ?? 0;
  const completed = status?.completed ?? 0;
  const total = status?.total ?? 6;

  return (
    <aside className="drawer drawer--tour" role="dialog" aria-modal="true" aria-label={tr('Step-by-step project guide')}>
      <div className="drawer-head">
        <span className="tour-head-icon"><Icon name="route" size={16} /></span>
        <div className="drawer-head-copy">
          <h3>{tr('Step-by-Step Project Guide')}</h3>
          <div className="drawer-sub">
            <Icon name="building" size={11} />
            {status?.project?.name || activeProject?.name || tr('No project selected')}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={tr('Close the guide')}>
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="drawer-body">
        {!projectId ? (
          <div className="tour-empty">
            <div className="empty-icon"><Icon name="projects" /></div>
            <h4>{tr('Choose a project first')}</h4>
            <p>{tr('Pick a project in the top bar, or create one, and the six guided steps will track it.')}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('new-project')}>
              <Icon name="plus" size={13} /> {tr('Create a project')}
            </button>
          </div>
        ) : (
          <>
            <div className="tour-progress">
              <div className="tour-progress-top">
                <strong>{percent}%</strong>
                <span>{tr('{done} of {total} steps complete').replace('{done}', completed).replace('{total}', total)}</span>
              </div>
              <div className="tour-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${percent}%` }} />
              </div>
              <p className="tour-progress-note">
                {tr('Every step is read from this project’s own records — a tick means the data is really there.')}
              </p>
            </div>

            {loading && !status ? (
              <div className="tour-loading">{tr('Reading this project…')}</div>
            ) : (
              <ol className="tour-steps">
                {steps.map((step, index) => (
                  <li key={step.id} className={`tour-step${step.done ? ' is-done' : ''}`}>
                    <button type="button" className="tour-step-main" onClick={() => onNavigate(step.screen)}>
                      <span className="tour-step-marker">
                        {step.done ? <Icon name="check" size={12} /> : index + 1}
                      </span>
                      <span className="tour-step-copy">
                        <strong>
                          <Icon name={STEP_ICONS[step.id] || 'route'} size={12} />
                          {tr(step.title)}
                        </strong>
                        <span>{tr(step.evidence)}</span>
                      </span>
                      <Icon name="chevronRight" size={13} className="tour-step-go" />
                    </button>
                    {!step.done && <p className="tour-step-hint">{tr(step.hint)}</p>}
                  </li>
                ))}
              </ol>
            )}

            {error && (
              <div className="tour-note tour-note--error">
                <Icon name="alert" size={13} /> <span>{error}</span>
              </div>
            )}
            {note && (
              <div className="tour-note">
                <Icon name="checkCircle" size={13} /> <span>{note}</span>
              </div>
            )}

            <div className="tour-demo">
              <div className="tour-demo-copy">
                <strong>{tr('Preparing a presentation?')}</strong>
                <p>
                  {tr('One click creates NEFAS SILK MIXED-USE G+6 with three verified benchmarks, the earthworks balance, the 60 m × 40 m GIS footprint, the georeferencing fit, the take-off, 18% progress and two payment checks.')}
                </p>
              </div>
              {isAdmin ? (
                <button type="button" className="btn btn-primary tour-demo-btn" onClick={runDemo} disabled={seeding}>
                  <Icon name={seeding ? 'refresh' : 'sparkles'} size={13} />
                  {seeding ? tr('Building the project…') : tr('Load Complete Nefas Silk Demo Project')}
                </button>
              ) : (
                <p className="tour-demo-admin">
                  <Icon name="shield" size={12} /> {tr('Only an administrator can load the demo project.')}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

