# Rubik's Cube solver — make.fun entry

A two-phase (Kociemba-style) Rubik's Cube solver in TypeScript, Node 22 standard
library only. Phase 1 IDA* on (twist, flip, slice) coordinates reaches the subgroup
G1; phase 2 IDA* on (corner permutation, U/D edge permutation, slice permutation)
finishes the cube. The search keeps improving within a deterministic node budget
and merges the phase boundary, so solutions land shorter than a first-solution
baseline. Deterministic: budgets count nodes, never the clock.

Entry for the make.fun bounty "Build the best Rubik's Cube solver":
https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

Run locally:
  mkdir -p out && MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=out node main.ts
