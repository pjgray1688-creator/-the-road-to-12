import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type OfflineAccessPolicy = {
  validFrom: string | null;
  validUntil: string | null;
  timezone: string | null;
  weekdays: number[] | null;
  opensAt: string | null;
  closesAt: string | null;
};
type Entry = OfflineAccessPolicy & { issuedAt: number; expiresAt: number };
type State = { lastSeenAt: number; entries: Record<string, Entry> };
const MAX_OFFLINE_MS = 24 * 60 * 60 * 1000;

function localParts(at: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const weekday = new Map([["Mon",1],["Tue",2],["Wed",3],["Thu",4],["Fri",5],["Sat",6],["Sun",7]]).get(parts.find(item => item.type === "weekday")?.value ?? "");
  const hour = Number(parts.find(item => item.type === "hour")?.value);
  const minute = Number(parts.find(item => item.type === "minute")?.value);
  return { weekday, minuteOfDay: hour * 60 + minute };
}
function minuteOfDay(value: string) {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export class AkuvoxOfflineAuthorizationCache {
  private readonly key: Buffer;
  private state: State = { lastSeenAt: 0, entries: {} };

  constructor(private readonly filePath: string, deviceId: string, deviceSecret: string, private readonly clock: () => number = Date.now) {
    this.key = createHash("sha256").update(`r12-akuvox-offline-v1:${deviceId}:${deviceSecret}`).digest();
    this.load();
  }

  remember(fingerprint: string, policy: OfflineAccessPolicy, at = this.clock()) {
    if (!/^[a-f0-9]{64}$/.test(fingerprint) || at < this.state.lastSeenAt || (policy.timezone !== null && policy.timezone !== "Europe/London")) return false;
    const start = policy.validFrom ? Date.parse(policy.validFrom) : at;
    const end = policy.validUntil ? Date.parse(policy.validUntil) : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(start) || (policy.validUntil && !Number.isFinite(end)) || end <= at) return false;
    const opens = policy.opensAt ? minuteOfDay(policy.opensAt) : null;
    const closes = policy.closesAt ? minuteOfDay(policy.closesAt) : null;
    if ((policy.opensAt !== null && opens === null) || (policy.closesAt !== null && closes === null) || (opens !== null) !== (closes !== null)) return false;
    if (policy.weekdays && policy.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) return false;
    this.state.lastSeenAt = at;
    this.state.entries[fingerprint] = { ...policy, issuedAt: at, expiresAt: Math.min(at + MAX_OFFLINE_MS, end) };
    this.persist();
    return true;
  }

  authorize(fingerprint: string, at = this.clock()) {
    if (at < this.state.lastSeenAt) return false;
    this.state.lastSeenAt = at;
    const entry = this.state.entries[fingerprint];
    if (!entry) { this.persist(); return false; }
    const start = entry.validFrom ? Date.parse(entry.validFrom) : entry.issuedAt;
    if (at < start || at >= entry.expiresAt || (entry.validUntil && at >= Date.parse(entry.validUntil))) { delete this.state.entries[fingerprint]; this.persist(); return false; }
    if (entry.weekdays || entry.opensAt || entry.closesAt) {
      if (!entry.timezone || !entry.weekdays?.length || !entry.opensAt || !entry.closesAt) return false;
      const opens = minuteOfDay(entry.opensAt), closes = minuteOfDay(entry.closesAt);
      if (opens === null || closes === null || closes <= opens) return false;
      const local = localParts(at, entry.timezone);
      if (!entry.weekdays.includes(local.weekday ?? 0) || local.minuteOfDay < opens || local.minuteOfDay >= closes) return false;
    }
    this.persist();
    return true;
  }

  forget(fingerprint: string) {
    delete this.state.entries[fingerprint];
    this.persist();
  }

  private load() {
    for (const path of [this.filePath, `${this.filePath}.bak`]) {
      try {
        const envelope = JSON.parse(readFileSync(path, "utf8")) as { iv: string; tag: string; data: string };
        const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(envelope.iv, "base64"));
        decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
        const clear = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
        const loaded = JSON.parse(clear) as State;
        if (Number.isFinite(loaded.lastSeenAt) && loaded.entries && typeof loaded.entries === "object") {
          this.state = loaded;
          return;
        }
      } catch {
        // Try the encrypted backup when the primary file is missing or damaged.
      }
    }
    this.state = { lastSeenAt: 0, entries: {} };
  }

  private persist() {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(this.state)), cipher.final()]);
    const envelope = JSON.stringify({ iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
    const atomicWrite = (target: string) => {
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(temporary, envelope, { mode: 0o600, flag: "wx" });
      renameSync(temporary, target);
    };
    const backupPath = `${this.filePath}.bak`;
    if (existsSync(this.filePath)) atomicWrite(backupPath);
    atomicWrite(this.filePath);
    // Keep the recovery copy aligned with the durable primary snapshot too.
    atomicWrite(backupPath);
  }
}
