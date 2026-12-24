import React, { useState } from 'react';
import Icon from '../ui/Icon';

export default function CadLayersPanel({
  drawing,
  activeLayer,
  onActiveLayerChange,
  onAddLayer,
  onUpdateLayer,
  onDeleteLayer
}) {
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('#00d4b8');
  const [editing, setEditing] = useState(null); // layer name being renamed
  const [editValue, setEditValue] = useState('');

  const layers = drawing ? drawing.layers : [];
  const counts = {};
  if (drawing) {
    drawing.entities.forEach(entity => {
      const key = String(entity.layer).toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
    });
  }

  const submitNew = async (event) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const added = await onAddLayer(name, newColor);
    if (added) setNewName('');
  };

  const startRename = (layer) => {
    if (layer.name === '0') return;
    setEditing(layer.name);
    setEditValue(layer.name);
  };

  const submitRename = (layer) => {
    const name = editValue.trim();
    setEditing(null);
    if (!name || name === layer.name) return;
    const ok = onUpdateLayer(layer.name, { name });
    if (!ok) setEditValue(layer.name);
  };

  return (
    <section className="cad-panel cad-layers" aria-label="Layers">
      <div className="cad-panel-head">
        <h2>Layers</h2>
        <span className="cad-count">{layers.length}</span>
      </div>
      <p className="cad-helper">
        Click a name to make it the active layer. New entities go there. Hidden and locked
        layers cannot be edited.
      </p>

      <ul className="cad-layer-list">
        {layers.map(layer => {
          const active = activeLayer.toLowerCase() === layer.name.toLowerCase();
          const entityCount = counts[layer.name.toLowerCase()] || 0;
          return (
            <li
              key={layer.name}
              className={`cad-layer${active ? ' is-active' : ''}${layer.visible ? '' : ' is-hidden'}${layer.locked ? ' is-locked' : ''}`}
            >
              <input
                type="color"
                className="cad-swatch"
                value={layer.color}
                aria-label={`Colour for layer ${layer.name}`}
                title={`Layer colour ${layer.color}`}
                onChange={event => onUpdateLayer(layer.name, { color: event.target.value })}
              />
              {editing === layer.name ? (
                <form
                  className="cad-layer-rename"
                  onSubmit={event => { event.preventDefault(); submitRename(layer); }}
                >
                  <input
                    autoFocus
                    value={editValue}
                    maxLength={64}
                    aria-label={`Rename layer ${layer.name}`}
                    onChange={event => setEditValue(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Escape') { event.preventDefault(); setEditing(null); }
                    }}
                  />
                  <button type="submit" className="cad-mini-btn" title="Save the layer name">OK</button>
                </form>
              ) : (
                <button
                  type="button"
                  className="cad-layer-name"
                  onClick={() => onActiveLayerChange(layer.name)}
                  title={active ? 'Active layer' : `Make ${layer.name} the active layer`}
                >
                  <span className="cad-layer-label">{layer.name}</span>
                  {active && <span className="cad-layer-active">active</span>}
                  <span className="cad-layer-count">{entityCount}</span>
                </button>
              )}
              <div className="cad-layer-actions">
                <button
                  type="button"
                  className={`cad-mini-btn${layer.visible ? '' : ' is-off'}`}
                  onClick={() => onUpdateLayer(layer.name, { visible: !layer.visible })}
                  title={layer.visible ? 'Hide layer' : 'Show layer'}
                  aria-label={layer.visible ? `Hide layer ${layer.name}` : `Show layer ${layer.name}`}
                  aria-pressed={!layer.visible}
                >
                  <Icon name={layer.visible ? 'check' : 'minus'} size={11} />
                </button>
                <button
                  type="button"
                  className={`cad-mini-btn${layer.locked ? ' is-warn' : ''}`}
                  onClick={() => onUpdateLayer(layer.name, { locked: !layer.locked })}
                  title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                  aria-label={layer.locked ? `Unlock layer ${layer.name}` : `Lock layer ${layer.name}`}
                  aria-pressed={layer.locked}
                >
                  <Icon name="shield" size={11} />
                </button>
                {layer.name !== '0' && (
                  <>
                    <button
                      type="button"
                      className="cad-mini-btn"
                      onClick={() => startRename(layer)}
                      title="Rename layer"
                      aria-label={`Rename layer ${layer.name}`}
                    >
                      <Icon name="pen" size={11} />
                    </button>
                    <button
                      type="button"
                      className="cad-mini-btn is-danger"
                      onClick={() => onDeleteLayer(layer.name)}
                      title={entityCount ? 'Move or erase the entities before you delete this layer' : 'Delete layer'}
                      aria-label={`Delete layer ${layer.name}`}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <form className="cad-layer-add" onSubmit={submitNew}>
        <input
          type="color"
          className="cad-swatch"
          value={newColor}
          aria-label="Colour for the new layer"
          onChange={event => setNewColor(event.target.value)}
        />
        <input
          value={newName}
          maxLength={64}
          onChange={event => setNewName(event.target.value)}
          placeholder="New layer name"
          aria-label="New layer name"
        />
        <button type="submit" className="cad-btn cad-btn--small" disabled={!newName.trim()} title="Add a layer">
          <Icon name="plus" size={12} /> Add
        </button>
      </form>
    </section>
  );
}
