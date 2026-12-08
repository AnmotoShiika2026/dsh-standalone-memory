// DSH service access only. Callers own authorization, scope, revisions and
// fallback policy. Resolve live services on demand unless a caller explicitly
// captures one; never substitute a disk scan or restore a session here.
export const settingsService = ctx => ctx.get('settings');
export const profileContext = ctx => ctx.get('profileContext');
export const profileName = ctx => profileContext(ctx)?.name;
export const optionalProfileContext = ctx => ctx.get?.('profileContext');

export const sessionsService = ctx => ctx.sessions;
export const loadedSession = (ctx, id) => sessionsService(ctx).get(id);
export const isLoadedSession = (ctx, session) => sessionsService(ctx).get(session.id) === session;

export const sessionPersistence = ctx => ctx.get('sessionPersistence');
export const optionalSessionPersistence = ctx => ctx.get?.('sessionPersistence');
export const sessionProjectionCache = ctx => ctx.get('sessionProjectionCache');
export const workspaceRegistry = ctx => ctx.get('workspaceRegistry');
