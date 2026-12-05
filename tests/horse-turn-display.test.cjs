const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeRenderer(source, display, { current = 0, localActingIndex = null, multiplayer = false } = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, disabled: false, textContent: '', className: '', style: {}, children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; }
    });
    return elements.get(id);
  };
  const racers = [0, 1].map(() => ({ outline: { visible: false }, mesh: { children: [{ material: { emissive: { setHex() {} } } }] } }));
  const controlsStart = source.indexOf('function networkTurnPlayerId(');
  const controlsEnd = source.indexOf('\nasync function applyHorseState', controlsStart);
  const updateStart = source.indexOf('function update(){', source.indexOf('function makeBoard('));
  const updateEnd = source.indexOf('\nfunction start()', updateStart);
  const context = {
    networkTurnDisplay: display, latestNetworkControls: null,
    raceReady: true, multiplayerMode: multiplayer, current, localActingIndex,
    active: true, ranking: [], length: 20, racers, palette: ['red', 'yellow'],
    moveMotion: null, turnMotion: null,
    finishTitle: place => `Байр ${place}`, horseProgressLabel: () => 'Замд',
    $: element,
    document: {
      createElement: () => ({ style: {}, children: [], append(...children) { this.children.push(...children); } }),
      createTextNode: textContent => ({ textContent })
    }
  };
  const chunks = [];
  if (controlsStart >= 0 && controlsEnd > controlsStart) chunks.push(source.slice(controlsStart, controlsEnd));
  if (!multiplayer && updateStart >= 0 && updateEnd > updateStart) chunks.push(source.slice(updateStart, updateEnd));
  vm.createContext(context);
  vm.runInContext(chunks.join('\n'), context);
  return { context, element, racers };
}

test('horse HUD keeps the throwing player active until the matching animation ends', async () => {
  const { createHorseTurnDisplay } = await import('../horse-turn-display.mjs');
  const display = createHorseTurnDisplay();
  const throwing = {
    id: 'race-1', phase: 'animating', currentPlayerId: 'player-1',
    lastThrow: { sequence: 8, playerId: 'player-1' }, players: [{ id: 'player-1' }, { id: 'player-2' }]
  };
  const nextTurnArrived = {
    ...throwing, phase: 'ready', currentPlayerId: 'player-2',
    lastThrow: throwing.lastThrow
  };

  display.begin(throwing);
  assert.equal(display.playerId(throwing), 'player-1');
  assert.equal(display.playerId(nextTurnArrived), 'player-1');
  assert.equal(display.isAnimating(nextTurnArrived), true);
  assert.equal(display.finish('race-1', 7), false, 'a stale animation cannot release the active turn');
  assert.equal(display.playerId(nextTurnArrived), 'player-1');
  assert.equal(display.finish('race-1', 8), true);
  assert.equal(display.playerId(nextTurnArrived), 'player-2');
  assert.equal(display.isAnimating(nextTurnArrived), false);
});

test('race UI binds the thrower to the HUD and horse outline through the entire network animation', () => {
  const source = fs.readFileSync(path.join(__dirname, '../race.js'), 'utf8');
  const render = source.slice(source.indexOf('function renderNetworkControls('), source.indexOf('\nasync function applyHorseState'));
  const apply = source.slice(source.indexOf('async function applyHorseState'), source.indexOf('\nfunction surface('));
  assert.match(render, /networkTurnPlayerId\(state\)/);
  assert.match(source, /function networkTurnPlayerId\(state\)[\s\S]*?moveMotion\?\.horse\?\?turnMotion\?\.horse/);
  assert.match(render, /p\.id===turnPlayerId/);
  assert.match(apply, /networkTurnDisplay\.begin\(state\)[\s\S]*?await animateThrow\(last\.faces\)[\s\S]*?await animateHorse\(racers\[actor\],last,signal\)[\s\S]*?networkTurnDisplay\.finish\(state\.id,last\.sequence\)/);
});

