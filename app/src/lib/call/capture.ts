// リレー用に、マイクの音を取り出す（AudioWorklet が使えなければ ScriptProcessor）。ブラウザの API に依存するので純粋ではない

import { AppError } from '../errors';
import { errorForLog } from '../logSafe';

export type Capture = { stop(): void };

/**
 * src の音を、AudioContext の周波数のまま onChunk に渡し続ける。stop() で止める
 */
export function startCapture(ctx: AudioContext, src: AudioNode, onChunk: (chunk: Float32Array, at: number) => void): Capture {
  let stopped = false;
  const handle: Capture = {
    stop() {
      stopped = true;
    },
  };
  // 音を出さずに動かし続けるための出口
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sink.connect(ctx.destination);
  const useScriptProcessor = () => {
    if (stopped) return;
    try {
      const node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (ev) => onChunk(new Float32Array(ev.inputBuffer.getChannelData(0)), ev.playbackTime);
      src.connect(node);
      node.connect(sink);
      handle.stop = () => {
        stopped = true;
        node.onaudioprocess = null;
        node.disconnect();
        sink.disconnect();
      };
    } catch (err) {
      console.error('[call] cannot capture the microphone, so nothing can be relayed', errorForLog(err));
    }
  };
  try {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new AppError('AudioWorklet なし');
    const code =
      "class C extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage({c:c.slice(0),t:currentTime});return true}}registerProcessor('call-capture',C)";
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    // addModule が返ってこない環境（WebKitGTK など）でも音を取り出せるよう、待ちすぎたら ScriptProcessor にする
    let fellBack = false;
    const timer = setTimeout(() => {
      if (fellBack) return;
      fellBack = true;
      console.warn('[call] AudioWorklet の読み込みが終わりません。ScriptProcessor で代わりにします');
      useScriptProcessor();
    }, 1500);
    ctx.audioWorklet
      .addModule(url)
      .then(() => {
        clearTimeout(timer);
        if (stopped || fellBack) return;
        const node = new AudioWorkletNode(ctx, 'call-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
        node.port.onmessage = (ev) => onChunk(ev.data.c, ev.data.t);
        src.connect(node);
        node.connect(sink);
        handle.stop = () => {
          stopped = true;
          node.port.onmessage = null;
          node.disconnect();
          sink.disconnect();
        };
      })
      .catch((err) => {
        clearTimeout(timer);
        if (fellBack) return;
        fellBack = true;
        console.warn('[call] AudioWorklet is not usable, so ScriptProcessor is used', errorForLog(err));
        useScriptProcessor();
      })
      .finally(() => URL.revokeObjectURL(url));
  } catch {
    useScriptProcessor();
  }
  return handle;
}
