const { randomUUID, randomInt } = require('node:crypto');
const rules = import('./race-logic.mjs');
const { QUESTIONS, quizRequired } = require('./horse-proverbs.cjs');

// Matches the existing 2650ms shagai throw + 800ms horse movement, with margin.
const ANIMATION_MS = 4000;

function createHorseGame(roster, trackLength, publish, {
  randomFace = () => randomInt(0, 4),
  animationMs = ANIMATION_MS,
  disconnectGraceMs = 15000,
  hostId = roster[0].id,
  horseCategory
} = {}) {
  const initialState = () => ({
    id: randomUUID(), hostId, gameType: 'horse', started: true, finished: false,
    endReason: null,
    players: roster.map(p => ({ ...p, connected: true, position: 0, finished: false, hasThrown: false, facingForward: false, throwsSinceLastQuiz: 0 })),
    horseCategory, distanceKm: trackLength / 2, trackLength, finishPosition: trackLength + 1,
    currentPlayerId: roster[0].id, currentSeat: roster[0].seat,
    turnNumber: 1, phase: 'ready', faces: [], lastThrow: null,
    pendingQuiz: null, quizHistory: [], quizFeedback: null,
    ranking: [], winnerId: null
  });
  let state = initialState();
  let animationTimer;
  let quizFeedbackTimer;
  const randomChoice = max => Math.floor(Math.random() * max);
  let questionHistory = [];
  let quizSequence = 0;
  let closed = false;
  const disconnectTimers = new Map();
  const snapshot = () => {
    const copy = structuredClone(state);
    delete copy.pendingQuizPrivate;
    if (copy.pendingQuiz) delete copy.pendingQuiz.privateQuestionId;
    return copy;
  };
  const broadcast = () => publish(snapshot());
  function repeatKey(question) {
    return question.id;
  }
  function publicQuestion(question, playerId, turnId) {
    const choices = [...question.choices];
    for (let i = choices.length - 1; i > 0; i--) {
      const j = randomChoice(i + 1);
      [choices[i], choices[j]] = [choices[j], choices[i]];
    }
    return { questionId: question.id, turnId, playerId, throwsSinceLastQuiz: state.players.find(p => p.id === playerId).throwsSinceLastQuiz,
      question: question.question, choices, answered: false, result: null };
  }
  function selectQuestion(playerId) {
    const exhausted = questionHistory.length >= QUESTIONS.length;
    if (exhausted) questionHistory = [];
    const keys = new Set(questionHistory.map(repeatKey));
    let available = QUESTIONS.filter(question => !keys.has(repeatKey(question)));
    if (!available.length) available = [...QUESTIONS];
    const question = available[randomChoice(available.length)];
    questionHistory.push(question);
    quizSequence++;
    const pending = publicQuestion(question, playerId, `${state.id}:${quizSequence}`);
    state.pendingQuiz = pending;
    state.pendingQuizPrivate = question;
    state.phase = 'quiz';
    state.quizFeedback = null;
  }
  function scheduleEligibleTurn(playerId) {
    if (closed || state.finished) return;
    const player = state.players.find(p => p.id === playerId);
    if (!player || !player.connected || player.finished) return;
    state.currentPlayerId = playerId;
    state.currentSeat = player.seat;
    state.pendingQuiz = null;
    state.quizFeedback = null;
    if (quizRequired(player.throwsSinceLastQuiz)) selectQuestion(playerId);
    else state.phase = 'ready';
  }
  function next(afterId) {
    if (closed || state.finished) return;
    const start = state.players.findIndex(p => p.id === afterId);
    let nextPlayer;
    for (let offset = 1; offset <= state.players.length; offset++) {
      const p = state.players[(start + offset) % state.players.length];
      if (p.connected && !p.finished) { nextPlayer = p; break; }
    }
    if (nextPlayer) scheduleEligibleTurn(nextPlayer.id);
    else {
      state.currentPlayerId = null;
      state.currentSeat = null;
      state.phase = 'waiting';
    }
    state.turnNumber++;
    broadcast();
  }
  function setConnected(id, connected) {
    if (closed) return;
    const player = state.players.find(p => p.id === id);
    if (!player || player.connected === connected) return;
    player.connected = connected;
    clearTimeout(disconnectTimers.get(id));
    disconnectTimers.delete(id);
    if (!connected && state.pendingQuiz?.playerId === id) clearTimeout(quizFeedbackTimer);
    if (connected && !state.finished && state.phase === 'waiting') {
      next(id);
      return;
    }
    broadcast();
    if (!connected && !state.finished) {
      const generation = state.id;
      const timer = setTimeout(() => {
        if (closed || state.id !== generation) return;
        disconnectTimers.delete(id);
        if (!player.connected && state.currentPlayerId === id &&
            (state.phase === 'ready' || state.pendingQuiz?.playerId === id)) next(id);
      }, disconnectGraceMs);
      timer.unref();
      disconnectTimers.set(id, timer);
    }
  }
  async function throwFor(id, request, isConnected = () => true) {
    const { advance } = await rules;
    const player = state.players.find(p => p.id === id);
    if (closed || !isConnected() || !player?.connected || state.finished || state.phase !== 'ready' ||
        state.currentPlayerId !== id || request?.gameId !== state.id ||
        request?.turnNumber !== state.turnNumber || player.finished) {
      return { ok: false, error: 'You cannot throw now. Wait for your current turn.' };
    }
    if (state.pendingQuiz) {
      if (state.pendingQuiz.playerId === id &&
          state.pendingQuiz.answered && state.pendingQuiz.result === 'correct') {
        state.pendingQuiz = null;
        state.pendingQuizPrivate = null;
      } else {
        return { ok: false, error: 'Answer the proverb quiz before throwing.' };
      }
    }
    if (quizRequired(player.throwsSinceLastQuiz) && !state.pendingQuiz) {
      return { ok: false, error: 'Answer the proverb quiz before throwing.' };
    }
    // No await between validation and locking the turn: concurrent requests cannot roll twice.
    state.phase = 'animating';
    const faces = Array.from({ length: 4 }, randomFace);
    const result = advance(player, faces, state.trackLength);
    const fromPosition = player.position;
    player.position = result.position;
    player.hasThrown = true;
    player.facingForward = result.facingForward;
    if (player.position >= state.finishPosition) {
      player.finished = true;
      state.ranking.push(id);
      state.winnerId ??= id;
    }
    state.faces = faces;
    state.lastThrow = {
      sequence: (state.lastThrow?.sequence ?? 0) + 1,
      playerId: id, faces, fromPosition, ...result,
      startedAt: Date.now(), animationEndsAt: Date.now() + animationMs
    };
    state.finished = state.ranking.length === state.players.length;
    if (state.finished) {
      state.endReason = 'finish';
      state.pendingQuiz = null;
      state.pendingQuizPrivate = null;
    }
    broadcast();
    const generation = state.id;
    animationTimer = setTimeout(() => {
      if (state.id !== generation) return;
      player.throwsSinceLastQuiz++;
      if (state.finished) {
        state.pendingQuiz = null;
        state.pendingQuizPrivate = null;
        state.phase = 'finished';
        state.currentPlayerId = null;
        state.currentSeat = null;
        broadcast();
      } else next(id);
    }, animationMs);
    animationTimer.unref();
    return { ok: true };
  }
  function answerQuiz(id, request) {
    if (closed || state.finished) return { ok: false, error: 'The race has ended.' };
    const pending = state.pendingQuiz;
    if (!pending || pending.answered) return { ok: false, error: 'There is no answerable proverb quiz.' };
    if (pending.playerId !== id || state.currentPlayerId !== id || state.phase !== 'quiz') return { ok: false, error: 'You do not own this proverb quiz.' };
    if (request?.gameId !== state.id || request?.turnId !== pending.turnId ||
        request?.questionId !== pending.questionId) {
      return { ok: false, error: 'Outdated proverb quiz submission.' };
    }
    const question = state.pendingQuizPrivate;
    if (!question || typeof request?.answer !== 'string' || !question.choices.includes(request.answer)) {
      return { ok: false, error: 'Choose one of the displayed answers.' };
    }
    const correct = request.answer === question.correct;
    pending.answered = true;
    pending.result = correct ? 'correct' : 'incorrect';
    pending.selectedAnswer = request.answer;
    pending.correctAnswer = question.correct;
    pending.completed = question.completed;
    state.quizFeedback = { result: pending.result, turnId: pending.turnId };
    state.quizHistory = state.quizHistory || [];
    state.quizHistory.push({ questionId: question.id, turnId: pending.turnId,
      playerId: id, throwsSinceLastQuiz: state.players.find(p => p.id === id).throwsSinceLastQuiz, correct });
    state.players.find(p => p.id === id).throwsSinceLastQuiz = 0;
    if (correct) {
      state.phase = 'ready';
      broadcast();
      return { ok: true, correct: true };
    }
    broadcast();
    clearTimeout(quizFeedbackTimer);
    const generation = state.id;
    quizFeedbackTimer = setTimeout(() => {
      if (closed || state.id !== generation) return;
      next(id);
    }, 2000);
    quizFeedbackTimer.unref();
    return { ok: true, correct: false };
  }
  function close() {
    closed = true;
    clearTimeout(animationTimer);
    clearTimeout(quizFeedbackTimer);
    for (const timer of disconnectTimers.values()) clearTimeout(timer);
    disconnectTimers.clear();
  }
  function endGame(id, request) {
    if (closed || state.finished || id !== state.hostId || request?.gameId !== state.id) {
      return { ok: false, error: 'Only the host can end the active race.' };
    }
    clearTimeout(animationTimer);
    clearTimeout(quizFeedbackTimer);
    state.pendingQuiz = null;
    state.pendingQuizPrivate = null;
    state.quizFeedback = null;
    for (const timer of disconnectTimers.values()) clearTimeout(timer);
    disconnectTimers.clear();
    state.finished = true;
    state.endReason = state.ranking.length === 0 ? 'ended-early' : 'ended-by-host';
    state.phase = 'ended';
    state.currentPlayerId = null;
    state.currentSeat = null;
    broadcast();
    return { ok: true };
  }
  function restart() {
    const connections = new Map(state.players.map(p => [p.id, p.connected]));
    close();
    closed = false;
    clearTimeout(quizFeedbackTimer);
    questionHistory = [];
    quizSequence = 0;
    state = initialState();
    state.players.forEach(p => { p.connected = connections.get(p.id) === true; });
    const first = state.players.find(p => p.connected);
    state.currentPlayerId = first?.id ?? null;
    state.currentSeat = first?.seat ?? null;
    state.phase = first ? 'ready' : 'waiting';
    broadcast();
    return state.id;
  }
  return { snapshot, throwFor, answerQuiz, endGame, setConnected, close, restart };
}

module.exports = { createHorseGame };
