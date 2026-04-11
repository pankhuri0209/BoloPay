// ============================================================
// lnbits.js — LNbits REST API wrapper
//
// All functions work against any LNbits instance
// (legend.lnbits.com, Voltage, self-hosted, MutinyNet).
//
// MOCK MODE: if MOCK_PAYMENTS=true in .env, all payment
// functions simulate success with a 2-second delay — perfect
// for hackathon demos without a funded wallet.
// ============================================================

const axios = require('axios');

const LNBITS_URL   = process.env.LNBITS_URL   || 'https://legend.lnbits.com';
const MOCK_PAYMENTS = process.env.MOCK_PAYMENTS === 'true';

console.log(`[LNbits] Base URL: ${LNBITS_URL} | Mock mode: ${MOCK_PAYMENTS}`);

// ── Axios instance with base URL ──────────────────────────────
const lnbitsClient = axios.create({
  baseURL: LNBITS_URL,
  timeout: 15_000,
  headers: { 'Content-Type': 'application/json' },
});

// ── Mock helpers ──────────────────────────────────────────────
function mockDelay(ms = 2000) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomHex(bytes = 32) {
  return Array.from({ length: bytes }, () =>
    Math.floor(Math.random() * 256).toString(16).padStart(2, '0')
  ).join('');
}

// ── Wallet Management ─────────────────────────────────────────

/**
 * Create a new LNbits user + wallet.
 * Uses the LNbits User Manager extension.
 *
 * @param {string} username
 * @returns {Promise<{ userId, walletId, adminKey, invoiceKey }>}
 */
async function createWallet(username) {
  console.log(`[LNbits] Creating wallet for: ${username}`);

  if (MOCK_PAYMENTS) {
    await mockDelay(500);
    return {
      userId:     randomHex(16),
      walletId:   randomHex(16),
      adminKey:   randomHex(32),
      invoiceKey: randomHex(32),
    };
  }

  try {
    const response = await lnbitsClient.post(
      '/usermanager/api/v1/users',
      {
        user_name: username,
        wallet_name: `${username}_bolopay`,
        // Admin key from env — required to create users via User Manager
        admin_id: process.env.LNBITS_ADMIN_KEY,
      },
      { headers: { 'X-Api-Key': process.env.LNBITS_ADMIN_KEY } }
    );

    const { id: userId, wallets } = response.data;
    const wallet = wallets[0];

    return {
      userId,
      walletId:   wallet.id,
      adminKey:   wallet.adminkey,
      invoiceKey: wallet.inkey,
    };
  } catch (err) {
    console.error('[LNbits] createWallet error:', err.response?.data || err.message);
    throw new Error(`Failed to create wallet: ${err.message}`);
  }
}

/**
 * Get wallet balance.
 *
 * @param {string} adminKey  Wallet admin key
 * @returns {Promise<{ msats: number, sats: number }>}
 */
async function getBalance(adminKey) {
  console.log('[LNbits] Fetching balance...');

  if (MOCK_PAYMENTS) {
    await mockDelay(200);
    return { msats: 1_000_000_000, sats: 1_000_000 }; // mock: 1M sats
  }

  try {
    const response = await lnbitsClient.get('/api/v1/wallet', {
      headers: { 'X-Api-Key': adminKey },
    });

    const msats = response.data.balance;
    return { msats, sats: Math.floor(msats / 1000) };

  } catch (err) {
    console.error('[LNbits] getBalance error:', err.response?.data || err.message);
    throw new Error(`Failed to get balance: ${err.message}`);
  }
}

/**
 * Create a Lightning invoice (BOLT11).
 *
 * @param {string} invoiceKey  Wallet invoice key (read-only)
 * @param {number} amountSats  Amount in satoshis
 * @param {string} memo        Payment memo/description
 * @returns {Promise<{ paymentRequest: string, paymentHash: string }>}
 */
async function createInvoice(invoiceKey, amountSats, memo = 'BoloPay payment') {
  console.log(`[LNbits] Creating invoice: ${amountSats} sats — "${memo}"`);

  if (MOCK_PAYMENTS) {
    await mockDelay(300);
    const hash = randomHex(32);
    return {
      paymentRequest: `lnbc${amountSats}u1mock${randomHex(16)}`,
      paymentHash: hash,
    };
  }

  try {
    const response = await lnbitsClient.post(
      '/api/v1/payments',
      {
        out: false,          // false = create invoice (incoming)
        amount: amountSats,
        memo,
      },
      { headers: { 'X-Api-Key': invoiceKey } }
    );

    return {
      paymentRequest: response.data.payment_request,
      paymentHash:    response.data.payment_hash,
    };

  } catch (err) {
    console.error('[LNbits] createInvoice error:', err.response?.data || err.message);
    throw new Error(`Failed to create invoice: ${err.message}`);
  }
}

