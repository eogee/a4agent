import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { translateTemplate, translateText, type Lang } from "./core";

export type { Lang };

const LANG_KEY = "a4agent.lang";

export function readLang(): Lang {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === "zh" || stored === "en") return stored;
  } catch {
    /* 隐私模式等读不到本地缓存：按系统语言 */
  }
  return (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

export interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (text: string) => string;
  fmt: (template: string, ...vars: Array<string | number>) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readLang);

  useEffect(() => {
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* 本地缓存不可写不影响本次会话 */
    }
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }, [lang]);

  const t = useCallback((text: string) => translateText(text, lang), [lang]);
  const fmt = useCallback(
    (template: string, ...vars: Array<string | number>) =>
      translateTemplate(template, vars, lang),
    [lang],
  );
  const setLang = useCallback((next: Lang) => setLangState(next), []);

  const value = useMemo<I18nValue>(() => ({ lang, setLang, t, fmt }), [lang, setLang, t, fmt]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}
