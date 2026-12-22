import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { SecurityResult, SecurityState } from '../shared/types';
import { AuditLog, MAX_ACTOR_LENGTH, normalizeActor } from './audit';

/**
 * 管理锁定（#11）：PIN + scrypt 哈希 + 会话解锁状态 + 错误限速 + 审计。
 *
 * 文件：`<dataDir>/security.json`
 *   { version, pinSet, salt, hash, params:{N,r,p,keylen}, failedAttempts,
 *     lockedUntil, updatedAt, updatedBy }
 * 审计：`<dataDir>/audit.jsonl`（与 AuditLog 共用；不记录 PIN / 哈希 / 盐）
 *
 * 安全规则：
 * - PIN 必须为 4–8 位数字；永远不落盘明文，仅在内存中用于 scrypt 校验。
 * - 设 PIN：无 PIN 时不需要 currentPin；已有 PIN 时必须提供正确的 currentPin。
 * - 改 PIN：同“设 PIN”，已有 PIN 时必须 currentPin；成功后当前会话保持解锁，
 *   其它会话的解锁状态全部清除。
 * - 清 PIN：必须提供当前 PIN；清除后所有会话视为已解锁。
 * - unlock：校验 PIN；成功后该 sessionId 解锁并记录 actor（操作员名）。
 * - lock：清除指定 sessionId 的解锁状态；无 PIN 时为空操作。
 * - 无 PIN 时所有会话均视为已解锁（isUnlocked 恒为 true）。
 * - 连续错误（unlock / 改 PIN 的 currentPin / clearPin）达到 maxAttempts 后
 *   全局限速 lockoutMs，期间拒绝一切 PIN 校验（即使 PIN 正确）；计数与
 *   lockedUntil 持久化到 security.json，重启不能绕过；成功校验后清零。
 * - 会话解锁状态只在内存中，应用重启后重新锁定。
 * - 审计动作：pin_set / pin_set_failed / pin_cleared / pin_clear_failed /
 *   unlock / unlock_failed / lock。detail 只写原因与次数，不写 PIN。
 */

export type SessionId = string | number;

export interface SecurityScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

export interface SecurityOptions {
  /** 复用主进程的 AuditLog；不传则自动创建 `<dataDir>/audit.jsonl` */
  auditLog?: AuditLog;
  /** auditLog 的别名（便于调用方） */
  audit?: AuditLog;
  /** 连续错误次数阈值，默认 5 */
  maxAttempts?: number;
  /** 触发限速后的等待时间（毫秒），默认 60_000 */
  lockoutMs?: number;
  /** scrypt 参数；默认 N=16384, r=8, p=1, keylen=32 */
  scrypt?: Partial<SecurityScryptParams>;
  /** 可注入时钟（测试用），默认 Date.now */
  now?: () => number;
  /** 未提供 operator 时的默认操作员名，默认“操作员” */
  defaultActor?: string;
}

export const SECURITY_FILE_NAME = 'security.json';
export const SECURITY_FILE_VERSION = 1;
export const PIN_PATTERN = /^\d{4,8}$/;
export const DEFAULT_SECURITY_SCRYPT: SecurityScryptParams = { N: 16384, r: 8, p: 1, keylen: 32 };
export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_LOCKOUT_MS = 60_000;

export const ERR_PIN_FORMAT = 'PIN 需为 4–8 位数字';
export const ERR_WRONG_PIN = 'PIN 不正确';
export const ERR_CURRENT_PIN_REQUIRED = '请输入当前 PIN';
export const ERR_CURRENT_PIN_WRONG = '当前 PIN 不正确';
export const ERR_LOCKED = '管理已锁定，请先输入 PIN 解锁';

interface StoredSecurity {
  version: number;
  pinSet: boolean;
  salt?: string;
  hash?: string;
  params?: SecurityScryptParams;
  failedAttempts: number;
  lockedUntil: number;
  updatedAt?: number;
  updatedBy?: string;
}

