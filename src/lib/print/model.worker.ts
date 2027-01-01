import { parseSTL } from './model';

self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const model = parseSTL(data);
    self.postMessage({ model }, { transfer: [model.positions.buffer] });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Unable to read the model.',
    });
  }
};
