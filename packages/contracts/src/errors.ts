import { z } from "zod";

export const ErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "STALE_REVISION",
  "STALE_GENERATION",
  "LEASE_CONFLICT",
  "WORKER_UNAVAILABLE",
  "UNSUPPORTED",
  "PROXY_FAILED",
  "DEVICE_RUNNING",
  "TIMEOUT",
  "INTERNAL_ERROR",
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  requestId: z.string(),
  retryable: z.boolean(),
  details: z.record(z.unknown()).optional(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export class TakiError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    opts?: { statusCode?: number; retryable?: boolean; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "TakiError";
    this.code = code;
    this.statusCode = opts?.statusCode ?? mapErrorCodeToHttpStatus(code);
    this.retryable = opts?.retryable ?? (code === "WORKER_UNAVAILABLE" || code === "TIMEOUT");
    this.details = opts?.details;
  }

  toApiError(requestId: string): ApiError {
    return {
      code: this.code,
      message: this.message,
      requestId,
      retryable: this.retryable,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function mapErrorCodeToHttpStatus(code: ErrorCode): number {
  switch (code) {
    case "VALIDATION_ERROR":
      return 422;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "STALE_REVISION":
    case "STALE_GENERATION":
    case "LEASE_CONFLICT":
    case "DEVICE_RUNNING":
      return 409;
    case "WORKER_UNAVAILABLE":
      return 503;
    case "UNSUPPORTED":
      return 501;
    case "PROXY_FAILED":
      return 502;
    case "TIMEOUT":
      return 504;
    default:
      return 500;
  }
}
