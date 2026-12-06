import base from "./dict.json";
import wf1 from "./dict.wf1.json";
import wf2 from "./dict.wf2.json";
import wf3 from "./dict.wf3.json";
import wf4 from "./dict.wf4.json";
import wf5 from "./dict.wf5.json";
import ui from "./dict.ui.json";
import strata from "./dict.strata.json";

export type Lang = "zh" | "en";

const DICT: Record<string, string> = { ...base.dict, ...wf1.dict, ...wf2.dict, ...wf3.dict, ...wf4.dict, ...wf5.dict, ...ui.dict, ...strata.dict };
const PATTERNS = [...base.patterns, ...wf1.patterns, ...wf2.patterns, ...wf3.patterns, ...wf4.patterns, ...wf5.patterns, ...ui.patterns, ...strata.patterns] as Array<[string, string]>;

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function exact(text: string, lang: Lang): string {
  if (lang === "zh") return text;
  return DICT[text] ?? DICT[normalize(text)] ?? text;
}

function pattern(text: string): string | undefined {
  const key = normalize(text);
  return PATTERNS.find(([zh]) => normalize(zh) === key)?.[1];
}

function fill(template: string, vars: Array<string | number>): string {
  return template.replace(/\{(\d+)\}/g, (match, index) => {
    const value = vars[Number(index)];
    return value === undefined ? match : String(value);
  });
}

export function translateText(text: string, lang: Lang): string {
  return exact(text, lang);
}

export function translateTemplate(
  template: string,
  vars: Array<string | number>,
  lang: Lang,
): string {
  if (lang === "zh") return fill(template, vars);
  const translated = exact(template, lang);
  const byPattern = translated === template ? pattern(template) : undefined;
  return fill(byPattern ?? translated, vars);
}