interface SessionState {
  unlocked: boolean;
  actor: string;
}

function normalizeScryptParams(
  input: Partial<SecurityScryptParams> | undefined,
  fallback: SecurityScryptParams = DEFAULT_SECURITY_SCRYPT,
): SecurityScryptParams {
  const N = Number(input?.N ?? fallback.N);
  const r = Number(input?.r ?? fallback.r);
  const p = Number(input?.p ?? fallback.p);
  const keylen = Number(input?.keylen ?? fallback.keylen);
  if (!Number.isInteger(N) || N < 1024 || N > 1_048_576 || (N & (N - 1)) !== 0) {
    throw new Error('无效的 scrypt N 参数');
  }
  if (!Number.isInteger(r) || r < 1 || r > 32) throw new Error('无效的 scrypt r 参数');
  if (!Number.isInteger(p) || p < 1 || p > 16) throw new Error('无效的 scrypt p 参数');
  if (!Number.isInteger(keylen) || keylen < 16 || keylen > 64) throw new Error('无效的 scrypt keylen 参数');
  return { N, r, p, keylen };
}

function maxmemFor(params: SecurityScryptParams): number {
  // Node scrypt 需要约 128*N*r 字节内存；留出余量。
  return Math.max(32 * 1024 * 1024, 256 * params.N * params.r);
}

function derive(pin: string, salt: Buffer, params: SecurityScryptParams): Buffer {
  return scryptSync(Buffer.from(pin, 'utf8'), salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: maxmemFor(params),
  });
}

function nonNegativeInt(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
}

export class SecurityService {
  readonly dataDir: string;
  readonly securityPath: string;
  readonly auditLog: AuditLog;
  private readonly maxAttempts: number;
  private readonly lockoutMs: number;
  private readonly nowFn: () => number;
  private readonly defaultActor: string;
  private scryptParams: SecurityScryptParams;

  private pinSet = false;
  private salt = '';
  private hash = '';
  private failedAttempts = 0;
  private lockedUntil = 0;
  private sessions = new Map<string, SessionState>();

