import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuditLog,
  DEFAULT_ACTOR,
  AUDIT_FILE_NAME,
  normalizeActor,
} from '../src/main/audit';
import {
  ERR_CURRENT_PIN_REQUIRED,
  ERR_CURRENT_PIN_WRONG,
  ERR_LOCKED,
  ERR_PIN_FORMAT,
  ERR_WRONG_PIN,
  SECURITY_FILE_NAME,
  SecurityService,
  type SecurityOptions,
} from '../src/main/security';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ar-guard-security-'));
  dirs.push(dir);
  return dir;
}

/** 低 scrypt 参数只用于测试加速；生产默认 N=16384。 */
function makeSecurity(dir: string, overrides: SecurityOptions = {}): SecurityService {
  return new SecurityService(dir, { scrypt: { N: 1024 }, ...overrides });
}

function readSecurityFile(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, SECURITY_FILE_NAME), 'utf8')) as Record<string, unknown>;
}

function readAuditText(dir: string): string {
  return readFileSync(join(dir, AUDIT_FILE_NAME), 'utf8');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe('AuditLog', () => {
  it('追加记录并返回完整字段，detail 可选', () => {
    const dir = tempDir();
    const audit = new AuditLog(dir);
    const first = audit.append(' 张三 ', 'config_saved', '保存配置');
    expect(first.id).toMatch(/^aud-/);
    expect(first.actor).toBe('张三');
    expect(first.action).toBe('config_saved');
    expect(first.detail).toBe('保存配置');
    expect(first.at).toBeGreaterThan(0);

    const second = audit.append('', 'retention_run');
    expect(second.actor).toBe(DEFAULT_ACTOR);
    expect(second.detail).toBeUndefined();
    expect(second.id).not.toBe(first.id);
  });

  it('读取新→旧、限制条数，损坏行被跳过', () => {
    const dir = tempDir();
    const audit = new AuditLog(dir);
    for (let i = 0; i < 5; i += 1) audit.append('操作员', `action_${i}`, `第 ${i} 条`);
    // 模拟尾部损坏行与空行
    appendFileSync(audit.filePath, '{ not-json\n\n', 'utf8');

    const all = audit.list();
    expect(all.map((item) => item.action)).toEqual([
      'action_4',
      'action_3',
      'action_2',
      'action_1',
      'action_0',
    ]);
    expect(all[0].at).toBeGreaterThanOrEqual(all[4].at);
    expect(audit.list(2).map((item) => item.action)).toEqual(['action_4', 'action_3']);
    expect(audit.readRecent(2)).toEqual(audit.list(2));
    expect(audit.sizeBytes()).toBeGreaterThan(0);
  });

  it('limit 非法值回退默认值，actor/detail 被清洗与截断', () => {
    const dir = tempDir();
    const audit = new AuditLog(dir);
    const record = audit.append('a'.repeat(200), 'b'.repeat(200), 'c'.repeat(2000));
    expect(record.actor).toHaveLength(60);
    expect(record.action).toHaveLength(80);
    expect(record.detail).toHaveLength(1000);
    audit.append('操作员', 'ok');
    expect(audit.list(0)).toHaveLength(2);
    expect(audit.list(-5)).toHaveLength(2);
    expect(audit.list(999999).length).toBe(2);
    expect(normalizeActor('  ')).toBe(DEFAULT_ACTOR);
  });

  it('文件不存在时返回空列表与 0 字节', () => {
    const dir = tempDir();
    const audit = new AuditLog(dir);
    expect(audit.exists()).toBe(false);
    expect(audit.list()).toEqual([]);
    expect(audit.sizeBytes()).toBe(0);
  });
});

describe('SecurityService — 无 PIN 与设 PIN', () => {
  it('无 PIN 时视为已解锁，lock 为空操作', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    expect(security.getState('s1')).toEqual({ pinSet: false, unlocked: true, actor: '' });
    expect(security.getState(1)).toEqual({ pinSet: false, unlocked: true, actor: '' });
    expect(security.isUnlocked('s1')).toBe(true);
    expect(security.actorOf('s1')).toBe('');
    expect(security.hasPin()).toBe(false);
    expect(security.requireUnlocked('s1').ok).toBe(true);
    expect(security.lock('s1')).toEqual({ pinSet: false, unlocked: true, actor: '' });
    // 无 PIN 时 unlock 传入操作员名会被记住，但不写解锁审计
    const res = security.unlock('s1', 'anything', ' 李四 ');
    expect(res.ok).toBe(true);
    expect(res.state?.actor).toBe('李四');
    expect(existsSync(join(dir, AUDIT_FILE_NAME))).toBe(false);
  });

  it('设置 PIN：不落明文，scrypt+盐，状态与审计正确，可重开验证', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    const res = security.setPin('s1', '1234', undefined, ' 张三 ');
    expect(res.ok).toBe(true);
    expect(res.state).toEqual({ pinSet: true, unlocked: true, actor: '张三' });
    expect(security.isUnlocked('s1')).toBe(true);
    expect(security.isUnlocked('other-session')).toBe(false);
    expect(security.actorOf('s1')).toBe('张三');

    const fileText = readFileSync(join(dir, SECURITY_FILE_NAME), 'utf8');
    expect(fileText).not.toContain('1234');
    expect(fileText).not.toContain('"pin"');
    const stored = readSecurityFile(dir);
    expect(stored.pinSet).toBe(true);
    expect(stored.version).toBe(1);
    expect(typeof stored.salt).toBe('string');
    expect(typeof stored.hash).toBe('string');
    expect((stored.salt as string).length).toBeGreaterThanOrEqual(16);
    expect(stored.hash).not.toBe('1234');
    expect(stored.failedAttempts).toBe(0);
    expect(stored.lockedUntil).toBe(0);
    expect(existsSync(join(dir, `${SECURITY_FILE_NAME}.tmp`))).toBe(false);

    const audit = security.auditLog.list();
    expect(audit[0].action).toBe('pin_set');
    expect(audit[0].actor).toBe('张三');
    expect(audit[0].detail).toBe('设置管理 PIN');
    expect(readAuditText(dir)).not.toContain('1234');
    expect(readAuditText(dir)).not.toContain(String(stored.hash));

    // 重启后：新会话默认锁定，用旧 PIN + 持久化的 scrypt 参数可解锁
    const reopened = makeSecurity(dir, { scrypt: { N: 2048 } });
    expect(reopened.getState('fresh-session')).toEqual({ pinSet: true, unlocked: false, actor: '' });
    expect(reopened.isUnlocked('fresh-session')).toBe(false);
    const unlocked = reopened.unlock('fresh-session', '1234', '王五');
    expect(unlocked.ok).toBe(true);
    expect(unlocked.state).toEqual({ pinSet: true, unlocked: true, actor: '王五' });
    expect(reopened.isUnlocked('s1')).toBe(false);
  });

  it('PIN 格式校验：4–8 位数字，非法格式不改变状态', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    for (const bad of ['123', '123456789', 'abcd', '12a4', '', ' 1234']) {
      const res = security.setPin('s1', bad);
      expect(res.ok).toBe(false);
      expect(res.error).toBe(ERR_PIN_FORMAT);
      expect(security.hasPin()).toBe(false);
    }
    expect(security.setPin('s1', '0000').ok).toBe(true);
    expect(security.isUnlocked('s1')).toBe(true);
    const eight = makeSecurity(tempDir());
    expect(eight.setPin('s1', '12345678').ok).toBe(true);
    expect(eight.unlock('s2', '12345678').ok).toBe(true);
  });
});

