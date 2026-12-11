import fc from 'fast-check'
import type {
  BackgammonBoard,
  BackgammonColor,
  BackgammonDieValue,
  BackgammonMoveDirection,
  BackgammonMoveSkeleton,
  BackgammonPlayer,
} from '@nodots/backgammon-types'
import { Board } from '..'
import { Player } from '../../Player'
import {
  decodeGnuPositionId,
  encodeGnuPositionId,
  XgidBoard,
} from '../../XGID'

/**
 * Property-based tests for board invariants.
 *
 * Boards are produced by replaying legal moves from the opening position, never
 * by placing checkers at random: random placement reaches states no game can
 * reach (both sides on one point, 16 checkers), and the invariants below only
 * hold for reachable states.
 */

const NUM_RUNS = 200
const CHECKERS_PER_SIDE = 15

const white = Player.initialize('white', 'clockwise', 'inactive', true, 'w')
const black = Player.initialize('black', 'counterclockwise', 'inactive', true, 'b')
const PLAYERS: [BackgammonPlayer, BackgammonPlayer] = [white, black]

const dieArb = fc.constantFrom<BackgammonDieValue>(1, 2, 3, 4, 5, 6)

/** One step of a replay: who moves, which die, which of the legal moves. */
const stepArb = fc.record({
  side: fc.constantFrom<0 | 1>(0, 1),
  die: dieArb,
  pick: fc.nat(),
})

type Step = { side: 0 | 1; die: BackgammonDieValue; pick: number }

interface AppliedMove {
  before: BackgammonBoard
  after: BackgammonBoard
  player: BackgammonPlayer
  move: BackgammonMoveSkeleton
  candidates: BackgammonMoveSkeleton[]
}

function basicMoves(
  board: BackgammonBoard,
  player: BackgammonPlayer,
  die: BackgammonDieValue
): BackgammonMoveSkeleton[] {
  const result = Board.getPossibleMoves(board, player, die)
  // Without otherDieValue the function returns the plain array; the union
  // return type requires the narrowing.
  if (!Array.isArray(result)) throw new Error('expected a move array')
  return result
}

/** Replay steps from the opening position, skipping dice with no legal move. */
function replay(steps: Step[]): {
  board: BackgammonBoard
  applied: AppliedMove[]
} {
  let board = Board.initialize()
  const applied: AppliedMove[] = []
  for (const { side, die, pick } of steps) {
    const player = PLAYERS[side]
    const candidates = basicMoves(board, player, die)
    if (candidates.length === 0) continue
    const move = candidates[pick % candidates.length]
    const after = Board.moveChecker(board, move.origin, move.destination, player.direction)
    applied.push({ before: board, after, player, move, candidates })
    board = after
  }
  return { board, applied }
}

const replayArb = fc
  // size 'max': the default 'small' size keeps arrays near 10 steps, where 70%
  // of replays never hit and none reach bear-off.
  .array(stepArb, { minLength: 40, maxLength: 400, size: 'max' })
  .map((steps) => replay(steps))

function countAll(board: BackgammonBoard, color: BackgammonColor): number {
  return Board.getCheckers(board).filter((c) => c.color === color).length
}

function pipCount(board: BackgammonBoard, player: BackgammonPlayer): number {
  let pips = 0
  for (const point of board.points) {
    const n = point.checkers.filter((c) => c.color === player.color).length
    pips += n * point.position[player.direction]
  }
  const onBar = board.bar[player.direction].checkers.filter(
    (c) => c.color === player.color
  ).length
  return pips + onBar * 25
}

/** Board as an on-roll-first XgidBoard, built from position lookups only. */
function toXgidBoard(
  board: BackgammonBoard,
  onRoll: BackgammonPlayer,
  opponent: BackgammonPlayer
): XgidBoard {
  const side = (p: BackgammonPlayer): number[] => {
    const counts: number[] = []
    for (let pos = 1; pos <= 24; pos++) {
      const point = board.points.find((pt) => pt.position[p.direction] === pos)
      counts.push(point ? point.checkers.filter((c) => c.color === p.color).length : 0)
    }
    counts.push(
      board.bar[p.direction].checkers.filter((c) => c.color === p.color).length
    )
    return counts
  }
  return [side(onRoll), side(opponent)]
}

const opposite = (d: BackgammonMoveDirection): BackgammonMoveDirection =>
  d === 'clockwise' ? 'counterclockwise' : 'clockwise'