  constructor(dataDir: string, options: SecurityOptions = {}) {
    this.dataDir = resolve(dataDir);
    this.securityPath = join(this.dataDir, SECURITY_FILE_NAME);
    this.auditLog = options.auditLog ?? options.audit ?? new AuditLog(this.dataDir);
    this.maxAttempts = Math.max(1, Math.floor(Number(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS));
    this.lockoutMs = Math.max(1, Math.floor(Number(options.lockoutMs ?? DEFAULT_LOCKOUT_MS) || DEFAULT_LOCKOUT_MS));
    this.nowFn = options.now ?? (() => Date.now());
    this.defaultActor = normalizeActor(options.defaultActor, '操作员');
    this.scryptParams = normalizeScryptParams(options.scrypt);
    this.load();
    const now = this.nowFn();
    this.refreshThrottle(now);
  }

  /* ----------------------------- 查询 ----------------------------- */

  getState(sessionId: SessionId): SecurityState {
    const key = this.sessionKey(sessionId);
    const session = this.sessions.get(key);
    return {
      pinSet: this.pinSet,
      unlocked: !this.pinSet || session?.unlocked === true,
      actor: session?.actor ?? '',
    };
  }

  isUnlocked(sessionId: SessionId): boolean {
    if (!this.pinSet) return true;
    return this.sessions.get(this.sessionKey(sessionId))?.unlocked === true;
  }

  actorOf(sessionId: SessionId): string {
    return this.sessions.get(this.sessionKey(sessionId))?.actor ?? '';
  }

  hasPin(): boolean {
    return this.pinSet;
  }

  /** 主进程写操作守卫：未解锁时返回 ok:false（error 可直接返回给渲染层）。 */
  requireUnlocked(sessionId: SessionId): SecurityResult {
    const state = this.getState(sessionId);
    if (state.unlocked) return { ok: true, state };
    return { ok: false, error: ERR_LOCKED, state };
  }

  /* ----------------------------- PIN 管理 ----------------------------- */

  setPin(sessionId: SessionId, pin: string, currentPin?: string, actor?: string): SecurityResult {
    const key = this.sessionKey(sessionId);
    const now = this.nowFn();
    const auditActor = this.auditActorFor(actor, key);
    const newPin = typeof pin === 'string' ? pin : '';

    if (!PIN_PATTERN.test(newPin)) {
      this.audit('pin_set_failed', auditActor, '新 PIN 需为 4–8 位数字');
      return { ok: false, error: ERR_PIN_FORMAT, state: this.getState(key) };
    }

    const changing = this.pinSet;
    if (changing) {
      this.refreshThrottle(now);
      const remaining = this.throttleRemaining(now);
      if (remaining > 0) {
        this.audit('pin_set_failed', auditActor, `处于限速期，剩余 ${this.secondsText(remaining)} 秒`);
        return { ok: false, error: this.throttleMessage(remaining), state: this.getState(key) };
      }
      const current = typeof currentPin === 'string' ? currentPin : '';
      if (!current) {
        this.audit('pin_set_failed', auditActor, '未提供当前 PIN');
        return { ok: false, error: ERR_CURRENT_PIN_REQUIRED, state: this.getState(key) };
      }
      if (!PIN_PATTERN.test(current) || !this.verifyPin(current)) {
        const failure = this.recordFailure(now);
        this.persist(auditActor);
        this.audit('pin_set_failed', auditActor, this.failureDetail('当前 PIN 不正确', failure));
        return { ok: false, error: ERR_CURRENT_PIN_WRONG, state: this.getState(key) };
      }
      // 当前 PIN 正确；继续设置新 PIN（attempts 在下方清零并持久化）。
    }

    this.installPin(newPin);
    this.failedAttempts = 0;
    this.lockedUntil = 0;
    this.sessions = new Map();
    this.sessions.set(key, { unlocked: true, actor: auditActor });
    this.persist(auditActor);
    this.audit('pin_set', auditActor, changing ? '修改管理 PIN' : '设置管理 PIN');
    return { ok: true, state: this.getState(key) };
  }

  clearPin(sessionId: SessionId, pin: string): SecurityResult {
    const key = this.sessionKey(sessionId);
    const now = this.nowFn();
    const auditActor = this.auditActorFor(undefined, key);

    if (!this.pinSet) {
      // 未设置 PIN：幂等成功，不写审计。
      return { ok: true, state: this.getState(key) };
    }

    this.refreshThrottle(now);
    const remaining = this.throttleRemaining(now);
    if (remaining > 0) {
      this.audit('pin_clear_failed', auditActor, `处于限速期，剩余 ${this.secondsText(remaining)} 秒`);
      return { ok: false, error: this.throttleMessage(remaining), state: this.getState(key) };
    }

    const pinText = typeof pin === 'string' ? pin : '';
    const formatOk = PIN_PATTERN.test(pinText);
    if (!formatOk || !this.verifyPin(pinText)) {
      const failure = this.recordFailure(now);
      this.persist(auditActor);
      this.audit('pin_clear_failed', auditActor, this.failureDetail(formatOk ? 'PIN 不正确' : 'PIN 格式无效', failure));
      return { ok: false, error: formatOk ? ERR_WRONG_PIN : ERR_PIN_FORMAT, state: this.getState(key) };
    }

    this.pinSet = false;
    this.salt = '';
    this.hash = '';
    this.failedAttempts = 0;
    this.lockedUntil = 0;
    this.sessions = new Map();
    this.sessions.set(key, { unlocked: true, actor: auditActor });
    this.persist(auditActor);
    this.audit('pin_cleared', auditActor, '清除管理 PIN');
    return { ok: true, state: this.getState(key) };
  }

  /* ----------------------------- 解锁 / 锁定 ----------------------------- */

  unlock(sessionId: SessionId, pin: string, actor?: string): SecurityResult {
    const key = this.sessionKey(sessionId);
    const now = this.nowFn();
    const auditActor = this.auditActorFor(actor, key);

    if (!this.pinSet) {
      // 无 PIN：始终已解锁；如提供操作员名则记录下来，供后续写操作/审计使用。
      if (typeof actor === 'string' && actor.trim()) {
        this.sessions.set(key, { unlocked: true, actor: auditActor });
      }
      return { ok: true, state: this.getState(key) };
    }

    this.refreshThrottle(now);
    const remaining = this.throttleRemaining(now);
    if (remaining > 0) {
      this.audit('unlock_failed', auditActor, `处于限速期，剩余 ${this.secondsText(remaining)} 秒`);
      return { ok: false, error: this.throttleMessage(remaining), state: this.getState(key) };
    }

    const pinText = typeof pin === 'string' ? pin : '';
    const formatOk = PIN_PATTERN.test(pinText);
    if (!formatOk || !this.verifyPin(pinText)) {
      const failure = this.recordFailure(now);
      this.persist(auditActor);
      this.audit('unlock_failed', auditActor, this.failureDetail(formatOk ? 'PIN 不正确' : 'PIN 格式无效', failure));
      return { ok: false, error: formatOk ? ERR_WRONG_PIN : ERR_PIN_FORMAT, state: this.getState(key) };
    }

    this.failedAttempts = 0;
    this.lockedUntil = 0;
    this.sessions.set(key, { unlocked: true, actor: auditActor });
    this.persist(auditActor);
    this.audit('unlock', auditActor, '解锁管理');
    return { ok: true, state: this.getState(key) };
  }

  lock(sessionId: SessionId): SecurityState {
    const key = this.sessionKey(sessionId);
    if (!this.pinSet) return this.getState(key);

    const previous = this.sessions.get(key);
    const wasUnlocked = previous?.unlocked === true;
    const actor = previous?.actor || this.defaultActor;
    this.sessions.set(key, { unlocked: false, actor: previous?.actor ?? '' });
    if (wasUnlocked) this.audit('lock', actor, '锁定管理');
    return this.getState(key);
  }

  /* ----------------------------- 内部：会话 / 审计 ----------------------------- */

  private sessionKey(sessionId: SessionId): string {
    if (typeof sessionId === 'string') return sessionId.trim() || 'default';
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) return String(sessionId);
    return 'default';
  }

