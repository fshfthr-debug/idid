import React, { useState } from 'react';
import Icon from '../ui/Icon';
import { DRAWING_UNITS, UNIT_LABELS } from './model';

const formatDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export default function CadDrawingsPanel({
  drawings,
  activeDrawingId,
  busy,
  dirty,
  onOpen,
  onNew,
  onDelete,
  onRefresh
}) {
  const [name, setName] = useState('');
  const [units, setUnits] = useState('unitless');

  const submitNew = async (event) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    const created = await onNew(clean, units);
    if (created) setName('');
  };

  return (
    <section className="cad-panel cad-drawings" aria-label="Project drawings">
      <div className="cad-panel-head">
        <h2>Drawings</h2>
        <div className="cad-panel-head-actions">
          <span className="cad-count">{drawings.length}</span>
          <button
            type="button"
            className="cad-mini-btn"
            onClick={onRefresh}
            disabled={busy}
            title="Reload the drawing list"
            aria-label="Reload the drawing list"
          >
            <Icon name="refresh" size={11} />
          </button>
        </div>
      </div>

      <form className="cad-new-drawing" onSubmit={submitNew}>
        <input
          value={name}
          maxLength={160}
          onChange={event => setName(event.target.value)}
          placeholder="New drawing name"
          aria-label="New drawing name"
          disabled={busy}
        />
        <select
          value={units}
          onChange={event => setUnits(event.target.value)}
          aria-label="Units for the new drawing"
          disabled={busy}
        >
          {DRAWING_UNITS.map(unit => (
            <option key={unit} value={unit}>{UNIT_LABELS[unit]}</option>
          ))}
        </select>
        <button type="submit" className="cad-btn cad-btn--small" disabled={busy || !name.trim()} title="Create a drawing in this project">
          <Icon name="plus" size={12} /> New
        </button>
      </form>

      {drawings.length === 0 ? (
        <p className="cad-helper">No drawings in this project yet. Create one above, or import a DXF, DWG or .stproj file.</p>
      ) : (
        <ul className="cad-drawing-list">
          {drawings.map(item => {
            const active = item.id === activeDrawingId;
            return (
              <li key={item.id} className={`cad-drawing-item${active ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="cad-drawing-open"
                  onClick={() => onOpen(item.id)}
                  disabled={busy}
                  title={`Open ${item.name}`}
                >
                  <span className="cad-drawing-name">{item.name}</span>
                  <span className="cad-drawing-meta">
                    {item.entityCount} entities · {item.layerCount} layers
                    {item.units ? ` · ${UNIT_LABELS[item.units] || item.units}` : ''}
                    {item.crs ? ` · ${item.crs}` : ' · local'}
                  </span>
                  {item.updatedAt && <span className="cad-drawing-date">{formatDate(item.updatedAt)}</span>}
                </button>
                <button
                  type="button"
                  className="cad-mini-btn is-danger"
                  onClick={() => onDelete(item)}
                  disabled={busy}
                  title={active && dirty ? 'This drawing has unsaved changes' : `Delete ${item.name}`}
                  aria-label={`Delete drawing ${item.name}`}
                >
                  <Icon name="x" size={11} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
