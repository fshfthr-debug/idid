import * as cad from './index';

describe('CAD foundation exports', () => {
  test('index exposes the model, editing and render API', () => {
    [
      'createDrawing', 'normalizeDrawing', 'addEntity', 'addLayer', 'updateLayer', 'deleteLayer',
      'entityBounds', 'intersectEntities', 'findSnap', 'pickEntity', 'selectWindow', 'selectCrossing',
      'createHistory', 'commit', 'undo', 'redo', 'createViewport', 'fitBounds', 'zoomAt',
      'offsetEntity', 'trimEntityGeometry', 'moveEntities', 'copyEntities', 'rotateEntities',
      'trimEntityCommand', 'eraseEntities', 'createToolSession', 'toolClick', 'applyToolResult',
      'drawScene', 'toPoint3D', 'buildScene3D', 'sceneBounds3D', 'extrudeClosedPolygon',
      'triangulatePolygon', 'fitView3D', 'entityOutline3D'
    ].forEach(name => {
      expect(typeof cad[name]).toBe('function');
    });
    expect(cad.DRAWING_FORMAT).toBe('sitetrackerpro.cad-drawing');
    expect(cad.CAD_THEME.selection).toBeTruthy();
  });
});