  private auditActorFor(actor: unknown, key: string): string {
    const provided = typeof actor === 'string' ? actor.trim() : '';
    if (provided) return provided.slice(0, MAX_ACTOR_LENGTH);
    const existing = this.sessions.get(key)?.actor ?? '';
    if (existing) return existing;
    return this.defaultActor;
  }

  private audit(action: string, actor: string, detail?: string): void {
    try {
      this.auditLog.append(actor || this.defaultActor, action, detail);
    } catch (error) {
      // 审计失败不阻断安全操作（例如磁盘只读），但必须留下日志线索。
      console.error('[security] 写审计失败:', error);
    }
  }

  /* ----------------------------- 内部：限速 ----------------------------- */

  private refreshThrottle(now: number): void {
    if (this.lockedUntil > 0 && now >= this.lockedUntil) {
      this.failedAttempts = 0;
      this.lockedUntil = 0;
    }
  }

  private throttleRemaining(now: number): number {
    return this.lockedUntil > now ? this.lockedUntil - now : 0;
  }

  private recordFailure(now: number): { attempts: number; locked: boolean } {
    this.failedAttempts = Math.min(this.maxAttempts, this.failedAttempts + 1);
    const locked = this.failedAttempts >= this.maxAttempts;
    if (locked) this.lockedUntil = now + this.lockoutMs;
    return { attempts: this.failedAttempts, locked };
  }

