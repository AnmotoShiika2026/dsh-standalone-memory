// Explicit offline owner CLI, not a model tool. No default database path.
import { inventorySnapshot } from './storage-inventory.mjs';

const [flag, file, digest, mode, workspace, ...args] = process.argv.slice(2);
const sessionId=mode==='--scope-workspace'?undefined:args.shift();
const rest=args;
const shared = mode === '--scope-workspace';
const session = ['--scope-session', '--scope-global-isolation'].includes(mode) && typeof sessionId === 'string' && sessionId.trim();
const valid = flag === '--checkpointed-snapshot' && !!file && /^[a-f0-9]{64}$/i.test(digest ?? '') && !!workspace && (shared || session) && (rest.length === 0 || (rest.length === 3 && rest[0] === '--preview-retention' && rest.slice(1).every(s=>/^\d+$/.test(s)&&Number.isSafeInteger(Number(s)))));
const preview=rest.length===3?{beforeMs:Number(rest[1]),budgetBytes:Number(rest[2])}:undefined;
let result = valid
  ? inventorySnapshot(file, digest, { workspace, sessionId, globalIsolation: mode === '--scope-global-isolation' }, preview)
  : { status: 'invalid-request' };
if (session && result.status === 'snapshot' && result.stats.scope !== 'session') result = { status: 'session-not-isolated' };
console.log(JSON.stringify(result));
process.exitCode = result.status === 'snapshot' ? 0 : 1;
