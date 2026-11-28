import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownHtml } from '../local/markdown.ts';

test('bare CSV lines become a table', () => {
  const html = markdownHtml('name,role,city\nAda,Engineer,London\nGrace,Admiral,Arlington');
  assert.match(html, /<table class="gb-md-table">/);
  assert.match(html, /<th>name<\/th>/);
  assert.match(html, /<td>Arlington<\/td>/);
});

test('prose with commas stays a paragraph', () => {
  const html = markdownHtml('Hello, world, again.\nThis is not, a table, at all.');
  assert.doesNotMatch(html, /<table/);
});

test('a fenced csv block becomes a table', () => {
  const html = markdownHtml('```csv\na,b\n1,2\n```');
  assert.match(html, /<table class="gb-md-table">/);
  assert.doesNotMatch(html, /gb-md-code/);
});

test('a differently shaped row keeps the raw block', () => {
  const html = markdownHtml('a,b\n1,2\n3,4,5');
  assert.doesNotMatch(html, /<table/);
});

test('a sentence intro above CSV stays prose', () => {
  const html = markdownHtml('The CSV has columns for name, role and city, plus three rows:\nname,role,city\nAda,Engineer,London\nGrace,Admiral,Arlington');
  assert.match(html, /<p>The CSV has columns for name, role and city, plus three rows:<\/p>/);
  assert.match(html, /<th>name<\/th>/);
});
