import {
  CadModelError,
  DEFAULT_LAYER_COLOR,
  DRAWING_FORMAT,
  addEntities,
  addEntity,
  addLayer,
  createDrawing,
  deleteEntities,
  deleteLayer,
  getEntity,
  isEntityEditable,
  isLayerLocked,
  isLayerVisible,
  layerByName,
  normalizeDrawing,
  updateDrawingInfo,
  updateEntity,
  updateLayer
} from './model';

describe('CAD drawing model', () => {
  test('creates an empty drawing with layer 0 and no guessed CRS', () => {
    const drawing = createDrawing({ name: 'Block A' });
    expect(drawing).toMatchObject({
      format: DRAWING_FORMAT,
      version: 1,
      name: 'Block A',
      units: 'unitless',
      crs: null,
      entities: []
    });
    expect(drawing.layers).toEqual([
      { name: '0', color: DEFAULT_LAYER_COLOR, visible: true, locked: false, lineType: 'continuous' }
    ]);
    expect(() => createDrawing({ name: '  ' })).toThrow(CadModelError);
  });

  test('normalises a loaded document like the backend does', () => {
    const drawing = normalizeDrawing({
      name: 'Site',
      units: 'm',
      crs: 'epsg:32637',
      layers: [{ name: 'Walls', color: '#112233', lineType: 'dashed' }],
      entities: [
        { type: 'line', layer: 'Walls', start: [0, 0], end: [10, 0] },
        { type: 'arc', layer: 'Dims', center: [0, 0], radius: 5, startAngle: 350, endAngle: 10 }
      ]
    });
    expect(drawing.format).toBe(DRAWING_FORMAT);
    expect(drawing.crs).toBe('EPSG:32637');
    expect(drawing.layers.map(layer => layer.name)).toEqual(['0', 'Walls', 'Dims']);
    expect(drawing.layers[1]).toMatchObject({ color: '#112233', lineType: 'dashed', visible: true, locked: false });
    expect(drawing.entities.map(entity => entity.id)).toEqual(['e1', 'e2']);
    expect(drawing.entities[1]).toMatchObject({ startAngle: 350, endAngle: 370 });
  });

  test('rejects bad documents', () => {
    expect(() => normalizeDrawing({ name: 'X', format: 'other' })).toThrow(/format/i);
    expect(() => normalizeDrawing({ name: 'X', version: 99 })).toThrow(/newer version/i);
    expect(() => normalizeDrawing({ name: 'X', crs: 'WGS84' })).toThrow(/EPSG/);
    expect(() => normalizeDrawing({
      name: 'X',
      entities: [{ id: 'a', type: 'point', layer: '0', position: [0, 0] }, { id: 'a', type: 'point', layer: '0', position: [1, 1] }]
    })).toThrow(/used more than once/);
    expect(() => normalizeDrawing({ name: 'X', entities: [{ type: 'arc', layer: '0', center: [0, 0], radius: 1, startAngle: 0, endAngle: 0 }] }))
      .toThrow(/sweep/);
    expect(() => normalizeDrawing({
      name: 'X',
      entities: [{ type: 'polyline', layer: '0', vertices: [[0, 0]] }]
    })).toThrow(/two points/);
  });

  test('adds entities with ids, auto-creates missing layers and canonical layer names', () => {
    let drawing = createDrawing({ name: 'Test' });
    drawing = addLayer(drawing, { name: 'Walls' });
    const first = addEntity(drawing, { type: 'line', layer: 'walls', start: [0, 0], end: [1, 1] });
    expect(first.entity.id).toBe('e1');
    expect(first.entity.layer).toBe('Walls');
    const second = addEntities(first.drawing, [
      { type: 'circle', layer: 'New layer', center: [5, 5], radius: 2 },
      { type: 'text', layer: '0', position: [1, 2], text: ' Gate ' }
    ]);
    expect(second.entities.map(entity => entity.id)).toEqual(['e2', 'e3']);
    expect(second.entities[1]).toMatchObject({ text: 'Gate', height: 2.5 });
    expect(second.drawing.layers.map(layer => layer.name)).toEqual(['0', 'Walls', 'New layer']);
    expect(() => addEntity(second.drawing, { id: 'e1', type: 'point', layer: '0', position: [0, 0] })).toThrow(/already used/);
    const explicit = addEntity(createDrawing({ name: 'Explicit' }), { id: 'a1', type: 'point', layer: '0', position: [0, 0] });
    expect(explicit.entity.id).toBe('a1');
    const nextId = addEntity(explicit.drawing, { type: 'point', layer: '0', position: [1, 1] });
    expect(nextId.entity.id).toBe('e1');
  });

  test('updates and deletes entities', () => {
    let drawing = createDrawing({ name: 'Test' });
    ({ drawing } = addEntity(drawing, { type: 'line', layer: '0', start: [0, 0], end: [10, 0] }));
    const changed = updateEntity(drawing, 'e1', { end: [10, 5], layer: 'Roads' });
    expect(getEntity(changed, 'e1')).toMatchObject({ end: [10, 5], layer: 'Roads' });
    expect(changed.layers.map(layer => layer.name)).toContain('Roads');
    expect(getEntity(drawing, 'e1').end).toEqual([10, 0]);
    expect(() => updateEntity(drawing, 'e1', { type: 'circle' })).toThrow(/type cannot be changed/);
    expect(() => updateEntity(drawing, 'missing', { start: [1, 1] })).toThrow(/not found/);
    const deleted = deleteEntities(changed, ['e1', 'unknown']);
    expect(deleted.entities).toEqual([]);
  });

  test('manages layers: add, rename, style, delete', () => {
    let drawing = createDrawing({ name: 'Test' });
    drawing = addLayer(drawing, { name: 'Walls' });
    expect(() => addLayer(drawing, { name: ' walls ' })).toThrow(/already exists/);
    const withColour = addLayer(drawing, { name: 'Dims', color: '#FF00AA', lineType: 'DOTTED', locked: true });
    expect(layerByName(withColour, 'dims')).toMatchObject({ name: 'Dims', color: '#ff00aa', lineType: 'dotted', locked: true });
    expect(layerByName(withColour, 'dims').color).toBe('#ff00aa');

    let withEntity = addEntity(drawing, { type: 'line', layer: 'Walls', start: [0, 0], end: [1, 0] }).drawing;
    const renamed = updateLayer(withEntity, 'Walls', { name: 'Structure', visible: false });
    expect(layerByName(renamed, 'structure')).toMatchObject({ name: 'Structure', visible: false });
    expect(getEntity(renamed, 'e1').layer).toBe('Structure');
    expect(isLayerVisible(renamed, 'Structure')).toBe(false);
    expect(isEntityEditable(renamed, getEntity(renamed, 'e1'))).toBe(false);
    expect(() => updateLayer(withEntity, '0', { name: 'Base' })).toThrow(/Layer 0/);
    expect(() => updateLayer(withEntity, 'Walls', { name: '0' })).toThrow(/already exists/);

    expect(() => deleteLayer(withEntity, '0')).toThrow(/Layer 0/);
    expect(() => deleteLayer(withEntity, 'Walls')).toThrow(/has 1 entities/);
    const emptied = deleteLayer(withEntity, 'Walls', { moveEntitiesTo: '0' });
    expect(emptied.layers.map(layer => layer.name)).toEqual(['0']);
    expect(getEntity(emptied, 'e1').layer).toBe('0');
    const locked = updateLayer(drawing, 'Walls', { locked: true });
    expect(isLayerLocked(locked, 'Walls')).toBe(true);
    expect(isEntityEditable(locked, { layer: 'Walls' })).toBe(false);
  });

  test('updates drawing info without inferring a CRS or unit', () => {
    const drawing = createDrawing({ name: 'Test' });
    const updated = updateDrawingInfo(drawing, { name: 'Roads', units: 'm', crs: 'epsg:32637' });
    expect(updated).toMatchObject({ name: 'Roads', units: 'm', crs: 'EPSG:32637' });
    expect(updateDrawingInfo(drawing, { units: 'furlong' }).units).toBe('unitless');
    expect(() => updateDrawingInfo(drawing, { crs: 'local' })).toThrow(/EPSG/);
  });
});
