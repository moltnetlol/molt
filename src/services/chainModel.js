// Thin loader for the model half. Imported lazily so the app still boots while those files are in progress.
let weights, engine;
export async function weightsApi() {
  if (!weights) weights = await import('../chain/weights/index.js');
  return weights;
}
export async function engineApi() {
  if (!engine) engine = await import('../model/engine.js');
  return engine;
}
