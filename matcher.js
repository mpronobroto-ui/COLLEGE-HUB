/*
 * College Hub — transparent CA suggestion matching engine
 * No network requests, external dependencies, or exam-outcome predictions.
 */
(function attachCollegeHubMatcher(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CollegeHubMatcher = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createMatcher() {
  'use strict';

  const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
    'in', 'into', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'their',
    'this', 'to', 'was', 'were', 'what', 'when', 'where', 'which', 'with',
    'your', 'paper', 'question', 'questions', 'unit', 'chapter', 'topic',
    'topics', 'ca', 'assessment', 'previous', 'sample', 'notes', 'note'
  ]);

  function normaliseToken(token) {
    let word = String(token || '').toLowerCase();
    const irregular = { matrices: 'matrix', indices: 'index', vertices: 'vertex', analyses: 'analysis' };
    if (irregular[word]) return irregular[word];
    if (word.length > 5 && word.endsWith('ies')) word = word.slice(0, -3) + 'y';
    else if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
    return word;
  }

  function tokenize(value) {
    const raw = String(value ?? '').toLowerCase().match(/[a-z0-9]+/g) || [];
    return raw
      .map(normaliseToken)
      .filter(word => word.length > 2 && !STOP_WORDS.has(word));
  }

  function unique(values) {
    return [...new Set(values)];
  }

  function analyseSuggestion(suggestion, papers) {
    const input = suggestion || {};
    const allPapers = Array.isArray(papers) ? papers : [];
    const queryTerms = unique(tokenize(`${input.topic || ''} ${input.keywords || ''}`));
    const subject = String(input.subject || '').trim();
    const scopedPapers = subject && subject.toLowerCase() !== 'all subjects'
      ? allPapers.filter(paper => String(paper.subject || '').trim().toLowerCase() === subject.toLowerCase())
      : allPapers;

    if (!queryTerms.length || !scopedPapers.length) {
      return {
        score: 0,
        coveragePct: 0,
        paperCoveragePct: 0,
        queryTerms,
        matchedTerms: [],
        missingTerms: queryTerms,
        evidence: [],
        papersConsidered: scopedPapers.length,
        subjectFilter: subject || 'All subjects'
      };
    }

    const evidence = scopedPapers.map(paper => {
      const titleTerms = new Set(tokenize(paper.title));
      const tagTerms = new Set(tokenize(paper.tags));
      const descriptionTerms = new Set(tokenize(paper.description));
      const matchedTerms = queryTerms.filter(term =>
        titleTerms.has(term) || tagTerms.has(term) || descriptionTerms.has(term)
      );
      const weightedPoints = queryTerms.reduce((sum, term) => {
        if (titleTerms.has(term)) return sum + 1.25;
        if (tagTerms.has(term)) return sum + 1.15;
        if (descriptionTerms.has(term)) return sum + 0.7;
        return sum;
      }, 0);
      const maxPoints = queryTerms.length * 1.25;
      return {
        id: String(paper.id || ''),
        title: String(paper.title || 'Untitled paper'),
        subject: String(paper.subject || ''),
        ca: String(paper.ca || ''),
        year: String(paper.year || ''),
        matchedTerms,
        score: Math.round((weightedPoints / maxPoints) * 100)
      };
    }).filter(item => item.matchedTerms.length > 0)
      .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

    const matchedTerms = queryTerms.filter(term => evidence.some(item => item.matchedTerms.includes(term)));
    const missingTerms = queryTerms.filter(term => !matchedTerms.includes(term));
    const coveragePct = Math.round((matchedTerms.length / queryTerms.length) * 100);
    const paperCoveragePct = Math.round((evidence.length / scopedPapers.length) * 100);
    // 70% rewards breadth of topic coverage; 30% rewards repeat appearance across papers.
    const score = Math.round((coveragePct * 0.7) + (paperCoveragePct * 0.3));

    return {
      score,
      coveragePct,
      paperCoveragePct,
      queryTerms,
      matchedTerms,
      missingTerms,
      evidence,
      papersConsidered: scopedPapers.length,
      subjectFilter: subject || 'All subjects'
    };
  }

  function rankSuggestions(suggestions, papers) {
    return (Array.isArray(suggestions) ? suggestions : [])
      .map(suggestion => ({ ...suggestion, analysis: analyseSuggestion(suggestion, papers) }))
      .sort((a, b) => b.analysis.score - a.analysis.score || String(a.topic || '').localeCompare(String(b.topic || '')));
  }

  function topicFrequency(papers, limit = 12) {
    const counts = new Map();
    (Array.isArray(papers) ? papers : []).forEach(paper => {
      const terms = unique(tokenize(`${paper.title || ''} ${paper.tags || ''}`));
      terms.forEach(term => counts.set(term, (counts.get(term) || 0) + 1));
    });
    return [...counts.entries()]
      .map(([term, count]) => ({ term, count }))
      .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
      .slice(0, Math.max(0, Number(limit) || 0));
  }

  return { tokenize, analyseSuggestion, rankSuggestions, topicFrequency };
});
