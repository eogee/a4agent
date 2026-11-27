export interface PhoneEvents {
  success: boolean;
  failed: boolean;
  timeout: boolean;
  cancelled: boolean;
}

export interface PhoneConfig {
  enabled: boolean;
  server: string;
  topic: string;
  token_set: boolean;
  events: PhoneEvents;
  subscribe_url: string;
  qr_payload: string;
  desktop: boolean;
}

export interface HookEngine {
  registered: boolean;
  path: string;
}

export interface HookStatus {
  mode: "out" | "home";
  timeout: number;
  plan_timeout: number;
  topic_ready: boolean;
  hook_command: string;
  engines: Record<string, HookEngine>;
  desktop: boolean;
}

export interface TestResult {
  sent: boolean;
  detail: string;
}
