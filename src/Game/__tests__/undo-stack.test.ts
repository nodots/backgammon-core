import { describe, it, expect } from '@jest/globals'
import { Board } from '../../Board'
import { Game } from '..'
import { Player } from '../../Player'
import { Play } from '../../Play'
import { Cube } from '../../Cube'
import type {
  BackgammonCheckerContainerImport,
  BackgammonGameMoving,
  BackgammonPlayerInactive,
} from '@nodots/backgammon-types'

// Undo stack depth for moves made through Game.executeAndRecalculate
// (issue #95): one logical move must push exactly one undo frame.

const pointCC = (
  posCC: number,
  qty: number,
  color: 'black' | 'white'
): BackgammonCheckerContainerImport => ({
  // Branded position literals; the arithmetic result is a plain number.
  position: { clockwise: (25 - posCC) as any, counterclockwise: posCC as any },
  checkers: { qty, color },
})

// Moving game: two black checkers at CC 24, open board, roll [1,2].
// Both dice stay legal after the first move, so the play keeps moving.
function buildMovingGame(): BackgammonGameMoving {
  const board = Board.buildBoard([pointCC(24, 2, 'black')])
  const blackRolling = Player.initialize(
    'black',
    'counterclockwise',
    'rolling',
    false
  )
  const blackRolled = Player.roll(blackRolling)
  blackRolled.dice.currentRoll = [1, 2]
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
    'undo-stack-game',
    'moving',
    board,
    Cube.initialize(),
    play,
    'black',
    blackMoving,
    whiteInactive
  )
}

function ccPoint(game: BackgammonGameMoving, posCC: number) {
  return Board.getPoints(game.board).find(
    (p) => p.position.counterclockwise === posCC
  )!
}

// The parameter accepts any game state, so activePlay is typed unknown;
// the cast reads undo frames without narrowing to a play type.
function frameCount(game: { activePlay?: unknown }): number {
  return (game.activePlay as any)?.undo?.frames?.length ?? 0
}

describe('Game.executeAndRecalculate() undo stack', () => {
  it('pushes one undo frame per move', () => {
    const game = buildMovingGame()
    const originId = ccPoint(game, 24).id

    const after = Game.executeAndRecalculate(game, originId)

    expect(after.stateKind).toBe('moving')
    expect(frameCount(after)).toBe(1)
  })

  it('pushes one frame per move across two moves in a turn', () => {
    const game = buildMovingGame()
    const originId = ccPoint(game, 24).id

    // executeAndRecalculate returns BackgammonGame. The [1,2] roll leaves a
    // die after the first move, so the state is 'moving' (asserted below);
    // executeAndRecalculate requires BackgammonGameMoving for the second move.
    const afterFirst = Game.executeAndRecalculate(
      game,
      originId
    ) as BackgammonGameMoving
    expect(afterFirst.stateKind).toBe('moving')
    const afterSecond = Game.executeAndRecalculate(afterFirst, originId)

    expect(frameCount(afterSecond)).toBe(2)
  })

  it('a single undo restores the pre-move board and empties the stack', () => {
    const game = buildMovingGame()
    const originId = ccPoint(game, 24).id

    // executeAndRecalculate returns BackgammonGame. The [1,2] roll leaves a
    // die after the first move, so the state is 'moving'; ccPoint() requires
    // BackgammonGameMoving.
    const after = Game.executeAndRecalculate(
      game,
      originId
    ) as BackgammonGameMoving
    expect(ccPoint(after, 24).checkers).toHaveLength(1)

    const restored = Game.undoLastInActivePlay(after)

    expect(restored.stateKind).toBe('moving')
    expect(ccPoint(restored, 24).checkers).toHaveLength(2)
    expect(Game.canUndoActivePlay(restored)).toBe(false)
  })

  it('allows switching dice after the only move is undone', () => {
    const game = buildMovingGame()
    const originId = ccPoint(game, 24).id

    const after = Game.executeAndRecalculate(game, originId)
    const restored = Game.undoLastInActivePlay(after)

    expect(() => Game.switchDice(restored)).not.toThrow()
  })
})
