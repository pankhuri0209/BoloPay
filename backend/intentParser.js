// ============================================================
// intentParser.js — Parse payment intent from transcribed text
//
// Strategy:
//   1. Try multilingual regex patterns (fast, free)
//   2. If regex fails → fallback to GPT-4o (accurate, costs $0.001)
//
// Returns: { recipient, amount, currency, rawText, confidence }
// ============================================================

const OpenAI = require('openai');

// Lazy init — only create client when actually calling GPT-4o
let _openai = null;
function getClient() {
  if (!_openai) {
    _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _openai;
}

// ── Currency aliases ──────────────────────────────────────────
// Maps spoken words → canonical ISO codes
const CURRENCY_ALIASES = {
  // Satoshi variants
  sat: 'SATS', sats: 'SATS', satoshi: 'SATS', satoshis: 'SATS',
  satoshi: 'SATS', 'सतोशी': 'SATS',
  // Bitcoin
  btc: 'BTC', bitcoin: 'BTC', bitcoins: 'BTC',
  // Fiat
  dollar: 'USD', dollars: 'USD', usd: 'USD', '$': 'USD',
  rupee: 'INR', rupees: 'INR', inr: 'INR', rs: 'INR',
  'रुपये': 'INR', 'रुपए': 'INR',
  euro: 'EUR', euros: 'EUR', eur: 'EUR',
  pound: 'GBP', pounds: 'GBP', gbp: 'GBP',
  yen: 'JPY', jpy: 'JPY',
};

/**
 * Normalise a currency string to its canonical code.
 * @param {string} raw
 * @returns {string}
 */
function normaliseCurrency(raw) {
  if (!raw) return 'SATS';
  const lower = raw.toLowerCase().trim();
  return CURRENCY_ALIASES[lower] || raw.toUpperCase();
}

// ── Regex Patterns ────────────────────────────────────────────
// Each pattern must capture groups: recipient, amount, currency
// All patterns are case-insensitive.

const PATTERNS = [
  // English: "send priya 500 satoshis" / "send 500 sats to priya"
  {
    name: 'en_send_name_amount',
    re: /(?:send|pay)\s+([a-z\u0900-\u097F]+)\s+([\d,]+(?:\.\d+)?)\s*([a-z\u0900-\u097F]+)?/i,
    groups: { recipient: 1, amount: 2, currency: 3 },
  },
  {
    name: 'en_send_amount_to_name',
    re: /(?:send|pay|transfer)\s+([\d,]+(?:\.\d+)?)\s*([a-z\u0900-\u097F]+)?\s+(?:to|for)\s+([a-z\u0900-\u097F\s]+)/i,
    groups: { amount: 1, currency: 2, recipient: 3 },
  },
  // English: "priya 500 sats" (shorthand)
  {
    name: 'en_name_amount',
    re: /^([a-z\u0900-\u097F]+)\s+([\d,]+(?:\.\d+)?)\s*([a-z\u0900-\u097F]+)?$/i,
    groups: { recipient: 1, amount: 2, currency: 3 },
  },

  // Hindi: "priya ko 500 satoshi bhejo"
  {
    name: 'hi_name_ko_amount_bhejo',
    re: /([a-z\u0900-\u097F]+)\s+(?:ko|कों?)\s+([\d,]+(?:\.\d+)?)\s*([a-z\u0900-\u097F]+)?\s*(?:bhejo|bhej|भेजो|दो|do)?/i,
    groups: { recipient: 1, amount: 2, currency: 3 },
  },
  // Hindi: "500 satoshi priya ko"
  {
    name: 'hi_amount_name_ko',
    re: /([\d,]+(?:\.\d+)?)\s*([a-z\u0900-\u097F]+)?\s+([a-z\u0900-\u097F]+)\s+(?:ko|कों?)/i,
    groups: { amount: 1, currency: 2, recipient: 3 },
  },
];

/**
 * Try all regex patterns against the transcribed text.
 *
 * @param {string} text
 * @returns {{ recipient: string, amount: number, currency: string,
 *             rawText: string, confidence: 'high'|'low' } | null}
 */
function regexParse(text) {
  const cleaned = text.trim();

  for (const { name, re, groups } of PATTERNS) {
    const match = cleaned.match(re);
    if (!match) continue;

    const rawRecipient = (match[groups.recipient] || '').trim();
    const rawAmount    = (match[groups.amount]    || '').replace(/,/g, '').trim();
    const rawCurrency  = (match[groups.currency]  || '').trim();

    // Skip if we couldn't extract a meaningful amount or recipient
    if (!rawAmount || !rawRecipient || isNaN(parseFloat(rawAmount))) continue;

    const result = {
      recipient: rawRecipient.toLowerCase(),
      amount: parseFloat(rawAmount),
      currency: normaliseCurrency(rawCurrency || 'SATS'),
      rawText: text,
      confidence: 'high',
      _pattern: name, // debug info
    };

    console.log(`[IntentParser] Regex match (${name}):`, result);
    return result;
  }

  return null; // no pattern matched
}

/**
 * GPT-4o fallback — used when regex fails.
 * Sends the raw transcript to the model and parses JSON back.
 *
 * @param {string} text
 * @param {string} language  ISO 639-1 code detected by Whisper
 * @returns {Promise<{ recipient, amount, currency, rawText, confidence }>}
 */
async function gptParse(text, language = 'en') {
  console.log('[IntentParser] Falling back to GPT-4o for:', text);

  const systemPrompt = `You are a payment intent extractor for a Bitcoin Lightning payment app.
Extract the payment details from the user's voice command.
Return ONLY valid JSON in this exact format:
{"recipient": "<name>", "amount": <number>, "currency": "<ISO_CODE>"}

Currency codes: SATS (satoshis), BTC, USD, INR, EUR, GBP, JPY
If currency is not mentioned, default to SATS.
If you cannot determine recipient or amount, return {"error": "unclear"}.`;

  const userPrompt = `Voice command (language: ${language}): "${text}"`;

  try {
    const response = await getClient().chat.completions.create({
      model: 'gpt-4o',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0,       // deterministic extraction
      max_tokens: 100,
    });

    const raw = response.choices[0].message.content;
    console.log('[IntentParser] GPT-4o raw response:', raw);
    const parsed = JSON.parse(raw);

    if (parsed.error || !parsed.recipient || !parsed.amount) {
      throw new Error(`GPT-4o could not extract intent: ${raw}`);
    }

    return {
      recipient: parsed.recipient.toLowerCase(),
      amount: parseFloat(parsed.amount),
      currency: normaliseCurrency(parsed.currency || 'SATS'),
      rawText: text,
      confidence: 'low', // GPT fallback = lower confidence flag
    };
  } catch (err) {
    console.error('[IntentParser] GPT-4o error:', err.message);
    throw new Error(`Intent parsing failed: ${err.message}`);
  }
}

/**
 * Main entry point — parse text into structured payment intent.
 *
 * @param {string} text      Transcribed voice command
 * @param {string} language  Detected language code from Whisper
 * @returns {Promise<{ recipient, amount, currency, rawText, confidence }>}
 */
async function parseIntent(text, language = 'en') {
  console.log(`[IntentParser] Parsing: "${text}" (lang: ${language})`);

  // 1. Try fast regex first
  const regexResult = regexParse(text);
  if (regexResult) return regexResult;

  // 2. Regex failed — try GPT-4o if key is available
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'your_key_here') {
    return await gptParse(text, language);
  }

  // 3. No API key in mock mode — return a helpful error
  throw new Error(
    `Could not parse payment command. Try: "Send [name] [amount] sats" or "[name] ko [amount] satoshi bhejo"`
  );
}

module.exports = { parseIntent, normaliseCurrency };