/**
 * Pay a BOLT11 invoice.
 *
 * @param {string} adminKey        Sender's wallet admin key
 * @param {string} paymentRequest  BOLT11 payment request string
 * @returns {Promise<{ paymentHash: string, status: 'success'|'failed' }>}
 */
async function payInvoice(adminKey, paymentRequest) {
  console.log('[LNbits] Paying invoice:', paymentRequest.slice(0, 40) + '...');

  if (MOCK_PAYMENTS) {
    await mockDelay(2000); // simulate network round-trip
    return { paymentHash: randomHex(32), status: 'success' };
  }

  try {
    const response = await lnbitsClient.post(
      '/api/v1/payments',
      {
        out: true,           // true = outgoing payment
        bolt11: paymentRequest,
      },
      { headers: { 'X-Api-Key': adminKey } }
    );

    return {
      paymentHash: response.data.payment_hash,
      status: 'success',
    };

  } catch (err) {
    console.error('[LNbits] payInvoice error:', err.response?.data || err.message);
    throw new Error(`Payment failed: ${err.response?.data?.detail || err.message}`);
  }
}

/**
 * Get the Lightning Address for a username on this LNbits instance.
 * Format: username@domain
 *
 * @param {string} username
 * @returns {string}
 */
function getLightningAddress(username) {
  const domain = process.env.LNBITS_DOMAIN || new URL(LNBITS_URL).hostname;
  return `${username}@${domain}`;
}

/**
 * Pay a Lightning Address (LNURL-pay flow):
 *   1. Resolve the LNURL metadata from /.well-known/lnurlp/<username>
 *   2. Fetch a BOLT11 invoice for the requested amount
 *   3. Pay the invoice
 *
 * @param {string} adminKey           Sender's admin key
 * @param {string} lightningAddress   e.g. "priya@legend.lnbits.com"
 * @param {number} sats               Amount in satoshis
 * @returns {Promise<{ paymentHash: string, status: string }>}
 */
async function payLightningAddress(adminKey, lightningAddress, sats) {
  console.log(`[LNbits] Paying Lightning Address: ${lightningAddress} — ${sats} sats`);

  if (MOCK_PAYMENTS) {
    await mockDelay(2000);
    return { paymentHash: randomHex(32), status: 'success' };
  }

  try {
    // Step 1: Parse the Lightning Address → LNURL metadata URL
    const [username, domain] = lightningAddress.split('@');
    if (!username || !domain) throw new Error(`Invalid Lightning Address: ${lightningAddress}`);

    const metaUrl = `https://${domain}/.well-known/lnurlp/${username}`;
    console.log(`[LNbits] LNURL metadata URL: ${metaUrl}`);

    const metaResponse = await axios.get(metaUrl, { timeout: 10_000 });
    const lnurlData = metaResponse.data;

    if (lnurlData.status === 'ERROR') {
      throw new Error(`LNURL error: ${lnurlData.reason}`);
    }

    // Step 2: Request a BOLT11 invoice for the desired amount
    const msats = sats * 1000;

    if (msats < lnurlData.minSendable || msats > lnurlData.maxSendable) {
      throw new Error(
        `Amount out of range: ${sats} sats. ` +
        `Min: ${lnurlData.minSendable / 1000} sats, ` +
        `Max: ${lnurlData.maxSendable / 1000} sats`
      );
    }

    const callbackUrl = `${lnurlData.callback}?amount=${msats}`;
    console.log(`[LNbits] Fetching invoice from callback: ${callbackUrl}`);

    const invoiceResponse = await axios.get(callbackUrl, { timeout: 10_000 });
    const { pr: paymentRequest } = invoiceResponse.data;

    if (!paymentRequest) throw new Error('No payment request returned from LNURL callback');

    // Step 3: Pay the invoice
    return await payInvoice(adminKey, paymentRequest);

  } catch (err) {
    console.error('[LNbits] payLightningAddress error:', err.message);
    throw new Error(`Lightning Address payment failed: ${err.message}`);
  }
}

/**
 * Check the status of a payment by its hash.
 *
 * @param {string} adminKey
 * @param {string} paymentHash
 * @returns {Promise<{ paid: boolean, details: object }>}
 */
async function checkPaymentStatus(adminKey, paymentHash) {
  if (MOCK_PAYMENTS) {
    return { paid: true, details: { status: 'success' } };
  }

  try {
    const response = await lnbitsClient.get(
      `/api/v1/payments/${paymentHash}`,
      { headers: { 'X-Api-Key': adminKey } }
    );

    return {
      paid: response.data.paid,
      details: response.data,
    };
  } catch (err) {
    console.error('[LNbits] checkPaymentStatus error:', err.message);
    throw new Error(`Status check failed: ${err.message}`);
  }
}

module.exports = {
  createWallet,
  getBalance,
  createInvoice,
  payInvoice,
  getLightningAddress,
  payLightningAddress,
  checkPaymentStatus,
};
