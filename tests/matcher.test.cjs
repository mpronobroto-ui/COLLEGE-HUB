const test = require('node:test');
const assert = require('node:assert/strict');
const matcher = require('../matcher.js');

const papers = [
  { id: 'p1', title: 'Matrix rank and eigenvalue problems', subject: 'Engineering Mathematics', tags: 'matrices, rank, eigenvalues', description: 'Row reduction and determinant methods', ca: 'CA 1', year: '2025' },
  { id: 'p2', title: 'Rank of a matrix', subject: 'Engineering Mathematics', tags: 'rank, matrices, echelon form', description: 'Find matrix rank using row operations', ca: 'CA 2', year: '2026' },
  { id: 'p3', title: 'Conditional statements in C', subject: 'Programming', tags: 'if else, loops, c programming', description: 'Basic program flow', ca: 'CA 1', year: '2026' }
];

test('tokenizer removes common words and normalises plurals', () => {
  assert.deepEqual(matcher.tokenize('The matrices and eigenvalues are important topics'), ['matrix', 'eigenvalue', 'important']);
});

test('matching is subject-aware and returns evidence', () => {
  const result = matcher.analyseSuggestion({ topic: 'Matrix rank', subject: 'Engineering Mathematics', keywords: 'matrices, rank' }, papers);
  assert.equal(result.matchedTerms.includes('rank'), true);
  assert.equal(result.evidence.length, 2);
  assert.equal(result.papersConsidered, 2);
  assert.equal(result.score > 0, true);
});

test('subject filter prevents unrelated papers from inflating match score', () => {
  const result = matcher.analyseSuggestion({ topic: 'loops and conditions', subject: 'Engineering Mathematics', keywords: 'loops, conditions' }, papers);
  assert.equal(result.score, 0);
  assert.equal(result.papersConsidered, 2);
});

test('missing terms are exposed instead of hidden', () => {
  const result = matcher.analyseSuggestion({ topic: 'Matrix rank and Fourier series', subject: 'Engineering Mathematics', keywords: 'matrix, rank, Fourier' }, papers);
  assert.equal(result.missingTerms.includes('fourier'), true);
});

test('topic frequency counts distinct appearances per paper', () => {
  const result = matcher.topicFrequency(papers, 10);
  const rank = result.find(item => item.term === 'rank');
  assert.equal(rank.count, 2);
});

test('empty suggestions or an empty paper library return safe zero results', () => {
  assert.equal(matcher.analyseSuggestion({ topic: 'matrix' }, []).score, 0);
  assert.equal(matcher.analyseSuggestion({ topic: '' }, papers).score, 0);
});
