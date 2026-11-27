export type ApiErrorCode = "http" | "json" | "backend";

export class ApiError extends Error {
  code: ApiErrorCode;
  status: number;
  detail?: string;
  errorCode?: string;

  constructor(code: ApiErrorCode, status: number, detail?: string, errorCode?: string) {
    super(detail ?? code);
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.errorCode = errorCode;
  }
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    let detail: string | undefined;
    let errorCode: string | undefined;
    if (data && typeof data === "object" && "detail" in data) {
      const raw = (data as { detail: unknown }).detail;
      if (typeof raw === "string") {
        detail = raw;
      } else if (raw && typeof raw === "object") {
        const obj = raw as { message?: unknown; code?: unknown };
        if (typeof obj.message === "string") detail = obj.message;
        if (typeof obj.code === "string") errorCode = obj.code;
      }
    }
    throw new ApiError(detail ? "backend" : "http", response.status, detail, errorCode);
  }
  if (data === undefined) throw new ApiError("json", response.status);
  return data as T;
}

export function apiGet<T>(path: string): Promise<T> {
  return fetch(`/api/v1${path}`).then(parse<T>);
}

export function apiSend<T>(
  path: string,
  method: "POST" | "PUT" | "DELETE",
  body: unknown = {},
): Promise<T> {
  return fetch(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(parse<T>);
}

export function apiPostForm<T>(path: string, form: FormData): Promise<T> {
  return fetch(`/api/v1${path}`, { method: "POST", body: form }).then(parse<T>);
}
