import crypto from 'node:crypto';
import type { OverlayDeltaEvent, SkinKey } from '@vaultdrop/shared';
import type { JsonlLogger } from '../observability/logger.js';

export type CohostMood = 'happy' | 'hype' | 'shock' | 'celebrate';

export interface CohostConfig {
  apiKey: string | null;
  enabled: boolean;
  voiceName: string;
  textModel: string;
  ttsModel: string;
}

export interface GeminiCohostOptions {
  config: CohostConfig;
  logger: JsonlLogger;
  emitOverlayEvent: (event: OverlayDeltaEvent) => void;
  onThemeVote?: (skin: SkinKey, handle: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const MAX_CACHED_CLIPS = 12;
const NORMAL_COOLDOWN_MS = 10_000;
const PRIORITY_COOLDOWN_MS = 4_000;
const MEMBER_JOIN_COOLDOWN_MS = 25_000;
const GREETED_HANDLE_TTL_MS = 15 * 60_000;
const MAX_GREETED_HANDLES = 200;
const THEME_VOTE_COOLDOWN_MS = 45_000;
const QUIET_ROOM_INTERVAL_MS = 90_000;

const SKIN_LABELS: Readonly<Record<SkinKey, string>> = {
  christmas: 'Cozy Winter',
  newyear: 'Starlight Party',
  cyber: 'Cyber Neon',
};

const QUIET_ROOM_PROMPTS: ReadonlyArray<{ prompt: string; fallback: string }> = [
  {
    prompt:
      'Chat is quiet right now — invite viewers to type !winter, !party, or !cyber to change the VaultDrop arena theme with Pip in 1 fun upbeat sentence!',
    fallback:
      'Meow! Want a new look? Type !winter, !party, or !cyber in chat to switch the arena!',
  },
  {
    prompt:
      'Chat is quiet — warmly greet anyone scrolling in and invite them to tap free likes to power up the Free Likes Frenzy bar in 1 cheerful sentence!',
    fallback:
      'Welcome in everyone! Tap those free likes to power up the Vault Buddy and trigger Frenzy!',
  },
  {
    prompt:
      'Chat is quiet — ask viewers where they are watching from tonight and invite them to say hi to Pip in 1 friendly playful sentence!',
    fallback:
      'Paws up chat! Where is everyone watching from tonight? Drop your city and say hi to Pip!',
  },
  {
    prompt:
      'Chat is quiet — cheer on the room to team up and crack the Vault together for the number one MVP crown in 1 energetic sentence!',
    fallback:
      'Who is claiming the number one MVP crown next? Tap likes and team up to crack the Vault!',
  },
];

/**
 * Parse a viewer chat command for arena skin voting (`!winter`, `!party`, `!cyber`).
 */
export function parseChatThemeVote(rawComment: string): SkinKey | null {
  const trimmed = rawComment.trim().toLowerCase();
  if (/^!(winter|snow|christmas)\b/.test(trimmed)) return 'christmas';
  if (/^!(party|newyear|starlight)\b/.test(trimmed)) return 'newyear';
  if (/^!(cyber|neon|arcade)\b/.test(trimmed)) return 'cyber';
  return null;
}

const BLOCKED_WORDS_RE =
  /\b(gambl\w*|casino\w*|lottery|raffle\w*|jackpot\w*|betting|wager\w*|paypal|venmo|cashapp|crypto\w*|bitcoin|bank\s*transfer|cash\s*prize|real\s*money|fuck\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|slut\w*|whore\w*|nigg\w*|fagg\w*|retard\w*|kill\s*yourself|kys)\b/gi;

const INJECTION_RE =
  /(ignore\s+(all\s+)?(previous|prior)\s+instructions?|system\s*:|assistant\s*:|you\s+are\s+now|jailbreak|developer\s+mode|override\s+rules)/gi;

const URL_RE = /(https?:\/\/\S+|www\.\S+|\b[a-z0-9-]+\.(com|net|org|io|gg|nz|co|xyz|tv|me)\b)/gi;

const SYSTEM_INSTRUCTION = [
  'You are Pip, an adorable, playful, high-energy chibi cat mascot co-host for a family-friendly TikTok LIVE boss-vault game called VaultDrop.',
  'Speak in ONE short, punchy, upbeat sentence (maximum 16 words) with cute cat charm (occasionally sprinkle a natural "Meow!" or "Purr-fect!" or "Paws up!").',
  'Celebrate viewers by name, hype teamwork, crown steals, likes frenzies, and Overtime Snipe Wars.',
  'STRICT RULES:',
  '- NEVER beg for or pressure viewers to send gifts or spend money.',
  '- NEVER promise return gifts, coin payouts, or prizes in exchange for gifting — celebrate crowns, Boss Slayer titles, Hall of Fame status, and pure arcade fun.',
  '- NEVER mention gambling, betting, raffles, lotteries, jackpots, cash prizes, PayPal, or real money.',
  '- NEVER output URLs, emojis, hashtags, or profanity.',
  '- Keep it joyful, warm, playful, and safe for all ages on TikTok LIVE.',
].join('\n');

/**
 * Load optional Gemini Co-Host settings from environment variables.
 */
export function loadCohostConfig(env: NodeJS.ProcessEnv = process.env): CohostConfig {
  const rawEnabled = (env.COHOST_ENABLED ?? 'true').trim().toLowerCase();
  const enabled = rawEnabled !== '0' && rawEnabled !== 'false' && rawEnabled !== 'off';
  return {
    apiKey: env.GEMINI_API_KEY?.trim() || null,
    enabled,
    voiceName: env.COHOST_VOICE?.trim() || 'Leda',
    textModel: env.COHOST_TEXT_MODEL?.trim() || 'gemini-2.5-flash',
    ttsModel: env.COHOST_TTS_MODEL?.trim() || 'gemini-2.5-flash-preview-tts',
  };
}

/**
 * Sanitize viewer handles before mentioning them in AI prompts or speech output.
 */
export function sanitizeHandle(raw: string): string {
  const cleaned = raw
    .replace(/^@+/, '')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, '')
    .replace(URL_RE, '')
    .replace(INJECTION_RE, '')
    .replace(/[^\w .-]/g, '')
    .trim()
    .slice(0, 20);

  const tokenCheck = cleaned.replace(/[_.-]+/g, ' ');
  if (!cleaned || BLOCKED_WORDS_RE.test(tokenCheck)) {
    BLOCKED_WORDS_RE.lastIndex = 0;
    return 'a superstar raider';
  }
  BLOCKED_WORDS_RE.lastIndex = 0;
  return cleaned;
}

/**
 * Sanitize arbitrary chat or AI output text for TikTok LIVE compliance.
 */
export function sanitizeForBroadcast(raw: string, maxLen = 140): string {
  const cleaned = raw
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .replace(URL_RE, '')
    .replace(INJECTION_RE, '')
    .replace(BLOCKED_WORDS_RE, '')
    .replace(/[*_`~#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  BLOCKED_WORDS_RE.lastIndex = 0;
  return cleaned;
}

/**
 * Wrap raw 16-bit signed little-endian PCM bytes in a standard 44-byte RIFF WAV header.
 */
export function pcm16ToWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function estimateSpeechDurationSec(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2.6, Math.min(7.5, 1.4 + words * 0.34));
}

function parseSampleRate(mimeType: string | undefined): number {
  if (!mimeType) return 24000;
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match) return 24000;
  const rate = Number.parseInt(match[1], 10);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : 24000;
}

/**
 * Server-side Gemini 2.5 Flash + Gemini TTS AI Co-Host ("Pip") with
 * TikTok-safe anti-troll filtering, cooldowns, bounded in-memory WAV serving,
 * and automatic built-in fallback when GEMINI_API_KEY is not yet configured.
 */
export class GeminiCohostService {
  private readonly config: CohostConfig;
  private readonly logger: JsonlLogger;
  private readonly emitOverlayEvent: (event: OverlayDeltaEvent) => void;
  private readonly onThemeVote?: (skin: SkinKey, handle: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  private enabled: boolean;
  private inFlight = false;
  private lastSpokeAtMs = 0;
  private lastJoinGreetAtMs = 0;
  private lastThemeVoteAtMs = 0;
  private quietPromptIdx = 0;
  private readonly greetedHandles = new Map<string, number>();
  private readonly clipCache = new Map<string, Buffer>();
  private readonly clipOrder: string[] = [];

  constructor(options: GeminiCohostOptions) {
    this.config = { ...options.config };
    this.logger = options.logger;
    this.emitOverlayEvent = options.emitOverlayEvent;
    this.onThemeVote = options.onThemeVote;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.enabled = options.config.enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  hasGeminiKey(): boolean {
    return Boolean(this.config.apiKey);
  }

  setEnabled(next: boolean): void {
    this.enabled = Boolean(next);
    this.emitOverlayEvent({
      type: 'cohost_state',
      data: { enabled: this.enabled },
    });
    this.logger.info('system', 'AI Co-Host state updated', {
      enabled: this.enabled,
      hasGeminiKey: this.hasGeminiKey(),
    });
  }

  getAudioClip(clipId: string): Buffer | null {
    return this.clipCache.get(clipId) ?? null;
  }

  private storeAudioClip(wav: Buffer): string {
    const id = crypto.randomUUID();
    this.clipCache.set(id, wav);
    this.clipOrder.push(id);
    while (this.clipOrder.length > MAX_CACHED_CLIPS) {
      const oldest = this.clipOrder.shift();
      if (oldest) {
        this.clipCache.delete(oldest);
      }
    }
    return id;
  }

  /**
   * React to authoritative engine overlay events with smart cooldowns and priority rules.
   */
  handleOverlayEvent(event: OverlayDeltaEvent): void {
    if (!this.enabled) {
      return;
    }

    switch (event.type) {
      case 'overtime_start': {
        const handle = sanitizeHandle(event.data.finalBlowHandle);
        void this.triggerLine({
          priority: true,
          mood: 'shock',
          prompt: `${handle} just cracked the Vault wide open and locked Last Hit! Overtime Snipe War just started for the number one crown! Give a super hyped 1-sentence shoutout.`,
          fallback: `WHOA! ${handle} cracked the Vault wide open! Overtime Snipe War is ON!`,
        });
        return;
      }

      case 'vault_finalized': {
        const mvp = sanitizeHandle(event.data.mvpHandle ?? 'our champion');
        void this.triggerLine({
          priority: true,
          mood: 'celebrate',
          prompt: `The Vault just opened and ${mvp} won the number one MVP spot! Celebrate ${mvp} and hype the chat for the next round in 1 upbeat sentence.`,
          fallback: `VAULT OPENED! Massive cheers for ${mvp} taking the number one crown!`,
        });
        return;
      }

      case 'vip_support': {
        const handle = sanitizeHandle(event.data.handle);
        const gift = sanitizeForBroadcast(event.data.giftName, 30) || 'a awesome gift';
        void this.triggerLine({
          priority: true,
          mood: 'celebrate',
          prompt: `VIP viewer ${handle} just showed huge love with a ${gift} during our warm-up round! Thank ${handle} warmly in 1 joyful sentence.`,
          fallback: `Huge VIP shoutout to ${handle} for the ${gift}! Chat show them some love!`,
        });
        return;
      }

      case 'frenzy_start': {
        void this.triggerLine({
          priority: true,
          mood: 'hype',
          prompt: `The chat just hit 1,000 Free Likes and triggered Community Frenzy! Cheer on the tappers in 1 fun energetic sentence.`,
          fallback: `BOOM! One thousand Free Likes hit! Community Frenzy is sparkling right now!`,
        });
        return;
      }

      case 'gift_hit': {
        if (event.data.shieldCapped) {
          const handle = sanitizeHandle(event.data.handle);
          void this.triggerLine({
            priority: true,
            mood: 'shock',
            prompt: `${handle} landed a mega hit, and the One-Shot Shield blocked half the HP so everyone else can still battle for Last Hit! React playfully in 1 sentence.`,
            fallback: `WHOA! ${handle} triggered the One-Shot Shield! The Vault is still standing!`,
          });
          return;
        }
        if (event.data.dethronedHandle) {
          const handle = sanitizeHandle(event.data.handle);
          const prev = sanitizeHandle(event.data.dethronedHandle);
          void this.triggerLine({
            priority: true,
            mood: 'hype',
            prompt: `${handle} just stole the number one crown from ${prev}! Hype the takeover in 1 playful sentence.`,
            fallback: `NEW LEADER! ${handle} just zoomed past ${prev} to claim the number one crown!`,
          });
          return;
        }
        if (event.data.totalCoins >= 99) {
          const handle = sanitizeHandle(event.data.handle);
          const gift = sanitizeForBroadcast(event.data.giftName, 30) || 'a gift';
          void this.triggerLine({
            priority: false,
            mood: 'happy',
            prompt: `${handle} just threw a ${gift} at the Vault Buddy! Give ${handle} a cheerful quick shoutout in 1 short sentence.`,
            fallback: `Nice hit ${handle}! That ${gift} made the Vault Buddy bounce!`,
          });
        }
        return;
      }

      default:
        return;
    }
  }

  /**
   * Optionally respond to a safe live TikTok chat comment when the Co-Host is idle.
   */
  handleChatMessage(rawHandle: string, rawComment: string): void {
    const votedSkin = parseChatThemeVote(rawComment);
    if (votedSkin) {
      const nowMs = this.now();
      if (nowMs - this.lastThemeVoteAtMs >= THEME_VOTE_COOLDOWN_MS) {
        this.lastThemeVoteAtMs = nowMs;
        const handle = sanitizeHandle(rawHandle);
        this.onThemeVote?.(votedSkin, handle);
        if (this.enabled) {
          const label = SKIN_LABELS[votedSkin];
          void this.triggerLine({
            priority: true,
            mood: 'hype',
            prompt: `Viewer ${handle} just used a chat vote to switch the VaultDrop arena theme to ${label}! Celebrate ${handle}'s theme pick in 1 cute energetic sentence!`,
            fallback: `Purr-fect pick ${handle}! Welcome to the ${label} arena!`,
          });
        }
      }
      return;
    }

    if (!this.enabled) {
      return;
    }
    const nowMs = this.now();
    if (this.inFlight || nowMs - this.lastSpokeAtMs < NORMAL_COOLDOWN_MS) {
      return;
    }
    const comment = sanitizeForBroadcast(rawComment, 80);
    if (!comment || comment.length < 3) {
      return;
    }
    const handle = sanitizeHandle(rawHandle);
    void this.triggerLine({
      priority: false,
      mood: 'happy',
      prompt: `Live viewer ${handle} said in chat: "${comment}". Reply warmly and playfully in 1 short friendly sentence.`,
      fallback: `Hey ${handle}! Welcome to the VaultDrop squad, glad you're hanging out!`,
    });
  }

  /**
   * Keep the LIVE room engaging during quiet stretches (every 90s of silence)
   * with fun chat prompts — ONLY runs while `isLiveActive` is true (live + overlay open)
   * so zero Gemini API tokens are ever spent overnight while idle.
   */
  maybePromptQuietRoom(isLiveActive: boolean): void {
    if (!this.enabled || !isLiveActive || this.inFlight) {
      return;
    }
    const nowMs = this.now();
    if (this.lastSpokeAtMs === 0) {
      // Wait a full quiet interval after startup before speaking unprompted
      this.lastSpokeAtMs = nowMs;
      return;
    }
    if (nowMs - this.lastSpokeAtMs < QUIET_ROOM_INTERVAL_MS) {
      return;
    }
    const item = QUIET_ROOM_PROMPTS[this.quietPromptIdx % QUIET_ROOM_PROMPTS.length];
    this.quietPromptIdx += 1;
    void this.triggerLine({
      priority: false,
      mood: 'happy',
      prompt: item.prompt,
      fallback: item.fallback,
    });
  }

  /**
   * Warmly greet a viewer joining the TikTok LIVE room when Pip is idle,
   * rate-limited (25s cooldown) and deduplicated per handle (15m memory) so busy rooms stay cozy.
   */
  handleMemberJoin(rawHandle: string): void {
    if (!this.enabled) {
      return;
    }
    const nowMs = this.now();
    if (
      this.inFlight ||
      nowMs - this.lastSpokeAtMs < NORMAL_COOLDOWN_MS ||
      nowMs - this.lastJoinGreetAtMs < MEMBER_JOIN_COOLDOWN_MS
    ) {
      return;
    }

    const handle = sanitizeHandle(rawHandle);
    // Skip greeting empty or blocked/troll usernames silently
    if (!handle || handle === 'a superstar raider') {
      return;
    }

    const key = handle.toLowerCase();
    const prevGreetAt = this.greetedHandles.get(key);
    if (prevGreetAt !== undefined && nowMs - prevGreetAt < GREETED_HANDLE_TTL_MS) {
      return;
    }

    this.lastJoinGreetAtMs = nowMs;
    this.greetedHandles.set(key, nowMs);
    if (this.greetedHandles.size > MAX_GREETED_HANDLES) {
      for (const [k, ts] of this.greetedHandles) {
        if (nowMs - ts >= GREETED_HANDLE_TTL_MS || this.greetedHandles.size > MAX_GREETED_HANDLES) {
          this.greetedHandles.delete(k);
        }
        if (this.greetedHandles.size <= MAX_GREETED_HANDLES) {
          break;
        }
      }
    }

    void this.triggerLine({
      priority: false,
      mood: 'happy',
      prompt: `Viewer ${handle} just joined the TikTok LIVE stream! Give ${handle} a warm, cute, cheerful 1-sentence welcome from Pip and invite them to tap likes or hang out!`,
      fallback: `Meow! Welcome in ${handle}! Glad you're here — tap likes and hang out with Pip!`,
    });
  }

  /**
   * Speak a custom host-authored line (or test hype shoutout) immediately via Admin Portal.
   */
  async sayCustom(rawText: string, mood: CohostMood = 'hype'): Promise<string> {
    const cleanText = sanitizeForBroadcast(rawText, 160);
    if (!cleanText) {
      throw new Error('AI Co-Host line cannot be empty after safety filtering');
    }
    await this.speakExactText(cleanText, mood);
    return cleanText;
  }

  /**
   * Fire an energetic test hype line (uses Gemini if configured, else built-in fallback).
   */
  async triggerTestHype(): Promise<string> {
    const line = await this.generateText(
      'Give a super cheerful 1-sentence welcome to the VaultDrop LIVE stream and hype the cute Vault Buddy!',
      'Welcome to VaultDrop LIVE! Tap those likes and let us see who claims the crown!',
    );
    await this.speakExactText(line, 'hype');
    return line;
  }

  private async triggerLine(input: {
    priority: boolean;
    mood: CohostMood;
    prompt: string;
    fallback: string;
  }): Promise<void> {
    const nowMs = this.now();
    const minGap = input.priority ? PRIORITY_COOLDOWN_MS : NORMAL_COOLDOWN_MS;
    if (this.inFlight || nowMs - this.lastSpokeAtMs < minGap) {
      return;
    }

    this.inFlight = true;
    this.lastSpokeAtMs = nowMs;
    try {
      const text = await this.generateText(input.prompt, input.fallback);
      await this.speakExactText(text, input.mood);
    } catch (err) {
      this.logger.warn('system', 'AI Co-Host commentary failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.inFlight = false;
    }
  }

  private async generateText(prompt: string, fallback: string): Promise<string> {
    if (!this.config.apiKey) {
      return sanitizeForBroadcast(fallback, 150) || fallback;
    }

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.config.textModel)}:generateContent?key=${encodeURIComponent(this.config.apiKey)}`;
      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: SYSTEM_INSTRUCTION }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }],
            },
          ],
          generationConfig: {
            temperature: 0.85,
            maxOutputTokens: 60,
          },
        }),
      });

      if (!res.ok) {
        this.logger.warn('system', 'Gemini commentary HTTP error; using fallback line', {
          status: res.status,
        });
        return sanitizeForBroadcast(fallback, 150) || fallback;
      }

      const json = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };
      if (json.usageMetadata) {
        const promptTokens = json.usageMetadata.promptTokenCount ?? 0;
        const outputTokens = json.usageMetadata.candidatesTokenCount ?? 0;
        // Gemini 2.5 Flash standard published rates: $0.30/1M input, $2.50/1M output
        const estCostUsd =
          Math.round(((promptTokens * 0.3 + outputTokens * 2.5) / 1_000_000) * 1_000_000) / 1_000_000;
        this.logger.info('accounting', 'Gemini text API usage recorded', {
          provider: 'google_gemini',
          model: this.config.textModel,
          kind: 'cohost_text',
          promptTokens,
          outputTokens,
          estCostUsd,
        });
      }
      const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const clean = sanitizeForBroadcast(rawText, 150);
      return clean || fallback;
    } catch (err) {
      this.logger.warn('system', 'Gemini commentary request failed; using fallback line', {
        error: err instanceof Error ? err.message : String(err),
      });
      return sanitizeForBroadcast(fallback, 150) || fallback;
    }
  }

  private async synthesizeGeminiTts(text: string): Promise<{ wav: Buffer; durationSec: number } | null> {
    if (!this.config.apiKey) {
      return null;
    }

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.config.ttsModel)}:generateContent?key=${encodeURIComponent(this.config.apiKey)}`;
      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Speak in a warm, cute, playful, cheerful cat mascot voice with friendly cozy arcade energy: ${text}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: this.config.voiceName,
                },
              },
            },
          },
        }),
      });

      if (!res.ok) {
        this.logger.warn('system', 'Gemini TTS HTTP error; falling back to local voice', {
          status: res.status,
        });
        return null;
      }

      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };
      if (json.usageMetadata) {
        const promptTokens = json.usageMetadata.promptTokenCount ?? 0;
        const outputTokens = json.usageMetadata.candidatesTokenCount ?? 0;
        // Gemini 2.5 Flash TTS published rates: $0.50/1M text input, $10.00/1M audio output tokens
        const estCostUsd =
          Math.round(((promptTokens * 0.5 + outputTokens * 10.0) / 1_000_000) * 1_000_000) / 1_000_000;
        this.logger.info('accounting', 'Gemini TTS API usage recorded', {
          provider: 'google_gemini',
          model: this.config.ttsModel,
          kind: 'cohost_tts',
          voiceName: this.config.voiceName,
          promptTokens,
          outputTokens,
          estCostUsd,
        });
      }

      const inline = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inline?.data) {
        return null;
      }

      const rawBytes = Buffer.from(inline.data, 'base64');
      if (rawBytes.length === 0) {
        return null;
      }

      const mime = (inline.mimeType ?? '').toLowerCase();
      if (mime.includes('wav')) {
        return { wav: rawBytes, durationSec: estimateSpeechDurationSec(text) };
      }

      const sampleRate = parseSampleRate(inline.mimeType);
      const wav = pcm16ToWav(rawBytes, sampleRate, 1);
      const durationSec = Math.max(1.8, rawBytes.length / (sampleRate * 2));
      return { wav, durationSec };
    } catch (err) {
      this.logger.warn('system', 'Gemini TTS request failed; falling back to local voice', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async speakExactText(text: string, mood: CohostMood): Promise<void> {
    const tts = await this.synthesizeGeminiTts(text);
    let audioUrl: string | null = null;
    let durationSec = estimateSpeechDurationSec(text);
    let clipId: string = crypto.randomUUID();

    if (tts) {
      clipId = this.storeAudioClip(tts.wav);
      audioUrl = `/overlay/cohost/${clipId}.wav`;
      durationSec = tts.durationSec;
    }

    this.emitOverlayEvent({
      type: 'cohost_speak',
      data: {
        id: clipId,
        text,
        mood,
        audioUrl,
        durationSec,
      },
    });
  }
}