describe('SecurityService — 解锁、锁定与会话', () => {
  it('错误 PIN 拒绝并审计，正确 PIN 解锁；会话互相隔离', () => {
    const dir = tempDir();
    const security = makeSecurity(dir, { maxAttempts: 5 });
    security.setPin('s1', '1234', undefined, '张三');

    const bad = security.unlock('s2', '9999', '李四');
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe(ERR_WRONG_PIN);
    expect(bad.state).toEqual({ pinSet: true, unlocked: false, actor: '' });
    expect(security.isUnlocked('s2')).toBe(false);

    const failedAudit = security.auditLog.list(1)[0];
    expect(failedAudit.action).toBe('unlock_failed');
    expect(failedAudit.actor).toBe('李四');
    expect(failedAudit.detail).toContain('1/5');
    expect(JSON.stringify(failedAudit)).not.toContain('9999');

    const good = security.unlock('s2', '1234', '李四');
    expect(good.ok).toBe(true);
    expect(good.state).toEqual({ pinSet: true, unlocked: true, actor: '李四' });
    expect(security.getState('s1')).toEqual({ pinSet: true, unlocked: true, actor: '张三' });
    expect(security.auditLog.list(1)[0]).toMatchObject({ action: 'unlock', actor: '李四', detail: '解锁管理' });

    // 锁定与 requireUnlocked
    const lockedState = security.lock('s1');
    expect(lockedState).toEqual({ pinSet: true, unlocked: false, actor: '张三' });
    expect(security.isUnlocked('s1')).toBe(false);
    expect(security.requireUnlocked('s1')).toMatchObject({ ok: false, error: ERR_LOCKED });
    expect(security.auditLog.list(1)[0]).toMatchObject({ action: 'lock', actor: '张三' });
    // 重复 lock 不重复审计
    const before = security.auditLog.list().length;
    security.lock('s2');
    security.lock('s2');
    expect(security.auditLog.list().length).toBe(before + 1);
    // 不影响其它会话
    expect(security.isUnlocked('s3')).toBe(false);
    security.unlock('s3', '1234');
    expect(security.isUnlocked('s3')).toBe(true);
    expect(security.getState('s1').unlocked).toBe(false);
  });

  it('无 PIN 时的解锁不写审计；无 PIN 通过 requireUnlocked', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    expect(security.requireUnlocked('s1')).toEqual({
      ok: true,
      state: { pinSet: false, unlocked: true, actor: '' },
    });
    expect(security.unlock('s1', 'does-not-matter', '操作员甲').ok).toBe(true);
    expect(security.actorOf('s1')).toBe('操作员甲');
    expect(security.auditLog.list()).toEqual([]);
  });
});

