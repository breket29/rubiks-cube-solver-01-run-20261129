// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
// Herbert Kociemba's two-phase algorithm, written from scratch: a cubie model,
// coordinate move tables and pruning tables built at startup, and an
// iterative-deepening search that keeps the shortest solution it finds within
// a fixed node budget. Deterministic: it counts nodes, never the clock.
// Node 22 runs: node main.ts (erasable TypeScript only, node built-ins only).
// Reads /input/<id>/cube.txt, writes /output/<id>/solution.txt per instance.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- cube model
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). A facelet string is Kociemba's: faces U R F D L B,
// nine facelets each, read row by row as the face is seen from outside.

const FACES = 'URFDLB';
const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six face turns as cubie permutations and orientation changes. Each entry
// says, for every position `to`, which cubie moves there and how it twists.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

type CubeState = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCube = (): CubeState => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// Applies one face turn (face 0..5) to the state, in place.
function turnFace(s: CubeState, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = s.cp[from];
    co[to] = (s.co[from] + m.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = s.ep[from];
    eo[to] = (s.eo[from] + m.eo[to]) % 2;
  }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
}

// Applies move number m (face * 3 + power: 0 quarter, 1 half, 2 counter).
function turnMove(s: CubeState, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(s, face);
}

function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// Facelet positions of each corner (three facelets) and edge (two facelets).
const faceIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [faceIdx('U', 9), faceIdx('R', 1), faceIdx('F', 3)], [faceIdx('U', 7), faceIdx('F', 1), faceIdx('L', 3)],
  [faceIdx('U', 1), faceIdx('L', 1), faceIdx('B', 3)], [faceIdx('U', 3), faceIdx('B', 1), faceIdx('R', 3)],
  [faceIdx('D', 3), faceIdx('F', 9), faceIdx('R', 7)], [faceIdx('D', 1), faceIdx('L', 9), faceIdx('F', 7)],
  [faceIdx('D', 7), faceIdx('B', 9), faceIdx('L', 7)], [faceIdx('D', 9), faceIdx('R', 9), faceIdx('B', 7)],
];
const EDGE_FACELET = [
  [faceIdx('U', 6), faceIdx('R', 2)], [faceIdx('U', 8), faceIdx('F', 2)], [faceIdx('U', 4), faceIdx('L', 2)], [faceIdx('U', 2), faceIdx('B', 2)],
  [faceIdx('D', 6), faceIdx('R', 8)], [faceIdx('D', 2), faceIdx('F', 8)], [faceIdx('D', 4), faceIdx('L', 8)], [faceIdx('D', 8), faceIdx('B', 8)],
  [faceIdx('F', 6), faceIdx('R', 4)], [faceIdx('F', 4), faceIdx('L', 6)], [faceIdx('B', 6), faceIdx('L', 4)], [faceIdx('B', 4), faceIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when no cube has those facelets.
function fromFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// Parity of the corner permutation: 0 even, 1 odd.
function cornerParity(cp: number[]): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
// Rank of a sorted k-combination `pos` (positions out of n), colex order.
function combRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += binom(pos[i], i + 1);
  return r;
}
// The k-combination of rank r (positions out of n, ascending).
function combUnrank(r: number, n: number, k: number): number[] {
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let c = i;
    while (binom(c + 1, i + 1) <= r) c++;
    pos[i] = c;
    r -= binom(c, i + 1);
  }
  return pos;
}
// Factorial-number rank of `order`, a permutation of `members`.
function permRank(order: number[], members: number[]): number {
  const k = order.length;
  let r = 0;
  const used = new Set<number>();
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (const m of members) {
      if (m === order[i]) break;
      if (!used.has(m)) smaller++;
    }
    r = r * (k - i) + smaller;
    used.add(order[i]);
  }
  return r;
}
// The permutation of `members` with factorial-number rank b.
function permUnrank(b: number, members: number[]): number[] {
  const k = members.length;
  const rest = [...members];
  const order = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (b / f) | 0;
    b %= f;
    order[i] = rest[idx];
    rest.splice(idx, 1);
  }
  return order;
}

