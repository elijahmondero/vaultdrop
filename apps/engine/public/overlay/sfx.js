(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const sfxParam = params.get('sfx');
  const soundOn = sfxParam === '1' || sfxParam === 'true';
  let audioCtx = null;

  function playSfx(type) {
    if (!soundOn) {
      return;
    }
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) {
        return;
      }
      if (!audioCtx) {
        audioCtx = new AudioCtor();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === 'hit') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520 + Math.random() * 180, now);
        osc.frequency.exponentialRampToValueAtTime(160, now + 0.09);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
        osc.start(now);
        osc.stop(now + 0.09);
      } else if (type === 'big') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(660, now + 0.14);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.32);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.start(now);
        osc.stop(now + 0.32);
      } else if (type === 'overtime') {
        osc.type = 'square';
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(587, now + 0.12);
        osc.frequency.setValueAtTime(880, now + 0.24);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
        osc.start(now);
        osc.stop(now + 0.45);
      } else if (type === 'win') {
        osc.disconnect();
        gain.disconnect();
        const chord = [523, 659, 784, 1046];
        for (let idx = 0; idx < chord.length; idx += 1) {
          const o = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          o.type = 'triangle';
          o.connect(g);
          g.connect(audioCtx.destination);
          o.frequency.setValueAtTime(chord[idx], now + idx * 0.09);
          g.gain.setValueAtTime(0.1, now + idx * 0.09);
          g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.3);
          o.start(now + idx * 0.09);
          o.stop(now + idx * 0.09 + 0.3);
        }
      }
    } catch (_) {
      // Ignore audio initialization or autoplay restrictions
    }
  }

  window.VaultOverlaySfx = {
    playSfx,
    isEnabled: () => soundOn,
  };
})();
