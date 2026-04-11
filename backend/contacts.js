// ============================================================
// contacts.js — Voice-registered contacts store
//
// Persists to contacts.json (flat JSON file).
// Provides fuzzy matching so mishears like "Priyah" still find "Priya".
// ============================================================

const fs   = require('fs');
const path = require('path');

const CONTACTS_FILE = path.join(__dirname, 'contacts.json');

// ── File helpers ──────────────────────────────────────────────

/**
 * Load all contacts from disk.
 * Returns an object: { "priya": "priya@legend.lnbits.com", ... }
 */
function loadContacts() {
  try {
    if (!fs.existsSync(CONTACTS_FILE)) return {};
    const raw = fs.readFileSync(CONTACTS_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('[Contacts] Failed to load contacts.json:', err.message);
    return {};
  }
}

/**
 * Persist the contacts object to disk.
 */
function saveContactsToDisk(contacts) {
  try {
    fs.writeFileSync(CONTACTS_FILE, JSON.stringify(contacts, null, 2), 'utf8');
    console.log('[Contacts] Saved contacts.json');
  } catch (err) {
    console.error('[Contacts] Failed to write contacts.json:', err.message);
    throw err;
  }
}

// ── Levenshtein distance (inline, no library) ─────────────────
/**
 * Compute the Levenshtein edit distance between two strings.
 * Used for fuzzy contact name matching.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  // Create a 2D DP table (m+1) × (n+1)
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1]; // characters match — no edit needed
      } else {
        dp[i][j] = 1 + Math.min(
          dp[i - 1][j],     // delete from a
          dp[i][j - 1],     // insert into a
          dp[i - 1][j - 1]  // substitute
        );
      }
    }
  }
  return dp[m][n];
}

// ── Public API ────────────────────────────────────────────────

/**
 * Save (or update) a contact.
 *
 * @param {string} name              e.g. "priya"
 * @param {string} lightningAddress  e.g. "priya@legend.lnbits.com"
 * @returns {{ success: boolean, name: string, lightningAddress: string }}
 */
function saveContact(name, lightningAddress) {
  const key = name.toLowerCase().trim();
  if (!key) throw new Error('Contact name cannot be empty');
  if (!lightningAddress.includes('@')) throw new Error('Invalid Lightning Address format (expected user@domain)');

  const contacts = loadContacts();
  contacts[key] = lightningAddress.trim();
  saveContactsToDisk(contacts);

  console.log(`[Contacts] Saved: ${key} → ${lightningAddress}`);
  return { success: true, name: key, lightningAddress };
}

/**
 * Exact lookup by name. Returns null if not found.
 *
 * @param {string} name
 * @returns {string | null}  Lightning Address or null
 */
function lookupContact(name) {
  const contacts = loadContacts();
  const key = name.toLowerCase().trim();
  return contacts[key] || null;
}

/**
 * Fuzzy match — finds the best matching contact name for a
 * potentially mis-heard name. Uses Levenshtein distance.
 *
 * Returns null if no contact is close enough (threshold: 3 edits
 * OR >50% of the shorter string's length).
 *
 * @param {string} spokenName  What Whisper heard
 * @returns {{ name: string, lightningAddress: string, distance: number } | null}
 */
function fuzzyMatch(spokenName) {
  const contacts = loadContacts();
  const query = spokenName.toLowerCase().trim();

  // First try exact match
  if (contacts[query]) {
    return { name: query, lightningAddress: contacts[query], distance: 0 };
  }

  const keys = Object.keys(contacts);
  if (keys.length === 0) return null;

  // Find closest contact by edit distance
  let best = null;
  let bestDist = Infinity;

  for (const key of keys) {
    const dist = levenshtein(query, key);
    if (dist < bestDist) {
      bestDist = dist;
      best = key;
    }
  }

  // Reject if too different:
  //   - More than 3 edits, AND
  //   - Edit distance > 50% of the shorter name
  const shorter = Math.min(query.length, best.length);
  const tooFar  = bestDist > 3 || bestDist > shorter * 0.5;

  if (tooFar) {
    console.log(`[Contacts] No close match for "${query}" (best: "${best}", dist: ${bestDist})`);
    return null;
  }

  console.log(`[Contacts] Fuzzy match: "${query}" → "${best}" (dist: ${bestDist})`);
  return { name: best, lightningAddress: contacts[best], distance: bestDist };
}

/**
 * Get all contacts.
 * @returns {object}  { name: lightningAddress, ... }
 */
function getAllContacts() {
  return loadContacts();
}

/**
 * Delete a contact by name.
 * @param {string} name
 * @returns {boolean}  true if deleted, false if not found
 */
function deleteContact(name) {
  const key = name.toLowerCase().trim();
  const contacts = loadContacts();
  if (!contacts[key]) return false;
  delete contacts[key];
  saveContactsToDisk(contacts);
  console.log(`[Contacts] Deleted: ${key}`);
  return true;
}

// Seed some demo contacts on first run if file doesn't exist
function seedDemoContacts() {
  if (!fs.existsSync(CONTACTS_FILE)) {
    console.log('[Contacts] Seeding demo contacts...');
    const domain = process.env.LNBITS_DOMAIN || 'legend.lnbits.com';
    saveContact('priya',  `priya@${domain}`);
    saveContact('mom',    `mom@${domain}`);
    saveContact('rahul',  `rahul@${domain}`);
    saveContact('coffee', `coffee@${domain}`);
  }
}

// Auto-seed on module load
seedDemoContacts();

module.exports = {
  saveContact,
  lookupContact,
  fuzzyMatch,
  getAllContacts,
  deleteContact,
  levenshtein, // exported for testing
};
