import { describe, it, expect } from '@jest/globals'
import { Board } from '../../Board'
import { Game } from '..'
import { Player } from '../../Player'
import { Play } from '../../Play'
import { Cube } from '../../Cube'
import type {
  BackgammonCheckerContainerImport,
  BackgammonDieValue,
  BackgammonGame,
  BackgammonGameMoving,
  BackgammonPlayerInactive,
} from '@nodots/backgammon-types'

// Undo frames must be flat (issue #154): a frame is a pre-move snapshot of the
// game WITHOUT the undo stack. A frame that carries the earlier frames doubles
// the game payload on every move of a turn.

const pointCC = (
  posCC: number,
  qty: number,
  color: 'black' | 'white'
): BackgammonCheckerContainerImport => ({
  // Branded position literals; the arithmetic result is a plain number.
  position: { clockwise: (25 - posCC) as any, counterclockwise: posCC as any },
  checkers: { qty, color },
})

// Moving game: four black checkers at CC 24 on an open board with the given
// roll. A doubles roll gives four legal moves from CC 24.
function buildMovingGame(
  roll: [BackgammonDieValue, BackgammonDieValue]
): BackgammonGameMoving {
  const board = Board.buildBoard([pointCC(24, 4, 'black')])
  const blackRolling = Player.initialize(
    'black',
    'counterclockwise',
    'rolling',
    false
  )
  const blackRolled = Player.roll(blackRolling)
  blackRolled.dice.currentRoll = roll
  const blackMoving = Player.toMoving(blackRolled)
  // Player.initialize returns BackgammonPlayer for every overload; the
  // 'moving' Game.initialize overload needs a BackgammonPlayerInactive.
  const whiteInactive = Player.initialize(
    'white',
    'clockwise',
    'inactive',
    false
  ) as BackgammonPlayerInactive
  const play = Play.initialize(board, blackMoving)
  return Game.initialize(
    [blackMoving, whiteInactive],
    'undo-frames-flat-game',
    'moving',
    board,
    Cube.initialize(),
    play,
    'black',
    blackMoving,
    whiteInactive
  )
}

function originId(game: BackgammonGame, posCC: number): string {
  return Board.getPoints(game.board).find(
    (p) => p.position.counterclockwise === posCC
  )!.id
}

function frames(game: BackgammonGame): BackgammonGameMoving[] {
  return game.activePlay?.undo?.frames ?? []
}

// Checker count per point, bar and off, keyed by container id. Comparing the
// layout (not the whole board object) keeps the assertion on checker placement.
function layout(game: BackgammonGame): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of Board.getPoints(game.board)) out[p.id] = p.checkers.length
  out.barCW = game.board.bar.clockwise.checkers.length
  out.barCCW = game.board.bar.counterclockwise.checkers.length
  out.offCW = game.board.off.clockwise.checkers.length
  out.offCCW = game.board.off.counterclockwise.checkers.length
  return out
}

// What a consumer does between requests: the game goes to a DB row or over
// HTTP and comes back as plain JSON.
function viaJson<T>(game: T): T {
  // JSON.parse returns any; the value is the same game after a wire trip.
  return JSON.parse(JSON.stringify(game)) as T
}

const identity = <T>(game: T): T => game

function moveFromCC24(game: BackgammonGame): BackgammonGame {
  if (game.stateKind !== 'moving') {
    throw new Error(`expected a moving game, got ${game.stateKind}`)
  }
  return Game.executeAndRecalculate(game, originId(game, 24))
}

function playFourMoves(
  start: BackgammonGameMoving,
  between: <T>(game: T) => T
): BackgammonGame {
  let game: BackgammonGame = start
  for (let i = 0; i < 4; i++) {
    game = between(moveFromCC24(game))
    expect(frames(game)).toHaveLength(i + 1)
  }
  return game
}

function runFourMovesFourUndos(between: <T>(game: T) => T) {
  const start = between(buildMovingGame([3, 3]))
  const preTurnLayout = layout(start)

  let game = playFourMoves(start, between)
  expect(layout(game)).not.toEqual(preTurnLayout)

  for (let depth = 4; depth > 0; depth--) {
    expect(frames(game)).toHaveLength(depth)
    expect(Game.canUndoActivePlay(game)).toBe(true)
    game = between(Game.undoLastInActivePlay(game))
    expect(game.stateKind).toBe('moving')
    expect(frames(game)).toHaveLength(depth - 1)
  }

  expect(Game.canUndoActivePlay(game)).toBe(false)
  expect(layout(game)).toEqual(preTurnLayout)
}

describe('undo frames hold no undo stack (#154)', () => {
  it('four moves of a doubles roll leave four frames that hold no frames', () => {
    const game = playFourMoves(buildMovingGame([3, 3]), identity)
    const stack = frames(game)

    expect(stack).toHaveLength(4)
    expect(stack.map((frame) => frames(frame).length)).toEqual([0, 0, 0, 0])
  })

  it('the fourth frame is within 25% of the size of the first', () => {
    const game = playFourMoves(buildMovingGame([3, 3]), identity)
    const stack = frames(game)

    expect(stack).toHaveLength(4)
    const first = JSON.stringify(stack[0]).length
    const fourth = JSON.stringify(stack[3]).length
    expect(Math.abs(fourth - first) / first).toBeLessThanOrEqual(0.25)
  })

  it('four moves then four undos return the pre-turn board, one frame per undo', () => {
    runFourMovesFourUndos(identity)
  })

  it('the same sequence survives a JSON round-trip between every step', () => {
    runFourMovesFourUndos(viaJson)
  })

  it.each([
    ['in memory', identity],
    ['with a JSON round-trip between steps', viaJson],
  ])(
    'switchDice is refused after one move and allowed after its undo (%s)',
    (_label, between) => {
      const start = between(buildMovingGame([1, 2]))

      const afterMove = between(moveFromCC24(start))
      expect(afterMove.stateKind).toBe('moving')
      expect(frames(afterMove)).toHaveLength(1)
      // switchDice takes BackgammonGameMoving; stateKind is asserted above.
      expect(() =>
        Game.switchDice(afterMove as BackgammonGameMoving)
      ).toThrow('Cannot switch dice in moving state unless all moves are undone')

      const restored = between(Game.undoLastInActivePlay(afterMove))
      expect(frames(restored)).toHaveLength(0)
      expect(() => Game.switchDice(restored)).not.toThrow()
    }
  )
})
