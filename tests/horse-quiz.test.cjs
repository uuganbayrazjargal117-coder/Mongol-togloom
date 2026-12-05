const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHorseGame } = require('../horse-game.cjs');
const { QUESTIONS } = require('../horse-proverbs.cjs');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(game, predicate) {
  for (let i = 0; i < 1400; i++) {
    const state = game.snapshot();
    if (predicate(state)) return state;
    await wait(2);
  }
  throw new Error('Timed out waiting for horse quiz state');
}
const answerRequest = (state, answer) => ({
  gameId: state.id, turnId: state.pendingQuiz.turnId,
  questionId: state.pendingQuiz.questionId, answer
});
async function throwCurrent(game, id) {
  const before = game.snapshot();
  assert.equal(before.currentPlayerId, id);
  assert.equal(before.phase, 'ready');
  const accepted = await game.throwFor(id, { gameId: before.id, turnNumber: before.turnNumber });
  assert.equal(accepted.ok, true);
  return until(game, state => state.phase !== 'animating');
}

test('Horse Racing quizzes follow independent completed actual throws and correct/incorrect answers', async t => {
  const game = createHorseGame([
    { id: 'a', name: 'A', seat: 0 },
    { id: 'b', name: 'B', seat: 1 },
    { id: 'c', name: 'C', seat: 2 }
  ], 40, () => {}, {
    animationMs: 2,
    randomFace: () => 1
  });
  t.after(() => game.close());
  let state = game.snapshot();
  assert.deepEqual(state.players.map(p => p.throwsSinceLastQuiz), [0, 0, 0]);

  // First five actual throws for each player remain ordinary throws, including zero-horse results.
  for (let round = 0; round < 5; round++) {
    state = await throwCurrent(game, 'a');
    assert.equal(state.players[0].throwsSinceLastQuiz, round + 1);
    assert.equal(state.pendingQuiz, null);
    state = await throwCurrent(game, 'b');
    assert.equal(state.players[1].throwsSinceLastQuiz, round + 1);
    assert.equal(state.pendingQuiz, null);
    state = await throwCurrent(game, 'c');
    assert.equal(state.players[2].throwsSinceLastQuiz, round + 1);
    if (round < 4) assert.equal(state.pendingQuiz, null);
  }
  state = await until(game, s => s.pendingQuiz?.playerId === 'a');
  assert.equal(state.players[0].throwsSinceLastQuiz, 5);
  assert.equal(state.players[1].throwsSinceLastQuiz, 5);
  assert.equal(state.players[2].throwsSinceLastQuiz, 5);

  // A correct answer resets only A, permits its current turn, and the throw is counted once on completion.
  const questionA = QUESTIONS.find(q => q.id === state.pendingQuiz.questionId);
  assert.deepEqual([...state.pendingQuiz.choices].sort(), [...questionA.choices].sort());
  assert.equal('correctAnswer' in state.pendingQuiz, false);
  const beforeA = state.players.map(p => p.throwsSinceLastQuiz);
  assert.equal(game.answerQuiz('a', answerRequest(state, questionA.correct)).correct, true);
  assert.equal(game.snapshot().players[0].throwsSinceLastQuiz, 0);
  assert.equal(game.snapshot().pendingQuiz.answered, true);
  const pendingId = game.snapshot().pendingQuiz.turnId;
  assert.equal(game.answerQuiz('a', answerRequest(game.snapshot(), questionA.correct)).ok, false);
  state = await throwCurrent(game, 'a');
  assert.equal(state.players[0].throwsSinceLastQuiz, 1);
  assert.deepEqual(state.players.slice(1).map(p => p.throwsSinceLastQuiz), beforeA.slice(1));
  assert.notEqual(state.pendingQuiz?.turnId, pendingId);

  // B's quiz remains independent: an incorrect answer resets B, skips that turn, and does not roll.
  state = await until(game, s => s.pendingQuiz?.playerId === 'b');
  assert.equal(state.players[1].throwsSinceLastQuiz, 5);
  const bPosition = state.players[1].position;
  const bFaces = state.lastThrow?.faces;
  const bQuestion = QUESTIONS.find(q => q.id === state.pendingQuiz.questionId);
  const wrong = state.pendingQuiz.choices.find(choice => choice !== bQuestion.correct);
  const wrongRequest = answerRequest(state, wrong);
  assert.equal(game.answerQuiz('b', wrongRequest).correct, false);
  assert.equal(game.snapshot().players[1].throwsSinceLastQuiz, 0);
  state = await until(game, s => s.currentPlayerId === 'c' && s.pendingQuiz?.playerId === 'c');
  assert.equal(state.players[1].position, bPosition);
  assert.deepEqual(state.lastThrow?.faces, bFaces);
  assert.equal(state.players[1].throwsSinceLastQuiz, 0);
  assert.equal(game.answerQuiz('b', wrongRequest).ok, false);

  // The next player’s own pending quiz is honored; resolving it does not affect either other counter.
  const cQuestion = QUESTIONS.find(q => q.id === state.pendingQuiz.questionId);
  assert.equal(game.answerQuiz('c', answerRequest(state, cQuestion.correct)).correct, true);
  state = await throwCurrent(game, 'c');
  assert.equal(state.players[2].throwsSinceLastQuiz, 1);

  // B's lower count does not cause a quiz for B when A reaches its next threshold.
  game.setConnected('b', false);
  game.setConnected('b', true);
  assert.equal(game.snapshot().players[1].throwsSinceLastQuiz, 0);
  for (let i = 0; i < 4; i++) {
    state = await throwCurrent(game, 'a');
    state = await throwCurrent(game, 'b');
    state = await throwCurrent(game, 'c');
    if (i < 3) assert.equal(state.pendingQuiz, null);
  }
  state = await until(game, s => s.pendingQuiz?.playerId === 'a');
  assert.equal(state.players[0].throwsSinceLastQuiz, 5);
  assert.equal(state.players[1].throwsSinceLastQuiz, 4);
  const pendingBeforeReconnect = structuredClone(state.pendingQuiz);
  game.setConnected('a', false);
  game.setConnected('a', true);
  assert.deepEqual(game.snapshot().pendingQuiz, pendingBeforeReconnect);
  const oldId = state.id;
  game.restart();
  state = game.snapshot();
  assert.notEqual(state.id, oldId);
  assert.deepEqual(state.players.map(p => p.throwsSinceLastQuiz), [0, 0, 0]);
  assert.equal(state.pendingQuiz, null);
});

