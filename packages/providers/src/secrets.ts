import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { SecretStore } from "@taki/contracts";

const execFileAsync = promisify(execFile);

/**
 * Ẩn toàn bộ bí mật/mật khẩu trước khi ghi log, thông báo lỗi hoặc xuất báo cáo (Mục 07 & 10).
 */
export function redactSecrets(input: string, knownSecrets: string[] = []): string {
  let output = input;
  // Ẩn user:pass@host trong URL
  output = output.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/]+:)([^@\s/]+)(@)/g, "$1***REDACTED***$3");
  // Ẩn trường password/token/secret dạng JSON hoặc query
  output = output.replace(
    /("(?:password|token|secret|apiKey|authorization|cookie)"\s*:\s*")([^"]*)(")/gi,
    "$1***REDACTED***$3",
  );
  output = output.replace(
    /((?:password|token|secret|api_key)=)([^\s&]+)/gi,
    "$1***REDACTED***",
  );
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 3) {
      output = output.split(secret).join("***REDACTED***");
    }
  }
  return output;
}

/**
 * Kho bí mật macOS Keychain (dùng lệnh `security`), tự động dự phòng sang kho tệp mã hóa cục bộ AES-256-GCM
 * nếu không chạy trên macOS hoặc Keychain bị khóa (ví dụ môi trường CI / sandbox).
 */
export class HybridSecretStore implements SecretStore {
  private readonly serviceName = "vn.taki.virtualphone";
  private readonly fallbackFile: string;
  private readonly key: Buffer;

  constructor(dataDir: string, useKeychain = process.platform === "darwin") {
    this.fallbackFile = path.join(dataDir, ".secrets.enc.json");
    this.useKeychain = useKeychain;
    // Khóa dẫn xuất từ tệp khóa cục bộ có quyền 0600
    const keyFile = path.join(dataDir, ".master.key");
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(keyFile)) {
      this.key = fs.readFileSync(keyFile);
    } else {
      this.key = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, this.key, { mode: 0o600 });
    }
  }

  private readonly useKeychain: boolean;

  private readFallbackMap(): Record<string, string> {
    if (!fs.existsSync(this.fallbackFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.fallbackFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private writeFallbackMap(map: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.fallbackFile), { recursive: true });
    fs.writeFileSync(this.fallbackFile, JSON.stringify(map, null, 2), { mode: 0o600 });
  }

  private encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
  }

  private decrypt(packed: string): string {
    const [ivB64, tagB64, encB64] = packed.split(".");
    if (!ivB64 || !tagB64 || !encB64) throw new Error("Định dạng bí mật không hợp lệ");
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(encB64, "base64")), decipher.final()]);
    return plain.toString("utf8");
  }

  async setSecret(ref: string, value: string): Promise<void> {
    if (this.useKeychain) {
      try {
        await execFileAsync(
          "security",
          ["add-generic-password", "-U", "-s", this.serviceName, "-a", ref, "-w", value],
          { timeout: 3000 },
        );
        return;
      } catch {
        // Rơi về kho mã hóa cục bộ nếu Keychain không sẵn sàng
      }
    }
    const map = this.readFallbackMap();
    map[ref] = this.encrypt(value);
    this.writeFallbackMap(map);
  }

  async getSecret(ref: string): Promise<string | null> {
    if (this.useKeychain) {
      try {
        const { stdout } = await execFileAsync(
          "security",
          ["find-generic-password", "-s", this.serviceName, "-a", ref, "-w"],
          { timeout: 3000 },
        );
        return stdout.trim();
      } catch {
        // Kiểm tra kho mã hóa cục bộ
      }
    }
    const map = this.readFallbackMap();
    const packed = map[ref];
    if (!packed) return null;
    try {
      return this.decrypt(packed);
    } catch {
      return null;
    }
  }

  async deleteSecret(ref: string): Promise<void> {
    if (this.useKeychain) {
      try {
        await execFileAsync(
          "security",
          ["delete-generic-password", "-s", this.serviceName, "-a", ref],
          { timeout: 3000 },
        );
      } catch {
        // Bỏ qua nếu không có trong Keychain
      }
    }
    const map = this.readFallbackMap();
    if (ref in map) {
      delete map[ref];
      this.writeFallbackMap(map);
    }
  }
}