describe('SecurityService — 修改 / 清除 PIN', () => {
  it('修改 PIN 必须提供正确 currentPin；旧 PIN 失效，当前会话保持解锁，其它会话锁定', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    security.setPin('s1', '1234', undefined, '张三');
    security.unlock('s2', '1234', '李四');

    const missing = security.setPin('s1', '5678');
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe(ERR_CURRENT_PIN_REQUIRED);

    const wrong = security.setPin('s1', '5678', '0000', '张三');
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toBe(ERR_CURRENT_PIN_WRONG);
    expect(security.auditLog.list(1)[0].action).toBe('pin_set_failed');
    // 原 PIN 仍然有效
    expect(security.unlock('s3', '1234').ok).toBe(true);

    const changed = security.setPin('s1', '5678', '1234', '张三');
    expect(changed.ok).toBe(true);
    expect(changed.state).toEqual({ pinSet: true, unlocked: true, actor: '张三' });
    expect(security.auditLog.list(1)[0]).toMatchObject({ action: 'pin_set', detail: '修改管理 PIN', actor: '张三' });
    expect(security.getState('s2').unlocked).toBe(false);
    expect(security.getState('s3').unlocked).toBe(false);

    const oldPin = security.unlock('s2', '1234', '李四');
    expect(oldPin.ok).toBe(false);
    expect(oldPin.error).toBe(ERR_WRONG_PIN);
    expect(security.unlock('s2', '5678', '李四').ok).toBe(true);

    const stored = readSecurityFile(dir);
    expect(readAuditText(dir)).not.toContain('5678');
    expect(readAuditText(dir)).not.toContain(String(stored.hash));
  });

  it('清除 PIN 需要正确 PIN；清除后所有会话解锁并保持可用', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    security.setPin('s1', '2468', undefined, '张三');
    security.lock('s1');

    const missing = security.clearPin('s1', '');
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe(ERR_PIN_FORMAT);
    const wrong = security.clearPin('s1', '0000');
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toBe(ERR_WRONG_PIN);
    expect(security.hasPin()).toBe(true);
    expect(security.auditLog.list(1)[0].action).toBe('pin_clear_failed');

    const cleared = security.clearPin('s1', '2468');
    expect(cleared.ok).toBe(true);
    expect(cleared.state).toEqual({ pinSet: false, unlocked: true, actor: '张三' });
    expect(security.hasPin()).toBe(false);
    expect(security.isUnlocked('any-session')).toBe(true);
    expect(security.actorOf('any-session')).toBe('');
    expect(security.auditLog.list(1)[0]).toMatchObject({ action: 'pin_cleared', actor: '张三' });

    const stored = readSecurityFile(dir);
    expect(stored.pinSet).toBe(false);
    expect(stored.salt).toBeUndefined();
    expect(stored.hash).toBeUndefined();
    expect(readAuditText(dir)).not.toContain('2468');

    // 清除后再次清除幂等且不新增审计；重新设 PIN 后旧会话（含 s1）默认锁定
    const auditCount = security.auditLog.list().length;
    expect(security.clearPin('s1', 'anything').ok).toBe(true);
    expect(security.auditLog.list().length).toBe(auditCount);
    expect(security.setPin('s2', '1111').ok).toBe(true);
    expect(security.getState('s1').unlocked).toBe(false);
    expect(security.unlock('s1', '1111').ok).toBe(true);
  });
});

