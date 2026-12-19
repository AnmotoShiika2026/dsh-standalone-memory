'use strict';
const {createHash} = require('node:crypto');
const {classifyFormat} = require('./format-guard.cjs');

// Reference definitions: initialized generation 0 at 76ef5be, not a new on-disk
// stamp. Each revision identifies a set of DDL definitions, NOT data validity.
// SHA-256 over JSON of [name,type,sql] rows in binary name order, LF only.
// Never learn expected definitions from the database being opened.
const contracts = {
  structure: {
    revision: 1, digest: 'b042edaaf389d040ebb8f5de973a4d367af998612b563c5c0404d8efc592bfcd',
    names: `
    mem
    `,
  },
  evidence: {
    revision: 1, digest: 'bfb29c66d57bef0fad9a8e1973eafb02b679529e4a63595c1da16536a7e5d45b',
    names: `
    archive archive_non_source_clean archive_non_source_v1 history_native_delete_v1
    history_native_move_v1 history_native_v1 history_permit_v2 import_reference_v1
    `,
  },
  revocation: {
    revision: 1, digest: 'd16157463ae8af4ef43d7b178e881a772cd7767f37758e85602635150e6e8fcd',
    names: `
    archive_model_hold archive_model_hold_clean archive_reply_fence archive_setting archive_veto
    curated_denied_v1 curated_floor_update_v1 curated_floor_v1 curated_hide_v1
    curated_policy_epoch_v1 curated_unseal_deleted_v1 dispute_independent_hold dispute_owned_hold
    dispute_project_v1 dispute_release_v1 history_denied history_floor history_gap_v1
    history_resolved history_stop_v1 import_reference_cut_v1 mem_auto_hold mem_consent_v2
    mem_sealed_v1 mem_search_only mem_visible_v2 mem_visible_v3
    `,
  },
  isolation: {
    revision: 1, digest: '60890f18e2357a2b9e98d766512b1666b8d4f92449521fad8b2eac2777550776',
    names: `
    import_reference_isolate_v1 isolated_session_v1 session_domains shared_source_cut_v1
    `,
  },
  index: {
    revision: 1, digest: '7e10675ee92a2e709cb7935c0a3943a3e802693c99d573857f384e1ff752dc55',
    names: `
    archive_day archive_role_day archive_turn mem_change_new mem_disputed_revision
    mem_future_prior mem_future_slot mem_idx mem_idx_config mem_idx_content mem_idx_data
    mem_idx_docsize mem_idx_idx mem_meta_slot mem_organize_project mem_quote_tail
    mem_reverse_cleanup_r mem_reverse_pending_slot mem_topic_r organize_day_v1 organize_expiry_v1
    organize_source_v1
    `,
  },
  derived: {
    revision: 1, digest: 'e3e6a3500ba57099ff2429f9a7e0b0fcc972c2ce7a5b4c013ecee486ed5e7fcd',
    names: `
    future_forget_v1 mem_change mem_disputed mem_disputed_cleanup mem_fact mem_future_v1 mem_meta
    mem_reverse_cleanup mem_reverse_overflow mem_reverse_pending mem_reverse_pending_forget
    mem_reverse_pending_keep mem_topic organize_dirty_v1 organize_event_v1
    organize_on_consent_loss_v1 organize_on_delete_v1 organize_on_grant_v1
    organize_on_permit_loss_v1
    `,
  },
  // Generation 0, 85bf4a1. Each constructor installs a whole group in one transaction.
  deferred: {
    optional: true, revision: 1, digest: '469fc64fa4514dc9af3f558dca0febc45e3616217f0639e30040fd1b495f5dce',
    names: `
      deferred_share_v1
    `,
  },
  attendance: {
    optional: true, revision: 1, digest: 'e07d7aa46b2e7380beb146a3f2d83df0574525e79aad208b5dce8389ae2e6737',
    names: `
      everyday_attendance_event_v1 everyday_attendance_request_delete_v1
      everyday_attendance_request_move_v1 everyday_attendance_request_v1 everyday_attendance_v1
      everyday_event_dates_v1 everyday_event_delete_v1 everyday_event_links_v1
      everyday_event_move_v1 everyday_event_v1
    `,
  },
  reminders: {
    optional: true, revision: 1, digest: '937796630b32f4dfaef16c15cf7086f6ceba1c0c96a58e12163458a92135f93b',
    names: `
      everyday_reminder_cancel_v1 everyday_reminder_day_v1 everyday_reminder_delete_v1
      everyday_reminder_move_v1 everyday_reminder_prior_v1 everyday_reminder_proof_delete_v1
      everyday_reminder_proof_move_v1 everyday_reminder_proof_v1 everyday_reminder_v1
    `,
  },
  clarification: {
    optional: true, revision: 1, digest: '4d801b0efe7d778c8b00fcbbc3f104811cac7875acf25a2d170b5fc6435edd03',
    names: `
      everyday_clarification_delete_v1 everyday_clarification_move_v1
      everyday_clarification_source_v1 everyday_clarification_v1
    `,
  },
};
const dimensions = Object.keys(contracts);
const owners = new Map();
for (const key of dimensions) {
  const spec = contracts[key];
  const names = spec.names.trim().split(/\s+/);
  for (const name of names) owners.set(name, key);
  spec.count = names.length;
}

