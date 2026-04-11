// ============================================================
// fxConverter.js — Currency → Satoshis conversion
//
// Uses CoinGecko free API (no key required).
// Caches the BTC price for 60 seconds to avoid hammering the API.
// ============================================================

const axios = require('axios');

// ── Rate cache ────────────────────────────────────────────────
let rateCache = null;        // { usd, inr, eur, gbp, jpy, fetchedAt }
const CACHE_TTL_MS = 60_000; // 60 seconds

/**
 * Fetch the current BTC price in multiple fiat currencies.
 * Returns cached data if it's still fresh.
 *
 * @returns {Promise<{ usd: number, inr: number, eur: number, gbp: number, jpy: number }>}
 */
async function getBTCRates() {
  // Return cached rate if it's still fresh
  if (rateCache && (Date.now() - rateCache.fetchedAt) < CACHE_TTL_MS) {
    console.log('[FX] Using cached BTC rates (age:', Math.round((Date.now() - rateCache.fetchedAt) / 1000), 's)');
    return rateCache;
  }

  console.log('[FX] Fetching fresh BTC rates from CoinGecko...');
  try {
    const response = await axios.get(
      'https://api.coingecko.com/api/v3/simple/price',
      {
        params: {
          ids: 'bitcoin',
          vs_currencies: 'usd,inr,eur,gbp,jpy',
        },
        timeout: 5000, // 5s timeout — don't block on slow API
      }
    );

    const prices = response.data.bitcoin;
    rateCache = {
      usd: prices.usd,
      inr: prices.inr,
      eur: prices.eur,
      gbp: prices.gbp,
      jpy: prices.jpy,
      fetchedAt: Date.now(),
    };

    console.log('[FX] BTC rates:', rateCache);
    return rateCache;

  } catch (err) {
    console.error('[FX] CoinGecko error:', err.message);

    // If we have stale cache, use it rather than failing hard
    if (rateCache) {
      console.warn('[FX] Using stale cached rates (CoinGecko unavailable)');
      return rateCache;
    }

    // Last resort: hardcoded fallback so demo never breaks
    console.warn('[FX] Using hardcoded fallback rates (BTC ≈ $65,000)');
    return { usd: 65000, inr: 5400000, eur: 60000, gbp: 51000, jpy: 9700000, fetchedAt: Date.now() };
  }
}

/**
 * Convert any supported currency amount to satoshis.
 *
 * 1 BTC = 100,000,000 sats
 * sats = amount × (1 / btcPriceInCurrency) × 100,000,000
 *
 * @param {number} amount
 * @param {string} currency  'USD' | 'INR' | 'EUR' | 'GBP' | 'JPY' | 'SATS' | 'BTC'
 * @returns {Promise<{ sats: number, originalAmount: number, originalCurrency: string, rate: number | null }>}
 */
async function convertToSats(amount, currency) {
  const curr = currency.toUpperCase();
  console.log(`[FX] Converting ${amount} ${curr} → sats`);

  // SATS → already in satoshis
  if (curr === 'SATS' || curr === 'SAT') {
    return {
      sats: Math.round(amount),
      originalAmount: amount,
      originalCurrency: 'SATS',
      rate: null,
    };
  }

  // BTC → multiply by 1e8
  if (curr === 'BTC') {
    return {
      sats: Math.round(amount * 100_000_000),
      originalAmount: amount,
      originalCurrency: 'BTC',
      rate: 100_000_000,
    };
  }

  // Fiat → fetch BTC rate and convert
  const fiatKey = curr.toLowerCase(); // 'usd', 'inr', etc.
  const rates = await getBTCRates();

  if (!rates[fiatKey]) {
    throw new Error(`Unsupported currency: ${curr}. Supported: USD, INR, EUR, GBP, JPY, SATS, BTC`);
  }

  const btcPriceInFiat = rates[fiatKey];
  // How many BTC does `amount` fiat buy?
  const btcAmount = amount / btcPriceInFiat;
  // Convert BTC to sats
  const sats = Math.round(btcAmount * 100_000_000);

  console.log(`[FX] ${amount} ${curr} = ${btcAmount.toFixed(8)} BTC = ${sats} sats (rate: 1 BTC = ${btcPriceInFiat} ${curr})`);

  return {
    sats,
    originalAmount: amount,
    originalCurrency: curr,
    rate: btcPriceInFiat,
  };
}

/**
 * Format a sats amount for human-readable TTS.
 * e.g. 1500 → "1,500 satoshis"
 */
function formatSats(sats) {
  return `${sats.toLocaleString()} satoshi${sats !== 1 ? 's' : ''}`;
}

module.exports = { convertToSats, getBTCRates, formatSats };