describe('SecurityService — 错误限速', () => {
  it('连续错误达到阈值后限速（即使 PIN 正确），到期后恢复并清零', () => {
    const dir = tempDir();
    let now = 1_000_000;
    const security = makeSecurity(dir, { maxAttempts: 3, lockoutMs: 10_000, now: () => now });
    security.setPin('s1', '1234', undefined, '张三');

    const first = security.unlock('s2', '0000');
    expect(first.error).toBe(ERR_WRONG_PIN);
    expect(security.unlock('s2', '0000').error).toBe(ERR_WRONG_PIN);
    const third = security.unlock('s2', '0000');
    expect(third.error).toBe(ERR_WRONG_PIN);
    expect(third.ok).toBe(false);

    // 第 4 次即使 PIN 正确也被限速
    const blocked = security.unlock('s2', '1234');
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('错误次数过多');
    expect(blocked.error).toContain('10 秒');
    expect(security.isUnlocked('s2')).toBe(false);
    expect(security.auditLog.list(1)[0].action).toBe('unlock_failed');
    expect(security.auditLog.list(1)[0].detail).toContain('限速期');

    // 限速跨服务重启仍生效（持久化）
    const reopened = makeSecurity(dir, { maxAttempts: 3, lockoutMs: 10_000, now: () => now });
    const stillBlocked = reopened.unlock('s2', '1234');
    expect(stillBlocked.ok).toBe(false);
    expect(stillBlocked.error).toContain('错误次数过多');

    now += 9_000;
    expect(reopened.unlock('s2', '1234').ok).toBe(false);
    now += 1_500;
    const ok = reopened.unlock('s2', '1234', '李四');
    expect(ok.ok).toBe(true);
    expect(ok.state?.actor).toBe('李四');
    expect(readSecurityFile(dir).failedAttempts).toBe(0);
    expect(readSecurityFile(dir).lockedUntil).toBe(0);

    // 成功一次后计数清零，再错一次不会立刻触发限速
    expect(reopened.unlock('s3', '0000').ok).toBe(false);
    expect(reopened.unlock('s3', '1234').ok).toBe(true);
  });

  it('改 PIN/清 PIN 的 currentPin 错误计入同一限速；格式错误与未提供 currentPin 不计入', () => {
    const dir = tempDir();
    let now = 5_000_000;
    const security = makeSecurity(dir, { maxAttempts: 2, lockoutMs: 4_000, now: () => now });
    security.setPin('s1', '1234');

    // 未提供 currentPin：不计失败
    expect(security.setPin('s1', '2222').error).toBe(ERR_CURRENT_PIN_REQUIRED);
    expect(readSecurityFile(dir).failedAttempts).toBe(0);
    // 新 PIN 格式错误：不计失败
    expect(security.setPin('s1', 'abc', '1234').error).toBe(ERR_PIN_FORMAT);
    // 当前 PIN 错误：计失败
    expect(security.setPin('s1', '2222', '9999').error).toBe(ERR_CURRENT_PIN_WRONG);
    expect(readSecurityFile(dir).failedAttempts).toBe(1);
    // 第二次错误（clearPin）：触发限速
    expect(security.clearPin('s1', '9999').error).toBe(ERR_WRONG_PIN);
    expect(readSecurityFile(dir).lockedUntil).toBe(now + 4_000);
    // 限速期内正确 PIN 也被拒绝
    expect(security.unlock('s1', '1234').ok).toBe(false);
    now += 4_000;
    expect(security.unlock('s1', '1234').ok).toBe(true);
    expect(readSecurityFile(dir).failedAttempts).toBe(0);
  });

  it('格式错误的解锁尝试也计数并留审计', () => {
    const dir = tempDir();
    const security = makeSecurity(dir, { maxAttempts: 2 });
    security.setPin('s1', '1234');
    const bad = security.unlock('s2', '12');
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe(ERR_PIN_FORMAT);
    expect(readSecurityFile(dir).failedAttempts).toBe(1);
    const audit = security.auditLog.list(1)[0];
    expect(audit.action).toBe('unlock_failed');
    expect(audit.detail).toContain('PIN 格式无效');
  });
});

