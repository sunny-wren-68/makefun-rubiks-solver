// Rubik's Cube solver for rubiks-cube-solver-01: a two-phase solver written for this entry.
//
// Method (Kociemba's two-phase algorithm, implemented here from the cubie model):
//   Phase 1 searches (twist, flip, slice) coordinates with IDA* into the subgroup
//   G1 = <U, D, R2, F2, L2, B2> (all edges oriented, all corners oriented, the four
//   middle-layer edges back in the middle layer). Phase 2 then solves inside G1 on
//   (corner permutation, U/D edge permutation, slice permutation) coordinates.
//   Unlike a first-solution baseline, the search keeps going: every phase-1 solution
//   is offered to phase 2 with a shrinking depth budget, and the shortest complete
//   solution found within a fixed, deterministic node budget wins. Budgets count
//   search nodes only — never the wall clock — so two runs give byte-identical output.
//
// The cubie move definitions (corner/edge permutations and orientation deltas of the
// six face turns, corners URF..DRB and edges UR..BR numbered as in Kociemba's model)
// follow cubejs 1.3.2 (MIT, Copyright (c) 2013-2017 Petri Lehtinen, Copyright (c) 2018
// Ludovic Fernandez); everything else — coordinates, tables, search — is this file.
//
// Input:  <input>/<id>/cube.txt, a 54-letter facelet string (faces U, R, F, D, L, B).
// Output: <output>/<id>/solution.txt, whitespace-separated moves in half-turn metric.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model

const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 moves: index = face * 3 + (power - 1), power 1 = clockwise quarter,
// 2 = half, 3 = counter-clockwise quarter (applied as repeated quarter turns).
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function identityCube(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function multiply(a: Cubie, b: Cubie): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

const MOVES: Cubie[] = [];
for (let face = 0; face < 6; face++) {
  const quarter: Cubie = {
    cp: BASIC_CP[face], co: BASIC_CO[face], ep: BASIC_EP[face], eo: BASIC_EO[face],
  };
  const half = multiply(quarter, quarter);
  const counter = multiply(half, quarter);
  MOVES.push(quarter, half, counter);
}
const MOVE_NAMES: string[] = [];
for (const f of ['U', 'R', 'F', 'D', 'L', 'B']) MOVE_NAMES.push(f, f + '2', f + "'");

// Facelet string -> cubie cube, using the facelet layout of the kit's cube model.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelet(s: string): Cubie {
  const cube = identityCube();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    for (; ori < 3; ori++) if (s[CORNER_FACELET[i][ori]] === 'U' || s[CORNER_FACELET[i][ori]] === 'D') break;
    const a = s[CORNER_FACELET[i][ori % 3]], b = s[CORNER_FACELET[i][(ori + 1) % 3]], c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j] === a + b + c) { cube.cp[i] = j; cube.co[i] = ori; break; }
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j] === s[EDGE_FACELET[i][0]] + s[EDGE_FACELET[i][1]]) { cube.ep[i] = j; cube.eo[i] = 0; break; }
      if (EDGE_COLOR[j] === s[EDGE_FACELET[i][1]] + s[EDGE_FACELET[i][0]]) { cube.ep[i] = j; cube.eo[i] = 1; break; }
    }
  }
  return cube;
}

// ---------------------------------------------------------------- coordinates