// Read schema only. Call within the same transaction as any dependent work.
function classifyWorkspace(db) {
  const header = classifyFormat(db);
  const versions = {};
  const report = (state, reason, dimension = null) => Object.freeze({
    state, reason, dimension, generation:header.generation, versions:Object.freeze(versions),
  });
  if (header.state !== 'current') return report(header.state,header.reason);
  try {
    if (db.prepare('PRAGMA application_id').get()?.application_id !== 0) return report('unverified','foreign_application');
    const rows = db.prepare(`SELECT name,type,sql FROM main.sqlite_schema
      WHERE name NOT GLOB 'sqlite_*' ORDER BY name COLLATE BINARY LIMIT 257`).all();
    if (rows.length === 0) {
      if (db.prepare('PRAGMA schema_version').get()?.schema_version !== 0 ||
          db.prepare('PRAGMA page_count').get()?.page_count > 1) return report('unverified','previous_schema');
      return report('empty','no_objects');
    }
    if (rows.length > 256) return report('unverified','object_limit');
    const parts = Object.fromEntries(dimensions.map(key=>[key,[]]));
    for (const {name,type,sql} of rows) {
      const key = owners.get(name);
      if (!key) return report('unverified','unknown_object');
      parts[key].push([name,type,sql.replaceAll('\r\n','\n')]);
    }
    for (const key of dimensions) {
      const spec = contracts[key];
      if (spec.optional && parts[key].length === 0) continue;
      if (parts[key].length !== spec.count) return report('incomplete','missing_object',key);
      const digest = createHash('sha256').update(JSON.stringify(parts[key])).digest('hex');
      if (digest !== spec.digest) return report('unverified','definition_mismatch',key);
      versions[key] = spec.revision;
    }
    if (!versions.deferred && db.prepare('SELECT 1 FROM main.isolated_session_v1 LIMIT 1').get()) {
      return report('incomplete','missing_object','deferred');
    }
    return report('current','none');
  } catch { return report('unverified','unreadable'); }
}

function assertWorkspaceFormat(db, allowEmpty = false) {
  const report = classifyWorkspace(db);
  if (report.state === 'current' || (allowEmpty && report.state === 'empty')) return report;
  const future = report.state === 'future';
  const error = new Error(future ? 'Unknown future storage format' : 'Unverified storage format');
  error.code = future ? 'storage_format_future' : 'storage_format_unverified';
  throw error;
}

module.exports = {classifyWorkspace, assertWorkspaceFormat};