test('two sequential correct-answer throws keep each actor on the multiplayer HUD from animation start through finish', async () => {
  const { createHorseTurnDisplay } = await import('../horse-turn-display.mjs');
  const display = createHorseTurnDisplay();
  const source = fs.readFileSync(path.join(__dirname, '../race.js'), 'utf8');
  const { context, element, racers } = makeRenderer(source, display, { multiplayer: true });
  const player = (id, seat) => ({ id, seat, name: `Тоглогч ${seat + 1}`, connected: true, position: 1, finished: false });
  const snapshot = (currentPlayerId, sequence, actorId, phase = 'animating') => ({
    id: 'race-1', hostId: 'player-1', currentPlayerId, phase, finished: false,
    players: [player('player-1', 0), player('player-2', 1)], pendingQuiz: null,
    ranking: [], trackLength: 20,
    lastThrow: { sequence, playerId: actorId, faces: [0, 1, 2, 3] }
  });
  const render = state => context.renderNetworkControls({ state, playerId: 'player-1', canThrow: false });
  const assertShown = id => {
    const index = id === 'player-1' ? 0 : 1;
    assert.equal(element('turn').textContent, `Тоглогч ${index + 1} · ${index + 1}-р суудал`);
    assert.match(element('race-scores').children[index].className, /active/);
    assert.equal(racers[index].outline.visible, true);
    assert.equal(racers[1 - index].outline.visible, false);
  };

  for (const [actorId, nextId, sequence] of [['player-1', 'player-2', 1], ['player-2', 'player-1', 2]]) {
    const start = snapshot(actorId, sequence, actorId);
    render(start);
    assertShown(actorId); // authoritative snapshot render, before animation drain begins
    display.begin(start);
    render(start);
    assertShown(actorId); // throw animation start

    const nextSnapshot = snapshot(nextId, sequence, actorId, 'ready');
    context.moveMotion = { horse: racers[actorId === 'player-1' ? 0 : 1] };
    render(nextSnapshot);
    assertShown(actorId); // horse movement, despite the next authoritative turn arriving

    context.moveMotion = null;
    render(nextSnapshot);
    assertShown(actorId); // animation end frame, before lifecycle release
    assert.equal(display.finish('race-1', sequence), true);
    render(nextSnapshot);
    assertShown(nextId); // only after full animation completion
  }
});

test('single-device HUD uses the captured thrower when the current index advances during animation', () => {
  const source = fs.readFileSync(path.join(__dirname, '../race.js'), 'utf8');
  const renderer = makeRenderer(source, null, { current: 1, localActingIndex: 0 });
  renderer.context.update();
  assert.equal(renderer.element('turn').textContent, 'Тоглогч 1');
  assert.match(renderer.element('race-scores').children[0].className, /active/);
  assert.equal(renderer.racers[0].outline.visible, true);
  assert.equal(renderer.racers[1].outline.visible, false);

  renderer.context.localActingIndex = null;
  renderer.context.update();
  assert.equal(renderer.element('turn').textContent, 'Тоглогч 2');
  assert.match(renderer.element('race-scores').children[1].className, /active/);
});

test('horse HUD follows the quiz owner and holds the thrower through a final throw', async () => {
  const { createHorseTurnDisplay } = await import('../horse-turn-display.mjs');
  const display = createHorseTurnDisplay();
  const quizState = { id: 'race-2', currentPlayerId: 'player-2', pendingQuiz: { playerId: 'player-1', answered: false } };
  assert.equal(display.playerId(quizState), 'player-1');

  const finalThrow = {
    id: 'race-2', finished: true, currentPlayerId: null,
    lastThrow: { sequence: 9, playerId: 'player-2' }
  };
  display.begin(finalThrow);
  assert.equal(display.playerId(finalThrow), 'player-2');
  assert.equal(display.isAnimating(finalThrow), true);
  assert.equal(display.finish('race-other', 9), false);
  assert.equal(display.finish('race-2', 9), true);
  assert.equal(display.playerId(finalThrow), null);
});

test('cancelling an animation for reconnect releases its temporary HUD turn', async () => {
  const { createHorseTurnDisplay } = await import('../horse-turn-display.mjs');
  const display = createHorseTurnDisplay();
  const animating = { id: 'race-3', currentPlayerId: 'a', lastThrow: { sequence: 1, playerId: 'a' } };
  const newer = { ...animating, currentPlayerId: 'b' };
  display.begin(animating);
  display.cancel();
  assert.equal(display.playerId(newer), 'b');
  assert.equal(display.isAnimating(newer), false);
});