  private failureDetail(base: string, failure: { attempts: number; locked: boolean }): string {
    const prefix = `${base}（第 ${failure.attempts}/${this.maxAttempts} 次`;
    return failure.locked ? `${prefix}，已触发限速 ${this.secondsText(this.lockoutMs)} 秒）` : `${prefix}）`;
  }

  private secondsText(ms: number): number {
    return Math.max(1, Math.ceil(ms / 1000));
  }

  private throttleMessage(remaining: number): string {
    return `PIN 错误次数过多，请在 ${this.secondsText(remaining)} 秒后重试`;
  }

  /* ----------------------------- 内部：scrypt / 文件 ----------------------------- */

  private verifyPin(pin: string): boolean {
    if (!this.pinSet || !this.salt || !this.hash) return false;
    try {
      const salt = Buffer.from(this.salt, 'hex');
      const expected = Buffer.from(this.hash, 'hex');
      if (salt.length === 0 || expected.length !== this.scryptParams.keylen) return false;
      const actual = derive(pin, salt, this.scryptParams);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch (error) {
      console.error('[security] 校验 PIN 失败:', error);
      return false;
    }
  }

  private installPin(pin: string): void {
    const params = { ...this.scryptParams };
    const salt = randomBytes(16);
    const derived = derive(pin, salt, params);
    this.salt = salt.toString('hex');
    this.hash = derived.toString('hex');
    this.scryptParams = params;
    this.pinSet = true;
  }

  private resetStoredState(): void {
    this.pinSet = false;
    this.salt = '';
    this.hash = '';
    this.failedAttempts = 0;
    this.lockedUntil = 0;
  }

  private load(): void {
    if (!existsSync(this.securityPath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.securityPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error('安全配置不是对象');
      const raw = parsed as Partial<StoredSecurity>;
      if (raw.pinSet !== true) {
        this.resetStoredState();
        this.failedAttempts = nonNegativeInt(raw.failedAttempts, 0);
        this.lockedUntil = nonNegativeInt(raw.lockedUntil, 0);
        return;
      }
      const salt = typeof raw.salt === 'string' ? raw.salt : '';
      const hash = typeof raw.hash === 'string' ? raw.hash : '';
      if (!salt || !hash || !/^[0-9a-f]+$/i.test(salt) || !/^[0-9a-f]+$/i.test(hash)) {
        throw new Error('安全配置缺少有效的盐/哈希');
      }
      const params = normalizeScryptParams(raw.params);
      if (Buffer.from(hash, 'hex').length !== params.keylen) throw new Error('安全配置哈希长度不匹配');
      this.pinSet = true;
      this.salt = salt;
      this.hash = hash;
      this.scryptParams = params;
      this.failedAttempts = nonNegativeInt(raw.failedAttempts, 0);
      this.lockedUntil = nonNegativeInt(raw.lockedUntil, 0);
    } catch (error) {
      // 配置损坏：备份后按“未设置 PIN”处理（避免用户被永久锁死；恢复方式见文档）。
      console.error('[security] 读取安全配置失败，已备份并按未设置 PIN 处理:', error);
      try {
        renameSync(this.securityPath, `${this.securityPath}.corrupt-${Date.now()}`);
      } catch {
        /* ignore */
      }
      this.resetStoredState();
    }
  }

  private persist(actor?: string): void {
    mkdirSync(this.dataDir, { recursive: true });
    const data: StoredSecurity = {
      version: SECURITY_FILE_VERSION,
      pinSet: this.pinSet,
      failedAttempts: this.failedAttempts,
      lockedUntil: this.lockedUntil,
      updatedAt: this.nowFn(),
    };
    if (this.pinSet) {
      data.salt = this.salt;
      data.hash = this.hash;
      data.params = { ...this.scryptParams };
    }
    if (actor) data.updatedBy = normalizeActor(actor);
    const tmp = `${this.securityPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, this.securityPath);
  }
}
