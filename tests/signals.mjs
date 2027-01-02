const SR=48000;
const rms = (a, s=0, e=a.length) => { let t=0; for(let i=s;i<e;i++) t+=a[i]*a[i]; return Math.sqrt(t/Math.max(1,e-s)); };
export let seed = 12345; export const rnd = () => { seed = (seed*1103515245+12345) & 0x7fffffff; return seed/0x7fffffff; };
export const gauss = () => { let u=rnd()||1e-9, v=rnd(); return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v); };
// synthetic voice: harmonic source, wandering pitch, formant-ish rolloff, 4 Hz syllables, pauses
export function voice(n, level){
  const x = new Float32Array(n); let ph=0;
  for(let i=0;i<n;i++){
    const t=i/SR, f0 = 140 + 25*Math.sin(2*Math.PI*0.7*t) + 10*Math.sin(2*Math.PI*3.1*t);
    ph += 2*Math.PI*f0/SR;
    let s=0; for(let h=1;h<=25;h++){ const fh=h*f0; if(fh>7000) break; const form = Math.exp(-((fh-700)**2)/(2*300**2)) + 0.6*Math.exp(-((fh-1800)**2)/(2*400**2)) + 0.25*Math.exp(-((fh-2800)**2)/(2*500**2)) + 0.05; s += form*Math.sin(h*ph)/Math.sqrt(h); }
    const syl = Math.max(0, Math.sin(2*Math.PI*4*t)) ** 0.6;
    const talking = (t % 3) < 2.0 ? 1 : 0;   // 2 s speech, 1 s pause
    x[i] = s*syl*talking;
  }
  const r = rms(x); for(let i=0;i<n;i++) x[i] *= level/r;
  return x;
}
export function noiseSig(n, level){
  const x = new Float32Array(n); let b0=0,b1=0,b2=0;
  for(let i=0;i<n;i++){ const w=gauss(); b0=0.99765*b0+w*0.0990460; b1=0.96300*b1+w*0.2965164; b2=0.57000*b2+w*1.0526913; x[i]=b0+b1+b2+w*0.1848 + 0.8*Math.sin(2*Math.PI*120*i/SR) + 0.5*Math.sin(2*Math.PI*240*i/SR); }
  const r = rms(x); for(let i=0;i<n;i++) x[i] *= level/r;
  return x;
}