// A coordinate tracking a subset of cubies: get(perm) reads the index of where
// the subset sits (combination) and in what order (permutation); set(perm, i)
// writes a state with that index (untracked cubies in increasing order).
function subsetCoord(n: number, members: number[]) {
  const k = members.length;
  const inSet = new Uint8Array(n);
  for (const m of members) inSet[m] = 1;
  const complement: number[] = [];
  for (let c = 0; c < n; c++) if (!inSet[c]) complement.push(c);
  const size = binom(n, k) * FACT[k];
  return {
    size,
    get(perm: number[]): number {
      const pos: number[] = [];
      const order: number[] = [];
      for (let p = 0; p < n; p++) if (inSet[perm[p]]) { pos.push(p); order.push(perm[p]); }
      return combRank(pos) * FACT[k] + permRank(order, members);
    },
    set(perm: number[], index: number): void {
      const b = index % FACT[k];
      const a = (index / FACT[k]) | 0;
      const pos = combUnrank(a, n, k);
      const order = permUnrank(b, members);
      const at = new Set(pos);
      let ri = 0;
      for (let p = 0; p < n; p++) if (!at.has(p)) perm[p] = complement[ri++];
      for (let i = 0; i < k; i++) perm[pos[i]] = order[i];
    },
  };
}

// Twist: corner orientations as a base-3 number over the first seven corners.
const twistCoord = {
  size: 2187,
  get(co: number[]): number {
    let v = 0;
    for (let i = 0; i <= 6; i++) v = 3 * v + co[i];
    return v;
  },
  set(co: number[], v: number): void {
    let parity = 0;
    for (let i = 6; i >= 0; i--) {
      const ori = v % 3;
      v = (v / 3) | 0;
      co[i] = ori;
      parity += ori;
    }
    co[7] = (3 - (parity % 3)) % 3;
  },
};
// Flip: edge orientations as a base-2 number over the first eleven edges.
const flipCoord = {
  size: 2048,
  get(eo: number[]): number {
    let v = 0;
    for (let i = 0; i <= 10; i++) v = 2 * v + eo[i];
    return v;
  },
  set(eo: number[], v: number): void {
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      const ori = v % 2;
      v = (v / 2) | 0;
      eo[i] = ori;
      parity += ori;
    }
    eo[11] = (2 - (parity % 2)) % 2;
  },
};

// Coordinates: slice edges FR FL BL BR (8..11) as one 11880-value coordinate
// (slice combination x their order), corners URF..DLF (0..5), edges UR..DF
// (0..5, phase-2 only: on a G1 cube those six sit in the eight non-slice slots).
const frtobrCoord = subsetCoord(12, [8, 9, 10, 11]);
const cornerCoord = subsetCoord(8, [0, 1, 2, 3, 4, 5]);
const edgeCoord = subsetCoord(12, [0, 1, 2, 3, 4, 5]);

// ---------------------------------------------------------------- tables
// Move tables: for each coordinate, where each of the 18 moves takes it.
// Pruning tables: breadth-first distances to solved, over the moves allowed.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_FRTOBR = 11880;
const N_CORNER = 20160;
const N_EDGE = 20160;
const N_SLICE2 = 24;

const T: Record<string, Int32Array | Uint8Array> = {};

function buildMoveTable(
  size: number,
  set: (s: CubeState, i: number) => void,
  get: (s: CubeState) => number,
): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = solvedCube();
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        turnFace(cube, f);
        table[i * 18 + f * 3 + p] = get(cube);
      }
      turnFace(cube, f);
    }
  }
  return table;
}

