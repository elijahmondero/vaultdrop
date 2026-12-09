(() => {
  'use strict';

  const W = 380;
  const H = 676;
  const CX = 190;
  const CY = 336;

  const FONT_DISPLAY = "'Arial Rounded MT Bold', 'Segoe UI Rounded', 'Trebuchet MS', ui-rounded, sans-serif";
  const FONT_UI = "'Segoe UI Rounded', 'Arial Rounded MT Bold', 'Trebuchet MS', ui-rounded, sans-serif";

  const MAX_PROJECTILES = 55;
  const MAX_PARTICLES = 130;
  const MAX_FLOATING = 22;
  const MAX_SHOCKWAVES = 10;
  const MAX_VERIFIED_TICKER = 5;
  const RECONNECT_BACKOFF_MS = [1000, 2000, 5000];
  const TARGET_FPS = (() => {
    try {
      const search = window.location && typeof window.location.search === 'string' ? window.location.search : '';
      if (typeof URLSearchParams === 'function' && search) {
        const raw = new URLSearchParams(search).get('fps');
        if (raw !== null) {
          const parsed = Number(raw);
          if (Number.isFinite(parsed) && parsed >= 15 && parsed <= 60) {
            return parsed;
          }
        }
      }
    } catch (_) {
      // Fallback to default 30 FPS
    }
    return 30;
  })();
  const MIN_FRAME_MS = 1000 / TARGET_FPS;
  let needsImmediateRender = true;

  const THEMES = {
    christmas: {
      label: 'COZY WINTER',
      bgTop: '#bff0e6',
      bgMid: '#e6fbf7',
      bgBot: '#fff1eb',
      bokehA: 'rgba(255, 214, 102, 0.36)',
      bokehB: 'rgba(255, 143, 171, 0.28)',
      bossTop: '#ff6384',
      bossBot: '#e12d54',
      bossRim: '#ffffff',
      bossAccent: '#ffd43b',
      bossAccentDeep: '#f59f00',
      bossGlow: 'rgba(255, 198, 75, 0.50)',
      barStart: '#ff5c8a',
      barMid: '#ff924c',
      barEnd: '#ffd43b',
      cardBg: 'rgba(255, 255, 255, 0.88)',
      cardBorder: 'rgba(244, 114, 142, 0.42)',
      inkMain: '#2b1838',
      inkSub: '#573c66',
      mvpRowBg: 'rgba(255, 214, 102, 0.34)',
      mvpInk: '#8a4300',
      orbitStroke: 'rgba(43, 24, 56, 0.14)',
      titleStroke: '#5b1e3d',
      verifiedInk: '#047857',
      garlandWire: 'rgba(130, 82, 102, 0.36)',
      particle: 'snow',
      lights: ['#ff5c8a', '#ffb703', '#10b981', '#38bdf8', '#fb7185'],
    },
    newyear: {
      label: 'STARLIGHT PARTY',
      bgTop: '#ddd0ff',
      bgMid: '#f4e8ff',
      bgBot: '#ffeed9',
      bokehA: 'rgba(253, 224, 71, 0.38)',
      bokehB: 'rgba(244, 114, 182, 0.28)',
      bossTop: '#9b72ff',
      bossBot: '#6d39e8',
      bossRim: '#ffffff',
      bossAccent: '#facc15',
      bossAccentDeep: '#eab308',
      bossGlow: 'rgba(250, 204, 21, 0.52)',
      barStart: '#f472b6',
      barMid: '#fb923c',
      barEnd: '#facc15',
      cardBg: 'rgba(255, 255, 255, 0.88)',
      cardBorder: 'rgba(167, 139, 250, 0.48)',
      inkMain: '#2c1654',
      inkSub: '#5b3d85',
      mvpRowBg: 'rgba(253, 224, 71, 0.36)',
      mvpInk: '#854d0e',
      orbitStroke: 'rgba(76, 29, 149, 0.15)',
      titleStroke: '#4c1d95',
      verifiedInk: '#047857',
      garlandWire: 'rgba(109, 40, 217, 0.32)',
      particle: 'sparkle',
      lights: ['#f59e0b', '#ec4899', '#8b5cf6', '#38bdf8', '#fb923c'],
    },
    cyber: {
      label: 'PASTEL ARCADE',
      bgTop: '#bdeeff',
      bgMid: '#e2f5ff',
      bgBot: '#fde2f3',
      bokehA: 'rgba(56, 189, 248, 0.32)',
      bokehB: 'rgba(244, 114, 182, 0.30)',
      bossTop: '#38bdf8',
      bossBot: '#2563eb',
      bossRim: '#ffffff',
      bossAccent: '#22d3ee',
      bossAccentDeep: '#ec4899',
      bossGlow: 'rgba(56, 189, 248, 0.48)',
      barStart: '#06b6d4',
      barMid: '#8b5cf6',
      barEnd: '#ec4899',
      cardBg: 'rgba(255, 255, 255, 0.88)',
      cardBorder: 'rgba(56, 189, 248, 0.50)',
      inkMain: '#172554',
      inkSub: '#3b4d80',
      mvpRowBg: 'rgba(125, 211, 252, 0.34)',
      mvpInk: '#075985',
      orbitStroke: 'rgba(23, 37, 84, 0.14)',
      titleStroke: '#1e3a8a',
      verifiedInk: '#047857',
      garlandWire: 'rgba(30, 58, 138, 0.28)',
      particle: 'heart',
      lights: ['#06b6d4', '#ec4899', '#8b5cf6', '#10b981', '#f59e0b'],
    },
  };

  // Friendly pastel-vibrant gacha capsule avatar colors
  const AVATAR_COLORS = [
    { top: '#ff7b9c', bot: '#e13d6c' },
    { top: '#ffb36b', bot: '#ea6c2f' },
    { top: '#ffe066', bot: '#d99b14' },
    { top: '#5eead4', bot: '#0d9488' },
    { top: '#60c7ff', bot: '#2563eb' },
    { top: '#a78bfa', bot: '#6d28d9' },
    { top: '#f472b6', bot: '#be185d' },
    { top: '#86efac', bot: '#16a34a' },
    { top: '#fda4af', bot: '#e11d48' },
    { top: '#93c5fd', bot: '#4f46e5' },
  ];

  function playSfx(type) {
    if (window.VaultOverlaySfx && typeof window.VaultOverlaySfx.playSfx === 'function') {
      window.VaultOverlaySfx.playSfx(type);
    }
  }

  function syncAudioContext() {
    if (window.VaultOverlaySfx && typeof window.VaultOverlaySfx.setContext === 'function') {
      window.VaultOverlaySfx.setContext({
        skin: state.skin,
        phase: state.phase,
        frenzyActive: state.frenzyTime > 0,
      });
    }
  }

  function cleanHandle(raw) {
    const str = typeof raw === 'string' ? raw.trim() : '';
    if (!str) {
      return '@Viewer';
    }
    return str.startsWith('@') ? str : `@${str}`;
  }

  function hashColor(str) {
    let h = 0;
    for (let i = 0; i < str.length; i += 1) {
      h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
  }

  function initBgParticles() {
    const arr = [];
    for (let i = 0; i < 24; i += 1) {
      arr.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: 1.8 + Math.random() * 3.0,
        vy: 0.35 + Math.random() * 0.9,
        vx: (Math.random() - 0.5) * 0.35,
        a: 0.28 + Math.random() * 0.52,
        phase: Math.random() * Math.PI * 2,
      });
    }
    return arr;
  }

  const state = {
    vaultRunId: '',
    vaultCode: 'VD-001',
    tierName: 'Galaxy Vault',
    damageMode: 'all_gifts',
    prizeName: 'Galaxy',
    mvpCoins: 1000,
    finalName: 'Cap',
    finalCoins: 99,
    skin: 'christmas',
    phase: 'active',
    isSimulated: false,
    runMode: 'real',
    targetHp: 2600,
    damageDealt: 0,
    overtimeCoins: 0,
    overtimeLeft: 180,
    overtimeDurationSec: 180,
    celebrateLeft: 6,
    likes: 0,
    frenzyTime: 0,
    mvpHandle: null,
    finalBlowHandle: null,
    queuedTierName: null,
    oneShotShield: false,
    safeArcadeMode: true,
    showAvatars: true,
    cohostEnabled: true,
    cohostBubble: null,
    pipPetTime: 0,
    pipDanceTime: 0,
    demoAttackers: [],
    demoSpawnTimer: 0.4,
    demoHintTimer: 5.0,
    liveChat: [],
    pausedForManualStart: false,
    players: new Map(),
    sortedPlayers: [],
    playersDirty: true,
    verifiedTicker: [],
    spotlight: null,
    projectiles: [],
    particles: [],
    shockwaves: [],
    floatingTexts: [],
    zapBolts: [],
    confetti: [],
    bubbles: [],
    shake: 0,
    bossHitFlash: 0,
    bossSquash: 0,
    bgParticles: initBgParticles(),
  };

  function compareRaiders(a, b) {
    if (b.dmg !== a.dmg) {
      return b.dmg - a.dmg;
    }
    if (state.mvpHandle) {
      if (a.handle === state.mvpHandle && b.handle !== state.mvpHandle) {
        return -1;
      }
      if (b.handle === state.mvpHandle && a.handle !== state.mvpHandle) {
        return 1;
      }
    }
    if (a.firstReachedAtMs !== b.firstReachedAtMs) {
      return a.firstReachedAtMs - b.firstReachedAtMs;
    }
    return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
  }

  function getTopPlayers() {
    if (state.playersDirty) {
      state.sortedPlayers = Array.from(state.players.values()).sort(compareRaiders);
      state.playersDirty = false;
    }
    return state.sortedPlayers;
  }

  function getCrowdScale(totalCount) {
    if (totalCount <= 4) return 1.22;
    if (totalCount <= 6) return 1.1;
    if (totalCount <= 12) return 0.92;
    if (totalCount <= 18) return 0.78;
    return 0.7;
  }

  function avatarRadius(dmg, crowdScale) {
    const base = Math.min(29, Math.max(15, 15 + Math.log10(Math.max(1, dmg)) * 3.6));
    return Math.round(base * crowdScale);
  }

  function computeStageLayout(t) {
    const byDmg = getTopPlayers();
    const total = byDmg.length;
    const crowdScale = getCrowdScale(total);

    const innerCount = total <= 6 ? total : total <= 12 ? 6 : 8;
    const inner = byDmg.slice(0, innerCount);
    const innerSet = new Set(inner.map((p) => p.handle));

    const outerPool = byDmg
      .filter((p) => !innerSet.has(p.handle))
      .sort((a, b) => b.lastHit - a.lastHit)
      .slice(0, 12);

    const positioned = [];
    const innerRot = t * 0.16;
    const outerRot = -t * 0.11;

    const innerRx = total <= 6 ? 108 : 92;
    const innerRy = total <= 6 ? 78 : 68;
    for (let idx = 0; idx < inner.length; idx += 1) {
      const p = inner[idx];
      const ang = innerRot + (idx / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 2;
      const pull = p.lunge * 13;
      const bob = Math.sin(t * 2.4 + idx * 1.3) * 2.2;
      const x = CX + Math.cos(ang) * (innerRx - pull);
      const y = CY + Math.sin(ang) * (innerRy - pull * 0.85) + bob;
      const r = avatarRadius(p.dmg, crowdScale);
      p.renderX = x;
      p.renderY = y;
      positioned.push({ p, x, y, r, isLeader: idx === 0, ring: 'inner', rank: idx + 1 });
    }

    const outerRx = 132;
    const outerRy = 86;
    for (let idx = 0; idx < outerPool.length; idx += 1) {
      const p = outerPool[idx];
      const ang =
        outerRot + ((idx + 0.5) / Math.max(1, outerPool.length)) * Math.PI * 2 - Math.PI / 2;
      const pull = p.lunge * 12;
      const bob = Math.sin(t * 2.0 + idx * 1.1) * 1.8;
      const x = CX + Math.cos(ang) * (outerRx - pull);
      const y = CY + Math.sin(ang) * (outerRy - pull * 0.85) + bob;
      const r = Math.max(12, Math.round(avatarRadius(p.dmg, crowdScale) * 0.86));
      p.renderX = x;
      p.renderY = y;
      positioned.push({ p, x, y, r, isLeader: false, ring: 'outer', rank: 0 });
    }

    return { positioned, total, onStage: positioned.length, crowdScale };
  }

  function prependVerifiedDrop(entry) {
    if (!entry || !entry.handle || !entry.prize) {
      return;
    }
    const first = state.verifiedTicker[0];
    if (first && first.handle === entry.handle && first.prize === entry.prize) {
      return;
    }
    state.verifiedTicker.unshift({ handle: entry.handle, prize: entry.prize });
    if (state.verifiedTicker.length > MAX_VERIFIED_TICKER) {
      state.verifiedTicker.length = MAX_VERIFIED_TICKER;
    }
  }

  function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object') {
      return;
    }
    const prevRunId = state.vaultRunId;
    state.vaultRunId = snap.vaultRunId || '';
    state.vaultCode = snap.vaultCode || 'VD-001';
    state.tierName = snap.tierName || 'Galaxy Vault';
    state.damageMode = snap.damageMode || 'all_gifts';
    state.prizeName = snap.prizeName || 'Galaxy';
    state.mvpCoins = Number(snap.mvpCoins) || 0;
    state.finalName = snap.finalName || 'Cap';
    state.finalCoins = Number(snap.finalCoins) || 0;
    state.skin = THEMES[snap.skin] ? snap.skin : 'christmas';
    state.phase = snap.phase || 'active';
    state.isSimulated = Boolean(snap.isSimulated);
    state.runMode = snap.runMode || (state.isSimulated ? 'sandbox' : 'real');
    state.targetHp = Math.max(1, Number(snap.targetHp) || 1);
    state.damageDealt = Math.max(0, Number(snap.damageDealt) || 0);
    state.overtimeCoins = Math.max(0, Number(snap.overtimeCoins) || 0);
    state.overtimeLeft = Math.max(0, Number(snap.overtimeLeftSec) || 0);
    const defaultOtSec = state.isSimulated ? 15 : 180;
    if (prevRunId !== state.vaultRunId) {
      state.overtimeDurationSec = Math.max(defaultOtSec, state.overtimeLeft);
      if (prevRunId) {
        state.spotlight = null;
        state.projectiles = [];
        state.particles = [];
        state.shockwaves = [];
        state.floatingTexts = [];
        state.shake = 0;
        state.bossHitFlash = 0;
        state.bossSquash = 0;
      }
    } else {
      state.overtimeDurationSec = Math.max(state.overtimeDurationSec, state.overtimeLeft, 1);
    }
    state.celebrateLeft = Math.max(0, Number(snap.celebrateLeftSec) || 0);
    state.likes = Math.max(0, Number(snap.likes) || 0);
    state.frenzyTime = Math.max(0, Number(snap.frenzyLeftSec) || 0);
    state.mvpHandle = snap.mvpHandle ? cleanHandle(snap.mvpHandle) : null;
    state.finalBlowHandle = snap.finalBlowHandle ? cleanHandle(snap.finalBlowHandle) : null;
    state.queuedTierName = snap.queuedTierName ? String(snap.queuedTierName) : null;
    state.oneShotShield = Boolean(snap.oneShotShield);
    if (typeof snap.safeArcadeMode === 'boolean') {
      state.safeArcadeMode = snap.safeArcadeMode;
    }
    if (typeof snap.showAvatars === 'boolean') {
      state.showAvatars = snap.showAvatars;
    }
    if (typeof snap.cohostEnabled === 'boolean') {
      state.cohostEnabled = snap.cohostEnabled;
    }
    state.pausedForManualStart = Boolean(snap.pausedForManualStart);
    state.verifiedTicker = Array.isArray(snap.verifiedTicker)
      ? snap.verifiedTicker.slice(0, MAX_VERIFIED_TICKER)
      : [];

    const nextPlayers = new Map();
    const incomingRaiders = Array.isArray(snap.raiders) ? snap.raiders : [];
    for (let i = 0; i < incomingRaiders.length; i += 1) {
      const r = incomingRaiders[i];
      const handle = cleanHandle(r.handle);
      const existing = state.players.get(handle);
      const edgeAng = Math.random() * Math.PI * 2;
      const parsedFirstReached = Date.parse(r.firstReachedAt);
      const firstReachedAtMs = Number.isNaN(parsedFirstReached) ? i : parsedFirstReached;
      const parsedLastHit = Date.parse(r.lastHitAt);
      const lastHitAtMs = Number.isNaN(parsedLastHit) ? 0 : parsedLastHit;
      nextPlayers.set(handle, {
        handle,
        dmg: Math.max(0, Number(r.dmg) || 0),
        color: existing ? existing.color : hashColor(handle),
        avatarUrl:
          typeof r.avatarUrl === 'string' && r.avatarUrl.startsWith('/overlay/avatar/')
            ? r.avatarUrl
            : existing
              ? existing.avatarUrl || null
              : null,
        renderX: existing ? existing.renderX : CX + Math.cos(edgeAng) * 145,
        renderY: existing ? existing.renderY : CY + Math.sin(edgeAng) * 125,
        firstReachedAtMs,
        lastHit: existing ? Math.max(existing.lastHit, lastHitAtMs) : lastHitAtMs,
        lunge: existing ? existing.lunge : 0,
      });
    }
    state.players = nextPlayers;
    state.playersDirty = true;
    syncAudioContext();
  }

  function applyGiftHit(data) {
    if (!data || typeof data !== 'object') {
      return;
    }
    const handle = cleanHandle(data.handle);
    const rawDamage = data.damageAmount != null ? data.damageAmount : data.totalCoins;
    const coins = Math.max(0, Number(rawDamage) || 0);
    const nowMs = Date.now();

    let p = state.players.get(handle);
    if (!p) {
      const edgeAng = Math.random() * Math.PI * 2;
      p = {
        handle,
        dmg: 0,
        color: hashColor(handle),
        avatarUrl: null,
        renderX: CX + Math.cos(edgeAng) * 145,
        renderY: CY + Math.sin(edgeAng) * 125,
        firstReachedAtMs: nowMs,
        lastHit: nowMs,
        lunge: 0,
      };
      state.players.set(handle, p);
    }

    if (typeof data.avatarUrl === 'string' && data.avatarUrl.startsWith('/overlay/avatar/')) {
      p.avatarUrl = data.avatarUrl;
    }

    p.dmg += coins;
    if (coins > 0) {
      p.firstReachedAtMs = nowMs;
    }
    p.lastHit = nowMs;
    p.lunge = 1;

    state.damageDealt = Math.max(0, Number(data.damageDealt) || 0);
    state.overtimeCoins = Math.max(0, Number(data.overtimeCoins) || 0);
    state.mvpHandle = data.mvpHandle ? cleanHandle(data.mvpHandle) : state.mvpHandle;
    state.finalBlowHandle = data.finalBlowHandle
      ? cleanHandle(data.finalBlowHandle)
      : state.finalBlowHandle;
    state.playersDirty = true;

    const px = p.renderX ?? CX + 135;
    const py = p.renderY ?? CY;

    if (state.projectiles.length >= MAX_PROJECTILES) {
      state.projectiles.shift();
    }
    state.projectiles.push({
      x: px,
      y: py,
      tx: CX + (Math.random() - 0.5) * 24,
      ty: CY + (Math.random() - 0.5) * 24,
      progress: 0,
      speed: coins >= 500 ? 0.085 : 0.115,
      color: coins >= 1000 ? '#ffe066' : coins >= 100 ? '#7dd3fc' : '#f9a8d4',
      width: coins >= 1000 ? 6 : coins >= 100 ? 3.8 : 2.4,
      coins,
    });

    const theme = THEMES[state.skin] || THEMES.christmas;
    const giftName = typeof data.giftName === 'string' && data.giftName ? data.giftName : 'Gift';

    if (data.shieldCapped) {
      state.spotlight = {
        kind: 'bolt',
        text: `ONE-SHOT SHIELD! ${handle} sent ${giftName}!`,
        sub: `+${coins.toLocaleString()} MVP DMG • Vault HP capped at 50%!`,
        timer: 4.2,
      };
      playSfx('dethrone');
    } else if (data.dethronedHandle) {
      const prevTop = cleanHandle(data.dethronedHandle);
      state.spotlight = {
        kind: 'crown',
        text: `NEW #1 LEADER: ${handle}!`,
        sub: `Passed ${prevTop} with ${giftName} (+${coins.toLocaleString()})`,
        timer: 4.0,
      };
      playSfx('dethrone');
    } else if (coins >= 99 && Number(data.unitCoins) > 0) {
      state.spotlight = {
        kind: 'gift',
        text: `${handle} sent ${giftName}!`,
        sub: `+${coins.toLocaleString()} DMG • Go follow ${handle}!`,
        timer: 3.4,
      };
      playSfx(coins >= 500 ? 'big' : 'hit');
    } else if (Number(data.unitCoins) === 0) {
      playSfx('like');
    } else {
      playSfx('hit');
    }

    state.bossHitFlash = 1;
    state.bossSquash = Math.min(1.2, state.bossSquash + (coins >= 1000 ? 1.0 : coins >= 99 ? 0.65 : 0.35));
    state.shake = Math.max(state.shake, coins >= 1000 ? 8 : coins >= 100 ? 4 : 1.5);

    if (state.shockwaves.length >= MAX_SHOCKWAVES) {
      state.shockwaves.shift();
    }
    state.shockwaves.push({
      x: CX,
      y: CY,
      r: 36,
      maxR: coins >= 1000 ? 115 : coins >= 99 ? 86 : 64,
      color: coins >= 1000 ? '#ffe066' : theme.bossAccent,
      life: 1,
    });

    if (coins > 0) {
      if (state.floatingTexts.length >= MAX_FLOATING) {
        state.floatingTexts.shift();
      }
      state.floatingTexts.push({
        x: CX + (Math.random() - 0.5) * 64,
        y: CY - 44 + (Math.random() - 0.5) * 18,
        text: `-${coins.toLocaleString()}`,
        color: coins >= 1000 ? '#ffe066' : coins >= 100 ? '#7dd3fc' : '#ffffff',
        size: coins >= 1000 ? 21 : coins >= 100 ? 15 : 12,
        life: 1,
      });
    }

    const sparkCount = coins >= 1000 ? 18 : coins >= 100 ? 10 : 4;
    const shapes = ['star', 'heart', 'dot'];
    for (let i = 0; i < sparkCount; i += 1) {
      if (state.particles.length >= MAX_PARTICLES) {
        state.particles.shift();
      }
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * (coins >= 1000 ? 4.8 : 2.8);
      state.particles.push({
        x: CX,
        y: CY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 0.6,
        r: 2.5 + Math.random() * 3.2,
        shape: shapes[i % shapes.length],
        color:
          coins >= 1000
            ? i % 2 === 0
              ? '#ffe066'
              : '#ff8fab'
            : theme.lights[i % theme.lights.length],
        life: 1,
      });
    }
  }

  function handleOverlayEvent(msg) {
    if (!msg || typeof msg !== 'object') {
      return;
    }
    needsImmediateRender = true;

    switch (msg.type) {
      case 'snapshot': {
        applySnapshot(msg.data);
        break;
      }
      case 'gift_hit': {
        applyGiftHit(msg.data);
        break;
      }
      case 'vip_support': {
        if (msg.data) {
          const vipHandle = cleanHandle(msg.data.handle);
          const vipGift = msg.data.giftName || 'Gift';
          const vipCoins = Math.max(0, Number(msg.data.totalCoins) || 0);
          const modeHint =
            msg.data.damageMode === 'likes_only'
              ? 'Free Likes Round — Tap Likes to rank #1!'
              : '1-Coin Round — Send Roses to hit HP!';
          state.spotlight = {
            kind: 'crown',
            text: `VIP SUPPORT: ${vipHandle} sent ${vipGift}!`,
            sub: `Thank you! (+${vipCoins.toLocaleString()} coins) • ${modeHint}`,
            timer: 4.5,
          };
          state.bossSquash = 0.85;
          for (let i = 0; i < 18; i += 1) {
            if (state.particles.length >= MAX_PARTICLES) {
              state.particles.shift();
            }
            const ang = Math.random() * Math.PI * 2;
            const spd = 1.6 + Math.random() * 4.2;
            state.particles.push({
              x: CX,
              y: CY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 0.8,
              r: 3 + Math.random() * 3,
              shape: i % 2 === 0 ? 'star' : 'heart',
              color: i % 2 === 0 ? '#ffe066' : '#f472b6',
              life: 1,
            });
          }
          playSfx(vipCoins >= 100 ? 'dethrone' : 'big');
        }
        break;
      }
      case 'like_update': {
        if (msg.data) {
          state.likes = Math.max(0, Number(msg.data.likes) || 0);
          const deltaLikes = Math.max(0, Number(msg.data.deltaLikes) || 0);
          const likerHandle = msg.data.handle ? cleanHandle(msg.data.handle) : null;
          const liker = likerHandle ? state.players.get(likerHandle) : null;
          if (liker && typeof msg.data.avatarUrl === 'string' && msg.data.avatarUrl.startsWith('/overlay/avatar/')) {
            liker.avatarUrl = msg.data.avatarUrl;
          }
          if (deltaLikes > 0) {
            const burstCount = Math.min(3, Math.max(1, Math.ceil(deltaLikes / 12)));
            for (let i = 0; i < burstCount; i += 1) {
              const ang = Math.random() * Math.PI * 2;
              const startX = liker ? liker.renderX : CX + Math.cos(ang) * 136;
              const startY = liker ? liker.renderY : CY + Math.sin(ang) * 90;
              if (state.projectiles.length >= MAX_PROJECTILES) {
                state.projectiles.shift();
              }
              state.projectiles.push({
                x: startX,
                y: startY,
                tx: CX + (Math.random() - 0.5) * 18,
                ty: CY + (Math.random() - 0.5) * 18,
                progress: 0,
                speed: 0.08 + Math.random() * 0.04,
                color: i % 2 === 0 ? '#f472b6' : '#fb7185',
                width: 3.2,
                shape: 'heart',
              });
            }
            if (state.damageMode !== 'likes_only') {
              state.bossSquash = Math.max(state.bossSquash, 0.25);
              if (state.floatingTexts.length >= MAX_FLOATING) {
                state.floatingTexts.shift();
              }
              state.floatingTexts.push({
                x: CX + (Math.random() - 0.5) * 44,
                y: CY - 34,
                text: `+${deltaLikes.toLocaleString()} LIKES`,
                color: '#f472b6',
                size: 11.5,
                life: 0.9,
              });
            }
            playSfx('like');
          }
        }
        break;
      }
      case 'frenzy_start': {
        if (msg.data) {
          state.frenzyTime = Math.max(0, Number(msg.data.durationSec) || 6.0);
          state.likes = Math.max(0, Number(msg.data.likes) || 0);
        } else {
          state.frenzyTime = 6.0;
        }
        state.spotlight = {
          kind: 'heart',
          text: 'FRENZY BOOST ACTIVATED!',
          sub: '1,000 Likes reached — Keep tapping!',
          timer: 3.5,
        };
        syncAudioContext();
        playSfx('frenzy');
        break;
      }
      case 'overtime_start': {
        if (msg.data) {
          state.phase = 'overtime';
          const otSec = Math.max(1, Number(msg.data.overtimeLeftSec) || (state.isSimulated ? 15 : 180));
          state.overtimeLeft = otSec;
          state.overtimeDurationSec = otSec;
          state.finalBlowHandle = cleanHandle(msg.data.finalBlowHandle);
          state.overtimeCoins = Math.max(0, Number(msg.data.overtimeCoins) || 0);
          state.shake = Math.max(state.shake, 12);
          state.bossSquash = 1.2;
          state.spotlight = {
            kind: 'bolt',
            text: `VAULT CRACKED BY ${state.finalBlowHandle}!`,
            sub: 'Last Hit locked — Overtime Snipe for #1 MVP!',
            timer: 4.5,
          };
          syncAudioContext();
          playSfx('overtime');
        }
        break;
      }
      case 'vault_finalized': {
        if (msg.data) {
          state.phase = 'celebrate';
          state.overtimeLeft = 0;
          state.celebrateLeft = Math.max(0, Number(msg.data.celebrateLeftSec) || 6);
          state.mvpHandle = msg.data.mvpHandle ? cleanHandle(msg.data.mvpHandle) : state.mvpHandle;
          state.finalBlowHandle = msg.data.finalBlowHandle
            ? cleanHandle(msg.data.finalBlowHandle)
            : state.finalBlowHandle;
          state.playersDirty = true;
          if (msg.data.verifiedDrop) {
            prependVerifiedDrop(msg.data.verifiedDrop);
          }
          syncAudioContext();
          playSfx('win');
        }
        break;
      }
      case 'skin_changed': {
        if (msg.data && THEMES[msg.data.skin]) {
          state.skin = msg.data.skin;
          syncAudioContext();
        }
        break;
      }
      case 'verified_drop': {
        if (msg.data) {
          prependVerifiedDrop(msg.data);
          state.spotlight = state.safeArcadeMode
            ? {
                kind: 'crown',
                text: `HALL OF FAME: ${cleanHandle(msg.data.handle)}`,
                sub: 'Vault Champion Shoutout!',
                timer: 3.5,
              }
            : {
                kind: 'check',
                text: `VERIFIED DROP: ${cleanHandle(msg.data.handle)}`,
                sub: `Won ${msg.data.prize}!`,
                timer: 3.5,
              };
        }
        break;
      }
      case 'vault_reset': {
        state.projectiles = [];
        state.particles = [];
        state.shockwaves = [];
        state.floatingTexts = [];
        state.zapBolts = [];
        state.confetti = [];
        state.bubbles = [];
        state.pipPetTime = 0;
        state.pipDanceTime = 0;
        state.spotlight = null;
        state.shake = 0;
        state.bossHitFlash = 0;
        state.bossSquash = 0;
        state.players = new Map();
        state.playersDirty = true;
        if (msg.data && msg.data.snapshot) {
          applySnapshot(msg.data.snapshot);
        }
        break;
      }
      case 'chat_effect': {
        if (msg.data && typeof msg.data.effect === 'string') {
          triggerChatEffect(msg.data.effect, msg.data.handle);
        }
        break;
      }
      case 'chat_message': {
        if (msg.data && typeof msg.data.text === 'string' && msg.data.text.trim()) {
          state.liveChat.push({
            handle: cleanHandle(msg.data.handle),
            text: msg.data.text.trim().slice(0, 68),
            timer: 24.0,
          });
          while (state.liveChat.length > 2) {
            state.liveChat.shift();
          }
        }
        break;
      }
      case 'cohost_state': {
        if (msg.data && typeof msg.data.enabled === 'boolean') {
          state.cohostEnabled = msg.data.enabled;
          if (!state.cohostEnabled) {
            state.cohostBubble = null;
          }
        }
        break;
      }
      case 'cohost_speak': {
        if (msg.data && typeof msg.data.text === 'string' && msg.data.text.trim()) {
          const dur = Math.max(2.6, Number(msg.data.durationSec) || 4.0);
          state.cohostBubble = {
            text: msg.data.text.trim(),
            mood: msg.data.mood || 'happy',
            timer: dur + 1.0,
            totalTimer: dur + 1.0,
          };
          if (window.VaultOverlaySfx && typeof window.VaultOverlaySfx.speakCohost === 'function') {
            window.VaultOverlaySfx.speakCohost(msg.data);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function triggerChatEffect(effect, rawHandle) {
    const handle = cleanHandle(rawHandle);
    const confettiColors = ['#ff5c8a', '#ffe066', '#38bdf8', '#a78bfa', '#34d399', '#fb923c'];

    if (effect === 'pet') {
      state.pipPetTime = 3.2;
      for (let i = 0; i < 10; i += 1) {
        if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
        state.particles.push({
          x: 342 + (Math.random() - 0.5) * 34,
          y: 374 + (Math.random() - 0.5) * 14,
          vx: (Math.random() - 0.5) * 1.1,
          vy: -(0.9 + Math.random() * 1.5),
          r: 3.4 + Math.random() * 2.2,
          shape: 'heart',
          color: i % 2 === 0 ? '#ff5c8a' : '#fda4af',
          life: 1.15,
        });
      }
      if (state.floatingTexts.length >= MAX_FLOATING) state.floatingTexts.shift();
      state.floatingTexts.push({
        x: 320,
        y: 350,
        text: 'PURRR~',
        color: '#fda4af',
        size: 12,
        life: 1.0,
      });
      if (!state.cohostBubble) {
        state.cohostBubble = {
          text: `Purrr~ thanks for the pets, ${handle}!`,
          mood: 'happy',
          timer: 2.8,
          totalTimer: 2.8,
        };
      }
      playSfx('pet');
      return;
    }

    if (effect === 'confetti') {
      for (let i = 0; i < 32; i += 1) {
        if (state.confetti.length >= 45) state.confetti.shift();
        const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
        const spd = 2.0 + Math.random() * 3.8;
        state.confetti.push({
          x: 60 + Math.random() * (W - 120),
          y: 235 + Math.random() * 65,
          vx: Math.cos(ang) * spd + (Math.random() - 0.5) * 1.4,
          vy: Math.sin(ang) * spd - 0.8,
          w: 4 + Math.random() * 3.5,
          h: 2.5 + Math.random() * 2.2,
          phase: Math.random() * Math.PI * 2,
          spin: 4 + Math.random() * 6,
          color: confettiColors[i % confettiColors.length],
          life: 1.4 + Math.random() * 0.5,
        });
      }
      if (state.floatingTexts.length >= MAX_FLOATING) state.floatingTexts.shift();
      state.floatingTexts.push({
        x: W / 2,
        y: 248,
        text: `CONFETTI! ${handle}`,
        color: '#ffe066',
        size: 13.5,
        life: 1.15,
      });
      playSfx('confetti');
      return;
    }

    if (effect === 'zap') {
      const startX = CX + (Math.random() - 0.5) * 90;
      const startY = 178;
      const pts = [{ x: startX, y: startY }];
      const segments = 6;
      for (let i = 1; i < segments; i += 1) {
        const frac = i / segments;
        pts.push({
          x: startX + (CX - startX) * frac + (Math.random() - 0.5) * 32,
          y: startY + (CY - startY) * frac,
        });
      }
      pts.push({ x: CX, y: CY - 10 });
      if (state.zapBolts.length >= 6) state.zapBolts.shift();
      state.zapBolts.push({ points: pts, life: 0.6, maxLife: 0.6 });

      state.bossHitFlash = Math.max(state.bossHitFlash, 0.85);
      state.bossSquash = Math.max(state.bossSquash, 0.72);
      state.shake = Math.max(state.shake, 5.5);

      if (state.shockwaves.length >= MAX_SHOCKWAVES) state.shockwaves.shift();
      state.shockwaves.push({
        x: CX,
        y: CY,
        r: 34,
        maxR: 98,
        color: '#38bdf8',
        life: 1,
      });

      for (let i = 0; i < 14; i += 1) {
        if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
        const ang = Math.random() * Math.PI * 2;
        const spd = 2.0 + Math.random() * 3.8;
        state.particles.push({
          x: CX,
          y: CY,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 0.5,
          r: 2.8 + Math.random() * 2.8,
          shape: 'star',
          color: i % 2 === 0 ? '#7dd3fc' : '#ffe066',
          life: 1.0,
        });
      }
      if (state.floatingTexts.length >= MAX_FLOATING) state.floatingTexts.shift();
      state.floatingTexts.push({
        x: CX,
        y: CY - 54,
        text: `ZAP! ${handle}`,
        color: '#7dd3fc',
        size: 14,
        life: 1.1,
      });
      playSfx('zap');
      return;
    }

    if (effect === 'dance') {
      state.pipDanceTime = 4.0;
      for (let i = 0; i < 10; i += 1) {
        if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
        state.particles.push({
          x: 342 + (Math.random() - 0.5) * 42,
          y: 374 + (Math.random() - 0.5) * 16,
          vx: (Math.random() - 0.5) * 1.2,
          vy: -(0.85 + Math.random() * 1.35),
          r: 4.5 + Math.random() * 2.0,
          shape: 'note',
          color: confettiColors[i % confettiColors.length],
          life: 1.35,
        });
      }
      if (!state.cohostBubble) {
        state.cohostBubble = {
          text: `Boogie time! Pip is dancing for ${handle}!`,
          mood: 'hype',
          timer: 3.0,
          totalTimer: 3.0,
        };
      }
      playSfx('dance');
      return;
    }

    if (effect === 'bubbles') {
      const bubbleColors = [
        'rgba(125, 211, 252, 0.55)',
        'rgba(249, 168, 212, 0.55)',
        'rgba(196, 181, 253, 0.55)',
        'rgba(110, 231, 183, 0.52)',
      ];
      for (let i = 0; i < 18; i += 1) {
        if (state.bubbles.length >= 24) state.bubbles.shift();
        state.bubbles.push({
          x: 28 + Math.random() * (W - 56),
          y: 418 + Math.random() * 34,
          r: 6 + Math.random() * 9.5,
          vy: 0.9 + Math.random() * 1.25,
          swayAmp: 0.4 + Math.random() * 0.7,
          phase: Math.random() * Math.PI * 2,
          tint: bubbleColors[i % bubbleColors.length],
          life: 2.8 + Math.random() * 1.2,
        });
      }
      if (state.floatingTexts.length >= MAX_FLOATING) state.floatingTexts.shift();
      state.floatingTexts.push({
        x: W / 2,
        y: 252,
        text: `BUBBLES! ${handle}`,
        color: '#bae6fd',
        size: 13.5,
        life: 1.1,
      });
      playSfx('bubbles');
    }
  }

  function connectOverlaySocket() {
    let attempt = 0;
    let socket = null;
    let reconnectTimer = null;

    function scheduleReconnect() {
      if (reconnectTimer !== null) {
        return;
      }
      const delayMs = RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)];
      attempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        openSocket();
      }, delayMs);
    }

    function openSocket() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/overlay`;
      try {
        socket = new WebSocket(wsUrl);
      } catch (_) {
        scheduleReconnect();
        return;
      }

      socket.addEventListener('open', () => {
        attempt = 0;
      });

      socket.addEventListener('message', (event) => {
        try {
          const parsed = JSON.parse(event.data);
          handleOverlayEvent(parsed);
        } catch (_) {
          // Ignore malformed frame
        }
      });

      socket.addEventListener('close', () => {
        scheduleReconnect();
      });

      socket.addEventListener('error', () => {
        try {
          socket.close();
        } catch (_) {
          // Ignore close error
        }
      });
    }

    openSocket();
  }

  // =========================================================================
  // CANVAS 2D VECTOR GRAPHICS (Cozy Gacha Vault)
  // =========================================================================
  const canvas = document.getElementById('gameCanvas');
  if (!canvas || typeof canvas.getContext !== 'function') {
    return;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const HAS_SCALE = typeof ctx.scale === 'function';
  const HAS_CLIP = typeof ctx.clip === 'function';
  const HAS_QUAD = typeof ctx.quadraticCurveTo === 'function';
  const HAS_STROKE_TEXT = typeof ctx.strokeText === 'function';
  const HAS_SET_TRANSFORM = typeof ctx.setTransform === 'function';
  const HAS_DRAW_IMAGE = typeof ctx.drawImage === 'function';

  // Local proxied TikTok viewer avatar cache (zero external URLs; only `/overlay/avatar/<id>.img`)
  const avatarImgCache = new Map();
  function getLoadedAvatarImage(localUrl) {
    if (!localUrl || typeof localUrl !== 'string' || !localUrl.startsWith('/overlay/avatar/')) {
      return null;
    }
    if (typeof window.Image !== 'function') {
      return null;
    }
    let entry = avatarImgCache.get(localUrl);
    if (!entry) {
      const img = new window.Image();
      entry = { img, failed: false, retryAt: 0 };
      img.onerror = () => {
        entry.failed = true;
        entry.retryAt = Date.now() + 2500;
      };
      img.onload = () => {
        entry.failed = false;
        needsImmediateRender = true;
      };
      img.src = localUrl;
      avatarImgCache.set(localUrl, entry);
      if (avatarImgCache.size > 120) {
        const oldest = avatarImgCache.keys().next().value;
        if (oldest !== undefined) avatarImgCache.delete(oldest);
      }
    } else if (entry.failed && Date.now() >= entry.retryAt) {
      entry.failed = false;
      entry.retryAt = Date.now() + 6000;
      entry.img.src = `${localUrl}?r=${Date.now()}`;
    }
    if (!entry.failed && entry.img.complete && entry.img.naturalWidth > 0) {
      return entry.img;
    }
    return null;
  }

  // Optional custom PNGTuber drop-in images (/overlay/cohost/cohost-idle.png, cohost-talk.png, cohost-hype.png)
  const customCohostArt = { idle: null, talk: null, hype: null };
  if (typeof window.Image === 'function' && Array.isArray(window.VaultOverlayCohostFiles)) {
    const files = window.VaultOverlayCohostFiles;
    for (let i = 0; i < files.length; i += 1) {
      const f = String(files[i]);
      const lower = f.toLowerCase();
      const slot = lower.startsWith('cohost-idle.')
        ? 'idle'
        : lower.startsWith('cohost-talk.')
          ? 'talk'
          : lower.startsWith('cohost-hype.')
            ? 'hype'
            : null;
      if (slot) {
        const img = new window.Image();
        img.src = `/overlay/cohost-art/${f}`;
        customCohostArt[slot] = img;
      }
    }
  }

  function wrapLines(text, maxWidth, maxLines) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    for (let i = 0; i < words.length; i += 1) {
      const test = current ? `${current} ${words[i]}` : words[i];
      if (ctx.measureText(test).width <= maxWidth || !current) {
        current = test;
      } else {
        lines.push(current);
        current = words[i];
        if (lines.length >= maxLines - 1) {
          break;
        }
      }
    }
    if (current && lines.length < maxLines) {
      let finalLine = current;
      if (ctx.measureText(finalLine).width > maxWidth) {
        while (finalLine.length > 4 && ctx.measureText(`${finalLine}…`).width > maxWidth) {
          finalLine = finalLine.slice(0, -1);
        }
        finalLine = `${finalLine}…`;
      }
      lines.push(finalLine);
    }
    return lines;
  }

  function drawCohostPngtuber(theme, t) {
    if (!state.cohostEnabled) {
      return;
    }

    const talkLevel =
      window.VaultOverlaySfx && typeof window.VaultOverlaySfx.getCohostTalkLevel === 'function'
        ? window.VaultOverlaySfx.getCohostTalkLevel()
        : state.cohostBubble
          ? Math.abs(Math.sin(t * 14)) * 0.7
          : 0;
    const isTalking = talkLevel > 0.08;
    const isPetted = state.pipPetTime > 0;
    const isDancing = state.pipDanceTime > 0;
    const mood = state.cohostBubble ? state.cohostBubble.mood : 'happy';
    const isHype = mood === 'hype' || mood === 'celebrate' || mood === 'shock' || isDancing;

    const cx = 342 + (isDancing ? Math.sin(t * 14) * 4.5 : 0);
    const cy = 382;
    const r = 19;
    const bounce = isTalking
      ? -talkLevel * 4.5
      : isDancing
        ? -Math.abs(Math.sin(t * 14)) * 5.5
        : isPetted
          ? -Math.abs(Math.sin(t * 9)) * 3.2
          : Math.sin(t * 2.8) * 1.2;
    const drawY = cy + bounce;

    // 1. Speech Bubble (takes priority cleanly beside Pip, above TikTok's bottom UI!)
    if (state.cohostBubble) {
      const bx = 16;
      const by = 376;
      const bw = 284;
      const bh = 46;
      drawRoundedRect(bx, by + 2, bw, bh, 15);
      ctx.fillStyle = 'rgba(43, 24, 56, 0.14)';
      ctx.fill();
      drawRoundedRect(bx, by, bw, bh, 15);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isHype ? '#f59e0b' : '#fb7185';
      ctx.stroke();

      // Cute speech bubble pointer toward Pip
      ctx.beginPath();
      ctx.moveTo(bx + bw - 1, by + 18);
      ctx.lineTo(bx + bw + 9, by + 24);
      ctx.lineTo(bx + bw - 1, by + 30);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.fill();
      ctx.strokeStyle = isHype ? '#f59e0b' : '#fb7185';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Clean 2-line wrapped commentary
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `800 10.5px ${FONT_UI}`;
      ctx.fillStyle = theme.inkMain || '#2b1838';
      const lines = wrapLines(state.cohostBubble.text, bw - 22, 2);
      if (lines.length === 1) {
        ctx.fillText(lines[0], bx + 11, by + bh / 2 + 0.5);
      } else if (lines.length >= 2) {
        ctx.fillText(lines[0], bx + 11, by + 16.5);
        ctx.fillText(lines[1], bx + 11, by + 32.5);
      }
    }

    // 2. Pip Full-Body Chibi Cat + Speaking Aura
    ctx.save();
    if (isTalking) {
      ctx.beginPath();
      ctx.arc(cx, drawY + 10, r + 11 + talkLevel * 3, 0, Math.PI * 2);
      ctx.fillStyle = isHype ? 'rgba(250, 204, 21, 0.30)' : 'rgba(251, 113, 133, 0.24)';
      ctx.fill();
    }

    // Check optional custom drop-in PNGTuber art first!
    const customImg =
      isHype && customCohostArt.hype && customCohostArt.hype.complete && customCohostArt.hype.naturalWidth > 0
        ? customCohostArt.hype
        : isTalking && customCohostArt.talk && customCohostArt.talk.complete && customCohostArt.talk.naturalWidth > 0
          ? customCohostArt.talk
          : customCohostArt.idle && customCohostArt.idle.complete && customCohostArt.idle.naturalWidth > 0
            ? customCohostArt.idle
            : null;

    if (customImg && HAS_DRAW_IMAGE) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, drawY + 8, r + 5, 0, Math.PI * 2);
      if (HAS_CLIP) ctx.clip();
      ctx.drawImage(customImg, cx - (r + 5), drawY + 8 - (r + 5), (r + 5) * 2, (r + 5) * 2);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, drawY + 8, r + 5, 0, Math.PI * 2);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = isTalking ? '#f59e0b' : '#ffffff';
      ctx.stroke();
    } else {
      // Soft ground shadow under Pip's paws
      ctx.fillStyle = 'rgba(43, 24, 56, 0.14)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + 32, 18, 4.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Animated swishing kitty tail (wags faster when talking, dancing, or petted!)
      const tailSpeed = isTalking || isDancing ? 12.0 : isPetted ? 9.5 : 3.2;
      const tailWag = Math.sin(t * tailSpeed) * (isTalking || isDancing || isPetted ? 6.0 : 3.2);
      ctx.save();
      ctx.lineCap = 'round';
      // Tail outline
      ctx.strokeStyle = '#c08457';
      ctx.lineWidth = 8.4;
      ctx.beginPath();
      ctx.moveTo(cx + 10, drawY + 26);
      if (HAS_QUAD) {
        ctx.quadraticCurveTo(cx + 28, drawY + 23 + tailWag * 0.4, cx + 25 + tailWag * 0.5, drawY + 8 + tailWag * 0.6);
      } else {
        ctx.lineTo(cx + 25, drawY + 12);
      }
      ctx.stroke();
      // Tail creamy-peach fill
      ctx.strokeStyle = '#ffe8d6';
      ctx.lineWidth = 5.4;
      ctx.stroke();
      // Caramel tip on tail!
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(cx + 25 + tailWag * 0.5, drawY + 8 + tailWag * 0.6, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Chibi sitting body (plush pear silhouette)
      const bodyGrad = ctx.createLinearGradient(cx, drawY + 10, cx, drawY + 32);
      bodyGrad.addColorStop(0, '#fff9f2');
      bodyGrad.addColorStop(1, '#ffe4cc');
      ctx.beginPath();
      ctx.ellipse(cx, drawY + 21, 14.5, 11.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#c08457';
      ctx.stroke();

      // Soft snowy-cream belly patch
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(cx, drawY + 22.5, 8.2, 6.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Cute little sitting back feet / beans!
      ctx.fillStyle = '#fff5ea';
      ctx.strokeStyle = '#c08457';
      ctx.lineWidth = 1.5;
      // Left foot
      ctx.beginPath();
      ctx.ellipse(cx - 10, drawY + 29.5, 5.4, 3.6, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Right foot
      ctx.beginPath();
      ctx.ellipse(cx + 10, drawY + 29.5, 5.4, 3.6, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Tiny pink toe-bean dots on feet
      ctx.fillStyle = '#fda4af';
      ctx.beginPath();
      ctx.arc(cx - 10, drawY + 29.8, 1.8, 0, Math.PI * 2);
      ctx.arc(cx + 10, drawY + 29.8, 1.8, 0, Math.PI * 2);
      ctx.fill();

      // Cute little front paws (bounce slightly when Pip talks or dances!)
      const pawLift = isTalking
        ? -talkLevel * 2.5
        : isDancing
          ? -Math.abs(Math.sin(t * 14)) * 3.4
          : isPetted
            ? -1.6
            : 0;
      ctx.fillStyle = '#fff9f2';
      ctx.strokeStyle = '#c08457';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(cx - 6.5, drawY + 22 + pawLift, 3.6, 4.4, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx + 6.5, drawY + 22 + pawLift, 3.6, 4.4, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Perky triangular cat ears
      ctx.fillStyle = '#fff5ea';
      ctx.strokeStyle = '#c08457';
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      // Left ear
      ctx.beginPath();
      ctx.moveTo(cx - 16, drawY - 7);
      ctx.lineTo(cx - 14.5, drawY - r - 8);
      ctx.lineTo(cx - 3.5, drawY - r + 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Right ear
      ctx.beginPath();
      ctx.moveTo(cx + 16, drawY - 7);
      ctx.lineTo(cx + 14.5, drawY - r - 8);
      ctx.lineTo(cx + 3.5, drawY - r + 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Soft strawberry-pink inner ears
      ctx.fillStyle = '#fda4af';
      ctx.beginPath();
      ctx.moveTo(cx - 13.8, drawY - 8.5);
      ctx.lineTo(cx - 13, drawY - r - 4);
      ctx.lineTo(cx - 6.2, drawY - r + 1.5);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx + 13.8, drawY - 8.5);
      ctx.lineTo(cx + 13, drawY - r - 4);
      ctx.lineTo(cx + 6.2, drawY - r + 1.5);
      ctx.closePath();
      ctx.fill();

      // Plush creamy peach-white kitty head
      const headGrad = ctx.createLinearGradient(cx, drawY - r, cx, drawY + r);
      headGrad.addColorStop(0, '#fffdf9');
      headGrad.addColorStop(1, '#ffe8d6');
      ctx.beginPath();
      ctx.ellipse(cx, drawY + 1, r + 1.5, r - 1.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = headGrad;
      ctx.fill();
      ctx.lineWidth = 1.9;
      ctx.strokeStyle = isTalking ? '#f59e0b' : '#c08457';
      ctx.stroke();

      // Cute pastel caramel calico forehead patch + tabby stripes
      ctx.fillStyle = 'rgba(251, 146, 60, 0.36)';
      ctx.beginPath();
      ctx.ellipse(cx + 7.5, drawY - 10.5, 7.5, 5, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#d98a54';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 3, drawY - r + 3.2);
      ctx.lineTo(cx - 3, drawY - r + 7.4);
      ctx.moveTo(cx, drawY - r + 2.4);
      ctx.lineTo(cx, drawY - r + 8);
      ctx.moveTo(cx + 3, drawY - r + 3.2);
      ctx.lineTo(cx + 3, drawY - r + 7.4);
      ctx.stroke();

      // Rosy strawberry cheeks (extra bright blush when petted!)
      ctx.fillStyle = isPetted ? 'rgba(251, 113, 133, 0.78)' : 'rgba(251, 113, 133, 0.45)';
      ctx.beginPath();
      ctx.ellipse(cx - 10.5, drawY + 4, isPetted ? 4.6 : 3.8, isPetted ? 2.8 : 2.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx + 10.5, drawY + 4, isPetted ? 4.6 : 3.8, isPetted ? 2.8 : 2.3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Cute kitty whiskers
      ctx.strokeStyle = '#9a6342';
      ctx.lineWidth = 1.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 13.5, drawY + 2);
      ctx.lineTo(cx - 21.5, drawY + 0.8);
      ctx.moveTo(cx - 13.5, drawY + 4.8);
      ctx.lineTo(cx - 21.5, drawY + 5.8);
      ctx.moveTo(cx + 13.5, drawY + 2);
      ctx.lineTo(cx + 21.5, drawY + 0.8);
      ctx.moveTo(cx + 13.5, drawY + 4.8);
      ctx.lineTo(cx + 21.5, drawY + 5.8);
      ctx.stroke();

      // Big glossy kawaii anime cat eyes (blinking / happy ^ ^ on pet / starry on hype!)
      const blink = Math.sin(t * 1.45) > 0.965 && !isTalking;
      if (isPetted) {
        ctx.strokeStyle = '#4a2511';
        ctx.lineWidth = 2.0;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx - 7.2, drawY - 0.5, 3.4, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx + 7.2, drawY - 0.5, 3.4, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
      } else if (isHype && state.cohostBubble) {
        drawSparkStar(cx - 7.2, drawY - 1.5, 4.2, '#f59e0b');
        drawSparkStar(cx + 7.2, drawY - 1.5, 4.2, '#f59e0b');
      } else if (blink) {
        ctx.strokeStyle = '#4a2511';
        ctx.lineWidth = 1.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx - 7.2, drawY - 0.8, 3.2, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx + 7.2, drawY - 0.8, 3.2, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#3b1d0e';
        ctx.beginPath();
        ctx.arc(cx - 7.2, drawY - 1.5, 3.5, 0, Math.PI * 2);
        ctx.arc(cx + 7.2, drawY - 1.5, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(cx - 8.3, drawY - 2.7, 1.35, 0, Math.PI * 2);
        ctx.arc(cx + 6.1, drawY - 2.7, 1.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx - 6.2, drawY - 0.3, 0.65, 0, Math.PI * 2);
        ctx.arc(cx + 8.2, drawY - 0.3, 0.65, 0, Math.PI * 2);
        ctx.fill();
      }

      // Tiny pink triangle kitty nose
      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.moveTo(cx - 2, drawY + 2);
      ctx.lineTo(cx + 2, drawY + 2);
      ctx.lineTo(cx, drawY + 3.9);
      ctx.closePath();
      ctx.fill();

      // Real-time lip-synced kitty mouth (:3 idle smile, cute pink oval when speaking!)
      if (isTalking) {
        const mouthH = Math.max(2.2, 2.2 + talkLevel * 4.8);
        ctx.fillStyle = '#fb7185';
        ctx.strokeStyle = '#7c2d12';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.ellipse(cx, drawY + 7.2, 4.2, mouthH, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#5c2d16';
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx - 2.4, drawY + 5, 2.4, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx + 2.4, drawY + 5, 2.4, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
      }

      // Pastel pink collar + tiny golden bell right at the neck!
      ctx.fillStyle = '#f472b6';
      drawRoundedRect(cx - 9, drawY + r - 3.8, 18, 3.8, 1.9);
      ctx.fill();
      ctx.fillStyle = '#fde047';
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(cx, drawY + r - 1.2, 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Crisp character nameplate ("PIP") cleanly below Pip's paws (above TikTok's Send Rose card)
    drawRoundedRect(cx - 17, 418, 34, 13.5, 6.8);
    ctx.fillStyle = 'rgba(255, 241, 242, 0.96)';
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = '#fb7185';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 7.5px ${FONT_UI}`;
    ctx.fillStyle = '#9f1239';
    ctx.fillText('PIP', cx, 425);
    ctx.restore();
  }

  function drawRoundedRect(x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function fillStickerText(text, x, y, fillStyle, strokeStyle, lineWidth) {
    if (HAS_STROKE_TEXT && strokeStyle) {
      ctx.lineJoin = 'round';
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth || 3;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fillStyle;
    ctx.fillText(text, x, y);
  }

  // Vector Icons (zero ugly OS emojis)
  function drawSparkStar(x, y, r, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.beginPath();
    const inner = r * 0.34;
    for (let i = 0; i < 8; i += 1) {
      const ang = (i * Math.PI) / 4;
      const rad = i % 2 === 0 ? r : inner;
      const px = Math.cos(ang) * rad;
      const py = Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawHeartIcon(x, y, size, fillColor, rimColor) {
    ctx.save();
    ctx.translate(x, y);
    const s = size;
    ctx.beginPath();
    ctx.moveTo(0, s * 0.42);
    if (HAS_QUAD) {
      ctx.quadraticCurveTo(-s * 0.72, -s * 0.05, -s * 0.44, -s * 0.46);
      ctx.quadraticCurveTo(-s * 0.16, -s * 0.75, 0, -s * 0.25);
      ctx.quadraticCurveTo(s * 0.16, -s * 0.75, s * 0.44, -s * 0.46);
      ctx.quadraticCurveTo(s * 0.72, -s * 0.05, 0, s * 0.42);
    } else {
      ctx.arc(-s * 0.22, -s * 0.15, s * 0.26, 0, Math.PI * 2);
      ctx.arc(s * 0.22, -s * 0.15, s * 0.26, 0, Math.PI * 2);
    }
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();
    if (rimColor) {
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = rimColor;
      ctx.stroke();
    }
    // Cute specular dot
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.beginPath();
    ctx.arc(-s * 0.22, -s * 0.25, s * 0.11, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawMusicNoteIcon(x, y, size, color) {
    ctx.save();
    ctx.translate(x, y);
    const s = size;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(-s * 0.25, s * 0.35, s * 0.34, s * 0.25, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(s * 0.04, s * 0.3);
    ctx.lineTo(s * 0.04, -s * 0.55);
    ctx.lineTo(s * 0.52, -s * 0.32);
    ctx.stroke();
    ctx.restore();
  }

  function drawCrownIcon(x, y, size) {
    ctx.save();
    ctx.translate(x, y);
    const w = size;
    const h = size * 0.72;
    ctx.beginPath();
    ctx.moveTo(-w * 0.46, h * 0.45);
    ctx.lineTo(-w * 0.52, -h * 0.22);
    ctx.lineTo(-w * 0.2, h * 0.06);
    ctx.lineTo(0, -h * 0.46);
    ctx.lineTo(w * 0.2, h * 0.06);
    ctx.lineTo(w * 0.52, -h * 0.22);
    ctx.lineTo(w * 0.46, h * 0.45);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, -h * 0.46, 0, h * 0.45);
    grad.addColorStop(0, '#fff3a1');
    grad.addColorStop(0.55, '#ffd43b');
    grad.addColorStop(1, '#e69516');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#7c4a03';
    ctx.stroke();
    // Little gem in center
    ctx.fillStyle = '#ff5c8a';
    ctx.beginPath();
    ctx.arc(0, h * 0.16, Math.max(1.5, w * 0.1), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawBoltIcon(x, y, size, color) {
    ctx.save();
    ctx.translate(x, y);
    const s = size * 0.55;
    ctx.beginPath();
    ctx.moveTo(s * 0.12, -s);
    ctx.lineTo(-s * 0.58, s * 0.12);
    ctx.lineTo(-s * 0.04, s * 0.12);
    ctx.lineTo(-s * 0.22, s);
    ctx.lineTo(s * 0.58, -s * 0.14);
    ctx.lineTo(s * 0.04, -s * 0.14);
    ctx.closePath();
    ctx.fillStyle = color || '#7dd3fc';
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    ctx.restore();
  }

  function drawCheckBadge(x, y, r) {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = '#34d399';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#ecfdf5';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.42, 0);
    ctx.lineTo(-r * 0.1, r * 0.34);
    ctx.lineTo(r * 0.44, -r * 0.32);
    ctx.strokeStyle = '#064e3b';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  function drawMedalBadge(x, y, r, rank) {
    ctx.save();
    ctx.translate(x, y);
    const isSilver = rank === 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = isSilver ? '#e2e8f0' : '#f4a261';
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = isSilver ? '#64748b' : '#9c4221';
    ctx.stroke();
    ctx.fillStyle = isSilver ? '#1e293b' : '#431407';
    ctx.font = `900 ${Math.round(r * 1.25)}px ${FONT_UI}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(rank), 0, 0.5);
    ctx.restore();
  }

  function drawCurvedGarland(theme, t) {
    // Soft draped string across top
    ctx.save();
    ctx.strokeStyle = theme.garlandWire || 'rgba(130, 82, 102, 0.36)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, 6);
    if (HAS_QUAD) {
      ctx.quadraticCurveTo(W * 0.25, 22, W * 0.5, 11);
      ctx.quadraticCurveTo(W * 0.75, 22, W, 6);
    } else {
      ctx.lineTo(W, 10);
    }
    ctx.stroke();

    for (let i = 0; i < 11; i += 1) {
      const frac = (i + 0.5) / 11;
      const lx = frac * W;
      const sag = Math.sin(frac * Math.PI * 2) * 5;
      const ly = 11 + Math.abs(sag) + 3;
      const glow = 0.55 + 0.45 * Math.sin(t * 3.6 + i * 0.95);
      const col = theme.lights[i % theme.lights.length];

      // Soft halo
      ctx.globalAlpha = 0.24 * glow;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, ly, 8.5, 0, Math.PI * 2);
      ctx.fill();

      // Bulb body
      ctx.globalAlpha = 0.7 + 0.3 * glow;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, ly, 3.8, 0, Math.PI * 2);
      ctx.fill();

      // Specular dot
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(lx - 1.1, ly - 1.1, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawVaultAccessory(skin, half, t) {
    const bob = Math.sin(t * 3.2) * 1.5;
    if (skin === 'christmas') {
      // Cute ribbon bow + cozy Santa hat tilted playfully
      ctx.save();
      ctx.translate(0, -half + 2 + bob);

      // Golden ribbon ears
      ctx.fillStyle = '#ffe066';
      ctx.strokeStyle = '#9a6510';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(-15, -3, 13, 7, -0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(15, -3, 13, 7, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Little Santa hat perched right-of-center
      ctx.translate(22, -4);
      ctx.beginPath();
      ctx.moveTo(-16, 4);
      if (HAS_QUAD) {
        ctx.quadraticCurveTo(-2, -26, 18, -14);
        ctx.quadraticCurveTo(10, -2, 13, 4);
      } else {
        ctx.lineTo(0, -20);
        ctx.lineTo(14, 4);
      }
      ctx.closePath();
      ctx.fillStyle = '#ef445c';
      ctx.fill();
      ctx.strokeStyle = '#7f1d2e';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Fluffy white brim
      drawRoundedRect(-18, 0, 34, 8, 4);
      ctx.fillStyle = '#fff9f0';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Pom-pom
      ctx.beginPath();
      ctx.arc(19, -12, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = '#fff9f0';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (skin === 'newyear') {
      // Cute striped gold party hat
      ctx.save();
      ctx.translate(0, -half + 2 + bob);
      ctx.beginPath();
      ctx.moveTo(-17, 2);
      ctx.lineTo(0, -28);
      ctx.lineTo(17, 2);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, -28, 0, 2);
      grad.addColorStop(0, '#f472b6');
      grad.addColorStop(0.55, '#fde047');
      grad.addColorStop(1, '#fb923c');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#6b21a8';
      ctx.stroke();

      // Pom-pom star
      drawSparkStar(0, -29, 7.5, '#fffbeb');
      ctx.restore();
    } else {
      // Cute pastel arcade cat-ear headphones
      ctx.save();
      ctx.translate(0, -half + 4 + bob);
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 8, 36, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();

      // Left & right cat ears
      [
        { sx: -24, dir: -1 },
        { sx: 24, dir: 1 },
      ].forEach(({ sx, dir }) => {
        ctx.beginPath();
        ctx.moveTo(sx - 9 * dir, -2);
        ctx.lineTo(sx + 2 * dir, -20);
        ctx.lineTo(sx + 10 * dir, 1);
        ctx.closePath();
        ctx.fillStyle = '#1e293b';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#67e8f9';
        ctx.stroke();

        // Inner pink ear glow
        ctx.beginPath();
        ctx.moveTo(sx - 4 * dir, -2);
        ctx.lineTo(sx + 2 * dir, -12);
        ctx.lineTo(sx + 6 * dir, -1);
        ctx.closePath();
        ctx.fillStyle = '#f9a8d4';
        ctx.fill();
      });
      ctx.restore();
    }
  }

  function drawKawaiiFace(hpRatio, t, isHit, isOvertime, isCelebrate) {
    const eyeY = -8;
    const eyeSep = 18;
    const blinkCycle = t % 3.6;
    const isBlinking = !isHit && !isOvertime && !isCelebrate && blinkCycle > 3.46;

    // Rosy cheeks
    ctx.fillStyle = 'rgba(255, 138, 175, 0.55)';
    ctx.beginPath();
    ctx.ellipse(-eyeSep - 7, eyeY + 8, 6.5, 3.8, 0, 0, Math.PI * 2);
    ctx.ellipse(eyeSep + 7, eyeY + 8, 6.5, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();

    if (isCelebrate || isOvertime) {
      // Excited starry eyes!
      drawSparkStar(-eyeSep, eyeY, 8.5, '#fff7cc');
      drawSparkStar(eyeSep, eyeY, 8.5, '#fff7cc');
      // Big joyful D-smile
      ctx.fillStyle = '#3b1c32';
      ctx.beginPath();
      ctx.arc(0, eyeY + 6, 7.5, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ff8fab';
      ctx.beginPath();
      ctx.ellipse(0, eyeY + 11, 4.5, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    if (isHit) {
      // Cute > < wince eyes!
      ctx.strokeStyle = '#241830';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-eyeSep - 5, eyeY - 4);
      ctx.lineTo(-eyeSep + 3, eyeY);
      ctx.lineTo(-eyeSep - 5, eyeY + 4);
      ctx.moveTo(eyeSep + 5, eyeY - 4);
      ctx.lineTo(eyeSep - 3, eyeY);
      ctx.lineTo(eyeSep + 5, eyeY + 4);
      ctx.stroke();

      // Tiny surprised o mouth
      ctx.fillStyle = '#241830';
      ctx.beginPath();
      ctx.arc(0, eyeY + 9, 3.5, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    // Normal / Mid / Low HP glossy dark eyes
    if (isBlinking) {
      ctx.strokeStyle = '#241830';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-eyeSep, eyeY + 1, 5.5, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(eyeSep, eyeY + 1, 5.5, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    } else {
      const eyeR = hpRatio < 0.25 ? 7.2 : 6.4;
      [-eyeSep, eyeSep].forEach((ex) => {
        ctx.fillStyle = '#241830';
        ctx.beginPath();
        ctx.arc(ex, eyeY, eyeR, 0, Math.PI * 2);
        ctx.fill();
        // Big top-left shine + tiny bottom-right catchlight
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex - 2.1, eyeY - 2.2, 2.3, 0, Math.PI * 2);
        ctx.arc(ex + 2.0, eyeY + 2.0, 1.0, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Mouth based on HP mood
    ctx.strokeStyle = '#241830';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    if (hpRatio > 0.55) {
      // Cute cat-smile 'w'
      ctx.beginPath();
      ctx.arc(-3.2, eyeY + 7, 3.2, 0.15, Math.PI - 0.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(3.2, eyeY + 7, 3.2, 0.15, Math.PI - 0.15);
      ctx.stroke();
    } else if (hpRatio > 0.25) {
      // Small surprised oval
      ctx.fillStyle = '#241830';
      ctx.beginPath();
      ctx.ellipse(0, eyeY + 9, 3.6, 4.4, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Nervous wavy mouth
      ctx.beginPath();
      ctx.moveTo(-6, eyeY + 10);
      if (HAS_QUAD) {
        ctx.quadraticCurveTo(-3, eyeY + 6, 0, eyeY + 10);
        ctx.quadraticCurveTo(3, eyeY + 14, 6, eyeY + 10);
      } else {
        ctx.lineTo(6, eyeY + 10);
      }
      ctx.stroke();
    }

    // Animated pastel sweat drop when HP <= 60%
    if (hpRatio <= 0.6) {
      const dropY = -20 + Math.sin(t * 5) * 2.5;
      const drawDrop = (dx, dy) => {
        ctx.save();
        ctx.translate(dx, dy);
        ctx.fillStyle = '#7dd3fc';
        ctx.beginPath();
        ctx.moveTo(0, -6);
        if (HAS_QUAD) {
          ctx.quadraticCurveTo(5, 1, 0, 5);
          ctx.quadraticCurveTo(-5, 1, 0, -6);
        } else {
          ctx.arc(0, 0, 4, 0, Math.PI * 2);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(-1.2, 0.5, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      drawDrop(28, dropY);
      if (hpRatio <= 0.25) {
        drawDrop(-29, dropY + 3);
      }
    }
  }

  function drawBoss(cx, cy, t, hpRatio, theme, isCelebratePose) {
    const idlePulse = 1 + Math.sin(t * (state.phase === 'overtime' ? 10 : 3.0)) * (state.phase === 'overtime' ? 0.04 : 0.02);
    const lowWobble = !isCelebratePose && hpRatio < 0.25 && state.phase === 'active' ? Math.sin(t * 28) * 1.4 : 0;
    const size = (isCelebratePose ? 84 : 96) * idlePulse;
    const half = size / 2;

    ctx.save();
    ctx.translate(cx + lowWobble, cy);

    // Grounded soft gacha pedestal shadow & glow
    if (!isCelebratePose) {
      ctx.fillStyle = 'rgba(8, 10, 24, 0.42)';
      ctx.beginPath();
      ctx.ellipse(0, half + 11, half * 0.85, 11, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Radial pastel halo behind vault
    const auraR = size * 1.05 + (state.frenzyTime > 0 ? 18 : 0);
    const aura = ctx.createRadialGradient(0, 0, size * 0.2, 0, 0, auraR);
    aura.addColorStop(0, state.phase === 'overtime' ? 'rgba(255, 110, 145, 0.65)' : theme.bossGlow);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, auraR, 0, Math.PI * 2);
    ctx.fill();

    // Juicy squash-and-stretch recoil on impact
    if (HAS_SCALE && state.bossSquash > 0.01) {
      const sx = 1 + state.bossSquash * 0.14;
      const sy = 1 - state.bossSquash * 0.12;
      ctx.scale(sx, sy);
    }

    // Pillowy 3D Vault Body
    drawRoundedRect(-half, -half, size, size, 22);
    if (state.bossHitFlash > 0.35) {
      ctx.fillStyle = '#fffdf7';
    } else {
      const bodyGrad = ctx.createLinearGradient(0, -half, 0, half);
      bodyGrad.addColorStop(0, theme.bossTop);
      bodyGrad.addColorStop(1, theme.bossBot);
      ctx.fillStyle = bodyGrad;
    }
    ctx.fill();

    // Outer cream/gold sticker rim
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = theme.bossRim;
    ctx.stroke();

    // Soft inner chest lid seam & ribbon bands (clipped cleanly when available)
    ctx.save();
    if (HAS_CLIP) {
      drawRoundedRect(-half + 2, -half + 2, size - 4, size - 4, 20);
      ctx.clip();
    }
    // Vertical ribbon band
    ctx.fillStyle = 'rgba(255, 224, 112, 0.28)';
    ctx.fillRect(-11, -half, 22, size);
    // Top lid band
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(-half, -half, size, 22);
    // Specular toyetic vinyl gloss pill on top-left
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.beginPath();
    ctx.ellipse(-half * 0.44, -half * 0.56, 15, 6.5, -0.42, 0, Math.PI * 2);
    ctx.fill();

    // Soft cream face medallion so kawaii face always pops clearly on every theme!
    drawRoundedRect(-half * 0.72, -half * 0.48, size * 0.72, size * 0.58, 16);
    ctx.fillStyle = 'rgba(255, 248, 236, 0.90)';
    ctx.fill();
    ctx.restore();

    // Golden Treasure Clasp + Heart Padlock at lower edge
    drawRoundedRect(-17, half * 0.30, 34, 21, 9);
    const lockGrad = ctx.createLinearGradient(0, half * 0.30, 0, half * 0.30 + 21);
    lockGrad.addColorStop(0, '#fff3a1');
    lockGrad.addColorStop(1, theme.bossAccentDeep);
    ctx.fillStyle = lockGrad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#7c4a03';
    ctx.stroke();
    drawHeartIcon(0, half * 0.30 + 11.5, 8.8, state.phase === 'overtime' ? '#ff4d6d' : '#f43f5e', '#fff5f7');

    // Expressive Kawaii Face
    drawKawaiiFace(hpRatio, t, state.bossHitFlash > 0.22, state.phase === 'overtime', isCelebratePose);

    // Glowing Golden Cracks as HP drops
    ctx.strokeStyle = state.phase === 'overtime' ? '#fff7a8' : 'rgba(255, 247, 173, 0.9)';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    if (hpRatio < 0.75) {
      ctx.beginPath();
      ctx.moveTo(-half + 7, -half + 16);
      ctx.lineTo(-28, -22);
      ctx.lineTo(-34, -10);
      ctx.stroke();
    }
    if (hpRatio < 0.45) {
      ctx.beginPath();
      ctx.moveTo(half - 7, -half + 20);
      ctx.lineTo(28, -16);
      ctx.lineTo(35, -2);
      ctx.stroke();
    }
    if (hpRatio < 0.22 || state.phase === 'overtime') {
      ctx.beginPath();
      ctx.moveTo(-half + 10, half - 14);
      ctx.lineTo(-24, half - 22);
      ctx.lineTo(-18, half - 10);
      ctx.stroke();
    }

    // Seasonal Cute Hat / Headphones
    drawVaultAccessory(state.skin, half, t);

    // Floating twinkles around vault
    drawSparkStar(-half - 10, -half * 0.4 + Math.sin(t * 3) * 4, 5.5, '#fff7cc');
    drawSparkStar(half + 11, -half * 0.2 + Math.cos(t * 2.8) * 4, 4.5, theme.bossAccent);

    ctx.restore();
  }

  function drawSandboxBadge() {
    const mode = state.runMode || (state.isSimulated ? 'sandbox' : 'real');
    if (mode !== 'sandbox' && mode !== 'beta') {
      return;
    }
    const isBeta = mode === 'beta';
    // Neatly tucked at left of crowd-pill row so it never touches the header title
    const bx = 18;
    const by = 225;
    const bw = isBeta ? 46 : 58;
    const bh = 16;
    drawRoundedRect(bx, by, bw, bh, 8);
    ctx.fillStyle = isBeta ? '#e0f2fe' : '#fff3c4';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = isBeta ? '#0284c7' : '#f59e0b';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 8px ${FONT_UI}`;
    ctx.fillStyle = isBeta ? '#075985' : '#92400e';
    ctx.fillText(isBeta ? 'BETA' : 'SANDBOX', bx + bw / 2, by + bh / 2 + 0.5);
  }

  function drawCandyBar(x, y, w, h, ratio, gradColors, t) {
    // Soft drop shadow
    drawRoundedRect(x, y + 2, w, h, h / 2);
    ctx.fillStyle = 'rgba(43, 24, 56, 0.14)';
    ctx.fill();

    // Base bright frosted track
    drawRoundedRect(x, y, w, h, h / 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.stroke();

    const fillW = Math.max(0, (w - 4) * Math.max(0, Math.min(1, ratio)));
    if (fillW > 4) {
      ctx.save();
      if (HAS_CLIP) {
        drawRoundedRect(x + 2, y + 2, fillW, h - 4, (h - 4) / 2);
        ctx.clip();
      }
      const g = ctx.createLinearGradient(x, 0, x + w, 0);
      g.addColorStop(0, gradColors[0]);
      g.addColorStop(0.5, gradColors[1]);
      g.addColorStop(1, gradColors[2]);
      drawRoundedRect(x + 2, y + 2, fillW, h - 4, (h - 4) / 2);
      ctx.fillStyle = g;
      ctx.fill();

      // Animated subtle candy stripes
      const stripeOffset = (t * 28) % 20;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      for (let sx = x - 20 + stripeOffset; sx < x + fillW + 20; sx += 20) {
        ctx.beginPath();
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx + 8, y + h);
        ctx.lineTo(sx + 16, y);
        ctx.lineTo(sx + 8, y);
        ctx.closePath();
        ctx.fill();
      }

      // Creamy top gloss highlight
      drawRoundedRect(x + 6, y + 4, Math.max(4, fillW - 8), (h - 4) * 0.34, 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.fill();
      ctx.restore();
    }
  }

  let lastTs = performance.now();
  const bgGradientCache = {};

  function getCachedBgGradients(skinKey, theme) {
    let cached = bgGradientCache[skinKey];
    if (!cached) {
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      bgGrad.addColorStop(0, theme.bgTop);
      bgGrad.addColorStop(0.52, theme.bgMid);
      bgGrad.addColorStop(1, theme.bgBot);

      const b1 = ctx.createRadialGradient(75, 180, 10, 75, 180, 155);
      b1.addColorStop(0, theme.bokehA);
      b1.addColorStop(1, 'rgba(0,0,0,0)');

      const b2 = ctx.createRadialGradient(310, 495, 10, 310, 495, 170);
      b2.addColorStop(0, theme.bokehB);
      b2.addColorStop(1, 'rgba(0,0,0,0)');

      cached = { bgGrad, b1, b2 };
      bgGradientCache[skinKey] = cached;
    }
    return cached;
  }

  function render(now) {
    if (typeof document !== 'undefined' && document.hidden) {
      lastTs = now;
      window.requestAnimationFrame(render);
      return;
    }

    const elapsedMs = now - lastTs;
    if (!needsImmediateRender && elapsedMs >= 0 && elapsedMs < MIN_FRAME_MS - 1) {
      window.requestAnimationFrame(render);
      return;
    }
    needsImmediateRender = false;

    const dt = Math.min(0.1, Math.max(0, elapsedMs / 1000));
    lastTs = now;
    const t = now / 1000;
    const frameScale = dt * 60;

    if (state.frenzyTime > 0) {
      state.frenzyTime = Math.max(0, state.frenzyTime - dt);
      if (state.frenzyTime === 0) {
        syncAudioContext();
      }
    }
    if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 28);
    if (state.bossHitFlash > 0) state.bossHitFlash = Math.max(0, state.bossHitFlash - dt * 5.5);
    if (state.bossSquash > 0) state.bossSquash = Math.max(0, state.bossSquash - dt * 6.5);
    if (state.spotlight) {
      state.spotlight.timer -= dt;
      if (state.spotlight.timer <= 0) state.spotlight = null;
    }
    if (state.cohostBubble) {
      state.cohostBubble.timer -= dt;
      if (state.cohostBubble.timer <= 0) state.cohostBubble = null;
    }
    if (state.pipPetTime > 0) state.pipPetTime = Math.max(0, state.pipPetTime - dt);
    if (state.pipDanceTime > 0) state.pipDanceTime = Math.max(0, state.pipDanceTime - dt);
    if (state.liveChat.length > 0) {
      state.liveChat = state.liveChat.filter((entry) => {
        entry.timer -= dt;
        return entry.timer > 0;
      });
    }

    if (state.phase === 'overtime' && state.overtimeLeft > 0) {
      state.overtimeLeft = Math.max(0, state.overtimeLeft - dt);
    } else if (state.phase === 'celebrate' && state.celebrateLeft > 0) {
      state.celebrateLeft = Math.max(0, state.celebrateLeft - dt);
    }

    const theme = THEMES[state.skin] || THEMES.christmas;
    const hpLeft = Math.max(0, state.targetHp - state.damageDealt);
    const hpRatio = hpLeft / Math.max(1, state.targetHp);

    ctx.save();
    if (HAS_SET_TRANSFORM && canvas.width >= W * 2) {
      ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    }
    if (state.shake > 0) {
      ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
    }

    // 1. Cozy Pastel-Twilight Sky Backdrop + Bokeh Clouds (cached gradients + bounded bokeh rects)
    const cachedBg = getCachedBgGradients(state.skin, theme);
    ctx.fillStyle = cachedBg.bgGrad;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = cachedBg.b1;
    ctx.fillRect(0, 25, 230, 310);

    ctx.fillStyle = cachedBg.b2;
    ctx.fillRect(140, 325, 240, 340);

    // 1b. Slowly shifting real-time sky mood (6-min continuous drift so frames never repeat as a loop)
    {
      const moodPhase = ((Date.now() / 1000) % 360) / 360;
      const moodAngle = moodPhase * Math.PI * 2;
      const rTint = Math.round(215 + Math.sin(moodAngle) * 35);
      const gTint = Math.round(190 + Math.sin(moodAngle + 2.1) * 40);
      const bTint = Math.round(230 + Math.sin(moodAngle + 4.2) * 25);
      ctx.save();
      ctx.fillStyle = `rgba(${rTint}, ${gTint}, ${bTint}, 0.12)`;
      ctx.fillRect(0, 0, W, H);
      // Two gently drifting pastel sky clouds/aurora wisps
      const cloud1X = ((Date.now() * 0.006) % (W + 140)) - 70;
      const cloud2X = W + 70 - ((Date.now() * 0.0045) % (W + 140));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
      ctx.beginPath();
      ctx.ellipse(cloud1X, 246 + Math.sin(t * 0.35) * 8, 64, 18, 0, 0, Math.PI * 2);
      ctx.ellipse(cloud2X, 468 + Math.cos(t * 0.28) * 10, 74, 20, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Theme-specific cute backdrop scenery
    if (state.skin === 'christmas') {
      // Soft rolling pure-white snowy hills at bottom
      ctx.save();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
      ctx.beginPath();
      ctx.ellipse(90, H - 6, 195, 98, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.beginPath();
      ctx.ellipse(300, H - 2, 185, 86, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (state.skin === 'newyear') {
      // Soft animated bright pastel starburst fireworks in upper corners
      [
        { fx: 64, fy: 268, phase: 0, col: '#f59e0b' },
        { fx: 320, fy: 285, phase: 1.9, col: '#ec4899' },
      ].forEach(({ fx, fy, phase, col }) => {
        const cycle = (t * 0.45 + phase) % 1;
        const rad = 8 + cycle * 34;
        const alpha = Math.max(0, (1 - cycle) * 0.52);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        for (let k = 0; k < 8; k += 1) {
          const ang = (k / 8) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(fx + Math.cos(ang) * (rad * 0.42), fy + Math.sin(ang) * (rad * 0.42));
          ctx.lineTo(fx + Math.cos(ang) * rad, fy + Math.sin(ang) * rad);
          ctx.stroke();
        }
        drawSparkStar(fx, fy, 4.8 * (1 - cycle * 0.5), '#f59e0b');
        ctx.restore();
      });
    } else {
      // Friendly pastel arcade dot-matrix backdrop
      ctx.save();
      ctx.fillStyle = 'rgba(14, 165, 233, 0.18)';
      for (let gx = 20; gx < W; gx += 28) {
        for (let gy = 220; gy < 575; gy += 28) {
          ctx.beginPath();
          ctx.arc(gx, gy, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Curved fairy light garland
    drawCurvedGarland(theme, t);

    // Ambient floating particles (Snow / Stars / Pastel Hearts)
    const speedMult = state.frenzyTime > 0 ? 2.8 : 1;
    for (let i = 0; i < state.bgParticles.length; i += 1) {
      const p = state.bgParticles[i];
      p.y += (theme.particle === 'heart' ? -p.vy : p.vy) * speedMult * frameScale;
      p.x += (p.vx + Math.sin(t * 1.4 + p.phase) * 0.25) * frameScale;
      if (p.y > H + 8) { p.y = -8; p.x = Math.random() * W; }
      if (p.y < -8) { p.y = H + 8; p.x = Math.random() * W; }

      ctx.save();
      ctx.globalAlpha = Math.min(0.95, p.a + 0.25);
      if (theme.particle === 'snow') {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      } else if (theme.particle === 'sparkle') {
        drawSparkStar(p.x, p.y, p.r * 1.6, theme.lights[i % theme.lights.length]);
      } else {
        drawHeartIcon(p.x, p.y, p.r * 2.1, theme.lights[i % theme.lights.length]);
      }
      ctx.restore();
    }

    // 2. Friendly Sticker Title + Tier Pill
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const titleStr = `VAULTDROP • ${state.tierName.toUpperCase()}`;
    ctx.font = `700 ${titleStr.length > 26 ? 17.5 : 19.5}px ${FONT_DISPLAY}`;
    fillStickerText(
      titleStr,
      W / 2,
      30,
      '#ffffff',
      theme.titleStroke || '#5b1e3d',
      5,
    );

    // 3. Two Crystal-Clear Prize Pills (or Ranking-Only Warm-Up Pill)
    const pillY = 45;
    const pillH = 21;
    const isLikesOnly = state.damageMode === 'likes_only';
    const isOneCoinOnly = state.damageMode === 'one_coin_only';

    if (isLikesOnly) {
      drawRoundedRect(16, pillY, W - 32, pillH, 11);
      ctx.fillStyle = '#ffe4ef';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#f472b6';
      ctx.stroke();
      drawHeartIcon(34, pillY + pillH / 2 + 0.5, 11, '#ec4899', '#fff1f2');
      ctx.textAlign = 'center';
      ctx.font = `800 10.5px ${FONT_UI}`;
      ctx.fillStyle = '#9d174d';
      ctx.fillText(
        state.safeArcadeMode
          ? 'FREE LIKES ARENA • TAP TO CLIMB #1!'
          : 'FREE LIKES RANKING • TAP TO CLIMB #1! (NO REWARD)',
        W / 2 + 6,
        pillY + pillH / 2 + 0.5,
      );
    } else if (state.safeArcadeMode) {
      // TikTok-Safe Pure Arcade Pills (status & glory only, zero gift-return promises)
      drawRoundedRect(16, pillY, 174, pillH, 11);
      ctx.fillStyle = '#fff7d6';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#f59e0b';
      ctx.stroke();
      drawCrownIcon(34, pillY + pillH / 2, 12);
      ctx.textAlign = 'center';
      ctx.font = `800 10.5px ${FONT_UI}`;
      ctx.fillStyle = '#8a4300';
      ctx.fillText('#1 MVP CROWN', 110, pillY + pillH / 2 + 0.5);

      drawRoundedRect(196, pillY, 168, pillH, 11);
      ctx.fillStyle = '#e0f4ff';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();
      drawBoltIcon(214, pillY + pillH / 2, 11, '#0284c7');
      ctx.fillStyle = '#0c4a6e';
      ctx.fillText('BOSS SLAYER', 286, pillY + pillH / 2 + 0.5);
    } else {
      // Left MVP pill
      drawRoundedRect(16, pillY, 196, pillH, 11);
      ctx.fillStyle = '#fff7d6';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#f59e0b';
      ctx.stroke();
      drawCrownIcon(30, pillY + pillH / 2, 12);
      ctx.textAlign = 'left';
      ctx.font = `800 10.5px ${FONT_UI}`;
      ctx.fillStyle = '#8a4300';
      ctx.fillText(`MVP: ${state.prizeName.toUpperCase()} (${state.mvpCoins.toLocaleString()})`, 41, pillY + pillH / 2 + 0.5);

      // Right Final Blow pill
      drawRoundedRect(218, pillY, 146, pillH, 11);
      ctx.fillStyle = '#e0f4ff';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();
      drawBoltIcon(231, pillY + pillH / 2, 11, '#0284c7');
      ctx.fillStyle = '#0c4a6e';
      ctx.fillText(`LAST HIT: ${state.finalName.toUpperCase()}`, 240, pillY + pillH / 2 + 0.5);
    }

    // 4. Candy-Gloss Boss HP / Overtime Bar
    const barX = 18;
    const barY = 72;
    const barW = W - 36;
    const barH = 25;

    if (state.phase === 'overtime') {
      const otRatio = Math.max(0, Math.min(1, state.overtimeLeft / Math.max(1, state.overtimeDurationSec)));
      const flashColor = Math.floor(t * 5) % 2 === 0 ? '#ff4d6d' : '#ff8552';
      drawCandyBar(barX, barY, barW, barH, Math.max(0.04, otRatio), [flashColor, '#ff9a62', '#ffe066'], t);
      ctx.textAlign = 'center';
      ctx.font = `700 12.5px ${FONT_DISPLAY}`;
      fillStickerText(
        `OVERTIME SNIPE! ${state.overtimeLeft.toFixed(1)}s — STEAL #1!`,
        W / 2,
        barY + barH / 2 + 0.5,
        '#ffffff',
        '#7f1d1d',
        3.8,
      );
    } else {
      drawCandyBar(barX, barY, barW, barH, hpRatio, [theme.barStart, theme.barMid, theme.barEnd], t);
      ctx.textAlign = 'center';
      ctx.font = `700 13px ${FONT_DISPLAY}`;
      const hpPrefix = isLikesOnly ? 'LIKES' : isOneCoinOnly ? '1-COIN ROSES' : 'HP';
      const shieldTag = state.oneShotShield && !isLikesOnly && !isOneCoinOnly ? ' • SHIELD' : '';
      fillStickerText(
        `${hpPrefix}  ${hpLeft.toLocaleString()} / ${state.targetHp.toLocaleString()}${shieldTag}`,
        W / 2,
        barY + barH / 2 + 0.5,
        '#ffffff',
        theme.titleStroke || '#5b1e3d',
        3.8,
      );
    }

    // 5. Frosted Pastel Top-3 Podium Card
    const top = getTopPlayers();
    const p1 = top[0];
    const p2 = top[1];
    const p3 = top[2];

    const lbX = 18;
    const lbY = 103;
    const lbW = W - 36;
    const lbH = 60;
    drawRoundedRect(lbX, lbY + 2, lbW, lbH, 16);
    ctx.fillStyle = 'rgba(43, 24, 56, 0.10)';
    ctx.fill();
    drawRoundedRect(lbX, lbY, lbW, lbH, 16);
    ctx.fillStyle = theme.cardBg;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = theme.cardBorder;
    ctx.stroke();

    // Inner gold highlight strip for #1 MVP
    drawRoundedRect(lbX + 6, lbY + 5, lbW - 12, 25, 10);
    ctx.fillStyle = theme.mvpRowBg || 'rgba(255, 214, 102, 0.34)';
    ctx.fill();

    drawCrownIcon(lbX + 22, lbY + 17.5, 13.5);
    ctx.textAlign = 'left';
    ctx.font = `800 13px ${FONT_UI}`;
    ctx.fillStyle = theme.mvpInk || '#8a4300';
    const emptyPrompt = isLikesOnly
      ? 'Tap Likes to claim #1!'
      : state.safeArcadeMode
        ? 'Join the raid to claim #1!'
        : isOneCoinOnly
          ? 'Send 1-coin Roses for #1!'
          : 'Send any gift to claim #1!';
    ctx.fillText(p1 ? `#1  ${p1.handle}` : emptyPrompt, lbX + 35, lbY + 18);

    const scoreUnit = isLikesOnly ? 'LIKES' : 'DMG';
    ctx.textAlign = 'right';
    ctx.font = `900 12px ${FONT_UI}`;
    ctx.fillStyle = theme.mvpInk || '#8a4300';
    ctx.fillText(p1 ? `${p1.dmg.toLocaleString()} ${scoreUnit}` : `0 ${scoreUnit}`, lbX + lbW - 14, lbY + 18);

    // #2 and #3 medals
    drawMedalBadge(lbX + 20, lbY + 45, 7.2, 2);
    ctx.textAlign = 'left';
    ctx.font = `800 11px ${FONT_UI}`;
    ctx.fillStyle = theme.inkMain || '#2b1838';
    ctx.fillText(p2 ? `${p2.handle} (${p2.dmg.toLocaleString()})` : '#2 Open', lbX + 32, lbY + 45.5);

    drawMedalBadge(lbX + lbW / 2 + 12, lbY + 45, 7.2, 3);
    ctx.fillStyle = theme.inkSub || '#573c66';
    ctx.fillText(p3 ? `${p3.handle} (${p3.dmg.toLocaleString()})` : '#3 Open', lbX + lbW / 2 + 24, lbY + 45.5);

    // 5b. TikTok Mobile Safe-Zone Hall of Fame & Candy Free Likes Frenzy Dock (right under Podium!)
    const dockX = 18;
    const dockY = 169;
    const dockW = W - 36;
    const dockH = 48;
    drawRoundedRect(dockX, dockY + 2, dockW, dockH, 14);
    ctx.fillStyle = 'rgba(43, 24, 56, 0.10)';
    ctx.fill();
    drawRoundedRect(dockX, dockY, dockW, dockH, 14);
    ctx.fillStyle = theme.cardBg;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = theme.cardBorder;
    ctx.stroke();

    // Hall of Fame / Status Row
    ctx.textAlign = 'center';
    if (isLikesOnly) {
      ctx.font = `800 9.8px ${FONT_UI}`;
      ctx.fillStyle = '#9d174d';
      ctx.fillText(
        state.safeArcadeMode
          ? 'FREE LIKES WARM-UP • TAP LIKES TO RANK #1!'
          : 'FREE WARM-UP • NO PRIZE • TAP LIKES TO RANK #1!',
        W / 2,
        dockY + 12.5,
      );
    } else if (state.verifiedTicker.length > 0) {
      const tickIdx = Math.floor(t / 4) % state.verifiedTicker.length;
      const tick = state.verifiedTicker[tickIdx];
      const msg = state.safeArcadeMode
        ? `HALL OF FAME: ${tick.handle} — Vault Champion!`
        : `VERIFIED DROP: ${tick.handle} won ${tick.prize}`;
      ctx.font = `800 9.8px ${FONT_UI}`;
      const tw = ctx.measureText(msg).width;
      if (state.safeArcadeMode) {
        drawCrownIcon(W / 2 - tw / 2 - 10, dockY + 12, 10);
        ctx.fillStyle = '#8a4300';
      } else {
        drawCheckBadge(W / 2 - tw / 2 - 10, dockY + 12, 6);
        ctx.fillStyle = theme.verifiedInk || '#047857';
      }
      ctx.fillText(msg, W / 2 + 5, dockY + 12.5);
    } else {
      ctx.font = `800 9.8px ${FONT_UI}`;
      ctx.fillStyle = theme.inkSub || '#573c66';
      ctx.fillText(
        state.safeArcadeMode
          ? 'TEAM UP & TAP LIKES TO CRACK THE VAULT!'
          : isOneCoinOnly
            ? 'SEND 1-COIN ROSES TO CRACK THE VAULT!'
            : 'TAP LIKES & SEND GIFTS TO CRACK THE VAULT!',
        W / 2,
        dockY + 12.5,
      );
    }

    // Candy-Pink Free Likes Frenzy Capsule
    const fBarX = dockX + 10;
    const fBarY = dockY + 23;
    const fBarW = dockW - 20;
    const fBarH = 19;
    const likeRatio = state.frenzyTime > 0 ? 1 : Math.min(1, state.likes / 1000);
    drawCandyBar(
      fBarX,
      fBarY,
      fBarW,
      fBarH,
      Math.max(0.06, likeRatio),
      state.frenzyTime > 0 ? ['#ff4d6d', '#f472b6', '#fde047'] : ['#ec4899', '#f472b6', '#fda4af'],
      t,
    );

    const heartPulse = state.frenzyTime > 0 ? 1 + Math.sin(t * 14) * 0.18 : 1;
    drawHeartIcon(fBarX + 15, fBarY + fBarH / 2 + 0.5, 10 * heartPulse, '#fff1f2', '#be185d');

    ctx.textAlign = 'center';
    ctx.font = `800 9.8px ${FONT_UI}`;
    fillStickerText(
      state.frenzyTime > 0
        ? `FRENZY ACTIVE (${state.frenzyTime.toFixed(1)}s) — TAP LIKES!`
        : `FREE LIKES FRENZY  ${state.likes} / 1,000`,
      W / 2 + 6,
      fBarY + fBarH / 2 + 0.5,
      '#ffffff',
      'rgba(90, 14, 48, 0.75)',
      2.4,
    );

    // 6. Friendly Crowd / Interactive Command Hook Pill + Queued Next Tier Pill
    const stage = computeStageLayout(t);
    const defaultOnboardingPrompt = isLikesOnly
      ? 'TAP LIKES TO PUT YOUR PIC IN #1!'
      : state.safeArcadeMode
        ? 'TAP LIKES & JOIN THE BOSS RAID!'
        : isOneCoinOnly
          ? 'SEND 1-COIN ROSES TO HIT THE VAULT!'
          : 'SEND ANY GIFT TO HIT THE VAULT!';
    let pillText;
    if (stage.total === 0) {
      const hookCycle = Math.floor(t / 3.8) % 3;
      pillText =
        hookCycle === 0
          ? 'TRY IN CHAT: !pet • !zap • !confetti'
          : hookCycle === 1
            ? 'TRY IN CHAT: !dance • !bubbles'
            : defaultOnboardingPrompt;
    } else {
      const activeCycle = Math.floor(t / 5.5) % 2;
      pillText =
        activeCycle === 0
          ? `${stage.total} RAIDERS • ${stage.onStage} ON STAGE (${Math.round(stage.crowdScale * 100)}%)`
          : 'CHAT FX: !pet • !zap • !confetti • !dance • !bubbles';
    }

    ctx.font = `800 9.5px ${FONT_UI}`;
    const cPillW = Math.max(190, ctx.measureText(pillText).width + 24);
    drawRoundedRect(W / 2 - cPillW / 2, 223, cPillW, 18, 9);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = theme.cardBorder;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = theme.inkMain || '#2b1838';
    ctx.fillText(pillText, W / 2, 232.5);
    drawSandboxBadge();

    if (
      window.VaultOverlaySfx &&
      typeof window.VaultOverlaySfx.needsUserGesture === 'function' &&
      window.VaultOverlaySfx.needsUserGesture()
    ) {
      const sW = 74;
      drawRoundedRect(W - 18 - sW, 224, sW, 16, 8);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();
      ctx.font = `800 7.5px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0369a1';
      ctx.fillText('TAP FOR AUDIO', W - 18 - sW / 2, 232.5);
    }

    if (state.queuedTierName) {
      const nextText = `NEXT: ${state.queuedTierName.toUpperCase()}`;
      ctx.font = `800 9px ${FONT_UI}`;
      const nPillW = Math.max(130, ctx.measureText(nextText).width + 20);
      drawRoundedRect(W / 2 - nPillW / 2, 244, nPillW, 16, 8);
      ctx.fillStyle = 'rgba(255, 247, 214, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#f59e0b';
      ctx.stroke();
      ctx.fillStyle = '#8a4300';
      ctx.fillText(nextText, W / 2, 252.5);
    }

    // 7. Soft Pastel Arena Orbit Guides (sized inside TikTok Mobile Safe Zone)
    ctx.save();
    ctx.strokeStyle = theme.orbitStroke || 'rgba(43, 24, 56, 0.14)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(CX, CY, stage.total <= 6 ? 108 : 92, stage.total <= 6 ? 78 : 68, 0, 0, Math.PI * 2);
    ctx.stroke();
    if (stage.total > 6) {
      ctx.beginPath();
      ctx.ellipse(CX, CY, 132, 86, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 7b. Roaming Zero-Damage Demo Attackers (ONLY when 0 real raiders are on stage):
    // Cute pastel arcade buddies pop in, orbit, toss playful zero-damage hits, and fade out;
    // they vanish immediately the instant any real viewer joins!
    if (stage.total === 0 && state.phase === 'active') {
      const demoNames = ['Mochi', 'Boba', 'Puff', 'Lumi', 'Nori', 'Koko', 'Yuzu', 'Taro'];
      state.demoSpawnTimer -= dt;
      if (state.demoSpawnTimer <= 0 && state.demoAttackers.length < 5) {
        state.demoSpawnTimer = state.demoAttackers.length < 4 ? 0.45 : 1.8 + Math.random() * 1.4;
        const used = new Set(state.demoAttackers.map((d) => d.name));
        const pool = demoNames.filter((n) => !used.has(n));
        const name = pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : 'Mochi';
        const maxLife = 8.5 + Math.random() * 4.5;
        state.demoAttackers.push({
          name,
          initials: name.slice(0, 2).toUpperCase(),
          color: hashColor(name + String(Math.floor(t))),
          angle: Math.random() * Math.PI * 2,
          speed: (Math.random() > 0.5 ? 1 : -1) * (0.28 + Math.random() * 0.2),
          r: 16 + Math.floor(Math.random() * 4),
          lunge: 0,
          attackTimer: 0.35 + Math.random() * 0.55,
          age: 0,
          maxLife,
          bobPhase: Math.random() * Math.PI * 2,
        });
      }

      state.demoHintTimer -= dt;
      const nextDemoAttackers = [];
      for (let i = 0; i < state.demoAttackers.length; i += 1) {
        const d = state.demoAttackers[i];
        d.age += dt;
        d.angle += d.speed * dt;
        if (d.lunge > 0) d.lunge = Math.max(0, d.lunge - dt * 5.8);
        d.attackTimer -= dt;

        const pull = d.lunge * 15;
        const dx = CX + Math.cos(d.angle) * (108 - pull);
        const dy = CY + Math.sin(d.angle) * (78 - pull * 0.85) + Math.sin(t * 2.8 + d.bobPhase) * 2.2;
        d.renderX = dx;
        d.renderY = dy;

        if (d.attackTimer <= 0 && d.age > 0.35 && d.age < d.maxLife - 0.65) {
          d.attackTimer = 0.75 + Math.random() * 0.85;
          d.lunge = 1;
          if (state.projectiles.length >= MAX_PROJECTILES) state.projectiles.shift();
          const useHeart = Math.random() > 0.35;
          state.projectiles.push({
            x: dx,
            y: dy,
            tx: CX + (Math.random() - 0.5) * 18,
            ty: CY + (Math.random() - 0.5) * 18,
            progress: 0,
            speed: 0.13,
            color: useHeart ? '#f472b6' : '#ffe066',
            width: 3.1,
            shape: useHeart ? 'heart' : 'star',
          });
          state.bossSquash = Math.max(state.bossSquash, 0.34);
          state.bossHitFlash = Math.max(state.bossHitFlash, 0.28);
          for (let k = 0; k < 4; k += 1) {
            if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
            const ang = Math.random() * Math.PI * 2;
            const spd = 1.0 + Math.random() * 1.9;
            state.particles.push({
              x: CX,
              y: CY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 0.5,
              r: 2.3 + Math.random() * 1.8,
              shape: k % 2 === 0 ? 'heart' : 'star',
              color: k % 2 === 0 ? '#f472b6' : '#ffe066',
              life: 0.85,
            });
          }
          if (state.demoHintTimer <= 0) {
            state.demoHintTimer = 6.5;
            const attractHints = ['TRY !zap!', 'TRY !pet!', 'TAP TO JOIN!', 'TRY !confetti!'];
            const hintText = attractHints[Math.floor(t / 6) % attractHints.length];
            if (state.floatingTexts.length >= MAX_FLOATING) state.floatingTexts.shift();
            state.floatingTexts.push({
              x: CX + (Math.random() - 0.5) * 34,
              y: CY - 46,
              text: hintText,
              color: '#ffe066',
              size: 12,
              life: 1.0,
            });
          }
        }

        if (d.age < d.maxLife) {
          nextDemoAttackers.push(d);
        } else {
          // Cute sparkle poof when a demo attacker disappears
          for (let k = 0; k < 5; k += 1) {
            if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
            const ang = (k / 5) * Math.PI * 2;
            state.particles.push({
              x: dx,
              y: dy,
              vx: Math.cos(ang) * 1.3,
              vy: Math.sin(ang) * 1.3,
              r: 2.4,
              shape: 'star',
              color: d.color.top,
              life: 0.7,
            });
          }
        }
      }
      state.demoAttackers = nextDemoAttackers;
    } else if (state.demoAttackers.length > 0) {
      // Real viewer joined! Poof all demo attackers immediately
      for (let i = 0; i < state.demoAttackers.length; i += 1) {
        const d = state.demoAttackers[i];
        if (typeof d.renderX === 'number' && typeof d.renderY === 'number') {
          for (let k = 0; k < 4; k += 1) {
            if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
            const ang = (k / 4) * Math.PI * 2;
            state.particles.push({
              x: d.renderX,
              y: d.renderY,
              vx: Math.cos(ang) * 1.4,
              vy: Math.sin(ang) * 1.4,
              r: 2.4,
              shape: 'star',
              color: '#ffe066',
              life: 0.65,
            });
          }
        }
      }
      state.demoAttackers = [];
      state.demoSpawnTimer = 0.6;
    }

    // 8. Expanding Pastel Impact Shockwaves
    state.shockwaves = state.shockwaves.filter((sw) => {
      sw.life -= dt * 2.8;
      const prog = 1 - Math.max(0, sw.life);
      const rad = sw.r + (sw.maxR - sw.r) * prog;
      ctx.save();
      ctx.globalAlpha = Math.max(0, sw.life * 0.65);
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 3 * Math.max(0.2, sw.life);
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return sw.life > 0;
    });

    // 9. Comet Projectiles (Glowing Tail + Twinkle Head)
    state.projectiles = state.projectiles.filter((pr) => {
      pr.progress += pr.speed * frameScale;
      const clamped = Math.min(1, pr.progress);
      const x = pr.x + (pr.tx - pr.x) * clamped;
      const y = pr.y + (pr.ty - pr.y) * clamped;
      const tailProg = Math.max(0, clamped - 0.35);
      const tailX = pr.x + (pr.tx - pr.x) * tailProg;
      const tailY = pr.y + (pr.ty - pr.y) * tailProg;

      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - clamped * 0.35);
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(x, y);
      ctx.strokeStyle = pr.color;
      ctx.lineWidth = pr.width;
      ctx.lineCap = 'round';
      ctx.stroke();
      if (pr.shape === 'heart') {
        drawHeartIcon(x, y, pr.width * 3.4, pr.color, '#fff1f2');
      } else {
        drawSparkStar(x, y, pr.width + 3.2, '#ffffff');
      }
      ctx.restore();
      return pr.progress < 1;
    });

    // 10. Center Kawaii Gacha Vault Buddy
    drawBoss(CX, CY, t, hpRatio, theme, false);

    // 10b. Cute Vault Buddy Mood Taunt Chip (upper-left of Vault, clear of hat & NEXT pill)
    if (state.phase === 'active' || state.phase === 'overtime') {
      const tauntMsg =
        state.phase === 'overtime'
          ? 'STEAL #1 CROWN!'
          : state.damageDealt === 0
            ? Math.floor(t / 4.5) % 2 === 0
              ? "Bet u can't pop me!"
              : 'Try !zap or !pet!'
            : hpRatio > 0.55
              ? 'Hehe that tickles!'
              : hpRatio > 0.25
                ? 'Hey stop tapping!!'
                : "I'M ABOUT TO POP!!";
      const tauntBob = Math.sin(t * 3.2) * 1.6;
      ctx.save();
      ctx.font = `800 8.5px ${FONT_UI}`;
      const tw = Math.min(126, Math.max(82, ctx.measureText(tauntMsg).width + 16));
      const tx = 18;
      const ty = 264 + tauntBob;
      const th = 19;
      drawRoundedRect(tx, ty, tw, th, 9.5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = state.phase === 'overtime' ? '#ef4444' : theme.bossAccent;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = theme.inkMain || '#2b1838';
      ctx.fillText(tauntMsg, tx + tw / 2, ty + th / 2 + 0.5);
      ctx.restore();
    }

    // 10b-right. Live Real-Time Ticking Clock Pill (proves live broadcast vs pre-recorded loop!)
    {
      const nowDate = new Date();
      const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);
      const h24 = nowDate.getHours();
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      const ampm = h24 >= 12 ? 'PM' : 'AM';
      const clockText = `${h12}:${pad2(nowDate.getMinutes())}:${pad2(nowDate.getSeconds())} ${ampm}`;
      const dotAlpha = (0.55 + Math.sin(t * 4.5) * 0.45).toFixed(2);
      ctx.save();
      ctx.font = `800 8.5px ${FONT_UI}`;
      const cw = Math.max(96, ctx.measureText(`LIVE ${clockText}`).width + 22);
      const cxPill = W - 18 - cw;
      const cyPill = 264;
      const chPill = 19;
      drawRoundedRect(cxPill, cyPill, cw, chPill, 9.5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.45)';
      ctx.stroke();
      // Pulsing LIVE dot
      ctx.fillStyle = `rgba(239, 68, 68, ${dotAlpha})`;
      ctx.beginPath();
      ctx.arc(cxPill + 9.5, cyPill + chPill / 2, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#9f1239';
      ctx.fillText(`LIVE ${clockText}`, cxPill + 16.5, cyPill + chPill / 2 + 0.5);
      ctx.restore();
    }

    // 10c. Render Roaming Zero-Damage Demo Attackers (when 0 real raiders are on stage)
    if (stage.total === 0 && state.phase === 'active' && state.demoAttackers.length > 0) {
      for (let i = 0; i < state.demoAttackers.length; i += 1) {
        const d = state.demoAttackers[i];
        const x = d.renderX;
        const y = d.renderY;
        const r = d.r;
        const fadeIn = Math.min(1, d.age / 0.55);
        const fadeOut = Math.min(1, (d.maxLife - d.age) / 0.7);
        const alpha = Math.max(0, Math.min(0.92, Math.min(fadeIn, fadeOut)));

        ctx.save();
        ctx.globalAlpha = alpha;

        // Glossy 3D pastel orb body
        const avGrad = ctx.createLinearGradient(x, y - r, x, y + r);
        avGrad.addColorStop(0, d.color.top);
        avGrad.addColorStop(1, d.color.bot);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = avGrad;
        ctx.fill();

        // Specular crescent highlight
        ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.28, y - r * 0.34, r * 0.36, r * 0.2, -0.5, 0, Math.PI * 2);
        ctx.fill();

        // Crisp creamy rim
        ctx.lineWidth = 2.0;
        ctx.strokeStyle = '#fff7eb';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();

        // Cute initials inside orb
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.max(9, Math.round(r * 0.68))}px ${FONT_DISPLAY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(d.initials, x, y + 1);

        // Clean sticker name pill underneath
        ctx.font = `800 9.5px ${FONT_UI}`;
        const tw = ctx.measureText(d.name).width + 10;
        drawRoundedRect(x - tw / 2, y + r + 3, tw, 13.5, 6.8);
        ctx.fillStyle = 'rgba(18, 20, 44, 0.78)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(d.name, x, y + r + 10);

        ctx.restore();
      }
    }

    // 11. Glossy 3D Gacha-Capsule Raiders (2-Ring Auto-Scale)
    const drawOrder = [...stage.positioned].sort((a, b) => (a.ring === 'outer' ? -1 : 1));
    for (let i = 0; i < drawOrder.length; i += 1) {
      const { p, x, y, r, isLeader, ring } = drawOrder[i];
      if (p.lunge > 0) p.lunge = Math.max(0, p.lunge - dt * 5);

      // Soft Pastel Halo
      if (p.dmg >= 500 || isLeader) {
        ctx.beginPath();
        ctx.arc(x, y, r + 5, 0, Math.PI * 2);
        ctx.fillStyle = isLeader ? 'rgba(255, 224, 102, 0.35)' : 'rgba(125, 211, 252, 0.25)';
        ctx.fill();
      }

      // Glossy 3D Bubble Body (real TikTok avatar when loaded & enabled, else pastel initial orb)
      const avatarImg =
        state.showAvatars && HAS_CLIP && HAS_DRAW_IMAGE ? getLoadedAvatarImage(p.avatarUrl) : null;
      if (avatarImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(avatarImg, x - r, y - r, r * 2, r * 2);
        ctx.restore();
      } else {
        const pal = p.color && p.color.top ? p.color : AVATAR_COLORS[0];
        const avGrad = ctx.createLinearGradient(x, y - r, x, y + r);
        avGrad.addColorStop(0, pal.top);
        avGrad.addColorStop(1, pal.bot);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = avGrad;
        ctx.fill();

        // Specular crescent highlight on top-left of bubble
        ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.28, y - r * 0.34, r * 0.36, r * 0.2, -0.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Crisp creamy/gold rim
      ctx.lineWidth = isLeader ? 3 : ring === 'inner' ? 2.2 : 1.6;
      ctx.strokeStyle = isLeader ? '#ffe066' : ring === 'inner' ? '#fff7eb' : 'rgba(255, 245, 235, 0.65)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();

      // Rounded Initials (when no real avatar image is drawn)
      if (!avatarImg) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.max(9, Math.round(r * 0.72))}px ${FONT_DISPLAY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.handle.slice(1, 3).toUpperCase(), x, y + 1);
      }

      // Vector Crown for #1 MVP
      if (isLeader) {
        drawCrownIcon(x, y - r - 8 + Math.sin(t * 4) * 1.5, Math.max(14, Math.round(r * 0.72)));
      }

      // Sticker Handle Pill (exact outer maxLen = 9 truncation preserved!)
      ctx.font = `800 ${ring === 'outer' ? 9 : 10}px ${FONT_UI}`;
      const maxLen = ring === 'outer' ? 9 : 11;
      const label = p.handle.length > maxLen ? `${p.handle.slice(0, maxLen - 1)}…` : p.handle;
      const tw = ctx.measureText(label).width + 10;
      drawRoundedRect(x - tw / 2, y + r + 3, tw, 14, 7);
      ctx.fillStyle = isLeader ? 'rgba(66, 32, 6, 0.88)' : 'rgba(18, 20, 44, 0.84)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = isLeader ? 'rgba(255, 224, 102, 0.75)' : 'rgba(255, 255, 255, 0.18)';
      ctx.stroke();

      ctx.fillStyle = isLeader ? '#fef08a' : ring === 'inner' ? '#ffffff' : '#e2e8f0';
      ctx.fillText(label, x, y + r + 10.5);
    }

    // 12. Cute Star/Heart Impact Particles
    state.particles = state.particles.filter((pt) => {
      pt.x += pt.vx * frameScale;
      pt.y += pt.vy * frameScale;
      pt.vy += 0.05 * frameScale;
      pt.life -= dt * 1.9;
      ctx.save();
      ctx.globalAlpha = Math.max(0, pt.life);
      if (pt.shape === 'star') {
        drawSparkStar(pt.x, pt.y, pt.r * 1.5, pt.color);
      } else if (pt.shape === 'heart') {
        drawHeartIcon(pt.x, pt.y, pt.r * 2.1, pt.color);
      } else if (pt.shape === 'note') {
        drawMusicNoteIcon(pt.x, pt.y, pt.r * 1.9, pt.color);
      } else {
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return pt.life > 0;
    });

    // 12b. Viewer Chat Effects: Bubbles, Confetti & Lightning Zaps
    if (state.bubbles.length > 0) {
      state.bubbles = state.bubbles.filter((b) => {
        b.y -= b.vy * frameScale;
        b.x += Math.sin(t * 2.6 + b.phase) * b.swayAmp * frameScale;
        b.life -= dt;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(0.92, b.life * 0.65));
        ctx.fillStyle = b.tint;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.stroke();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.beginPath();
        ctx.arc(b.x - b.r * 0.32, b.y - b.r * 0.32, Math.max(1.4, b.r * 0.22), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return b.life > 0 && b.y > 165;
      });
    }

    if (state.confetti.length > 0) {
      state.confetti = state.confetti.filter((c) => {
        c.x += c.vx * frameScale;
        c.y += c.vy * frameScale;
        c.vy += 0.08 * frameScale;
        c.vx *= Math.pow(0.985, frameScale);
        c.life -= dt;
        const flutter = Math.max(0.25, Math.abs(Math.cos(t * c.spin + c.phase)));
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, c.life * 1.1));
        ctx.fillStyle = c.color;
        ctx.fillRect(c.x - c.w / 2, c.y - (c.h * flutter) / 2, c.w, Math.max(1.4, c.h * flutter));
        ctx.restore();
        return c.life > 0 && c.y < 445;
      });
    }

    if (state.zapBolts.length > 0) {
      state.zapBolts = state.zapBolts.filter((zb) => {
        zb.life -= dt;
        const alpha = Math.max(0, zb.life / zb.maxLife);
        if (zb.points.length >= 2) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          // Outer electric cyan glow
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 7.5;
          ctx.beginPath();
          ctx.moveTo(zb.points[0].x, zb.points[0].y);
          for (let i = 1; i < zb.points.length; i += 1) {
            ctx.lineTo(zb.points[i].x, zb.points[i].y);
          }
          ctx.stroke();
          // Bright white-gold core
          ctx.strokeStyle = '#fffbeb';
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.restore();
        }
        return zb.life > 0;
      });
    }

    // 13. Bouncy Sticker-Outlined Damage Popups
    state.floatingTexts = state.floatingTexts.filter((ft) => {
      ft.y -= dt * 44;
      ft.life -= dt * 1.3;
      ctx.save();
      ctx.globalAlpha = Math.max(0, ft.life);
      ctx.font = `700 ${ft.size}px ${FONT_DISPLAY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      fillStickerText(ft.text, ft.x, ft.y, ft.color, 'rgba(18, 16, 42, 0.9)', 3.5);
      ctx.restore();
      return ft.life > 0;
    });

    // 14. Cozy Spotlight Banner (above TikTok bottom UI; yields when Pip's speech bubble is active)
    if (state.spotlight && !(state.cohostEnabled && state.cohostBubble)) {
      const spX = 16;
      const spY = 376;
      const spW = state.cohostEnabled ? 286 : W - 32;
      const spH = 46;
      drawRoundedRect(spX, spY + 2, spW, spH, 15);
      ctx.fillStyle = 'rgba(43, 24, 56, 0.14)';
      ctx.fill();
      drawRoundedRect(spX, spY, spW, spH, 15);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.bossAccent;
      ctx.stroke();

      // Left vector icon medallion
      const icX = spX + 24;
      const icY = spY + spH / 2;
      if (state.spotlight.kind === 'crown') drawCrownIcon(icX, icY, 18);
      else if (state.spotlight.kind === 'bolt') drawBoltIcon(icX, icY, 16, '#f59e0b');
      else if (state.spotlight.kind === 'check') drawCheckBadge(icX, icY, 9);
      else if (state.spotlight.kind === 'heart') drawHeartIcon(icX, icY, 15, '#ff5c8a', '#fff1f2');
      else drawSparkStar(icX, icY, 10, '#f59e0b');

      ctx.textAlign = 'left';
      ctx.font = `700 12px ${FONT_DISPLAY}`;
      ctx.fillStyle = theme.inkMain || '#2b1838';
      ctx.fillText(state.spotlight.text, spX + 42, spY + 17);
      ctx.font = `700 10px ${FONT_UI}`;
      ctx.fillStyle = theme.inkSub || '#573c66';
      ctx.fillText(state.spotlight.sub, spX + 42, spY + 33);
    }

    // 14a. Sanitized Live Viewer Chat Card (shown beside Pip when neither Pip's bubble nor Spotlight is active)
    if (
      state.liveChat.length > 0 &&
      !state.spotlight &&
      !(state.cohostEnabled && state.cohostBubble)
    ) {
      const latestChat = state.liveChat[state.liveChat.length - 1];
      const chX = 16;
      const chY = 376;
      const chW = state.cohostEnabled ? 284 : W - 32;
      const chH = 46;
      ctx.save();
      drawRoundedRect(chX, chY + 2, chW, chH, 15);
      ctx.fillStyle = 'rgba(43, 24, 56, 0.12)';
      ctx.fill();
      drawRoundedRect(chX, chY, chW, chH, 15);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `800 9.5px ${FONT_UI}`;
      ctx.fillStyle = '#0369a1';
      ctx.fillText(`LIVE CHAT • ${latestChat.handle}`, chX + 12, chY + 14.5);

      ctx.font = `700 10.5px ${FONT_UI}`;
      ctx.fillStyle = theme.inkMain || '#2b1838';
      const msgLine =
        latestChat.text.length > 42 ? `${latestChat.text.slice(0, 41)}…` : latestChat.text;
      ctx.fillText(msgLine, chX + 12, chY + 31.5);
      ctx.restore();
    }

    // 14b. Built-in Kawaii PNGTuber Cat Co-Host ("Pip") + Speech Bubble
    // Bottom y=440..676 intentionally stays open pastel scenery as the TikTok Mobile Chat Safe Zone!
    drawCohostPngtuber(theme, t);

    // 16. Joyful Celebration Screen (positioned cleanly above TikTok's bottom UI)
    if (state.phase === 'celebrate' || (state.phase === 'completed' && state.pausedForManualStart)) {
      ctx.fillStyle = 'rgba(18, 14, 42, 0.88)';
      ctx.fillRect(0, 0, W, H);

      // Cute open-eyed Vault Buddy celebrating at top
      drawBoss(W / 2, 118, t, 0, theme, true);

      ctx.textAlign = 'center';
      ctx.font = `700 26px ${FONT_DISPLAY}`;
      fillStickerText('VAULT OPENED!', W / 2, 192, '#ffe066', '#4c1d95', 5);

      const mvp = state.mvpHandle || (p1 ? p1.handle : '@Winner');
      const finalBlow = state.finalBlowHandle || mvp;

      // MVP Winner Card
      const isNoRewardRound = isLikesOnly || (state.mvpCoins === 0 && state.finalCoins === 0);
      const hideRewardDetails = isNoRewardRound || state.safeArcadeMode;
      drawRoundedRect(26, 214, W - 52, 74, 16);
      ctx.fillStyle = 'rgba(255, 224, 102, 0.16)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffe066';
      ctx.stroke();
      drawCrownIcon(W / 2, 232, 18);
      ctx.font = `700 17px ${FONT_DISPLAY}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(
        isNoRewardRound
          ? `#1 TOP TAPPER: ${mvp}`
          : state.safeArcadeMode
            ? `#1 MVP CHAMPION: ${mvp}`
            : `MVP: ${mvp}`,
        W / 2,
        256,
      );
      ctx.font = `800 11.5px ${FONT_UI}`;
      ctx.fillStyle = '#6ee7b7';
      ctx.fillText(
        isNoRewardRound
          ? 'FREE WARM-UP CHAMPION • RANKING ONLY'
          : state.safeArcadeMode
            ? 'HALL OF FAME CROWN • TOP DAMAGE LEADER'
            : `LIVE DROP: ${state.prizeName} (${state.mvpCoins.toLocaleString()} coins)`,
        W / 2,
        276,
      );

      // Final Blow Winner Card
      drawRoundedRect(26, 298, W - 52, 66, 16);
      ctx.fillStyle = 'rgba(125, 211, 252, 0.14)';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#7dd3fc';
      ctx.stroke();
      drawBoltIcon(W / 2 - 78, 322, 13, '#7dd3fc');
      ctx.font = `700 14.5px ${FONT_DISPLAY}`;
      ctx.fillStyle = '#e0f2fe';
      ctx.fillText(
        isNoRewardRound
          ? `FINAL TAP: ${finalBlow}`
          : state.safeArcadeMode
            ? `BOSS SLAYER: ${finalBlow}`
            : `LAST HIT: ${finalBlow}`,
        W / 2 + 8,
        323,
      );
      ctx.font = `700 11.5px ${FONT_UI}`;
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(
        isNoRewardRound
          ? 'Cracked the Free Likes Vault!'
          : state.safeArcadeMode
            ? 'Landed the Crushing Final Blow!'
            : `Bonus Gift: ${state.finalName} (${state.finalCoins.toLocaleString()} coins)`,
        W / 2,
        347,
      );

      // Friendly Instruction Pill
      drawRoundedRect(34, 376, W - 68, 30, 15);
      ctx.fillStyle = 'rgba(244, 114, 182, 0.22)';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#f9a8d4';
      ctx.stroke();
      ctx.font = `800 11px ${FONT_UI}`;
      ctx.fillStyle = '#fff1f2';
      ctx.fillText(
        hideRewardDetails
          ? 'GG Team! Get ready for the next Vault!'
          : 'DM us when you go LIVE to claim your gift!',
        W / 2,
        391.5,
      );

      ctx.font = `700 11.5px ${FONT_UI}`;
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(
        state.pausedForManualStart
          ? 'Paused — waiting for host to start next Vault...'
          : state.queuedTierName
            ? `Next: ${state.queuedTierName} in ${Math.ceil(state.celebrateLeft)}s...`
            : `Next Vault opening in ${Math.ceil(state.celebrateLeft)}s...`,
        W / 2,
        424,
      );
    }

    ctx.restore();
    window.requestAnimationFrame(render);
  }

  connectOverlaySocket();
  window.requestAnimationFrame(render);
})();