test('a player can reach their quiz while another player has fewer throws; berkh is one throw', async t => {
  const game = createHorseGame([
    { id: 'a', name: 'A', seat: 0 },
    { id: 'b', name: 'B', seat: 1 }
  ], 40, () => {}, { animationMs: 2, randomFace: () => 1 });
  t.after(() => game.close());
  let state = await throwCurrent(game, 'a');
  game.setConnected('a', false);
  for (let i = 0; i < 5; i++) {
    state = await throwCurrent(game, 'b');
    if (i < 4) assert.equal(state.pendingQuiz, null);
  }
  state = await until(game, s => s.pendingQuiz?.playerId === 'b');
  assert.equal(state.players[0].throwsSinceLastQuiz, 1);
  assert.equal(state.players[1].throwsSinceLastQuiz, 5);

  const berkhGame = createHorseGame([{ id: 'x', name: 'X', seat: 0 }], 40, () => {}, {
    animationMs: 2,
    randomFace: (() => { const faces = [0, 1, 2, 3]; return () => faces.shift(); })()
  });
  t.after(() => berkhGame.close());
  const result = await throwCurrent(berkhGame, 'x');
  assert.equal(result.lastThrow.different, true);
  assert.equal(result.players[0].throwsSinceLastQuiz, 1);
});

test('Horse Racing rejects throwing through a pending quiz and duplicate throw requests', async t => {
  const game = createHorseGame([{ id: 'a', name: 'A', seat: 0 }], 40, () => {}, {
    animationMs: 20, randomFace: () => 1
  });
  t.after(() => game.close());
  let state;
  for (let i = 0; i < 5; i++) {
    state = game.snapshot();
    assert.equal((await game.throwFor('a', { gameId: state.id, turnNumber: state.turnNumber })).ok, true);
    assert.equal((await game.throwFor('a', { gameId: state.id, turnNumber: state.turnNumber })).ok, false);
    state = await until(game, s => s.phase === 'ready' || s.phase === 'quiz' || s.phase === 'finished');
  }
  state = await until(game, s => s.phase === 'quiz');
  assert.equal((await game.throwFor('a', { gameId: state.id, turnNumber: state.turnNumber })).ok, false);
});
