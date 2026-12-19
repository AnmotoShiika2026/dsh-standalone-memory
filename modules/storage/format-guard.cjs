'use strict';

// This build understands only generation 0 and does not stamp a newer one.
// Generation 0 still runs the normal authorization and initialization gates.
// Any higher value is unknown and must not be rewritten or downgraded.
const FORMAT_GENERATION = 0;

function status(state, reason, generation) {
  return Object.freeze({
    state,
    reason,
    generation: Number.isSafeInteger(generation) && generation >= 0 ? generation : null,
    supported: FORMAT_GENERATION,
  });
}

function classifyFormat(db) {
  let generation;
  try {
    generation = db.prepare('PRAGMA user_version').get()?.user_version;
  } catch {
    return status('unverified', 'unreadable', null);
  }
  if (!Number.isSafeInteger(generation) || generation < 0) return status('unverified', 'invalid', null);
  if (generation === FORMAT_GENERATION) return status('current', 'none', generation);
  return status('future', 'future', generation);
}

// Read-only classification. This never executes DDL, writes a pragma, or opens
// a database; callers retain their existing authorization checks.
function assertSupportedFormat(db) {
  const found = classifyFormat(db);
  if (found.state !== 'current') {
    const error = new Error(found.state === 'future' ? 'Unknown future storage format' : 'Unverified storage format');
    error.code = 'storage_format_' + found.state;
    throw error;
  }
  return found;
}

module.exports = { FORMAT_GENERATION, classifyFormat, assertSupportedFormat };
