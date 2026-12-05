// Keeps the thrower's HUD turn stable while newer authoritative snapshots queue
// behind the throw and horse animations.
export function createHorseTurnDisplay() {
  let animationTurn = null;

  return {
    begin(state) {
      const lastThrow = state?.lastThrow;
      if (!state?.id || !lastThrow?.playerId || lastThrow.sequence == null) return null;
      animationTurn = {
        gameId: state.id,
        sequence: lastThrow.sequence,
        playerId: lastThrow.playerId
      };
      return animationTurn;
    },
    finish(gameId, sequence) {
      if (!animationTurn || animationTurn.gameId !== gameId || animationTurn.sequence !== sequence) return false;
      animationTurn = null;
      return true;
    },
    cancel() { animationTurn = null; },
    playerId(state) {
      if (animationTurn?.gameId === state?.id) return animationTurn.playerId;
      if (state?.pendingQuiz && !state.pendingQuiz.answered) return state.pendingQuiz.playerId;
      return state?.currentPlayerId ?? null;
    },
    isAnimating(state) { return animationTurn?.gameId === state?.id; }
  };
}
