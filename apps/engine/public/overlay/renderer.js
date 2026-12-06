(() => {
  'use strict';

  const W = 380;
  const H = 676;
  const CX = 190;
  const CY = 356;

  const MAX_PROJECTILES = 55;
  const MAX_PARTICLES = 120;
  const MAX_FLOATING = 22;
  const MAX_VERIFIED_TICKER = 5;
  const RECONNECT_BACKOFF_MS = [1000, 2000, 5000];

  const THEMES = {
    christmas: {
      label: 'CHRISTMAS EDITION',
      icon: '🎄',
      bgTop: '#0b1d2e',
      bgMid: '#122b3e',
      bgBot: '#09131e',
      bossPrimary: '#c62828',
      bossAccent: '#ffd54f',
      bossGlow: 'rgba(255, 213, 79, 0.55)',
      barStart: '#ef4444',
      barEnd: '#facc15',
      particle: 'snow',
      lights: ['#ef4444', '#22c55e', '#facc15', '#38bdf8'],
    },
    newyear: {
      label: 'NEW YEAR 2027',
      icon: '🎆',
      bgTop: '#120d26',
      bgMid: '#211542',
      bgBot: '#0b0817',
      bossPrimary: '#1e1b4b',
      bossAccent: '#fbbf24',
      bossGlow: 'rgba(251, 191, 36, 0.6)',
      barStart: '#f59e0b',
      barEnd: '#fde047',
      particle: 'sparkle',
      lights: ['#fbbf24', '#f472b6', '#60a5fa', '#fef08a'],
    },
    cyber: {
      label: 'CYBER ARENA',
      icon: '⚡',
      bgTop: '#050b18',
      bgMid: '#0c1b36',
      bgBot: '#040710',
      bossPrimary: '#0f172a',
      bossAccent: '#22d3ee',
      bossGlow: 'rgba(34, 211, 238, 0.6)',
      barStart: '#06b6d4',
      barEnd: '#d946ef',
      particle: 'ember',
      lights: ['#22d3ee', '#e879f9', '#818cf8', '#2dd4bf'],
    },
  };

  const AVATAR_COLORS = [
    '#ef4444',
    '#f97316',
    '#eab308',
    '#22c55e',
    '#14b8a6',
    '#06b6d4',
    '#3b82f6',
    '#6366f1',
    '#a855f7',
    '#ec4899',
  ];

  function playSfx(type) {
    if (window.VaultOverlaySfx && typeof window.VaultOverlaySfx.playSfx === 'function') {
      window.VaultOverlaySfx.playSfx(type);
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
    for (let i = 0; i < 42; i += 1) {
      arr.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: 1.5 + Math.random() * 2.8,
        vy: 0.4 + Math.random() * 1.1,
        vx: (Math.random() - 0.5) * 0.4,
        a: 0.35 + Math.random() * 0.55,
      });
    }
    return arr;
  }

  const state = {
    vaultRunId: '',
    vaultCode: 'VD-001',
    tierName: 'Galaxy Vault',
    prizeName: 'Galaxy',
    mvpCoins: 1000,
    finalName: 'Cap',
    finalCoins: 99,
    skin: 'christmas',
    phase: 'active',
    isSimulated: false,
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
    pausedForManualStart: false,
    players: new Map(),
    sortedPlayers: [],
    playersDirty: true,
    verifiedTicker: [],
    spotlight: null,
    projectiles: [],
    particles: [],
    floatingTexts: [],
    shake: 0,
    bossHitFlash: 0,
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
    const base = Math.min(30, Math.max(15, 15 + Math.log10(Math.max(1, dmg)) * 3.8));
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
    const innerRot = t * 0.18;
    const outerRot = -t * 0.12;

    const innerRx = total <= 6 ? 116 : 96;
    const innerRy = total <= 6 ? 104 : 84;
    for (let idx = 0; idx < inner.length; idx += 1) {
      const p = inner[idx];
      const ang = innerRot + (idx / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 2;
      const pull = p.lunge * 12;
      const x = CX + Math.cos(ang) * (innerRx - pull);
      const y = CY + Math.sin(ang) * (innerRy - pull * 0.85);
      const r = avatarRadius(p.dmg, crowdScale);
      p.renderX = x;
      p.renderY = y;
      positioned.push({ p, x, y, r, isLeader: idx === 0, ring: 'inner', rank: idx + 1 });
    }

    const outerRx = 148;
    const outerRy = 136;
    for (let idx = 0; idx < outerPool.length; idx += 1) {
      const p = outerPool[idx];
      const ang =
        outerRot + ((idx + 0.5) / Math.max(1, outerPool.length)) * Math.PI * 2 - Math.PI / 2;
      const pull = p.lunge * 12;
      const x = CX + Math.cos(ang) * (outerRx - pull);
      const y = CY + Math.sin(ang) * (outerRy - pull * 0.85);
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
    state.prizeName = snap.prizeName || 'Galaxy';
    state.mvpCoins = Number(snap.mvpCoins) || 0;
    state.finalName = snap.finalName || 'Cap';
    state.finalCoins = Number(snap.finalCoins) || 0;
    state.skin = THEMES[snap.skin] ? snap.skin : 'christmas';
    state.phase = snap.phase || 'active';
    state.isSimulated = Boolean(snap.isSimulated);
    state.targetHp = Math.max(1, Number(snap.targetHp) || 1);
    state.damageDealt = Math.max(0, Number(snap.damageDealt) || 0);
    state.overtimeCoins = Math.max(0, Number(snap.overtimeCoins) || 0);
    state.overtimeLeft = Math.max(0, Number(snap.overtimeLeftSec) || 0);
    const defaultOtSec = state.isSimulated ? 15 : 180;
    if (prevRunId !== state.vaultRunId) {
      state.overtimeDurationSec = Math.max(defaultOtSec, state.overtimeLeft);
    } else {
      state.overtimeDurationSec = Math.max(state.overtimeDurationSec, state.overtimeLeft, 1);
    }
    state.celebrateLeft = Math.max(0, Number(snap.celebrateLeftSec) || 0);
    state.likes = Math.max(0, Number(snap.likes) || 0);
    state.frenzyTime = Math.max(0, Number(snap.frenzyLeftSec) || 0);
    state.mvpHandle = snap.mvpHandle ? cleanHandle(snap.mvpHandle) : null;
    state.finalBlowHandle = snap.finalBlowHandle ? cleanHandle(snap.finalBlowHandle) : null;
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
        renderX: existing ? existing.renderX : CX + Math.cos(edgeAng) * 150,
        renderY: existing ? existing.renderY : CY + Math.sin(edgeAng) * 135,
        firstReachedAtMs,
        lastHit: existing ? Math.max(existing.lastHit, lastHitAtMs) : lastHitAtMs,
        lunge: existing ? existing.lunge : 0,
      });
    }
    state.players = nextPlayers;
    state.playersDirty = true;
  }

  function applyGiftHit(data) {
    if (!data || typeof data !== 'object') {
      return;
    }
    const handle = cleanHandle(data.handle);
    const coins = Math.max(0, Number(data.totalCoins) || 0);
    const nowMs = Date.now();

    let p = state.players.get(handle);
    if (!p) {
      const edgeAng = Math.random() * Math.PI * 2;
      p = {
        handle,
        dmg: 0,
        color: hashColor(handle),
        renderX: CX + Math.cos(edgeAng) * 150,
        renderY: CY + Math.sin(edgeAng) * 135,
        firstReachedAtMs: nowMs,
        lastHit: nowMs,
        lunge: 0,
      };
      state.players.set(handle, p);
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

    const px = p.renderX ?? CX + 140;
    const py = p.renderY ?? CY;

    if (state.projectiles.length >= MAX_PROJECTILES) {
      state.projectiles.shift();
    }
    state.projectiles.push({
      x: px,
      y: py,
      tx: CX + (Math.random() - 0.5) * 30,
      ty: CY + (Math.random() - 0.5) * 30,
      progress: 0,
      speed: coins >= 500 ? 0.09 : 0.12,
      color: coins >= 1000 ? '#facc15' : coins >= 100 ? '#38bdf8' : '#ffffff',
      width: coins >= 1000 ? 5.5 : coins >= 100 ? 3.2 : 1.8,
      coins,
    });

    const theme = THEMES[state.skin] || THEMES.christmas;
    const giftName = typeof data.giftName === 'string' && data.giftName ? data.giftName : 'Gift';

    if (data.dethronedHandle) {
      const prevTop = cleanHandle(data.dethronedHandle);
      state.spotlight = {
        text: `👑 NEW #1 THRONE: ${handle}!`,
        sub: `Dethroned ${prevTop} with ${giftName} (+${coins.toLocaleString()})`,
        timer: 4.0,
      };
      playSfx('big');
    } else if (coins >= 99) {
      state.spotlight = {
        text: `🔥 ${handle} sent ${giftName}!`,
        sub: `+${coins.toLocaleString()} DMG • Go follow ${handle}!`,
        timer: 3.2,
      };
      playSfx(coins >= 500 ? 'big' : 'hit');
    } else {
      playSfx('hit');
    }

    state.bossHitFlash = 1;
    state.shake = Math.max(state.shake, coins >= 1000 ? 9 : coins >= 100 ? 4.5 : 1.5);

    if (state.floatingTexts.length >= MAX_FLOATING) {
      state.floatingTexts.shift();
    }
    state.floatingTexts.push({
      x: CX + (Math.random() - 0.5) * 68,
      y: CY - 34 + (Math.random() - 0.5) * 20,
      text: `-${coins.toLocaleString()}`,
      color: coins >= 1000 ? '#fde047' : coins >= 100 ? '#7dd3fc' : '#ffffff',
      size: coins >= 1000 ? 19 : coins >= 100 ? 14 : 11,
      life: 1,
    });

    const sparkCount = coins >= 1000 ? 16 : coins >= 100 ? 8 : 3;
    for (let i = 0; i < sparkCount; i += 1) {
      if (state.particles.length >= MAX_PARTICLES) {
        state.particles.shift();
      }
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.5 + Math.random() * (coins >= 1000 ? 5.2 : 3.0);
      state.particles.push({
        x: CX,
        y: CY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 2 + Math.random() * 2.8,
        color: coins >= 1000 ? '#facc15' : i % 2 === 0 ? '#ffffff' : theme.bossAccent,
        life: 1,
      });
    }
  }

  function handleOverlayEvent(msg) {
    if (!msg || typeof msg !== 'object') {
      return;
    }

    switch (msg.type) {
      case 'snapshot': {
        applySnapshot(msg.data);
        break;
      }
      case 'gift_hit': {
        applyGiftHit(msg.data);
        break;
      }
      case 'like_update': {
        if (msg.data) {
          state.likes = Math.max(0, Number(msg.data.likes) || 0);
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
          text: '❄️ COMMUNITY FRENZY ACTIVATED!',
          sub: '1,000 Likes reached — Snowstorm Hype Boost!',
          timer: 3.5,
        };
        playSfx('overtime');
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
          state.shake = Math.max(state.shake, 14);
          state.spotlight = {
            text: `⚡ VAULT CRACKED BY ${state.finalBlowHandle}!`,
            sub: 'Final Blow locked! Overtime Snipe War started!',
            timer: 4.5,
          };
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
          playSfx('win');
        }
        break;
      }
      case 'skin_changed': {
        if (msg.data && THEMES[msg.data.skin]) {
          state.skin = msg.data.skin;
        }
        break;
      }
      case 'verified_drop': {
        if (msg.data) {
          prependVerifiedDrop(msg.data);
          state.spotlight = {
            text: `✅ VERIFIED DROP: ${cleanHandle(msg.data.handle)}`,
            sub: `Won ${msg.data.prize}!`,
            timer: 3.5,
          };
        }
        break;
      }
      case 'vault_reset': {
        state.projectiles = [];
        state.particles = [];
        state.floatingTexts = [];
        state.spotlight = null;
        state.shake = 0;
        state.bossHitFlash = 0;
        state.players = new Map();
        state.playersDirty = true;
        if (msg.data && msg.data.snapshot) {
          applySnapshot(msg.data.snapshot);
        }
        break;
      }
      default:
        break;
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
          // Ignore malformed WS payloads
        }
      });

      socket.addEventListener('close', () => {
        socket = null;
        scheduleReconnect();
      });

      socket.addEventListener('error', () => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.close();
        }
      });
    }

    openSocket();
  }

  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  let lastTs = performance.now();

  function drawRoundedRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBoss(cx, cy, t, hpRatio, theme) {
    const isOvertime = state.phase === 'overtime';
    const pulse =
      1 + Math.sin(t * (isOvertime ? 12 : 3.2)) * (isOvertime ? 0.05 : 0.025);
    const size = 94 * pulse;

    ctx.save();
    ctx.translate(cx, cy);

    const auraR = size * 0.95 + (state.frenzyTime > 0 ? 16 : 0);
    const grad = ctx.createRadialGradient(0, 0, size * 0.25, 0, 0, auraR);
    grad.addColorStop(0, isOvertime ? 'rgba(239,68,68,0.65)' : theme.bossGlow);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, auraR, 0, Math.PI * 2);
    ctx.fill();

    const half = size / 2;
    drawRoundedRect(-half, -half, size, size, 16);
    ctx.fillStyle = state.bossHitFlash > 0.25 ? '#ffffff' : theme.bossPrimary;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme.bossAccent;
    ctx.stroke();

    ctx.fillStyle = theme.bossAccent;
    ctx.fillRect(-10, -half + 2, 20, size - 4);
    ctx.fillRect(-half + 2, -10, size - 4, 20);

    if (state.skin === 'christmas') {
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.ellipse(-14, -half - 6, 14, 8, -0.35, 0, Math.PI * 2);
      ctx.ellipse(14, -half - 6, 14, 8, 0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(0, 0, 20, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.bossAccent;
    ctx.stroke();

    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(isOvertime ? '🔥' : '🔒', 0, 1);

    ctx.strokeStyle = isOvertime ? '#fef08a' : 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2.2;
    if (hpRatio < 0.75) {
      ctx.beginPath();
      ctx.moveTo(-half + 10, -half + 12);
      ctx.lineTo(-14, -18);
      ctx.lineTo(-22, -6);
      ctx.stroke();
    }
    if (hpRatio < 0.5) {
      ctx.beginPath();
      ctx.moveTo(half - 10, -half + 15);
      ctx.lineTo(18, -14);
      ctx.lineTo(26, 4);
      ctx.lineTo(14, 18);
      ctx.stroke();
    }
    if (hpRatio < 0.25 || isOvertime) {
      ctx.beginPath();
      ctx.moveTo(-half + 14, half - 10);
      ctx.lineTo(-12, 16);
      ctx.lineTo(6, 26);
      ctx.lineTo(half - 12, half - 14);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawSandboxBadge() {
    if (!state.isSimulated) {
      return;
    }
    ctx.save();
    drawRoundedRect(W - 76, 18, 64, 16, 6);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.7)';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 9px monospace';
    ctx.fillStyle = '#fde68a';
    ctx.fillText('[SANDBOX]', W - 44, 26.5);
    ctx.restore();
  }

  function render(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;
    const t = now / 1000;
    const frameScale = dt * 60;

    if (state.frenzyTime > 0) state.frenzyTime = Math.max(0, state.frenzyTime - dt);
    if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 28);
    if (state.bossHitFlash > 0) state.bossHitFlash = Math.max(0, state.bossHitFlash - dt * 6);
    if (state.spotlight) {
      state.spotlight.timer -= dt;
      if (state.spotlight.timer <= 0) {
        state.spotlight = null;
      }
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
    if (state.shake > 0) {
      ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
    }

    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, theme.bgTop);
    bgGrad.addColorStop(0.55, theme.bgMid);
    bgGrad.addColorStop(1, theme.bgBot);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < 12; i += 1) {
      const lx = 18 + i * 31.5;
      const ly = 8 + Math.sin(i * 0.9) * 3;
      const glow = 0.5 + 0.5 * Math.sin(t * 4 + i * 1.1);
      ctx.fillStyle = theme.lights[i % theme.lights.length];
      ctx.globalAlpha = 0.45 + glow * 0.55;
      ctx.beginPath();
      ctx.arc(lx, ly, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const speedMult = (state.frenzyTime > 0 ? 3.2 : 1) * frameScale;
    for (let i = 0; i < state.bgParticles.length; i += 1) {
      const p = state.bgParticles[i];
      p.y += (theme.particle === 'ember' ? -p.vy : p.vy) * speedMult;
      p.x += (p.vx + Math.sin(t + p.y * 0.02) * 0.3) * frameScale;
      if (p.y > H + 5) {
        p.y = -5;
        p.x = Math.random() * W;
      }
      if (p.y < -5) {
        p.y = H + 5;
        p.x = Math.random() * W;
      }
      ctx.fillStyle = theme.particle === 'snow' ? '#ffffff' : theme.bossAccent;
      ctx.globalAlpha = p.a;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`${theme.icon} VAULTDROP • ${state.tierName.toUpperCase()}`, W / 2, 36);

    ctx.font = 'bold 11px sans-serif';
    ctx.fillStyle = theme.bossAccent;
    ctx.fillText(
      `MVP PRIZE: ${state.prizeName.toUpperCase()} (${state.mvpCoins.toLocaleString()}) • FINAL BLOW: ${state.finalName.toUpperCase()}`,
      W / 2,
      54,
    );

    const barX = 20;
    const barY = 66;
    const barW = W - 40;
    const barH = 24;
    drawRoundedRect(barX, barY, barW, barH, 12);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.stroke();

    if (state.phase === 'overtime') {
      const otRatio = Math.max(0, state.overtimeLeft / Math.max(1, state.overtimeDurationSec));
      drawRoundedRect(barX + 2, barY + 2, Math.max(8, (barW - 4) * otRatio), barH - 4, 10);
      ctx.fillStyle = Math.floor(t * 6) % 2 === 0 ? '#ef4444' : '#f97316';
      ctx.fill();
      ctx.font = 'bold 12px monospace';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`🔥 OVERTIME SNIPE WAR — ${state.overtimeLeft.toFixed(1)}s 🔥`, W / 2, barY + 16);
    } else {
      const fillW = Math.max(0, (barW - 4) * hpRatio);
      if (fillW > 4) {
        drawRoundedRect(barX + 2, barY + 2, fillW, barH - 4, 10);
        const g = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        g.addColorStop(0, theme.barStart);
        g.addColorStop(1, theme.barEnd);
        ctx.fillStyle = g;
        ctx.fill();
      }
      ctx.font = 'bold 12px monospace';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(
        `HP: ${hpLeft.toLocaleString()} / ${state.targetHp.toLocaleString()}`,
        W / 2,
        barY + 16,
      );
    }

    const top = getTopPlayers();
    drawRoundedRect(20, 100, W - 40, 68, 12);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = '#fde047';
    const p1 = top[0];
    ctx.fillText(p1 ? `👑 #1 ${p1.handle}` : '👑 #1 CLAIM THE THRONE!', 32, 123);
    ctx.textAlign = 'right';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(p1 ? `${p1.dmg.toLocaleString()} DMG` : '0 DMG', W - 32, 123);

    ctx.textAlign = 'left';
    ctx.font = '12px sans-serif';
    ctx.fillStyle = '#e2e8f0';
    const p2 = top[1];
    const p3 = top[2];
    ctx.fillText(p2 ? `🥈 ${p2.handle} (${p2.dmg.toLocaleString()})` : '🥈 #2 Open', 32, 150);
    ctx.textAlign = 'right';
    ctx.fillText(p3 ? `🥉 ${p3.handle} (${p3.dmg.toLocaleString()})` : '🥉 #3 Open', W - 32, 150);

    const stage = computeStageLayout(t);

    drawRoundedRect(W / 2 - 96, 174, 192, 20, 10);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = stage.total >= 21 ? '#fde047' : '#cbd5e1';
    ctx.fillText(
      stage.total === 0
        ? 'WAITING FOR RAIDERS...'
        : `👥 ${stage.total} RAIDERS • ${stage.onStage} ON STAGE (${Math.round(stage.crowdScale * 100)}%)`,
      W / 2,
      187,
    );

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(CX, CY, stage.total <= 6 ? 116 : 96, stage.total <= 6 ? 104 : 84, 0, 0, Math.PI * 2);
    ctx.stroke();
    if (stage.total > 6) {
      ctx.beginPath();
      ctx.ellipse(CX, CY, 148, 136, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    state.projectiles = state.projectiles.filter((pr) => {
      pr.progress += pr.speed * frameScale;
      const x = pr.x + (pr.tx - pr.x) * pr.progress;
      const y = pr.y + (pr.ty - pr.y) * pr.progress;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(x, y);
      ctx.strokeStyle = pr.color;
      ctx.lineWidth = pr.width;
      ctx.globalAlpha = Math.max(0, 1 - pr.progress * 0.6);
      ctx.stroke();
      ctx.globalAlpha = 1;
      return pr.progress < 1;
    });

    drawBoss(CX, CY, t, hpRatio, theme);

    const drawOrder = [...stage.positioned].sort((a, b) => (a.ring === 'outer' ? -1 : 1));
    for (let idx = 0; idx < drawOrder.length; idx += 1) {
      const { p, x, y, r, isLeader, ring } = drawOrder[idx];
      if (p.lunge > 0) {
        p.lunge = Math.max(0, p.lunge - dt * 5);
      }

      if (p.dmg >= 500 || isLeader) {
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.fillStyle = isLeader ? 'rgba(250, 204, 21, 0.38)' : 'rgba(56, 189, 248, 0.25)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.lineWidth = isLeader ? 2.8 : ring === 'inner' ? 2 : 1.5;
      ctx.strokeStyle = isLeader ? '#fde047' : ring === 'inner' ? '#e2e8f0' : 'rgba(255,255,255,0.55)';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.max(9, Math.round(r * 0.72))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.handle.slice(1, 3).toUpperCase(), x, y + 1);

      if (isLeader) {
        ctx.font = `${Math.max(13, Math.round(r * 0.65))}px sans-serif`;
        ctx.fillText('👑', x, y - r - 8);
      }

      ctx.font = `bold ${ring === 'outer' ? 9 : 10}px sans-serif`;
      const maxLen = ring === 'outer' ? 9 : 11;
      const label = p.handle.length > maxLen ? `${p.handle.slice(0, maxLen - 1)}…` : p.handle;
      const tw = ctx.measureText(label).width + 7;
      drawRoundedRect(x - tw / 2, y + r + 2, tw, 13, 5);
      ctx.fillStyle = 'rgba(0,0,0,0.78)';
      ctx.fill();
      ctx.fillStyle = isLeader ? '#fde047' : ring === 'inner' ? '#ffffff' : '#cbd5e1';
      ctx.fillText(label, x, y + r + 9);
    }

    state.particles = state.particles.filter((pt) => {
      pt.x += pt.vx * frameScale;
      pt.y += pt.vy * frameScale;
      pt.life -= dt * 2.2;
      ctx.globalAlpha = Math.max(0, pt.life);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      return pt.life > 0;
    });

    state.floatingTexts = state.floatingTexts.filter((ft) => {
      ft.y -= dt * 42;
      ft.life -= dt * 1.4;
      ctx.globalAlpha = Math.max(0, ft.life);
      ctx.font = `bold ${ft.size}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.globalAlpha = 1;
      return ft.life > 0;
    });

    if (state.spotlight) {
      drawRoundedRect(18, 536, W - 36, 48, 12);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.bossAccent;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillStyle = '#fde047';
      ctx.fillText(state.spotlight.text, W / 2, 555);
      ctx.font = '11px sans-serif';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(state.spotlight.sub, W / 2, 573);
    }

    drawRoundedRect(18, 594, W - 36, 66, 12);
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillStyle = '#4ade80';
    if (state.verifiedTicker.length > 0) {
      const tickIdx = Math.floor(t / 4) % state.verifiedTicker.length;
      const tick = state.verifiedTicker[tickIdx];
      ctx.fillText(`✅ VERIFIED DROP: ${tick.handle} won ${tick.prize}`, W / 2, 613);
    } else {
      ctx.fillText('✅ VERIFIED DROPS APPEAR HERE AFTER EACH VAULT', W / 2, 613);
    }

    const fBarX = 32;
    const fBarY = 626;
    const fBarW = W - 64;
    const fBarH = 14;
    drawRoundedRect(fBarX, fBarY, fBarW, fBarH, 7);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fill();
    const likeRatio = state.frenzyTime > 0 ? 1 : Math.min(1, state.likes / 1000);
    drawRoundedRect(fBarX, fBarY, Math.max(8, fBarW * likeRatio), fBarH, 7);
    ctx.fillStyle = state.frenzyTime > 0 ? '#f43f5e' : '#ec4899';
    ctx.fill();

    ctx.font = 'bold 10px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(
      state.frenzyTime > 0
        ? `❄️ FRENZY ACTIVE (${state.frenzyTime.toFixed(1)}s) — TAP LIKES!`
        : `❤️ FREE LIKES FRENZY: ${state.likes.toLocaleString()} / 1,000`,
      W / 2,
      fBarY + 10,
    );

    if (state.phase === 'celebrate' || state.phase === 'completed') {
      ctx.fillStyle = 'rgba(5, 10, 22, 0.86)';
      ctx.fillRect(0, 0, W, H);
      const mvp = state.mvpHandle || top[0]?.handle || '@Winner';
      const finalBlow = state.finalBlowHandle || mvp;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = 'bold 26px sans-serif';
      ctx.fillStyle = '#fde047';
      ctx.fillText('🎉 VAULT OPENED! 🎉', W / 2, 230);

      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`👑 MVP: ${mvp}`, W / 2, 285);
      ctx.font = 'bold 14px sans-serif';
      ctx.fillStyle = '#4ade80';
      ctx.fillText(`LIVE DROP: ${state.prizeName} (${state.mvpCoins.toLocaleString()} coins)`, W / 2, 312);

      ctx.font = 'bold 15px sans-serif';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(`⚡ FINAL BLOW: ${finalBlow}`, W / 2, 360);
      ctx.font = '13px sans-serif';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(`Bonus Gift: ${state.finalName} (${state.finalCoins.toLocaleString()} coins)`, W / 2, 384);

      ctx.font = '12px sans-serif';
      ctx.fillStyle = '#fde047';
      ctx.fillText('DM us when you go LIVE to claim your drop! 🎁', W / 2, 434);
      ctx.fillStyle = '#94a3b8';
      if (state.phase === 'completed' || state.pausedForManualStart) {
        ctx.fillText('Waiting for Next Vault...', W / 2, 458);
      } else {
        ctx.fillText(
          `Next Vault spawning in ${Math.max(1, Math.ceil(state.celebrateLeft))}s...`,
          W / 2,
          458,
        );
      }
    }

    drawSandboxBadge();

    ctx.restore();
    window.requestAnimationFrame(render);
  }

  connectOverlaySocket();
  window.requestAnimationFrame(render);
})();
