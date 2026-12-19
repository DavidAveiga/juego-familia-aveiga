// Efectos de sonido generados con Web Audio API (sin archivos externos)

class SoundEngine {
  constructor() {
    const saved = localStorage.getItem('charadas_az_sound_muted');
    this.muted = saved === '1';
    this.ctx = null;
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    try {
      localStorage.setItem('charadas_az_sound_muted', this.muted ? '1' : '0');
    } catch {
      // ignore
    }
    if (!this.muted) this.playTone(580, 0.08, 'sine', 0.08);
    return this.muted;
  }

  playTone(freq, duration, type = 'sine', volume = 0.14, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playCorrect() {
    this.playTone(587.33, 0.1, 'triangle', 0.15, 0);      // D5
    this.playTone(880, 0.16, 'triangle', 0.16, 0.07);     // A5
  }

  playSkip() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  playPenaltySkip() {
    this.playTone(290, 0.1, 'sawtooth', 0.085, 0);
    this.playTone(195, 0.18, 'sawtooth', 0.095, 0.08);
  }

  playBlocked() {
    this.playTone(170, 0.11, 'sawtooth', 0.09, 0);
    this.playTone(140, 0.14, 'sawtooth', 0.09, 0.09);
  }

  playCountdownTick(final = false) {
    if (final) {
      this.playTone(784, 0.11, 'triangle', 0.17, 0);
      this.playTone(1046.5, 0.28, 'triangle', 0.18, 0.09);
    } else {
      this.playTone(440, 0.12, 'triangle', 0.13, 0);
    }
  }

  playUrgentTick() {
    this.playTone(900, 0.055, 'square', 0.045, 0);
  }

  playFinish() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this.playTone(n, idx === notes.length - 1 ? 0.36 : 0.14, 'triangle', 0.16, idx * 0.095);
    });
  }

  playChampion() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    const times = [0, 0.1, 0.2, 0.32, 0.5, 0.62];
    const durs = [0.12, 0.12, 0.12, 0.18, 0.12, 0.5];
    notes.forEach((n, i) => {
      this.playTone(n, durs[i], 'triangle', 0.17, times[i]);
    });
  }
}

window.soundEngine = new SoundEngine();
