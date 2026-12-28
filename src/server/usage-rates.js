'use strict';

// Standard USD per million text tokens. GPT-6.3 Astra checked 2026-12-15:
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
// Other GPT models use the 2026-12-06 short-context prices.
// https://developers.openai.com/api/docs/pricing and https://ai.google.dev/gemini-api/docs/pricing
// Rates are ordinary input, cached input, output. Historical usage uses the same reference rates.
const longAstraRates = [16, 0.8, 60];
const apiRates = new Map(Object.entries({
  'gpt-6.3-astra': [8, 0.4, 40],
  'gpt-6.2-astra': [8, 0.4, 40], 'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6-astra': [10, 1, 50], 'gpt-6.1-sol': [2, 0.1, 10],
  'gpt-6.1-terra': [1, 0.05, 5], 'gpt-6-luna': [0.1, 0.01, 0.5],
  'gpt-6-sol': [2, 0.2, 10], 'gpt-5.6-sol': [5, 0.5, 30],
  'gpt-5.6-terra': [2, 0.2, 12], 'gpt-5.6-luna': [0.2, 0.02, 0.5],
  'gemini-4-carbon': [4, 0.2, 20], 'gemini-4-neon': [3, 0.15, 15],
  'gemini-4-argon': [4, 0.2, 20], 'gemini-4-hydrogen': [1.5, 0.075, 7.5],
  'gemini-3.8-flash': [0.75, 0.075, 3.75]
}));
// Antigravity reports one token total for planner + executor. Use the chosen planner's
// standard rate as a reference for that total, with no extra charge for the executor.
// Checked 2026-12-28 against https://antigravity.google/docs/models/ and the Gemini prices
// above. For Argon use the global rate from https://cloud.google.com/model-garden/pricing.
for (const [id, planner] of [
  ['gemini-pro-orchestrator', 'gemini-4-carbon'],
  ['gemini-pro-orchestrator-neon', 'gemini-4-neon'],
  ['gemini-pro-orchestrator-argon', 'gemini-4-argon'],
]) apiRates.set(id, apiRates.get(planner));

// Claude list prices in USD per million tokens. Opus and Sonnet 5.6 checked 2026-12-28,
// earlier models 2026-12-08 (https://platform.claude.com/docs/en/about-claude/pricing): base input,
// 1-hour cache write, cache read, output. Claude Code writes its cache for one hour (2x input): the session totals it reported grew by
// exactly that for consecutive Opus 5.5 turns, and the helper's Haiku runs match it to the last digit. A 5-minute write is 1.25x input
// (used only when the CLI said how many tokens were written that way, `cw5m`). Haiku 5.5 costs more for prompts over 100,000 tokens;
// a turn's sum cannot tell its calls apart, so the lower rate is used.
const claudeRates = {
  'Fable 5.2': [8, 16, 0.2, 40], 'Fable 5.1': [10, 20, 0.25, 50], 'Fable 5': [10, 20, 1, 50],
  'Opus 5.6': [4, 8, 0.2, 20], 'Opus 5.5': [4, 8, 0.2, 20], 'Opus 5': [5, 10, 0.5, 25], 'Opus 4.8': [5, 10, 0.5, 25], 'Opus 4.7': [5, 10, 0.5, 25], 'Opus 4.6': [5, 10, 0.5, 25], 'Opus 4.5': [5, 10, 0.5, 25], 'Opus 4.1': [15, 30, 1.5, 75], 'Opus 4': [15, 30, 1.5, 75],
  'Sonnet 5.6': [2, 4, 0.1, 10], 'Sonnet 5.5': [2, 4, 0.1, 10], 'Sonnet 5': [2, 4, 0.2, 10], 'Sonnet 4.6': [3, 6, 0.3, 15], 'Sonnet 4.5': [3, 6, 0.3, 15], 'Sonnet 4': [3, 6, 0.3, 15],
  'Haiku 5.5': [0.1, 0.2, 0.01, 0.5], 'Haiku 4.5': [1, 2, 0.1, 5],
};

// Validate a complete table before a new generation can serve requests.
function createRates() {
  for (const [size, rows] of [[3, [...apiRates.values(), longAstraRates]], [4, Object.values(claudeRates)]]) {
    if (!rows.length || rows.some(row => !Array.isArray(row) || row.length !== size ||
        !Array.from(row).every(n => Number.isFinite(n) && n >= 0))) throw Error('Invalid usage rates');
  }
  return { apiRates, longAstraRates, claudeRates };
}

module.exports = { createRates };
