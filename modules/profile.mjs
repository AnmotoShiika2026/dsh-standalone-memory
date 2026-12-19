import selector from './vectors/profile-assets.cjs';
import path from 'node:path';
import {createEmbeddingRank} from './vectors/embedding-provider.mjs';
import {createOllama} from './vectors/ollama-provider.mjs';
import {LOCAL_MODELS,embedLocalModel,listLocalModels,installLocalModel} from './vectors/local-model.mjs';
import {profileContext, profileName} from './host/host-adapter.mjs';

export function profileServices(ctx, config) {
  const pc=profileContext(ctx),owner=pc?.name,ownerDir=pc?.dir;
  const ownerProfile=()=>profileName(ctx)===owner&&profileContext(ctx)?.dir===ownerDir;
  let embedding;
  function models() {
    if (embedding) return embedding;
    const modelRoot=()=>{const current=profileContext(ctx);if(!owner||current?.name!==owner||current?.dir!==ownerDir)throw Error('Profile changed');return path.join(path.dirname(selector.locate(current)),'..','direct-models');};
    const directModel={models:LOCAL_MODELS,list:()=>listLocalModels({root:modelRoot()}),install:(model,signal)=>installLocalModel(model,{root:modelRoot(),confirm:true,signal})};
    const ollama=createOllama();
    let builtin;
    const rank=createEmbeddingRank(()=>config.vector,(q,rows,opts)=>(builtin??=selector.select(pc).rank)(q,rows,opts),{ollama,localEmbed:(model,input,{signal})=>embedLocalModel(model,input,{root:modelRoot(),signal})});
    return embedding = Object.freeze({directModel, ollama, rank});
  }
  return {owner, ownerDir, ownerProfile, models};
}
