import React from 'react';
import { arcSweep, distance } from './geometry';
import { ENTITY_TYPE_LABELS, getEntity, isEntityEditable } from './model';

const formatNumber = (value, places = 3) => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(places));
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const formatPoint = point => `${formatNumber(point[0])}, ${formatNumber(point[1])}`;

function polylineLength(entity) {
  const vertices = entity.vertices || [];
  let total = 0;
  for (let i = 0; i < vertices.length - 1; i += 1) total += distance(vertices[i], vertices[i + 1]);
  if (entity.closed && vertices.length > 2) total += distance(vertices[vertices.length - 1], vertices[0]);
  return total;
}

function geometryRows(entity) {
  switch (entity.type) {
    case 'line':
      return [
        ['Start', formatPoint(entity.start)],
        ['End', formatPoint(entity.end)],
        ['Length', formatNumber(distance(entity.start, entity.end))]
      ];
    case 'polyline':
      return [
        ['Vertices', String(entity.vertices.length)],
        ['Closed', entity.closed ? 'Yes' : 'No'],
        ['Length', formatNumber(polylineLength(entity))]
      ];
    case 'circle':
      return [
        ['Center', formatPoint(entity.center)],
        ['Radius', formatNumber(entity.radius)]
      ];
    case 'arc':
      return [
        ['Center', formatPoint(entity.center)],
        ['Radius', formatNumber(entity.radius)],
        ['Start angle', `${formatNumber(entity.startAngle)}°`],
        ['End angle', `${formatNumber(entity.endAngle)}°`],
        ['Sweep', `${formatNumber(arcSweep(entity))}°`]
      ];
    case 'point':
      return [['Position', formatPoint(entity.position)]];
    case 'text':
      return [
        ['Position', formatPoint(entity.position)],
        ['Text', entity.text],
        ['Height', formatNumber(entity.height)]
      ];
    default:
      return [];
  }
}

export default function CadPropertiesPanel({ drawing, selection, onMoveSelectionToLayer }) {
  const entities = drawing && selection.length
    ? selection.map(id => getEntity(drawing, id)).filter(Boolean)
    : [];

  const layers = drawing ? drawing.layers : [];
  const first = entities[0];
  const commonLayer = entities.length && entities.every(entity => entity.layer === first.layer) ? first.layer : '';
  const editable = entities.length > 0 && entities.every(entity => isEntityEditable(drawing, entity));

  return (
    <section className="cad-panel cad-properties" aria-label="Properties">
      <div className="cad-panel-head">
        <h2>Properties</h2>
        <span className="cad-count">{entities.length ? `${entities.length} selected` : 'No selection'}</span>
      </div>

      {!entities.length && (
        <p className="cad-helper">
          Select an entity on the canvas to see its type, layer and exact geometry values.
        </p>
      )}

      {entities.length > 1 && (
        <div className="cad-prop-block">
          <div className="cad-prop-row">
            <span>Selection</span>
            <strong>{entities.length} entities</strong>
          </div>
          {Object.entries(
            entities.reduce((acc, entity) => {
              acc[entity.type] = (acc[entity.type] || 0) + 1;
              return acc;
            }, {})
          ).map(([type, count]) => (
            <div className="cad-prop-row" key={type}>
              <span>{ENTITY_TYPE_LABELS[type] || type}</span>
              <strong>{count}</strong>
            </div>
          ))}
        </div>
      )}

      {entities.length === 1 && (
        <div className="cad-prop-block">
          <div className="cad-prop-row">
            <span>Type</span>
            <strong>{ENTITY_TYPE_LABELS[first.type] || first.type}</strong>
          </div>
          <div className="cad-prop-row">
            <span>Id</span>
            <strong className="cad-mono">{first.id}</strong>
          </div>
          <div className="cad-prop-row">
            <span>Layer</span>
            <strong>{first.layer}</strong>
          </div>
          {geometryRows(first).map(([label, value]) => (
            <div className="cad-prop-row" key={label}>
              <span>{label}</span>
              <strong className={value === first.text ? 'cad-prop-text' : 'cad-mono'}>{value}</strong>
            </div>
          ))}
        </div>
      )}

      {entities.length > 0 && (
        <div className="cad-prop-block">
          <label className="cad-field-stack" htmlFor="cad-move-layer">
            <span>Layer for the selection</span>
            <select
              id="cad-move-layer"
              value={commonLayer}
              disabled={!editable}
              onChange={event => {
                if (event.target.value) onMoveSelectionToLayer(event.target.value);
              }}
            >
              <option value="" disabled>Mixed layers</option>
              {layers.map(layer => (
                <option key={layer.name} value={layer.name}>{layer.name}</option>
              ))}
            </select>
          </label>
          {!editable && (
            <p className="cad-helper cad-helper--warn">
              The selection is on a locked or hidden layer. Unlock it to edit.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
