import { parseSTL } from './model';
import { prusaProject, type PrusaSettings } from './prusa';

self.onmessage = ({ data }: MessageEvent<{ buffer: ArrayBuffer; settings?: PrusaSettings }>) => {
  try {
    const model = parseSTL(data.buffer);
    if (data.settings) {
      const file = prusaProject(model, data.settings);
      self.postMessage({ result: file }, { transfer: [file] });
    } else {
      self.postMessage({ result: model }, { transfer: [model.positions.buffer] });
    }
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Unable to read the model.',
    });
  }
};