function twistCoord(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipCoord(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
const CHOOSE: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CHOOSE.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CHOOSE[n].push(0);
    else if (k === 0 || k === n) CHOOSE[n].push(1);
    else CHOOSE[n].push(CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k]);
  }
}
function sliceCoord(c: Cubie): number {
  // Rank of the set of positions holding the four middle-layer edges (8..11).
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  let rank = 0;
  for (let k = 0; k < 4; k++) rank += CHOOSE[pos[k]][k + 1];
  return rank;
}
const SLICE_SOLVED = 494; // rank of positions {8, 9, 10, 11}
function permRank(p: number[], n: number): number {
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
function permUnrank(rank: number, n: number, base = 0): number[] {
  const digits: number[] = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { digits[i] = rank % (n - i); rank = Math.floor(rank / (n - i)); }
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(base + i);
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = avail.splice(digits[i], 1)[0];
  return out;
}
function cpermCoord(c: Cubie): number { return permRank(c.cp, 8); }
function epermCoord(c: Cubie): number { return permRank(c.ep.slice(0, 8), 8); }
function slicePermCoord(c: Cubie): number {
  return permRank(c.ep.slice(8, 12).map((e) => e - 8), 4);
}

// ---------------------------------------------------------------- move tables

function buildMoveTable(coordOf: (c: Cubie) => number, size: number, repOf: (coord: number) => Cubie, moves: number[]): Int32Array {
  const table = new Int32Array(size * moves.length);
  for (let coord = 0; coord < size; coord++) {
    const rep = repOf(coord);
    for (let mi = 0; mi < moves.length; mi++) {
      table[coord * moves.length + mi] = coordOf(multiply(rep, MOVES[moves[mi]]));
    }
  }
  return table;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
// Phase-2 moves: U and D in all powers, R, F, L, B as half turns only.
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

const twistMove = buildMoveTable(twistCoord, 2187, (coord) => {
  const c = identityCube();
  let x = coord;
  for (let i = 6; i >= 0; i--) { c.co[i] = x % 3; x = Math.floor(x / 3); }
  c.co[7] = (3 - (c.co.slice(0, 7).reduce((s, v) => s + v, 0) % 3)) % 3;
  return c;
}, ALL_MOVES);
const flipMove = buildMoveTable(flipCoord, 2048, (coord) => {
  const c = identityCube();
  let x = coord, sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = x % 2; sum += c.eo[i]; x = Math.floor(x / 2); }
  c.eo[11] = sum % 2;
  return c;
}, ALL_MOVES);
const sliceMove = buildMoveTable(sliceCoord, 495, (coord) => {
  // Representative: the four slice edges occupy the ranked position set.
  const c = identityCube();
  const pos: number[] = [];
  let rest = coord;
  for (let k = 4; k >= 1; k--) {
    let p = 11;
    while (CHOOSE[p][k] > rest) p--;
    pos.unshift(p);
    rest -= CHOOSE[p][k];
  }
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0;
  c.ep = c.ep.map((_, i) => (pos.includes(i) ? 8 + pos.indexOf(i) : others[oi++]));
  return c;
}, ALL_MOVES);
const cpermMove = buildMoveTable(cpermCoord, 40320, (coord) => {
  const c = identityCube();
  c.cp = permUnrank(coord, 8);
  return c;
}, P2_MOVES);
const epermMove = buildMoveTable(epermCoord, 40320, (coord) => {
  const c = identityCube();
  const p = permUnrank(coord, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}, P2_MOVES);
const slicePermMove = buildMoveTable(slicePermCoord, 24, (coord) => {
  const c = identityCube();
  const p = permUnrank(coord, 4, 8);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i];
  return c;
}, P2_MOVES);

// ---------------------------------------------------------------- pruning tables

function buildPrune(sizeA: number, sizeB: number, moveA: Int32Array, moveB: Int32Array, moves: number[], strideB: number): Int8Array {
  // BFS over the product coordinate (a, b); b advances through its own move table.
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  table[0] = 0;
  let depth = 0, done = 1;
  const total = sizeA * sizeB;
  let frontier: number[] = [0];
  while (done < total && frontier.length > 0) {
    depth++;
    const next: number[] = [];
    for (const idx of frontier) {
      const a = Math.floor(idx / strideB), b = idx % strideB;
      for (let mi = 0; mi < moves.length; mi++) {
        const na = moveA[a * moves.length + mi];
        const nb = moveB[b * moves.length + mi];
        const nidx = na * strideB + nb;
        if (table[nidx] === -1) { table[nidx] = depth; next.push(nidx); done++; }
      }
    }
    frontier = next;
  }
  return table;
}
// Phase-1 pruning needs the slice table indexed by the full 18 moves and combined
// with twist/flip; build dedicated (twist,slice) and (flip,slice) tables.
function buildPruneP1(sizeA: number, moveA: Int32Array): Int8Array {
  const table = new Int8Array(sizeA * 495).fill(-1);
  table[SLICE_SOLVED] = 0; // a=0, slice solved: index = 0*495 + 494
  let depth = 0, done = 1;
  const total = sizeA * 495;
  let frontier: number[] = [SLICE_SOLVED];
  while (done < total && frontier.length > 0) {
    depth++;
    const next: number[] = [];
    for (const idx of frontier) {
      const a = Math.floor(idx / 495), s = idx % 495;
      for (let mi = 0; mi < 18; mi++) {
        const na = moveA[a * 18 + mi];
        const ns = sliceMove[s * 18 + mi];
        const nidx = na * 495 + ns;
        if (table[nidx] === -1) { table[nidx] = depth; next.push(nidx); done++; }
      }
    }
    frontier = next;
  }
  return table;
}
const twistSlicePrune = buildPruneP1(2187, twistMove);
const flipSlicePrune = buildPruneP1(2048, flipMove);
const cornSlicePrune = buildPrune(40320, 24, cpermMove, slicePermMove, P2_MOVES, 24);
const edgeSlicePrune = buildPrune(40320, 24, epermMove, slicePermMove, P2_MOVES, 24);

// ---------------------------------------------------------------- search
//
// Optimised second version: phase 1 tracks coordinates only (no cubie
// multiplication per node); the cubie cube is rebuilt by replaying the path
// only at G1 leaves. G1 leaves are de-duplicated per phase-1 depth, leaves
// whose phase-2 lower bound cannot beat the incumbent are skipped, and
// phase 2 writes into a shared path array instead of allocating per node.

let nodeBudget = 0;
let nodesUsed = 0;

const p2path: number[] = new Array(32).fill(0);

function phase2Dfs(cperm: number, eperm: number, slicePerm: number, depth: number, prevFace: number, len: number): number {
  // Returns the solution length (>= 0) written into p2path[len..], or -1.
  if (nodesUsed++ > nodeBudget) return -1;
  if (depth === 0) return cperm === 0 && eperm === 0 && slicePerm === 0 ? 0 : -1;
  const h = Math.max(cornSlicePrune[cperm * 24 + slicePerm], edgeSlicePrune[eperm * 24 + slicePerm]);
  if (h > depth) return -1;
  for (let mi = 0; mi < P2_MOVES.length; mi++) {
    const move = P2_MOVES[mi];
    const face = (move / 3) | 0;
    if (face === prevFace) continue;
    const sub = phase2Dfs(
      cpermMove[cperm * 10 + mi], epermMove[eperm * 10 + mi], slicePermMove[slicePerm * 10 + mi],
      depth - 1, face, len + 1,
    );
    if (sub >= 0) { p2path[len] = move; return sub + 1; }
    if (nodesUsed > nodeBudget) return -1;
  }
  return -1;
}

function phase2Solve(cperm: number, eperm: number, slicePerm: number, maxDepth: number): number[] | null {
  const h0 = Math.max(cornSlicePrune[cperm * 24 + slicePerm], edgeSlicePrune[eperm * 24 + slicePerm]);
  for (let depth = h0; depth <= maxDepth; depth++) {
    const got = phase2Dfs(cperm, eperm, slicePerm, depth, -1, 0);
    if (got >= 0) return p2path.slice(0, got);
    if (nodesUsed > nodeBudget) return null;
  }
  return null;
}

function mergeMoves(seq: number[]): number[] {
  // Merge adjacent same-face moves (powers add mod 4); drop full turns.
  const out: number[] = [];
  for (const m of seq) {
    const face = (m / 3) | 0, power = (m % 3) + 1;
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === face) {
      const sum = ((last % 3) + 1 + power) % 4;
      out.pop();
      if (sum !== 0) out.push(face * 3 + (sum - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

function solve(cube: Cubie): number[] {
  const twist0 = twistCoord(cube), flip0 = flipCoord(cube), slice0 = sliceCoord(cube);
  let best: number[] | null = null;
  const startH = Math.max(twistSlicePrune[twist0 * 495 + slice0], flipSlicePrune[flip0 * 495 + slice0]);
  const path: number[] = [];

  const dfs = (twist: number, flip: number, slice: number, depth: number, prevFace: number, seen: Set<number>): void => {
    if (nodesUsed++ > nodeBudget) return;
    if (depth === 0) {
      if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) {
        let cubeNow = cube;
        for (const m of path) cubeNow = multiply(cubeNow, MOVES[m]);
        const cp = cpermCoord(cubeNow), ep = epermCoord(cubeNow), sp = slicePermCoord(cubeNow);
        const key = (cp * 40320 + ep) * 24 + sp;
        if (seen.has(key)) return;
        seen.add(key);
        const limit = (best ? best.length : 24) - path.length;
        const h2 = Math.max(cornSlicePrune[cp * 24 + sp], edgeSlicePrune[ep * 24 + sp]);
        if (h2 >= limit) return;
        const tail = phase2Solve(cp, ep, sp, limit - 1);
        if (tail) {
          const merged = mergeMoves([...path, ...tail]);
          if (!best || merged.length < best.length) best = merged;
        }
      }
      return;
    }
    if (best && path.length >= best.length) return;
    const h = Math.max(twistSlicePrune[twist * 495 + slice], flipSlicePrune[flip * 495 + slice]);
    if (h > depth) return;
    for (let move = 0; move < 18; move++) {
      const face = (move / 3) | 0;
      if (face === prevFace) continue;
      // Opposite-face order rule: on the same axis, only allow the higher face
      // after the lower one (commuting pairs need one representative only).
      if (prevFace >= 0 && (face % 3) === (prevFace % 3) && face < prevFace) continue;
      path.push(move);
      dfs(twistMove[twist * 18 + move], flipMove[flip * 18 + move], sliceMove[slice * 18 + move], depth - 1, face, seen);
      path.pop();
      if (nodesUsed > nodeBudget) return;
    }
  };

  for (let d1 = startH; d1 <= 13; d1++) {
    if (best && d1 >= best.length) break;
    nodesUsed = 0;
    dfs(twist0, flip0, slice0, d1, -1, new Set<number>());
    if (best && best.length <= d1 + 5) break;
    if (!best && nodesUsed > nodeBudget) break;
  }
  if (!best) {
    nodeBudget *= 10;
    nodesUsed = 0;
    for (let d1 = startH; d1 <= 14 && !best; d1++) {
      dfs(twist0, flip0, slice0, d1, -1, new Set<number>());
    }
  }
  return best ?? [];
}

// ---------------------------------------------------------------- entry point

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Deterministic per-cube node budget: generous enough for short solutions,
// small enough that all ten cubes finish far inside the 60 s wall.
nodeBudget = 8_000_000;

for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelet(facelets);
  nodesUsed = 0;
  const solution = solve(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), solution.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
