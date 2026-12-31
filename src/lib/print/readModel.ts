import { MAX_BYTES, type Model } from './model';

export async function readModel(file: File): Promise<Model> {
  if (!/\.stl$/i.test(file.name)) throw new Error('Only STL files are supported.');
  if (file.size > MAX_BYTES) throw new Error('Choose an STL up to 15 MB.');
  // Some WebKit versions cannot read an input File cloned into a module worker.
  // Transfer the bounded buffer instead. Parsing and mesh checks stay off the UI thread.
  const buffer = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./model.worker.ts', import.meta.url), { type: 'module' });
    const fail = () => {
      worker.terminate();
      clearTimeout(timer);
      reject(new Error('Could not process the model. Try a simpler STL.'));
    };
    const timer = setTimeout(fail, 30000);
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      worker.terminate();
      clearTimeout(timer);
      if (data.error) reject(new Error(data.error));
      else resolve(data.model);
    };
    worker.postMessage(buffer, [buffer]);
  });
}
