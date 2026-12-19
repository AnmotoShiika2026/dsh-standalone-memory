// Owner-only maintenance from a reviewed checkout. No defaults, no restore switch.
import path from 'node:path';
import { backupWorkspace, verifyWorkspaceSnapshot, rehearseWorkspaceSnapshot } from './workspace-snapshot.mjs';

const [op, file, arg, ...rest] = process.argv.slice(2);
let report = {status: 'invalid-request', recall: false};
if (file && arg && rest.length === 0) {
  if (op === '--verify') report = verifyWorkspaceSnapshot(file, arg);
  if (op === '--rehearse') report = rehearseWorkspaceSnapshot(file, arg);
  if (op === '--backup') {
    const saved = await backupWorkspace(file, arg);
    report = saved.status === 'snapshot'
      ? {status: saved.status, recall: false, folder: path.basename(path.dirname(saved.file)), sha256: saved.sha256}
      : saved;
  }
}
console.log(JSON.stringify(report));
process.exitCode = ['snapshot', 'verified', 'rolled-back'].includes(report.status) ? 0 : 1;
