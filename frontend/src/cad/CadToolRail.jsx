import React from 'react';
import Icon from '../ui/Icon';
import { TOOL_DEFINITIONS } from './tools';

const GROUPS = [
  { id: 'edit', label: 'Select' },
  { id: 'draw', label: 'Draw' },
  { id: 'modify', label: 'Modify' }
];

const TOOL_HINTS = {
  select: 'Pick, add to selection, or drag a window',
  line: 'Two clicks: start and end',
  polyline: 'Click points, Enter finishes',
  rectangle: 'Two opposite corners',
  circle: 'Centre, then a point on the circle',
  arc: 'Centre, start point, end point (CCW)',
  point: 'One click',
  text: 'Click the position, then type the label',
  move: 'Select first, then base and target',
  copy: 'Select first, then base and target',
  rotate: 'Select first, base point, then angle point',
  offset: 'Set a distance, pick an entity, then the side',
  trim: 'Click the part to remove',
  erase: 'Click an entity to erase'
};

export default function CadToolRail({
  tool,
  onToolChange,
  offsetDistance,
  onOffsetDistanceChange,
  activeLayer,
  disabled = false,
  disabledReason = ''
}) {
  return (
    <section className="cad-panel cad-tools" aria-label="Drawing and editing tools">
      <div className="cad-panel-head">
        <h2>Tools</h2>
        <span className="cad-chip" title="New entities are drawn on this layer">
          <Icon name="layers" size={11} /> {activeLayer}
        </span>
      </div>

      {disabledReason && <p className="cad-helper cad-tool-note">{disabledReason}</p>}

      {GROUPS.map(group => (
        <div className="cad-tool-group" key={group.id}>
          <div className="cad-group-label">{group.label}</div>
          <div className="cad-tool-grid">
            {TOOL_DEFINITIONS.filter(entry => entry.group === group.id).map(entry => (
              <button
                key={entry.id}
                type="button"
                className={`cad-tool${tool === entry.id ? ' is-active' : ''}`}
                onClick={() => onToolChange(entry.id)}
                disabled={disabled}
                aria-pressed={tool === entry.id}
                title={TOOL_HINTS[entry.id] || entry.label}
              >
                <span className="cad-tool-name">{entry.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}

      {tool === 'offset' && (
        <div className="cad-tool-option">
          <label htmlFor="cad-offset-distance">Offset distance</label>
          <input
            id="cad-offset-distance"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={offsetDistance}
            onChange={event => onOffsetDistanceChange(event.target.value)}
            placeholder="e.g. 1.5"
            disabled={disabled}
          />
          <span className="cad-helper">In drawing units. The side comes from the next click.</span>
        </div>
      )}
    </section>
  );
}
