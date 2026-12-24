// Unit tests for the Three.js adapter.
//
// Jest (CRA 5) cannot transform the ESM-only build of three 0.187, so this test uses a
// small in-memory Three.js stand-in that mirrors the API the adapter uses. The real
// renderer, raycasting and WebGL behaviour are checked in the browser.

jest.mock('three', () => {
  class Color {
    constructor(value) { this.value = value; }
  }

  class Position {
    constructor() { this.x = 0; this.y = 0; this.z = 0; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }

  class Group {
    constructor() {
      this.isObject3D = true;
      this.children = [];
      this.userData = {};
      this.name = '';
      this.type = 'Group';
      this.position = new Position();
      this.parent = null;
    }
    add(...objects) {
      objects.forEach(object => {
        if (object.parent) object.parent.remove(object);
        object.parent = this;
        this.children.push(object);
      });
      return this;
    }
    remove(object) {
      this.children = this.children.filter(child => child !== object);
      if (object) object.parent = null;
      return this;
    }
    traverse(callback) {
      callback(this);
      this.children.slice().forEach(child => child.traverse(callback));
    }
    updateMatrixWorld() {}
  }

  class BufferGeometry {
    constructor() {
      this.attributes = {};
      this.disposed = false;
    }
    setAttribute(name, attribute) {
      this.attributes[name] = attribute;
      return this;
    }
    dispose() { this.disposed = true; }
  }

  class Float32BufferAttribute {
    constructor(array, itemSize) {
      this.array = Array.from(array);
      this.itemSize = itemSize;
      this.count = this.array.length / itemSize;
    }
  }

  function makeMaterial() {
    return class {
      constructor(options = {}) {
        Object.assign(this, options);
        this.disposed = false;
      }
      dispose() { this.disposed = true; }
    };
  }

  function makeDrawable(type, flag) {
    return class extends Group {
      constructor(geometry, material) {
        super();
        this.type = type;
        this[flag] = true;
        this.geometry = geometry;
        this.material = material;
      }
      clone() {
        const copy = new this.constructor(this.geometry, this.material);
        copy.name = this.name;
        copy.userData = { ...this.userData };
        return copy;
      }
    };
  }

  return {
    Color,
    Group,
    BufferGeometry,
    Float32BufferAttribute,
    LineBasicMaterial: makeMaterial(),
    MeshStandardMaterial: makeMaterial(),
    PointsMaterial: makeMaterial(),
    LineSegments: makeDrawable('LineSegments', 'isLineSegments'),
    Mesh: makeDrawable('Mesh', 'isMesh'),
    Points: makeDrawable('Points', 'isPoints'),
    DoubleSide: 2
  };
});

import {
  buildCadObject3D,
  buildHighlightObject,
  disposeObject3D,
  pickCadObject3D
} from './threeScene';
import { addEntities, addLayer, createDrawing } from './model';

function setupDrawing() {
  let drawing = createDrawing({ name: '3D adapter', units: 'm' });
  drawing = addLayer(drawing, { name: 'Hidden', visible: false });
  return addEntities(drawing, [
    { type: 'line', layer: '0', start: [1000, 2000], end: [1010, 2000] }, // e1
    { type: 'polyline', layer: '0', closed: true, vertices: [[1020, 2000], [1030, 2000], [1030, 2010], [1020, 2010]] }, // e2
    { type: 'circle', layer: '0', center: [1050, 2050], radius: 5 }, // e3
    { type: 'point', layer: '0', position: [1005, 2005] }, // e4
    { type: 'line', layer: 'Hidden', start: [1200, 2200], end: [1210, 2200] } // e5
  ]).drawing;
}

function findAll(root, predicate) {
  const found = [];
  root.traverse(child => { if (predicate(child)) found.push(child); });
  return found;
}

function fakeRaycaster(hits) {
  return {
    params: { Line: { threshold: 0 } },
    intersectObjects(objects) {
      // Only the pickable objects reachable from the root can be hit.
      return hits.filter(hit => objects.includes(hit.object));
    }
  };
}

describe('CAD Three.js scene adapter', () => {
  test('builds merged line, point and solid objects per layer with owner maps', () => {
    const drawing = setupDrawing();
    const built = buildCadObject3D(drawing, { layerMode: 'visible', extrusionMode: 'off' });
    const { root, sceneData } = built;

    expect(built.bounds).not.toBeNull();
    // The root position carries the large drawing coordinates; geometry stays local.
    expect(root.position.x).toBeCloseTo(built.bounds.center[0], 9);
    expect(root.position.z).toBeCloseTo(built.bounds.center[2], 9);
    expect(root.position.y).toBe(0);

    const layerGroups = root.children.filter(child => child.name.startsWith('layer:'));
    expect(layerGroups).toHaveLength(1); // hidden layer is left out
    expect(layerGroups[0].name).toBe('layer:0');

    const lineObjects = findAll(root, child => child.isLineSegments);
    const pointObjects = findAll(root, child => child.isPoints);
    expect(lineObjects).toHaveLength(1);
    expect(pointObjects).toHaveLength(1);

    const lines = lineObjects[0];
    expect(lines.userData.layer).toBe('0');
    expect(lines.userData.segmentOwners).toContain('e1');
    expect(lines.userData.segmentOwners).toContain('e2');
    expect(lines.userData.segmentOwners).toContain('e3');
    expect(lines.geometry.attributes.position.count).toBeGreaterThan(0);
    // Geometry is stored relative to the root origin (first line point 1000,0,-2000).
    expect(lines.geometry.attributes.position.array[0]).toBeCloseTo(1000 - built.origin[0], 6);
    expect(pointObjects[0].userData.pointOwners).toEqual(['e4']);
    expect(root.userData.pickables).toHaveLength(1);
    expect(sceneData.stats.lines).toBe(3);

    // Extrusion adds a mesh and keeps the top outline pickable.
    const extruded = buildCadObject3D(drawing, { extrusionMode: 'solid', wallHeight: 4 });
    const meshes = findAll(extruded.root, child => child.isMesh);
    expect(meshes).toHaveLength(1);
    expect(meshes[0].userData.triangleOwners).toHaveLength(12);
    expect(meshes[0].userData.triangleOwners.every(id => id === 'e2')).toBe(true);
    expect(extruded.root.userData.pickables).toHaveLength(2); // lines + solid mesh
    const extrudedLines = findAll(extruded.root, child => child.isLineSegments)[0];
    expect(extrudedLines.userData.segmentOwners.filter(id => id === 'e2').length).toBeGreaterThan(2); // base + top outline

    // Layer mode 'all' includes the hidden layer line.
    const allLayers = buildCadObject3D(drawing, { layerMode: 'all' });
    const allOwners = [];
    findAll(allLayers.root, child => child.isLineSegments).forEach(child => {
      allOwners.push(...child.userData.segmentOwners);
    });
    expect(allOwners).toContain('e5');

    // Active layer mode shows one layer only.
    const hiddenOnly = buildCadObject3D(drawing, { layerMode: 'active', activeLayer: 'Hidden' });
    expect(hiddenOnly.sceneData.visibleEntityIds).toEqual(['e5']);

    built.dispose();
    extruded.dispose();
    allLayers.dispose();
    hiddenOnly.dispose();
  });

  test('maps raycast hits (line segment index and mesh face) back to entity ids', () => {
    const drawing = setupDrawing();
    const built = buildCadObject3D(drawing, { extrusionMode: 'solid', wallHeight: 4 });
    const { root } = built;
    const lineObject = findAll(root, child => child.isLineSegments)[0];
    const meshObject = findAll(root, child => child.isMesh)[0];

    // Three.js LineSegments raycast reports the start vertex index of the hit segment.
    const lineHit = pickCadObject3D(root, fakeRaycaster([{ object: lineObject, index: 0, distance: 3, point: {} }]), 0.1);
    expect(lineHit.entityId).toBe(lineObject.userData.segmentOwners[0]);

    // Mesh raycast reports the face index of the hit triangle.
    const faceIndex = meshObject.userData.triangleOwners.indexOf('e2');
    const meshHit = pickCadObject3D(root, fakeRaycaster([{ object: meshObject, faceIndex, distance: 1, point: {} }]), 0.1);
    expect(meshHit).toMatchObject({ entityId: 'e2' });

    // Hidden or unknown objects are ignored.
    expect(pickCadObject3D(root, fakeRaycaster([]), 0.1)).toBeNull();
    expect(pickCadObject3D(root, fakeRaycaster([{ object: { isMesh: true, userData: {} }, faceIndex: 0 }]), 0.1)).toBeNull();
    expect(pickCadObject3D(root, null, 0.1)).toBeNull();

    built.dispose();
  });

  test('builds a highlight overlay for selected entities and disposes cleanly', () => {
    const drawing = setupDrawing();
    const built = buildCadObject3D(drawing, { extrusionMode: 'walls', wallHeight: 3 });
    const highlight = buildHighlightObject(built.sceneData, ['e1', 'e2', 'e4'], built.origin);
    expect(highlight).not.toBeNull();
    expect(highlight.object.isLineSegments).toBe(true);
    expect(highlight.object.material.depthTest).toBe(false);
    expect(highlight.object.renderOrder).toBeGreaterThan(0);
    expect(highlight.object.userData.segmentOwners).toContain('e1');
    expect(highlight.object.userData.segmentOwners).toContain('e2'); // base + top outline
    expect(highlight.object.userData.segmentOwners).toContain('e4'); // point marker cross
    expect(buildHighlightObject(built.sceneData, [], built.origin)).toBeNull();
    expect(buildHighlightObject(built.sceneData, ['missing'], built.origin)).toBeNull();

    const clone = highlight.object.clone();
    expect(clone.geometry.attributes.position.count)
      .toBe(highlight.object.geometry.attributes.position.count);

    highlight.dispose();
    expect(highlight.object.geometry.disposed).toBe(true);
    expect(highlight.object.material.disposed).toBe(true);
    built.dispose();
    expect(built.root.userData.pickables[0].geometry.disposed).toBe(true);
    // Disposing again or with null is safe.
    expect(() => disposeObject3D(built.root)).not.toThrow();
    expect(() => disposeObject3D(null)).not.toThrow();
  });
});
