import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveAnswers } from '../local/answers.ts';

const widget = (id, labels) => ({ id, role: 'other', author: 'bot', text: '', widget: { prompt: 'Pick', options: labels.map(label => ({ label, value: label.toLowerCase() })) } });
const said = (id, text) => ({ id, role: 'bot', author: 'bot', text });

test('derives the single option named after the card', () => {
  const rows = [widget('w', ['Alpha', 'Beta', 'Gamma']), said('s1', 'Got it — Beta it is.')];
  assert.deepEqual(deriveAnswers(rows, {}), { w: 'beta' });
});

test('ignores messages that name several options', () => {
  const rows = [widget('w', ['Queue', 'Steer', 'Auto']), said('s1', 'Options: Queue / Steer / Auto')];
  assert.deepEqual(deriveAnswers(rows, {}), {});
});

test('keeps the last single-option mention and never overrides a stored answer', () => {
  const rows = [widget('w', ['Alpha', 'Beta']), said('s1', 'Using Alpha.'), said('s2', 'Switched to Beta.')];
  assert.deepEqual(deriveAnswers(rows, {}), { w: 'beta' });
  assert.deepEqual(deriveAnswers(rows, { w: 'alpha' }), {});
});

test('does not match an option inside a longer word', () => {
  const rows = [widget('w', ['Auto']), said('s1', 'The automatic process ran.')];
  assert.deepEqual(deriveAnswers(rows, {}), {});
});