// Breadth-first distances from `start` over `moves`; next(s, m) is the
// transition. The start is the state the search must reach, so the table
// reads as the distance left to go.
function buildPrune(size: number, moves: number[], next: (s: number, m: number) => number, start = 0): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s];
    for (const m of moves) {
      const t = next(s, m);
      if (table[t] === 255) {
        table[t] = d + 1;
        queue[tail++] = t;
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
// Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 = none): no face twice in a
// row, and opposite faces only in the order U D, R L, F B.
function allowedAfter(last: number, moves: number[]): number[] {
  return moves.filter((m) => {
    const f = (m / 3) | 0;
    return last === 6 || (f !== last && f !== last - 3);
  });
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedAfter(last, ALL_MOVES));
const NEXT2 = Array.from({ length: 7 }, (_, last) => allowedAfter(last, MOVES2));

function initTables(): void {
  const twistMove = buildMoveTable(N_TWIST, (s, i) => twistCoord.set(s.co, i), (s) => twistCoord.get(s.co));
  const flipMove = buildMoveTable(N_FLIP, (s, i) => flipCoord.set(s.eo, i), (s) => flipCoord.get(s.eo));
  const frtobrMove = buildMoveTable(N_FRTOBR, (s, i) => frtobrCoord.set(s.ep, i), (s) => frtobrCoord.get(s.ep));
  const cornerMove = buildMoveTable(N_CORNER, (s, i) => cornerCoord.set(s.cp, i), (s) => cornerCoord.get(s.cp));
  const edgeMove = buildMoveTable(N_EDGE, (s, i) => edgeCoord.set(s.ep, i), (s) => edgeCoord.get(s.ep));
  // Slice (which slots hold the slice edges) and slice-order transitions,
  // read off the combined slice coordinate's table.
  const sliceMove = new Int32Array(N_SLICE * 18);
  for (let sl = 0; sl < N_SLICE; sl++) {
    for (let m = 0; m < 18; m++) sliceMove[sl * 18 + m] = (frtobrMove[sl * 24 * 18 + m] / 24) | 0;
  }
  const slice2Move = new Int32Array(N_SLICE2 * 18);
  for (let s2 = 0; s2 < N_SLICE2; s2++) {
    for (let m = 0; m < 18; m++) slice2Move[s2 * 18 + m] = frtobrMove[(494 * 24 + s2) * 18 + m] % 24;
  }
  // The phase-1 tables measure the distance to the subgroup, where the slice
  // edges sit in the slice: that slice combination ranks 494, so the search
  // starts there, not at 0 (the slice edges at the first four slots).
  const sliceTwist = buildPrune(N_SLICE * N_TWIST, ALL_MOVES, (s, m) => {
    const slice = (s / N_TWIST) | 0;
    const twist = s % N_TWIST;
    return sliceMove[slice * 18 + m] * N_TWIST + twistMove[twist * 18 + m];
  }, 494 * N_TWIST);
  const sliceFlip = buildPrune(N_SLICE * N_FLIP, ALL_MOVES, (s, m) => {
    const slice = (s / N_FLIP) | 0;
    const flip = s % N_FLIP;
    return sliceMove[slice * 18 + m] * N_FLIP + flipMove[flip * 18 + m];
  }, 494 * N_FLIP);
  const sliceCornerParity = buildPrune(N_SLICE2 * N_CORNER * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const rest = (s / 2) | 0;
    const corner = rest % N_CORNER;
    const slice2 = (rest / N_CORNER) | 0;
    const np = parity ^ (m % 3 === 1 ? 0 : 1);
    return (slice2Move[slice2 * 18 + m] * N_CORNER + cornerMove[corner * 18 + m]) * 2 + np;
  });
  const sliceEdgeParity = buildPrune(N_SLICE2 * N_EDGE * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const rest = (s / 2) | 0;
    const edge = rest % N_EDGE;
    const slice2 = (rest / N_EDGE) | 0;
    const np = parity ^ (m % 3 === 1 ? 0 : 1);
    return (slice2Move[slice2 * 18 + m] * N_EDGE + edgeMove[edge * 18 + m]) * 2 + np;
  });
  T.twistMove = twistMove;
  T.flipMove = flipMove;
  T.frtobrMove = frtobrMove;
  T.cornerMove = cornerMove;
  T.edgeMove = edgeMove;
  T.sliceMove = sliceMove;
  T.slice2Move = slice2Move;
  T.sliceTwist = sliceTwist;
  T.sliceFlip = sliceFlip;
  T.sliceCornerParity = sliceCornerParity;
  T.sliceEdgeParity = sliceEdgeParity;
}

