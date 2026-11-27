import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { dateKey, INTERVALS, isCorrect, nextCard, schedule } from '../src/study.js';
import { readProfile, recordAnswer, saveProfile } from '../src/store.js';

const hour = 3_600_000;

test('answer matching accepts punctuation, case, spacing, contractions, and listed alternatives', () => {
  const answers = ['I take the train', 'I am taking the train'];
  assert.equal(isCorrect('  I’M   taking the train.  ', answers), true);
  assert.equal(isCorrect('I TAKE THE TRAIN!', answers), true);
  assert.equal(isCorrect('I am not taking the train', answers), false);
  assert.equal(isCorrect('I take the plane', answers), false);
  assert.equal(isCorrect('!', answers), false);
});

test('success increases the interval, a miss resets it to one hour, and the schedule has a cap', () => {
  let state = schedule(null, true, 0);
  assert.deepEqual(state, { record: [hour, 1, 1, 1], interval: '1 hour' });
  state = schedule(state.record, true, hour);
  assert.deepEqual(state, { record: [5 * hour, 2, 2, 2], interval: '4 hours' });
  state = schedule(state.record, true, 5 * hour);
  assert.deepEqual(state, { record: [29 * hour, 3, 3, 3], interval: '1 day' });
  state = schedule(state.record, false, 29 * hour);
  assert.deepEqual(state, { record: [30 * hour, 0, 4, 3], interval: '1 hour' });
  assert.equal(schedule(state.record, true).record[1], 1);
  assert.equal(schedule([0, INTERVALS.length, 20, 20], true).record[1], INTERVALS.length);
});

test('an overdue card takes precedence and a future card waits', () => {
  const cards = [{ id: 'fresh' }, { id: 'due' }, { id: 'sooner' }, { id: 'later' }];
  const seen = { due: [60, 1], sooner: [10, 5], later: [500, 7] };
  assert.deepEqual(nextCard(cards, seen, 70), {
    card: cards[2], isReview: true, due: 2, seen: 3, mastered: 1, nextReview: 500,
  });
  assert.equal(nextCard(cards, seen, 0).card, cards[0]);
  assert.equal(nextCard(cards.slice(1), seen, 0).card, undefined);
  assert.equal(nextCard(cards.slice(1), seen, 0).nextReview, 10);
});

test('the saved profile preserves per-language review state and daily aggregates', () => {
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  const now = new Date(2026, 0, 19, 23);
  const profile = readProfile(storage);
  profile.language = 'fr';
  recordAnswer(profile, 'fr', 'fr-w01', schedule(null, true, +now).record, true, now);
  recordAnswer(profile, 'es', 'es-w01', schedule(null, false, +now).record, false, now);
  assert.equal(saveProfile(profile, storage), true);
  const saved = readProfile(storage);
  assert.equal(saved.language, 'fr');
  assert.equal(saved.decks.fr['fr-w01'][1], 1);
  assert.equal(saved.decks.es['es-w01'][1], 0);
  assert.deepEqual(saved.days[dateKey(now)], [2, 1]);
});

test('bundled language packs match the catalog and use unique stable IDs', async () => {
  const read = async (name) => JSON.parse(await readFile(new URL(`../public/decks/${name}.json`, import.meta.url), 'utf8'));
  const catalog = await read('catalog');
  assert.deepEqual(new Set(catalog.map((deck) => deck.code)), new Set(['es', 'fr', 'de', 'it', 'pl', 'pt']));
  const ids = new Set();
  for (const { code, count } of catalog) {
    const deck = await read(code);
    assert.equal(deck.length, count);
    assert.ok(count >= 1000);
    const kinds = new Set();
    for (const { id, prompt, answers, kind } of deck) {
      assert.ok(id && !ids.has(id), `Duplicate card ${id}`);
      assert.ok(prompt.trim() && answers.length && answers.every((answer) => answer.trim()));
      assert.ok(isCorrect(answers[0], answers));
      kinds.add(kind);
      ids.add(id);
    }
    assert.deepEqual(kinds, new Set(['word', 'phrase', 'sentence']));
  }
});
