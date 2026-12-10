import {AREA, HEIGHT, WIDTH} from './vision.mjs?v=3';

const inputShape = [1, 9, HEIGHT, WIDTH];
const outputShape = [1, 3, HEIGHT, WIDTH];

// Reuse GPU buffers and replay the fixed-shape model for successive frame triplets.
function capturedBuffers(ort, session, frames) {
  const device = ort.env.webgpu.device;
  const buffers = [], tensors = [];
  function allocate(size, usage) {
    const buffer = device.createBuffer({size, usage});
    buffers.push(buffer);
    return buffer;
  }
  function bind(buffer, dims) {
    const tensor = ort.Tensor.fromGpuBuffer(buffer, {dataType: 'float32', dims});
    tensors.push(tensor);
    return tensor;
  }
  const bytes = 3 * AREA * Float32Array.BYTES_PER_ELEMENT;
  function dispose() {
    for (const tensor of tensors) tensor.dispose();
    for (const buffer of buffers) buffer.destroy();
  }
  try {
    const input = allocate(frames.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    const output = allocate(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const readback = allocate(bytes, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    const feeds = {frames: bind(input, inputShape)};
    const fetches = {heatmaps: bind(output, outputShape)};
    return {
      async run() {
        device.queue.writeBuffer(input, 0, frames);
        await session.run(feeds, fetches);
        const commands = device.createCommandEncoder();
        commands.copyBufferToBuffer(output, 0, readback, 0, bytes);
        device.queue.submit([commands.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        try { return new Float32Array(readback.getMappedRange().slice(0)); }
        finally { readback.unmap(); }
      },
      dispose
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function openBallDetector(frames) {
  const base = new URL('./vendor/', import.meta.url).href;
  const model = new URL('./models/blurball.onnx', import.meta.url).href;
  async function open(provider, capture) {
    const gpu = provider === 'webgpu';
    const ort = gpu ? await import('./vendor/ort.webgpu.min.mjs') : await import('./vendor/ort.wasm.min.mjs');
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    ort.env.wasm.wasmPaths = base;
    const session = await ort.InferenceSession.create(model, {
      executionProviders: gpu ? ['webgpu', 'wasm'] : ['wasm'],
      enableGraphCapture: capture
    });
    try {
      let io;
      if (capture) {
        io = capturedBuffers(ort, session, frames);
      } else {
        const input = new ort.Tensor('float32', frames, inputShape);
        io = {
          async run() {
            const {heatmaps} = await session.run({frames: input});
            try { return heatmaps.data; } finally { heatmaps.dispose(); }
          },
          dispose() { input.dispose(); }
        };
      }
      return {run: io.run, async close() { try { await session.release(); } finally { io.dispose(); } }};
    } catch (error) { await session.release(); throw error; }
  }

  // Some adapters expose WebGPU but support only a subset of the model.
  const paths = navigator.gpu ? [['webgpu', true], ['webgpu', false], ['wasm', false]] : [['wasm', false]];
  let engine;
  return {
    async run() {
      for (;;) {
        try {
          engine ??= await open(...paths.shift());
          return await engine.run();
        } catch (error) {
          if (paths.length) console.debug('Retrying ball inference with the next backend', error);
          await engine?.close().catch(() => {});
          engine = null;
          if (!paths.length) throw error;
        }
      }
    },
    async close() { await engine?.close(); }
  };
}