// ---------------------------------------------------------------- search
// Phase 1 by iterative deepening into the subgroup where every corner and
// edge is oriented and the slice edges sit in the slice; phase 2 inside that
// subgroup to solved. The search keeps the shortest solution it finds until
// its node budget is spent, then answers with it.

const NODES_PER_CUBE = 6000000;
const FALLBACK_NODES = 12000000;
const MAX_LENGTH = 22;

type SolveResult = { moves: number[] | null; nodes: number };

function solveCube(start: CubeState, nodes: number, first: boolean): SolveResult {
  const twistMove = T.twistMove as Int32Array;
  const flipMove = T.flipMove as Int32Array;
  const frtobrMove = T.frtobrMove as Int32Array;
  const cornerMove = T.cornerMove as Int32Array;
  const edgeMove = T.edgeMove as Int32Array;
  const sliceTwist = T.sliceTwist as Uint8Array;
  const sliceFlip = T.sliceFlip as Uint8Array;
  const sliceCornerParity = T.sliceCornerParity as Uint8Array;
  const sliceEdgeParity = T.sliceEdgeParity as Uint8Array;

  const flip0 = flipCoord.get(start.eo);
  const twist0 = twistCoord.get(start.co);
  const frtobr0 = frtobrCoord.get(start.ep);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(start.cp);
  const corner0 = cornerCoord.get(start.cp);
  const ep0 = start.ep.slice();

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = sliceFlip[slice * N_FLIP + flip];
    const b = sliceTwist[slice * N_TWIST + twist];
    return a > b ? a : b;
  };
  const dist2 = (edge: number, corner: number, slice2: number, parity: number): number => {
    const a = sliceEdgeParity[(slice2 * N_EDGE + edge) * 2 + parity];
    const b = sliceCornerParity[(slice2 * N_CORNER + corner) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth: number, togo: number, edge: number, corner: number, frtobr: number, parity: number, last: number): boolean {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(edge, corner, frtobr % 24, parity) === 0;
    if (dist2(edge, corner, frtobr % 24, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1, togo - 1,
          edgeMove[edge * 18 + m], cornerMove[corner * 18 + m],
          frtobrMove[frtobr * 18 + m], parity ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0,
        )
      ) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    // The phase-2 coordinates at the end of the phase-1 path: corner and
    // parity tracked along the way, the edge coordinate replayed on the
    // starting cube (it is only defined on subgroup cubes).
    let corner = corner0;
    let parity = parity0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corner = cornerMove[corner * 18 + m];
      parity ^= m % 3 === 1 ? 0 : 1;
    }
    const scratch = solvedCube();
    scratch.ep = ep0.slice();
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      for (let k = 0; k < times; k++) {
        const old = scratch.ep;
        const next = new Array(12);
        const mv = BASIC[face];
        for (let to = 0; to < 12; to++) next[to] = old[mv.ep[to]];
        scratch.ep = next;
      }
    }
    const edge = edgeCoord.get(scratch.ep);
    let frtobr = frtobr0;
    for (let i = 0; i < d1; i++) frtobr = frtobrMove[frtobr * 18 + path[i]];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(edge, corner, frtobr % 24, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edge, corner, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // The last phase-1 move must not be a phase-2 move, so each solution
      // is found once, with the boundary at the last non-subgroup move.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        flipMove[flip * 18 + m], twistMove[twist * 18 + m],
        (frtobrMove[(slice * 24) * 18 + m] / 24) | 0, (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  // Note: phase1 tracks the slice through the combined coordinate with the
  // slice-order part fixed at 0; the slice value itself is what matters.
  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- driver
initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  let line = '\n';
  try {
    const cube = fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let result = solveCube(cube, NODES_PER_CUBE, false);
    if (result.moves === null) result = solveCube(cube, FALLBACK_NODES, true);
    if (result.moves !== null) line = result.moves.map(MOVE_NAME).join(' ') + '\n';
  } catch {
    line = '\n';
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), line);
}
