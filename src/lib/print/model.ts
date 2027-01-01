import { Vector3 } from 'three';

export const BED = [250, 210, 210] as const;
export const MAX_BYTES = 15 * 1024 * 1024;
const MAX_FACES = 300_000;
const invalid = 'Choose a valid binary or ASCII STL with no extra data.';
export interface Model {
  positions: Float32Array;
  dimensions: number[];
  volume: number;
  area: number;
}

export function fitsBed(model: Model) {
  return model.dimensions.every((size, i) => size <= BED[i]);
}

function binary(view: DataView, faces: number) {
  const points = new Float32Array(faces * 9);
  for (let face = 0; face < faces; face++) {
    // Ignore the user-supplied header, normals and attribute bytes.
    for (let j = 0; j < 9; j++) {
      points[face * 9 + j] = view.getFloat32(96 + face * 50 + 4 * j, true);
    }
  }
  return points;
}

function ascii(buffer: ArrayBuffer) {
  const text = new TextDecoder().decode(buffer).trim();
  const start = /^solid(?:[ \t][^\r\n]*)?[\r\n]+/i.exec(text);
  if (!start || /[^\x20-\x7e\r\n\t]/.test(text)) throw new Error(invalid);
  const tokens = /\S+/g;
  tokens.lastIndex = start[0].length;
  function next() {
    const token = tokens.exec(text)?.[0];
    if (!token || token.length > 48) throw new Error(invalid);
    return token.toLowerCase();
  }
  function expectToken(word: string) {
    if (next() !== word) throw new Error(invalid);
  }
  function number() {
    const value = next();
    if (
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/.test(value) ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error(invalid);
    }
    return Number(value);
  }
  const points: number[] = [];
  while (true) {
    const word = next();
    if (word === 'endsolid') {
      if (/[\r\n]/.test(text.slice(tokens.lastIndex))) throw new Error(invalid);
      return new Float32Array(points);
    }
    if (word !== 'facet' || points.length >= MAX_FACES * 9) throw new Error(invalid);
    expectToken('normal');
    for (let i = 0; i < 3; i++) number();
    expectToken('outer');
    expectToken('loop');
    for (let vertex = 0; vertex < 3; vertex++) {
      expectToken('vertex');
      points.push(number(), number(), number());
    }
    expectToken('endloop');
    expectToken('endfacet');
  }
}

// Some exporters collapse faces when rounding vertices to STL precision.
// Repeated corners contribute nothing. Three distinct collinear corners can
// describe a seam where one long edge meets two shorter edges (e.g. 3DBenchy).
function removeCollapsedFaces(points: Float32Array) {
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  const ab = new Vector3(),
    ac = new Vector3();
  const splits = new Map<string, Vector3>();
  const key = (u: Vector3, v: Vector3) =>
    u.x + ',' + u.y + ',' + u.z + ':' + v.x + ',' + v.y + ',' + v.z;
  let end = 0;
  for (let i = 0; i < points.length; i += 9) {
    a.fromArray(points, i);
    b.fromArray(points, i + 3);
    c.fromArray(points, i + 6);
    // Validate even discarded coordinates, before the first geometric operation.
    const maxSquared = Math.max(a.lengthSq(), b.lengthSq(), c.lengthSq());
    if (!Number.isFinite(maxSquared) || maxSquared > 1e12) throw new Error(invalid);
    if (a.equals(b) || b.equals(c) || c.equals(a)) continue;
    if (ab.subVectors(b, a).cross(ac.subVectors(c, a)).lengthSq() === 0) {
      // The neighbouring triangle traverses the longest edge in reverse.
      const x = a.distanceToSquared(b),
        y = b.distanceToSquared(c),
        z = c.distanceToSquared(a);
      if (x > y && x > z) splits.set(key(b, a), c.clone());
      else if (y > z) splits.set(key(c, b), a.clone());
      else splits.set(key(a, c), b.clone());
      continue;
    }
    if (i !== end) points.copyWithin(end, i, i + 9);
    end += 9;
  }
  // Never subdivide an already paired edge. Its opposite direction
  // would leave the adjacent triangle unchanged and introduce a new gap.
  for (let i = 0; i < end && splits.size; i += 9) {
    a.fromArray(points, i);
    b.fromArray(points, i + 3);
    c.fromArray(points, i + 6);
    splits.delete(key(b, a));
    splits.delete(key(c, b));
    splits.delete(key(a, c));
  }
  // Split only at existing vertices, without welding near neighbours or
  // filling holes. Each split consumes one discarded face's storage. Revisit
  // both halves for nested seams, then validate the entire resulting mesh.
  for (let i = 0; i < end && splits.size;) {
    let split = false;
    for (let j = 0; j < 9; j += 3) {
      a.fromArray(points, i + j);
      b.fromArray(points, i + ((j + 3) % 9));
      const edge = key(a, b);
      const mid = splits.get(edge);
      if (!mid) continue;
      splits.delete(edge);
      c.fromArray(points, i + ((j + 6) % 9));
      mid.toArray(points, i + ((j + 3) % 9));
      mid.toArray(points, end);
      b.toArray(points, end + 3);
      c.toArray(points, end + 6);
      end += 9;
      split = true;
      break;
    }
    if (!split) i += 9;
  }
  return end === points.length ? points : points.slice(0, end);
}

