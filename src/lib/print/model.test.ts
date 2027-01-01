// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cleanSTL, parseSTL, rotate } from './model';

const a = [0, 0, 0],
  b = [12, 0, 0],
  c = [0, 12, 0],
  d = [0, 0, 12];
const tetrahedron = [
  [a, c, b],
  [a, b, d],
  [a, d, c],
  [b, c, d],
];
type Faces = number[][][];

function binary(faces: Faces) {
  return cleanSTL({
    positions: new Float32Array(faces.flat(2)),
    dimensions: [],
    area: 0,
    volume: 0,
  });
}

function ascii(faces: Faces) {
  const facets = faces.map((face) =>
    [
      'facet normal 0 0 0',
      'outer loop',
      ...face.map((v) => 'vertex ' + v.join(' ')),
      'endloop',
      'endfacet',
    ].join('\n')
  );
  return new TextEncoder().encode(['solid test', ...facets, 'endsolid test'].join('\n')).slice()
    .buffer;
}

describe.each([
  ['binary', binary],
  ['ASCII', ascii],
] as const)('%s STL cleanup', (_, encode) => {
  const reference = parseSTL(binary(tetrahedron));
  it('drops collapsed faces before measuring, centring and rebuilding', () => {
    const outlier = [500, 500, 500];
    const model = parseSTL(encode([[outlier, outlier, a], ...tetrahedron, [b, b, b]]));
    expect(model).toEqual(reference);
    expect(cleanSTL(model)).toEqual(cleanSTL(reference));
  });

  it('leaves a paired edge intact when a redundant flat face lies on it', () => {
    expect(parseSTL(encode([...tetrahedron, [b, a, [4, 0, 0]]]))).toEqual(reference);
  });

  it('matches nested straight seams and reopens as a closed mesh', () => {
    const p = [3, 0, 0],
      q = [8, 0, 0];
    // Replace b -> a on one side by b -> q -> p -> a. The other face
    // is still a -> b, with two collapsed facets describing the join.
    const faces = [[a, c, p], [p, c, q], [q, c, b], ...tetrahedron.slice(1), [b, a, p], [p, q, b]];
    const model = parseSTL(encode(faces));
    expect(model.positions).toHaveLength(8 * 9);
    expect(model.dimensions).toEqual(reference.dimensions);
    expect(model.volume).toBeCloseTo(reference.volume);
    expect(model.area).toBeCloseTo(reference.area);
    expect(parseSTL(cleanSTL(model))).toEqual(model);
    for (const axis of [0, 1, 2]) {
      const turned = rotate(model, axis);
      expect(parseSTL(cleanSTL(turned))).toEqual(turned);
    }
  });

  it('rejects competing seam subdivisions with no matching long edge', () => {
    const p = [3, 0, 0],
      q = [8, 0, 0];
    // The two sides divide a-b at different points. Neither kept face
    // spans a-b, so applying either hint alone cannot restore the join.
    const faces = [
      [a, c, p],
      [p, c, b],
      [a, q, d],
      [q, b, d],
      ...tetrahedron.slice(2),
      [b, a, p],
      [a, b, q],
    ];
    expect(() => parseSTL(encode(faces))).toThrow(/closed/);
  });

  it('rejects missing faces, overlapping edges and inconsistent winding', () => {
    const extra = [a, a, a];
    for (const faces of [
      [extra, [a, c, [3, 0, 0]], [[3, 0, 0], c, b], ...tetrahedron.slice(2)],
      [extra, ...tetrahedron, tetrahedron[0]],
      [extra, [a, b, c], ...tetrahedron.slice(1)],
    ])
      expect(() => parseSTL(encode(faces))).toThrow(/closed/);
  });

  it('rejects invalid coordinates even in discarded faces', () => {
    for (const n of [Infinity, NaN, 1000001]) {
      expect(() => parseSTL(encode([[a, a, [n, 0, 0]], ...tetrahedron]))).toThrow(/valid binary/);
    }
  });

  it('rejects empty geometry and appended data', () => {
    expect(() => parseSTL(encode(Array(4).fill([a, a, a])))).toThrow(/zero-area/);
    const data = encode(tetrahedron);
    const extended = new Uint8Array(data.byteLength + 1);
    extended.set(new Uint8Array(data));
    expect(() => parseSTL(extended.buffer)).toThrow();
  });
});