describe('SecurityService — 损坏与边界情况', () => {
  it('security.json 损坏时备份并按未设置 PIN 处理，不崩溃', () => {
    const dir = tempDir();
    const security = makeSecurity(dir);
    security.setPin('s1', '1234');
    writeFileSync(join(dir, SECURITY_FILE_NAME), '{ broken json', 'utf8');

    const reopened = makeSecurity(dir);
    expect(reopened.hasPin()).toBe(false);
    expect(reopened.isUnlocked('s1')).toBe(true);
    const files = readdirSync(dir).filter((name) => name.startsWith(`${SECURITY_FILE_NAME}.corrupt-`));
    expect(files).toHaveLength(1);
    expect(existsSync(join(dir, SECURITY_FILE_NAME))).toBe(false);
  });

  it('sessionId 支持 string / number / 缺省；actor 被截断且不泄露在错误中', () => {
    const dir = tempDir();
    const security = makeSecurity(dir, { maxAttempts: 10 });
    const longActor = '张'.repeat(100);
    const set = security.setPin(7, '1234', undefined, longActor);
    expect(set.ok).toBe(true);
    expect(security.getState(7).actor).toHaveLength(60);
    expect(security.getState('7').unlocked).toBe(true);
    expect(security.getState('other').unlocked).toBe(false);
    expect(security.unlock('other', '0000', '   ').state?.actor).toBe('');
    const result = security.unlock('other', 'bad-pin');
    expect(result.error).toBe(ERR_PIN_FORMAT);
    expect(JSON.stringify(result)).not.toContain('bad-pin');
    expect(readAuditText(dir)).not.toContain('bad-pin');
  });
});