export function parseSTL(buffer: ArrayBuffer): Model {
  if (buffer.byteLength < 84 || buffer.byteLength > MAX_BYTES) throw new Error(invalid);
  const view = new DataView(buffer);
  const faces = view.getUint32(80, true);
  const isBinary = 84 + faces * 50 === buffer.byteLength;
  if (isBinary && faces > MAX_FACES)
    throw new Error('Simplify the model to 300,000 triangles or fewer.');
  const points = isBinary ? binary(view, faces) : ascii(buffer);
  if (points.length < 36) throw new Error(invalid);
  const positions = removeCollapsedFaces(points);
  if (positions.length < 36)
    throw new Error(
      'Too few faces remain after removing zero-area triangles. Repair the mesh and export it again.'
    );

  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  const vertices = new Map<string, number>();
  const edges = new Map<number, number>();
  // Require each edge twice in opposite directions so the volume is meaningful.
  function vertex(v: Vector3) {
    min.min(v);
    max.max(v);
    const key = v.x + ',' + v.y + ',' + v.z;
    if (!vertices.has(key)) vertices.set(key, vertices.size + 1);
    return vertices.get(key)!;
  }
  const open = 'Export a closed, consistently oriented solid without holes or overlapping edges.';
  function edge(a: number, b: number) {
    const key = Math.min(a, b) * (3 * MAX_FACES + 1) + Math.max(a, b);
    const direction = a < b ? 1 : -1;
    const previous = edges.get(key);
    if (previous !== undefined && previous !== -direction) throw new Error(open);
    edges.set(key, previous === undefined ? direction : 0);
  }
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  const origin = new Vector3().fromArray(positions);
  let area = 0,
    volume = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const u = vertex(a.fromArray(positions, i));
    const v = vertex(b.fromArray(positions, i + 3));
    const w = vertex(c.fromArray(positions, i + 6));
    const normal = b.sub(a).cross(c.sub(a));
    // Reject any new collapsed face introduced by a seam split.
    if (!normal.lengthSq())
      throw new Error('This STL has a zero-area triangle. Repair the mesh and export it again.');
    edge(u, v);
    edge(v, w);
    edge(w, u);
    area += normal.length() / 2;
    volume += a.sub(origin).dot(normal) / 6;
  }
  if (Math.abs(volume) < 0.001 || edges.size !== positions.length / 6) throw new Error(open);
  const dimensions = max.sub(min).toArray();
  const offset = min.add(new Vector3(dimensions[0] / 2, dimensions[1] / 2, 0));
  for (let i = 0; i < positions.length; i += 3) {
    a.fromArray(positions, i).sub(offset).toArray(positions, i);
  }
  return { positions, dimensions, volume: Math.abs(volume), area };
}

// Quarter turns permute axes exactly, keeping bed fit and exported coordinates in sync.
export function rotate(model: Model, axis: number): Model {
  const i = (axis + 1) % 3,
    j = (axis + 2) % 3;
  const dimensions = [...model.dimensions];
  [dimensions[i], dimensions[j]] = [dimensions[j], dimensions[i]];
  const positions = model.positions.slice();
  for (let p = 0; p < positions.length; p += 3) {
    positions[p + 2] -= model.dimensions[2] / 2;
    const temp = positions[p + i];
    positions[p + i] = -positions[p + j];
    positions[p + j] = temp;
    positions[p + 2] += dimensions[2] / 2;
  }
  return { ...model, positions, dimensions };
}

export function cleanSTL({ positions }: Model): ArrayBuffer {
  const count = positions.length / 9;
  const view = new DataView(new ArrayBuffer(84 + count * 50));
  view.setUint32(80, count, true);
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  for (let face = 0; face < count; face++) {
    const offset = 84 + face * 50;
    const p = face * 9;
    a.fromArray(positions, p);
    const normal = b
      .fromArray(positions, p + 3)
      .sub(a)
      .cross(c.fromArray(positions, p + 6).sub(a))
      .normalize();
    for (let k = 0; k < 3; k++) view.setFloat32(offset + k * 4, normal.getComponent(k), true);
    for (let k = 0; k < 9; k++) view.setFloat32(offset + 12 + k * 4, positions[p + k], true);
  }
  return view.buffer;
}
