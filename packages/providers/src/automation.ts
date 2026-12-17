import {
  TakiError,
  type AutomationProvider,
  type AutomationSessionHandle,
  type AutomationStep,
  type AutomationStepResult,
  type ProviderCapability,
  type ProviderContext,
} from "@taki/contracts";

/**
 * Bộ kết nối Appium UiAutomator2 qua giao thức W3C WebDriver HTTP (Mục 02 & 10).
 * Mỗi thiết bị sử dụng `appium:udid` và `appium:systemPort` riêng biệt, luôn hủy phiên trong khối dọn dẹp.
 */
export class AppiumAutomationProvider implements AutomationProvider {
  public readonly capabilities: ProviderCapability[] = [
    { name: "uiautomator2", supported: true },
    { name: "parallel-sessions", supported: true },
    { name: "cancel-safe", supported: true },
  ];

  private readonly cancelledSessions = new Set<string>();
  private readonly appiumUrl: string;

  constructor(appiumUrl = process.env.TAKI_APPIUM_URL || "http://127.0.0.1:4723") {
    this.appiumUrl = appiumUrl.replace(/\/$/, "");
  }

  async createSession(
    ctx: ProviderContext,
    opts: { serial: string; systemPort: number; appPackage: string },
  ): Promise<AutomationSessionHandle> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(15000, Math.max(ctx.deadlineMs - Date.now(), 3000)));
    try {
      const res = await fetch(`${this.appiumUrl}/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          capabilities: {
            alwaysMatch: {
              platformName: "Android",
              "appium:automationName": "UiAutomator2",
              "appium:udid": opts.serial,
              "appium:systemPort": opts.systemPort,
              "appium:appPackage": opts.appPackage,
              "appium:noReset": true,
            },
          },
        }),
      });
      if (!res.ok) {
        throw new TakiError("WORKER_UNAVAILABLE", `Appium từ chối tạo phiên (${res.status}) tại ${this.appiumUrl}`);
      }
      const data = (await res.json()) as { value?: { sessionId?: string }; sessionId?: string };
      const sessionId = data.value?.sessionId ?? data.sessionId;
      if (!sessionId) {
        throw new TakiError("INTERNAL_ERROR", "Phản hồi Appium không có sessionId.");
      }
      return {
        sessionId,
        deviceId: ctx.deviceId,
        serial: opts.serial,
        systemPort: opts.systemPort,
        appiumUrl: this.appiumUrl,
      };
    } catch (err) {
      if (err instanceof TakiError) throw err;
      throw new TakiError(
        "WORKER_UNAVAILABLE",
        `Không kết nối được tới máy chủ Appium tại ${this.appiumUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async runStep(
    _ctx: ProviderContext,
    session: AutomationSessionHandle,
    stepIndex: number,
    step: AutomationStep,
  ): Promise<AutomationStepResult> {
    const started = performance.now();
    if (this.cancelledSessions.has(session.sessionId)) {
      return {
        stepIndex,
        op: step.op,
        ok: false,
        durationMs: 0,
        error: "Phiên kiểm thử đã bị hủy bởi người vận hành.",
      };
    }

    try {
      const base = `${session.appiumUrl}/session/${session.sessionId}`;
      if (step.op === "wait") {
        const ms = Number(step.value ?? 500);
        await new Promise((r) => setTimeout(r, Math.min(ms, step.timeoutMs)));
        return { stepIndex, op: step.op, ok: true, durationMs: Math.round(performance.now() - started) };
      }

      if (step.op === "launchApp" || step.op === "relaunchApp") {
        if (step.op === "relaunchApp" && step.target) {
          await fetch(`${base}/appium/device/terminate_app`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ appId: step.target }),
          });
        }
        await fetch(`${base}/appium/device/activate_app`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appId: step.target }),
        });
        return { stepIndex, op: step.op, ok: true, durationMs: Math.round(performance.now() - started) };
      }

      if (step.target) {
        const findRes = await fetch(`${base}/element`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ using: "id", value: step.target }),
        });
        if (!findRes.ok) {
          throw new Error(`Không tìm thấy phần tử '${step.target}'`);
        }
        const elData = (await findRes.json()) as { value?: Record<string, string> };
        const elementId = elData.value ? Object.values(elData.value)[0] : undefined;
        if (!elementId) throw new Error(`Không lấy được elementId cho '${step.target}'`);

        if (step.op === "tap") {
          await fetch(`${base}/element/${elementId}/click`, { method: "POST", body: "{}" });
          return { stepIndex, op: step.op, ok: true, durationMs: Math.round(performance.now() - started) };
        }
        if (step.op === "inputText") {
          await fetch(`${base}/element/${elementId}/value`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: step.value ?? "" }),
          });
          return { stepIndex, op: step.op, ok: true, durationMs: Math.round(performance.now() - started) };
        }
        if (step.op === "assertText" || step.op === "assertNotEmpty") {
          const textRes = await fetch(`${base}/element/${elementId}/text`);
          const textData = (await textRes.json()) as { value?: string };
          const observed = String(textData.value ?? "");
          const ok =
            step.op === "assertNotEmpty" ? observed.trim().length > 0 : observed.trim() === (step.value ?? "");
          return {
            stepIndex,
            op: step.op,
            ok,
            observedValue: observed,
            durationMs: Math.round(performance.now() - started),
            ...(ok ? {} : { error: `Mong đợi '${step.value}', thực tế '${observed}'` }),
          };
        }
      }

      return { stepIndex, op: step.op, ok: true, durationMs: Math.round(performance.now() - started) };
    } catch (err) {
      return {
        stepIndex,
        op: step.op,
        ok: false,
        durationMs: Math.round(performance.now() - started),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async cancel(_ctx: ProviderContext, sessionId: string): Promise<void> {
    this.cancelledSessions.add(sessionId);
  }

  async dispose(_ctx: ProviderContext, session: AutomationSessionHandle): Promise<void> {
    try {
      await fetch(`${session.appiumUrl}/session/${session.sessionId}`, { method: "DELETE" });
    } catch {
      // Bỏ qua lỗi kết nối khi dọn dẹp
    } finally {
      this.cancelledSessions.delete(session.sessionId);
    }
  }
}
