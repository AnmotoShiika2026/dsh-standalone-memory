export {Config} from './settings-host.mjs';
import {readStartupConfig} from './settings-host.mjs';
import {settingsService} from './host-adapter.mjs';
import {startMemory} from './modules/catalog.mjs';
export {name} from './modules/store.mjs';
export {sourceFor, verifySource} from './modules/quotes.mjs';
export const inject = ['sessions', 'tools', 'systemPrompt', 'settings'];

export function apply(ctx,config={}){return applyWithEverydayAdvisory(ctx,config);}
// Internal synthetic harness seam; the loader and persisted settings do not supply a provider.
export function applyWithEverydayAdvisory(ctx,config={},advisory,lookupTrial=false,pagedProjection=false){
  config=readStartupConfig(settingsService(ctx),config);
  startMemory(ctx, config, {advisory, lookupTrial, pagedProjection});
}
