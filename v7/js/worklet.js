import { VoiceEngine } from './dsp.js';

const REPORT_SEC = 0.05;

class AmplifyProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: o = {} } = {}) {
    super();
    this.engine = new VoiceEngine(sampleRate, o.params, o.noiseProfile);
    this.quiet = !!o.offline;
    this.since = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'params') this.engine.set(data.params);
      else if (data.type === 'recalibrate') this.engine.recalibrate();
    };
  }

  process([input], [output]) {
    this.engine.process(input[0], output[0]);
    for (let c = 1; c < output.length; c++) output[c].set(output[0]);
    this.since += output[0].length;
    if (!this.quiet && this.since > sampleRate * REPORT_SEC) {
      this.since = 0;
      this.port.postMessage(this.engine.stats());
    }
    return true;
  }
}

registerProcessor('amplify', AmplifyProcessor);
