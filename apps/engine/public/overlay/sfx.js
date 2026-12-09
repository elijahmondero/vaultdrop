(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);

  function parseBoolParam(name, defaultValue) {
    const raw = params.get(name);
    if (raw === null) return defaultValue;
    const lowered = raw.trim().toLowerCase();
    if (lowered === '0' || lowered === 'false' || lowered === 'off' || lowered === 'no') {
      return false;
    }
    if (lowered === '1' || lowered === 'true' || lowered === 'on' || lowered === 'yes') {
      return true;
    }
    return defaultValue;
  }

  function parseVolumeParam(name, defaultValue) {
    const raw = params.get(name);
    if (raw === null) return defaultValue;
    const num = Number(raw);
    if (!Number.isFinite(num)) return defaultValue;
    return Math.max(0, Math.min(1, num));
  }

  function parsePitchParam(name, defaultValue) {
    const raw = params.get(name);
    if (raw === null) return defaultValue;
    const num = Number(raw);
    if (!Number.isFinite(num)) return defaultValue;
    return Math.max(0.85, Math.min(1.45, num));
  }

  const mutedAll = parseBoolParam('mute', false);
  let sfxEnabled = !mutedAll && parseBoolParam('sfx', true);
  // Off by default so the 2-bar procedural loop never trips TikTok's "looping video" detector;
  // pass ?bgm=1 if you explicitly want the built-in procedural loop enabled.
  let bgmEnabled = !mutedAll && parseBoolParam('bgm', false);
  const masterVol = parseVolumeParam('vol', 0.65);
  const bgmBaseVol = parseVolumeParam('bgmVol', 0.36);
  const sfxBaseVol = parseVolumeParam('sfxVol', 0.78);
  const voicePitch = parsePitchParam('voicePitch', 1.0);

  const customFiles = new Set(
    Array.isArray(window.VaultOverlayAudioFiles)
      ? window.VaultOverlayAudioFiles.map((f) => String(f).toLowerCase())
      : [],
  );

  function findCustomAudioUrl(baseName) {
    const exts = ['.mp3', '.ogg', '.wav', '.m4a'];
    for (let i = 0; i < exts.length; i += 1) {
      const candidate = `${baseName}${exts[i]}`.toLowerCase();
      if (customFiles.has(candidate)) {
        return `/overlay/audio/${candidate}`;
      }
    }
    return null;
  }

  let audioCtx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let noiseBuffer = null;

  let currentSkin = 'christmas';
  let currentPhase = 'active';
  let frenzyActive = false;

  let schedulerTimer = null;
  let nextStepTime = 0;
  let stepIndex = 0;
  let activeTrackKey = 'christmas';

  // Optional local drop-in HTMLAudioElement for custom BGM tracks
  let customBgmEl = null;
  let customBgmTrackKey = null;

  // AI Co-Host voice playback + real-time amplitude lip-sync state
  let cohostAudioEl = null;
  let cohostAnalyser = null;
  let cohostTimeDomain = null;
  let cohostSpeakingUntilMs = 0;
  let cohostUsingFallbackSpeech = false;

  // Cooldown timestamps per SFX type (ms) so 100-player rushes sound crisp, never harsh
  const lastSfxAt = Object.create(null);
  const SFX_COOLDOWN_MS = {
    like: 85,
    hit: 70,
    big: 160,
    dethrone: 320,
    frenzy: 500,
    overtime: 500,
    win: 900,
    pet: 260,
    confetti: 260,
    zap: 260,
    dance: 260,
    bubbles: 260,
  };

  // Musical MIDI -> Hz helper
  function midiToHz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // 4 distinct, cozy, 100% DMCA-safe procedural music tracks
  // Each step is a 16th-note (32 steps = 2 bars of 4/4)
  const TRACKS = {
    christmas: {
      // Cozy Winter — F Major 7th music-box lo-fi (warm, dreamy, festive)
      bpm: 104,
      scale: [65, 67, 69, 72, 74, 77, 79, 81], // F major pentatonic
      chords: [
        [53, 57, 60, 64], // Fmaj7
        [50, 53, 57, 60], // Dm7
        [46, 50, 53, 57], // Bbmaj7
        [48, 52, 55, 58], // C7
      ],
      bass: [41, 38, 34, 36],
      melody: [
        77, 0, 72, 0, 74, 0, 72, 69,
        65, 0, 69, 0, 72, 0, 0, 0,
        74, 0, 77, 0, 81, 0, 79, 77,
        74, 0, 72, 0, 69, 0, 72, 0,
      ],
      sparkle: [89, 84, 86, 84],
      waveLead: 'sine',
      wavePad: 'triangle',
    },
    newyear: {
      // Starlight Party — G Major uplifting dreamy Rhodes & harp
      bpm: 116,
      scale: [67, 69, 71, 74, 76, 79, 81, 83], // G major pentatonic
      chords: [
        [55, 59, 62, 66], // Gmaj7
        [52, 55, 59, 62], // Em7
        [48, 52, 55, 59], // Cmaj7
        [50, 54, 57, 60], // D7
      ],
      bass: [43, 40, 36, 38],
      melody: [
        79, 0, 76, 74, 71, 0, 74, 0,
        76, 0, 79, 0, 83, 0, 0, 0,
        81, 0, 79, 76, 74, 0, 71, 0,
        74, 0, 76, 0, 79, 0, 0, 0,
      ],
      sparkle: [91, 86, 88, 90],
      waveLead: 'triangle',
      wavePad: 'sine',
    },
    cyber: {
      // Pastel Arcade — C Major bubbly kawaii marimba & synth groove
      bpm: 122,
      scale: [60, 62, 64, 67, 69, 72, 74, 76], // C major pentatonic
      chords: [
        [53, 57, 60, 64], // Fmaj7
        [55, 59, 62, 64], // G6
        [52, 55, 59, 62], // Em7
        [45, 52, 55, 60], // Am7
      ],
      bass: [41, 43, 40, 33],
      melody: [
        76, 0, 72, 74, 76, 0, 79, 0,
        76, 0, 74, 72, 69, 0, 0, 0,
        72, 0, 74, 76, 79, 0, 84, 0,
        81, 0, 79, 76, 74, 0, 72, 0,
      ],
      sparkle: [84, 88, 91, 88],
      waveLead: 'triangle',
      wavePad: 'sine',
    },
    overtime: {
      // Overtime Snipe War — Energetic 142 BPM arcade hype loop
      bpm: 142,
      scale: [62, 65, 67, 69, 72, 74, 77, 79], // D minor pentatonic
      chords: [
        [50, 53, 57, 60], // Dm7
        [46, 50, 53, 57], // Bbmaj7
        [48, 52, 55, 58], // C7
        [45, 49, 52, 55], // A7
      ],
      bass: [38, 34, 36, 33],
      melody: [
        74, 0, 77, 0, 81, 0, 79, 77,
        74, 0, 72, 0, 74, 77, 79, 0,
        81, 0, 79, 0, 77, 0, 74, 72,
        74, 77, 81, 0, 86, 0, 81, 0,
      ],
      sparkle: [86, 89, 84, 88],
      waveLead: 'triangle',
      wavePad: 'sawtooth',
    },
  };

  function resolveDesiredTrackKey() {
    if (currentPhase === 'overtime') return 'overtime';
    return TRACKS[currentSkin] ? currentSkin : 'christmas';
  }

  function ensureAudioContext() {
    if (audioCtx) {
      return audioCtx;
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) {
      return null;
    }
    audioCtx = new AudioCtor();

    // Warm master chain: lowpass + gentle dynamics compressor -> destination
    const masterFilter = audioCtx.createBiquadFilter();
    masterFilter.type = 'lowpass';
    masterFilter.frequency.value = 6800;
    masterFilter.Q.value = 0.5;

    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.14;

    masterGain = audioCtx.createGain();
    masterGain.gain.value = masterVol;

    bgmGain = audioCtx.createGain();
    bgmGain.gain.value = bgmEnabled ? bgmBaseVol : 0;

    sfxGain = audioCtx.createGain();
    sfxGain.gain.value = sfxEnabled ? sfxBaseVol : 0;

    bgmGain.connect(masterFilter);
    sfxGain.connect(masterFilter);
    masterFilter.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(audioCtx.destination);

    // Soft filtered noise buffer for cozy brushed shakers / sleigh ticks
    const length = Math.floor(audioCtx.sampleRate * 0.08);
    noiseBuffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
    }

    return audioCtx;
  }

  function duckBgm(durationSec) {
    if (!audioCtx || !bgmGain || !bgmEnabled) return;
    const now = audioCtx.currentTime;
    const target = currentPhase === 'celebrate' ? 0.001 : bgmBaseVol;
    try {
      bgmGain.gain.cancelScheduledValues(now);
      bgmGain.gain.setValueAtTime(Math.max(0.001, bgmGain.gain.value), now);
      bgmGain.gain.exponentialRampToValueAtTime(Math.max(0.001, bgmBaseVol * 0.35), now + 0.06);
      bgmGain.gain.exponentialRampToValueAtTime(Math.max(0.001, target), now + durationSec);
    } catch (_) {
      // Ignore gain ramp edge cases
    }
    if (customBgmEl) {
      customBgmEl.volume = Math.max(0, Math.min(1, masterVol * bgmBaseVol * 0.35));
      window.setTimeout(() => {
        if (customBgmEl) {
          customBgmEl.volume =
            currentPhase === 'celebrate' ? 0 : Math.max(0, Math.min(1, masterVol * bgmBaseVol));
        }
      }, Math.round(durationSec * 1000));
    }
  }

  function playTone(dest, opts) {
    if (!audioCtx || !dest) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, opts.start);
    if (opts.endFreq) {
      osc.frequency.exponentialRampToValueAtTime(opts.endFreq, opts.start + opts.dur);
    }

    const attack = opts.attack || 0.01;
    const peak = Math.max(0.0005, opts.vol || 0.1);
    g.gain.setValueAtTime(0.0001, opts.start);
    g.gain.linearRampToValueAtTime(peak, opts.start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, opts.start + opts.dur);

    if (opts.filterHz) {
      const flt = audioCtx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = opts.filterHz;
      osc.connect(flt);
      flt.connect(g);
    } else {
      osc.connect(g);
    }
    g.connect(dest);

    osc.start(opts.start);
    osc.stop(opts.start + opts.dur + 0.02);
  }

  function playShaker(time, vol) {
    if (!audioCtx || !bgmGain || !noiseBuffer) return;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const hp = audioCtx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5200;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(vol, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
    src.connect(hp);
    hp.connect(g);
    g.connect(bgmGain);
    src.start(time);
    src.stop(time + 0.06);
  }

  function scheduleBgmStep(step, time) {
    if (!audioCtx || !bgmGain || !bgmEnabled) return;
    if (currentPhase === 'celebrate' || currentPhase === 'completed') return;
    if (customBgmEl && !customBgmEl.paused) return;

    const track = TRACKS[activeTrackKey] || TRACKS.christmas;
    const chordIdx = Math.floor(step / 8) % track.chords.length;
    const stepInChord = step % 8;

    // 1. Warm Rhodes / Music-box chord pad on the downbeat of each bar-half
    if (stepInChord === 0) {
      const chord = track.chords[chordIdx];
      const padVol = activeTrackKey === 'overtime' ? 0.045 : 0.055;
      for (let i = 0; i < chord.length; i += 1) {
        playTone(bgmGain, {
          type: track.wavePad,
          freq: midiToHz(chord[i]),
          start: time + i * 0.015,
          dur: activeTrackKey === 'overtime' ? 0.45 : 1.05,
          attack: 0.03,
          vol: padVol,
          filterHz: activeTrackKey === 'overtime' ? 1600 : 2100,
        });
      }
    }

    // 2. Cozy warm sub-bass pulse
    const bassBeat =
      activeTrackKey === 'overtime'
        ? step % 2 === 0
        : stepInChord === 0 || stepInChord === 4 || stepInChord === 6;
    if (bassBeat) {
      const bassMidi = track.bass[chordIdx] + (activeTrackKey === 'overtime' && step % 4 === 2 ? 12 : 0);
      playTone(bgmGain, {
        type: 'sine',
        freq: midiToHz(bassMidi),
        start: time,
        dur: activeTrackKey === 'overtime' ? 0.16 : 0.28,
        attack: 0.012,
        vol: activeTrackKey === 'overtime' ? 0.14 : 0.11,
      });
    }

    // 3. Cute plucked melody note
    const melMidi = track.melody[step % track.melody.length];
    if (melMidi > 0) {
      const freq = midiToHz(melMidi);
      playTone(bgmGain, {
        type: track.waveLead,
        freq,
        start: time,
        dur: 0.24,
        attack: 0.008,
        vol: 0.085,
      });
      // Soft octave music-box bell shimmer
      playTone(bgmGain, {
        type: 'sine',
        freq: freq * 2,
        start: time,
        dur: 0.14,
        attack: 0.005,
        vol: 0.025,
      });
    }

    // 4. Extra sparkling arpeggio layer during Community Frenzy!
    if (frenzyActive && step % 2 === 0) {
      const sparkMidi = track.sparkle[step % track.sparkle.length];
      playTone(bgmGain, {
        type: 'sine',
        freq: midiToHz(sparkMidi),
        start: time,
        dur: 0.12,
        attack: 0.005,
        vol: 0.04,
      });
    }

    // 5. Gentle brushed hi-hat / sleigh-bell tick
    if (step % 2 === 0) {
      const accent = step % 4 === 2 ? 0.035 : 0.016;
      playShaker(time, activeTrackKey === 'overtime' ? accent * 1.4 : accent);
    }
  }

  function runBgmScheduler() {
    if (!audioCtx || audioCtx.state !== 'running' || !bgmEnabled) return;
    if (customBgmEl && !customBgmEl.paused) return;

    const track = TRACKS[activeTrackKey] || TRACKS.christmas;
    const effectiveBpm = track.bpm * (frenzyActive ? 1.09 : 1.0);
    const stepDurSec = 60 / effectiveBpm / 4; // 16th note

    if (nextStepTime < audioCtx.currentTime - 0.2) {
      nextStepTime = audioCtx.currentTime + 0.05;
    }

    while (nextStepTime < audioCtx.currentTime + 0.18) {
      scheduleBgmStep(stepIndex, nextStepTime);
      stepIndex = (stepIndex + 1) % 32;
      nextStepTime += stepDurSec;
    }
  }

  function syncCustomBgmTrack() {
    if (!bgmEnabled) {
      if (customBgmEl) {
        customBgmEl.pause();
      }
      return;
    }

    const desiredKey = resolveDesiredTrackKey();
    const customUrl = findCustomAudioUrl(`bgm-${desiredKey}`);

    if (!customUrl) {
      if (customBgmEl) {
        customBgmEl.pause();
        customBgmEl = null;
        customBgmTrackKey = null;
      }
      return;
    }

    if (customBgmEl && customBgmTrackKey === desiredKey) {
      customBgmEl.volume =
        currentPhase === 'celebrate' || currentPhase === 'completed'
          ? 0
          : Math.max(0, Math.min(1, masterVol * bgmBaseVol));
      if (customBgmEl.paused) {
        customBgmEl.play().catch(() => {});
      }
      return;
    }

    if (customBgmEl) {
      customBgmEl.pause();
    }
    const el = new Audio(customUrl);
    el.loop = true;
    el.volume =
      currentPhase === 'celebrate' || currentPhase === 'completed'
        ? 0
        : Math.max(0, Math.min(1, masterVol * bgmBaseVol));
    customBgmEl = el;
    customBgmTrackKey = desiredKey;
    el.play().catch(() => {});
  }

  function startBgmLoop() {
    if (!bgmEnabled) return;
    syncCustomBgmTrack();
    if (schedulerTimer === null) {
      schedulerTimer = window.setInterval(runBgmScheduler, 50);
    }
  }

  function unlockAudio() {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        if (bgmEnabled) {
          nextStepTime = ctx.currentTime + 0.06;
          startBgmLoop();
        }
      }).catch(() => {});
    } else if (bgmEnabled) {
      startBgmLoop();
    }
    syncCustomBgmTrack();
  }

  function playCustomSfxIfAvailable(type) {
    const url = findCustomAudioUrl(`sfx-${type}`);
    if (!url) return false;
    try {
      const el = new Audio(url);
      el.volume = Math.max(0, Math.min(1, masterVol * sfxBaseVol));
      el.play().catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function playSfx(type) {
    if (!sfxEnabled) {
      return;
    }

    const nowMs = Date.now();
    const cooldown = SFX_COOLDOWN_MS[type] || 60;
    if (lastSfxAt[type] && nowMs - lastSfxAt[type] < cooldown) {
      return;
    }
    lastSfxAt[type] = nowMs;

    if (playCustomSfxIfAvailable(type)) {
      if (type === 'win' || type === 'overtime' || type === 'dethrone') {
        duckBgm(1.6);
      }
      return;
    }

    try {
      const ctx = ensureAudioContext();
      if (!ctx || !sfxGain) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      if (ctx.state !== 'running') {
        return;
      }

      const now = ctx.currentTime;
      const track = TRACKS[activeTrackKey] || TRACKS.christmas;
      const scale = track.scale;

      if (type === 'like') {
        // Soft bubbly pastel water-pop tuned to the song's key!
        const note = scale[Math.floor(Math.random() * scale.length)];
        const base = midiToHz(note);
        playTone(sfxGain, {
          type: 'sine',
          freq: base * 0.85,
          endFreq: base * 1.25,
          start: now,
          dur: 0.085,
          attack: 0.005,
          vol: 0.14,
        });
      } else if (type === 'hit') {
        // Harmonious gacha marimba/coin pop tuned to current key
        const note = scale[Math.floor(Math.random() * scale.length)];
        const freq = midiToHz(note);
        playTone(sfxGain, {
          type: 'triangle',
          freq,
          endFreq: freq * 0.96,
          start: now,
          dur: 0.095,
          attack: 0.004,
          vol: 0.15,
        });
        playTone(sfxGain, {
          type: 'sine',
          freq: freq * 2,
          start: now,
          dur: 0.06,
          attack: 0.003,
          vol: 0.055,
        });
      } else if (type === 'big') {
        // Sparkly 2-note coin chime + cozy impact punch
        playTone(sfxGain, {
          type: 'sine',
          freq: 150,
          endFreq: 55,
          start: now,
          dur: 0.14,
          attack: 0.004,
          vol: 0.22,
        });
        const n1 = midiToHz(scale[3] || 72);
        const n2 = midiToHz((scale[5] || 79) + 12);
        playTone(sfxGain, {
          type: 'triangle',
          freq: n1,
          start: now,
          dur: 0.22,
          attack: 0.005,
          vol: 0.16,
        });
        playTone(sfxGain, {
          type: 'sine',
          freq: n2,
          start: now + 0.065,
          dur: 0.28,
          attack: 0.005,
          vol: 0.15,
        });
      } else if (type === 'dethrone') {
        // Royal #1 Crown arpeggio!
        duckBgm(1.2);
        const arp = [60, 64, 67, 72, 76];
        for (let i = 0; i < arp.length; i += 1) {
          playTone(sfxGain, {
            type: 'triangle',
            freq: midiToHz(arp[i]),
            start: now + i * 0.055,
            dur: 0.26,
            attack: 0.005,
            vol: 0.15,
          });
        }
      } else if (type === 'frenzy') {
        // Magical rising harp sparkle!
        const notes = [72, 74, 76, 79, 81, 84, 88];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: 'sine',
            freq: midiToHz(notes[i]),
            start: now + i * 0.042,
            dur: 0.22,
            attack: 0.005,
            vol: 0.12,
          });
        }
      } else if (type === 'overtime') {
        // Exciting Snipe War fanfare!
        duckBgm(1.4);
        const notes = [69, 74, 76, 81];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: 'triangle',
            freq: midiToHz(notes[i]),
            start: now + i * 0.09,
            dur: i === notes.length - 1 ? 0.45 : 0.15,
            attack: 0.006,
            vol: 0.19,
          });
        }
      } else if (type === 'pet') {
        // Cozy ascending purr-chirp!
        const notes = [72, 76, 79];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: 'sine',
            freq: midiToHz(notes[i]),
            endFreq: midiToHz(notes[i] + 2),
            start: now + i * 0.055,
            dur: 0.14,
            attack: 0.006,
            vol: 0.13,
          });
        }
      } else if (type === 'confetti') {
        // Festive pop + sparkly ascending chime!
        playTone(sfxGain, {
          type: 'triangle',
          freq: 220,
          endFreq: 95,
          start: now,
          dur: 0.08,
          attack: 0.003,
          vol: 0.18,
        });
        const notes = [76, 79, 84, 88];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: 'sine',
            freq: midiToHz(notes[i]),
            start: now + 0.04 + i * 0.04,
            dur: 0.2,
            attack: 0.004,
            vol: 0.11,
          });
        }
      } else if (type === 'zap') {
        // Punchy arcade electric lightning crackle!
        playTone(sfxGain, {
          type: 'sawtooth',
          freq: 980,
          endFreq: 165,
          start: now,
          dur: 0.16,
          attack: 0.003,
          vol: 0.12,
        });
        playTone(sfxGain, {
          type: 'triangle',
          freq: 1420,
          endFreq: 320,
          start: now + 0.04,
          dur: 0.14,
          attack: 0.003,
          vol: 0.1,
        });
      } else if (type === 'dance') {
        // Bouncy 4-note kawaii boogie riff!
        const notes = [72, 76, 79, 84];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: 'triangle',
            freq: midiToHz(notes[i]),
            start: now + i * 0.075,
            dur: 0.12,
            attack: 0.004,
            vol: 0.14,
          });
        }
      } else if (type === 'bubbles') {
        // Bubbly ascending pastel water-bloop cascade!
        const notes = [67, 72, 76, 79, 84];
        for (let i = 0; i < notes.length; i += 1) {
          const base = midiToHz(notes[i]);
          playTone(sfxGain, {
            type: 'sine',
            freq: base * 0.82,
            endFreq: base * 1.28,
            start: now + i * 0.055,
            dur: 0.095,
            attack: 0.005,
            vol: 0.12,
          });
        }
      } else if (type === 'win') {
        // Lush Victory Arpeggio + Major 9th chord bloom!
        duckBgm(2.6);
        const notes = [60, 64, 67, 71, 74, 76, 84];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(sfxGain, {
            type: i < 2 ? 'triangle' : 'sine',
            freq: midiToHz(notes[i]),
            start: now + i * 0.07,
            dur: 0.55,
            attack: 0.008,
            vol: 0.16,
          });
        }
        playTone(sfxGain, {
          type: 'sine',
          freq: midiToHz(48),
          start: now,
          dur: 0.85,
          attack: 0.02,
          vol: 0.18,
        });
      }
    } catch (_) {
      // Ignore audio initialization or autoplay restrictions
    }
  }

  function setContext(ctxUpdate) {
    if (!ctxUpdate || typeof ctxUpdate !== 'object') return;
    if (typeof ctxUpdate.skin === 'string' && TRACKS[ctxUpdate.skin]) {
      currentSkin = ctxUpdate.skin;
    }
    if (typeof ctxUpdate.phase === 'string') {
      currentPhase = ctxUpdate.phase;
    }
    if (typeof ctxUpdate.frenzyActive === 'boolean') {
      frenzyActive = ctxUpdate.frenzyActive;
    }

    const desiredTrack = resolveDesiredTrackKey();
    if (desiredTrack !== activeTrackKey) {
      activeTrackKey = desiredTrack;
      stepIndex = 0;
      syncCustomBgmTrack();
    } else if (customBgmEl) {
      customBgmEl.volume =
        currentPhase === 'celebrate' || currentPhase === 'completed'
          ? 0
          : Math.max(0, Math.min(1, masterVol * bgmBaseVol));
    }
  }

  function needsUserGesture() {
    if (!sfxEnabled && !bgmEnabled) return false;
    if (!audioCtx) return true;
    return audioCtx.state === 'suspended';
  }

  // Attempt auto-start immediately (succeeds automatically in OBS Browser Source!)
  try {
    if (sfxEnabled || bgmEnabled) {
      unlockAudio();
    }
  } catch (_) {
    // Wait for first pointer/key gesture in regular desktop browsers
  }

  if (typeof window.addEventListener === 'function') {
    const onFirstGesture = () => {
      unlockAudio();
      if (audioCtx && audioCtx.state === 'running') {
        window.removeEventListener('pointerdown', onFirstGesture);
        window.removeEventListener('keydown', onFirstGesture);
      }
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });
  }

  function getCohostTalkLevel() {
    const nowMs = Date.now();
    if (cohostAnalyser && cohostTimeDomain && cohostAudioEl && !cohostAudioEl.paused && !cohostAudioEl.ended) {
      try {
        cohostAnalyser.getByteTimeDomainData(cohostTimeDomain);
        let sumSq = 0;
        for (let i = 0; i < cohostTimeDomain.length; i += 1) {
          const norm = (cohostTimeDomain[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / cohostTimeDomain.length);
        return Math.min(1, rms * 5.2);
      } catch (_) {
        // Fallback below
      }
    }
    if (nowMs < cohostSpeakingUntilMs) {
      // Smooth organic syllable bounce for speechSynthesis fallback or muted preview
      const t = nowMs / 1000;
      const wave = Math.abs(Math.sin(t * 14.5)) * 0.72 + Math.abs(Math.sin(t * 23.1)) * 0.28;
      return cohostUsingFallbackSpeech ? wave : wave * 0.85;
    }
    return 0;
  }

  function speakCohost(payload) {
    if (!payload || typeof payload !== 'object') return;
    const rawDurationSec = Math.max(2.0, Number(payload.durationSec) || 3.5);
    const durationSec = Math.max(1.8, rawDurationSec / voicePitch);
    const nowMs = Date.now();
    cohostSpeakingUntilMs = nowMs + durationSec * 1000;
    cohostUsingFallbackSpeech = false;

    if (mutedAll) {
      return;
    }

    duckBgm(durationSec + 0.5);

    if (cohostAudioEl) {
      try {
        cohostAudioEl.pause();
      } catch (_) {
        // Ignore
      }
      cohostAudioEl = null;
      cohostAnalyser = null;
    }

    if (typeof payload.audioUrl === 'string' && payload.audioUrl.startsWith('/overlay/cohost/')) {
      try {
        const el = new Audio(payload.audioUrl);
        el.volume = Math.max(0, Math.min(1, masterVol * 0.95));
        el.preservesPitch = false;
        if ('mozPreservesPitch' in el) el.mozPreservesPitch = false;
        if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = false;
        el.playbackRate = voicePitch;
        const ctx = ensureAudioContext();
        if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(() => {});
        }
        // Only route through Web Audio Analyser when AudioContext is actively running;
        // attaching createMediaElementSource to a suspended AudioContext (e.g. TikTok LIVE Studio
        // Link source before user interaction) silently mutes the <audio> element in Chromium.
        if (
          ctx &&
          ctx.state === 'running' &&
          typeof ctx.createMediaElementSource === 'function' &&
          typeof ctx.createAnalyser === 'function'
        ) {
          try {
            const src = ctx.createMediaElementSource(el);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            analyser.connect(ctx.destination);
            cohostAnalyser = analyser;
            cohostTimeDomain = new Uint8Array(analyser.fftSize);
          } catch (_) {
            // If analyser attachment fails, audio element still plays normally
          }
        }
        el.addEventListener('ended', () => {
          cohostSpeakingUntilMs = 0;
        });
        cohostAudioEl = el;
        el.play().catch(() => {});
        return;
      } catch (_) {
        // Fall through to speechSynthesis fallback
      }
    }

    // Free browser speechSynthesis fallback when GEMINI_API_KEY is not yet configured
    if (
      sfxEnabled &&
      typeof window.speechSynthesis !== 'undefined' &&
      typeof window.SpeechSynthesisUtterance === 'function' &&
      typeof payload.text === 'string' &&
      payload.text.trim()
    ) {
      try {
        window.speechSynthesis.cancel();
        const utter = new window.SpeechSynthesisUtterance(payload.text.trim());
        utter.rate = 1.1;
        utter.pitch = 1.45;
        utter.volume = Math.max(0, Math.min(1, masterVol * 0.92));
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        const preferred = voices.find(
          (v) => /en/i.test(v.lang) && /aria|jenny|zira|google|natural|samantha/i.test(v.name),
        );
        if (preferred) {
          utter.voice = preferred;
        }
        cohostUsingFallbackSpeech = true;
        utter.onend = () => {
          cohostSpeakingUntilMs = 0;
          cohostUsingFallbackSpeech = false;
        };
        window.speechSynthesis.speak(utter);
      } catch (_) {
        // Visual speech bubble + bouncy mascot still animate cleanly
      }
    }
  }

  window.VaultOverlaySfx = {
    playSfx,
    setContext,
    unlockAudio,
    needsUserGesture,
    speakCohost,
    getCohostTalkLevel,
    isEnabled: () => sfxEnabled,
    isBgmEnabled: () => bgmEnabled,
  };
})();
