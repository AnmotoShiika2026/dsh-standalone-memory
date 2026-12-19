export {Config} from './modules/console/settings-host.mjs';
import {readStartupConfig} from './modules/console/settings-host.mjs';
import {requireStartupSettings} from './modules/host/host-adapter.mjs';
import {startMemory} from './modules/catalog.mjs';
export {name} from './modules/store.mjs';
export {sourceFor, verifySource} from './modules/quotes.mjs';
export const inject = ['sessions', 'tools', 'systemPrompt', 'settings'];

export function apply(ctx,config={}){return applyWithEverydayAdvisory(ctx,config);}
// Internal synthetic harness seam; the loader and persisted settings do not supply a provider.
export function applyWithEverydayAdvisory(ctx,config={},advisory,lookupTrial=false,pagedProjection=false){
  startMemory(ctx, () => readStartupConfig(requireStartupSettings(ctx),config), {advisory, lookupTrial, pagedProjection});
}
