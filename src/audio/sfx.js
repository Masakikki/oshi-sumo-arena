import { EVENT_TYPE } from '../game/constants.js';

/**
 * Web Audio API によるプロシージャル和風効果音エンジン
 * 外部音声アセット不要で、拍子木・押し衝撃・芯ヒット重低音・引きカウンター・太鼓を合成する。
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  unlock() {
    if (this.muted) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  handleEvents(events) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    for (const ev of events) {
      switch (ev.type) {
        case EVENT_TYPE.ROUND_START:
          this._playHyoshigi();
          break;
        case EVENT_TYPE.FIGHT_START:
          this._playTaiko(115, 0.36, 0.42);
          break;
        case EVENT_TYPE.PUSH_START:
          this._playWhoosh(260, 140, 0.09, 0.14);
          break;
        case EVENT_TYPE.CHARGE_START:
          this._playChargeHum();
          break;
        case EVENT_TYPE.CHARGE_RELEASE:
          this._playWhoosh(360, 110, 0.14, 0.24);
          break;
        case EVENT_TYPE.PULL_START:
          this._playWhoosh(520, 260, 0.11, 0.15);
          break;
        case EVENT_TYPE.HIT_NORMAL:
          this._playHit(false);
          break;
        case EVENT_TYPE.HIT_CORE:
          this._playCoreHit();
          break;
        case EVENT_TYPE.HIT_CHARGE_BREAK:
          this._playChargeBreak();
          break;
        case EVENT_TYPE.COUNTER_PULL:
          this._playCounter();
          break;
        case EVENT_TYPE.PULL_WHIFF:
          this._playWhiff();
          break;
        case EVENT_TYPE.CLASH:
          this._playHit(true);
          break;
        case EVENT_TYPE.FALL:
          this._playTaiko(72, 0.55, 0.55);
          break;
        case EVENT_TYPE.MATCH_END:
          this._playHyoshigi(true);
          break;
      }
    }
  }

  _playHyoshigi(doubleTap = false) {
    const tap = (delay) => {
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1680, now);
      osc.frequency.exponentialRampToValueAtTime(920, now + 0.065);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.24, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.1);
    };
    tap(0);
    if (doubleTap) tap(0.16);
  }

  _playTaiko(freq = 100, duration = 0.4, volume = 0.45) {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.45, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, now + duration);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _playWhoosh(startFreq, endFreq, duration, volume) {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _playChargeHum() {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.linearRampToValueAtTime(165, now + 0.25);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(filter).connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  _playHit(isClash) {
    this._playTaiko(isClash ? 150 : 120, 0.16, 0.3);
    this._playNoiseBurst(0.08, isClash ? 1400 : 850, 0.16);
  }

  _playCoreHit() {
    // 芯ヒット：重厚な太鼓の衝撃＋鋭い金響きで気持ちよさを最大化！
    this._playTaiko(88, 0.42, 0.55);
    this._playNoiseBurst(0.12, 1200, 0.28);

    const now = this.ctx.currentTime;
    const chime = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    chime.type = 'triangle';
    chime.frequency.setValueAtTime(880, now);
    chime.frequency.exponentialRampToValueAtTime(520, now + 0.22);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    chime.connect(gain).connect(this.ctx.destination);
    chime.start(now);
    chime.stop(now + 0.26);
  }

  _playChargeBreak() {
    this._playTaiko(98, 0.34, 0.48);
    this._playNoiseBurst(0.14, 700, 0.26);
  }

  _playCounter() {
    // 引きカウンター：鋭い風切り＋澄んだ決まり音
    this._playTaiko(105, 0.3, 0.4);
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  _playWhiff() {
    this._playWhoosh(240, 110, 0.18, 0.14);
  }

  _playNoiseBurst(duration, cutoffHz, volume) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = cutoffHz;

    const gain = this.ctx.createGain();
    gain.gain.value = volume;

    src.connect(filter).connect(gain).connect(this.ctx.destination);
    src.start();
  }
}