describe('Board properties (fast-check)', () => {
  test('generator reaches hits, bar entries and bear-offs', () => {
    // Guards the generator: properties over states it never reaches prove nothing.
    const samples = fc.sample(replayArb, { numRuns: 200, seed: 1 })
    const share = (f: (m: AppliedMove) => boolean) =>
      samples.filter((r) => r.applied.some(f)).length / samples.length
    expect(share((m) => m.move.origin.kind === 'bar')).toBeGreaterThan(0.5)
    expect(share((m) => m.move.destination.kind === 'off')).toBeGreaterThan(0.25)
  })

  test('each side keeps 15 checkers across points, bar and off', () => {
    fc.assert(
      fc.property(replayArb, ({ board }) => {
        expect(countAll(board, 'white')).toBe(CHECKERS_PER_SIDE)
        expect(countAll(board, 'black')).toBe(CHECKERS_PER_SIDE)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('no point ever holds checkers of both colours', () => {
    fc.assert(
      fc.property(replayArb, ({ board }) => {
        for (const point of board.points) {
          const colours = new Set(point.checkers.map((c) => c.color))
          expect(colours.size).toBeLessThanOrEqual(1)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('a bar checker forces every generated move to start on the bar', () => {
    fc.assert(
      fc.property(replayArb, ({ applied }) => {
        for (const { before, player, candidates } of applied) {
          if (before.bar[player.direction].checkers.length === 0) continue
          for (const m of candidates) expect(m.origin.kind).toBe('bar')
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('no generated move lands on a point held by 2+ opponent checkers', () => {
    fc.assert(
      fc.property(replayArb, ({ applied }) => {
        for (const { player, candidates } of applied) {
          for (const m of candidates) {
            if (m.destination.kind !== 'point') continue
            const opp = m.destination.checkers.filter((c) => c.color !== player.color)
            expect(opp.length).toBeLessThan(2)
          }
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test("mover's pip count drops by the die, or by the origin point on bear-off", () => {
    fc.assert(
      fc.property(replayArb, ({ applied }) => {
        for (const { before, after, player, move } of applied) {
          const drop = pipCount(before, player) - pipCount(after, player)
          if (move.destination.kind === 'off') {
            expect(move.origin.kind).toBe('point')
            if (move.origin.kind !== 'point') continue
            const originPos = move.origin.position[player.direction]
            expect(drop).toBe(originPos)
            expect(originPos).toBeLessThanOrEqual(move.dieValue)
          } else {
            expect(drop).toBe(move.dieValue)
          }
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('bear-off is generated only with every checker in the home board', () => {
    fc.assert(
      fc.property(replayArb, ({ applied }) => {
        for (const { before, player, candidates } of applied) {
          if (!candidates.some((m) => m.destination.kind === 'off')) continue
          expect(before.bar[player.direction].checkers.length).toBe(0)
          for (const point of before.points) {
            if (point.checkers.some((c) => c.color === player.color)) {
              expect(point.position[player.direction]).toBeLessThanOrEqual(6)
            }
          }
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('a hit sends exactly one opponent checker to its bar', () => {
    fc.assert(
      fc.property(replayArb, ({ applied }) => {
        for (const { before, after, player, move } of applied) {
          if (move.destination.kind !== 'point') continue
          const wasBlot =
            move.destination.checkers.length === 1 &&
            move.destination.checkers[0].color !== player.color
          const oppBar = (b: BackgammonBoard) =>
            b.bar[opposite(player.direction)].checkers.length
          expect(oppBar(after) - oppBar(before)).toBe(wasBlot ? 1 : 0)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })
})

describe('GNU position id properties (fast-check)', () => {
  test('reachable boards survive encode → decode unchanged', () => {
    fc.assert(
      fc.property(replayArb, fc.constantFrom<0 | 1>(0, 1), ({ board }, onRollIdx) => {
        const onRoll = PLAYERS[onRollIdx]
        const opponent = PLAYERS[1 - onRollIdx]
        const xb = toXgidBoard(board, onRoll, opponent)
        const id = encodeGnuPositionId(xb)
        expect(id).toHaveLength(14)
        expect(decodeGnuPositionId(id)).toEqual(xb)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  test('decode → encode is the identity on ids of reachable boards', () => {
    fc.assert(
      fc.property(replayArb, ({ board }) => {
        const id = encodeGnuPositionId(toXgidBoard(board, white, black))
        expect(encodeGnuPositionId(decodeGnuPositionId(id))).toBe(id)
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
