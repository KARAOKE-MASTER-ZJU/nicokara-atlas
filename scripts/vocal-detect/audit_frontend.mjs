import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require=createRequire(import.meta.url);
const root=path.resolve(import.meta.dirname,'../..');
const base=path.join(root,'.tools/voice-reference-js/package/dist');
const Wasm=require(path.join(base,'essentia-wasm.umd.js'));
const Essentia=require(path.join(base,'essentia.js-core.umd.js'));
const engine=new Essentia(Wasm);
const frames=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const outputs=frames.map(frame=>{
  const vector=engine.arrayToVector(Float32Array.from(frame));
  const result=engine.TensorflowInputMusiCNN(vector);
  const bands=Array.from(engine.vectorToArray(result.bands));
  vector.delete();result.bands.delete();return bands;
});
fs.writeFileSync(process.argv[3],JSON.stringify(outputs));
