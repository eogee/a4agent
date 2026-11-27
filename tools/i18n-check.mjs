/* i18n 覆盖率自检（React 版）：
 *   1) 用 TypeScript 编译器 API 扫描 frontend/src 下的 ts/tsx（跳过测试与 d.ts）；
 *   2) 抽出所有含中文的字符串字面量、JSX 文本与属性值；
 *   3) 逐条查 frontend/src/i18n/dict.json：精确词条或句式模板命中才算通过；
 *   4) 打印漏译清单，退出码非 0 便于挂到 CI。
 *
 * 约定：
 * - 界面文案一律「中文原文」为键：t("配置方案") / fmt("该页将在 {0} 中迁移", wf)；
 * - 动态句式必须登记在 dict.json 的 patterns 中，禁止用模板字符串拼中文；
 * - 用户数据、后端 message、品牌/路径/模型名不需翻译，也不应进入本扫描的漏译清单；
 * - data-i18n-skip 子树整体跳过（例如「中 / EN」语言切换）。
 *
 * 用法： node tools/i18n-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const srcRoot = path.join(root, "frontend", "src");
const dictPath = path.join(srcRoot, "i18n");
const frontendPkg = path.join(root, "frontend", "package.json");

const requireFromFrontend = createRequire(pathToFileURL(frontendPkg));
const ts = requireFromFrontend("typescript");

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const SKIP_DIRS = new Set(["node_modules", "dist", "__tests__"]);

function normalize(text) {
  return text.replace(/\s+/g, " ").trim();
}

const dictJson = fs
  .readdirSync(dictPath)
  .filter((name) => /^dict.*\.json$/.test(name))
  .map((name) => JSON.parse(fs.readFileSync(path.join(dictPath, name), "utf8")))
  .reduce(
    (merged, item) => ({
      dict: { ...merged.dict, ...(item.dict || {}) },
      patterns: [...merged.patterns, ...(item.patterns || [])],
    }),
    { dict: {}, patterns: [] },
  );
const exactKeys = new Set(Object.keys(dictJson.dict).map(normalize));
const patternKeys = new Set((dictJson.patterns || []).map(([zh]) => normalize(zh)));

function hasTranslation(text) {
  const key = normalize(text);
  return exactKeys.has(key) || patternKeys.has(key);
}

function collectFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectFiles(path.join(dir, entry.name), out);
      continue;
    }
    const file = path.join(dir, entry.name);
    if (!/\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
    if (/\.d\.ts$/.test(entry.name)) continue;
    if (/\.test\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
    out.push(file);
  }
  return out;
}

const misses = [];
let checked = 0;

function report(file, sourceFile, node, text, reason) {
  const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  misses.push({
    file: path.relative(root, file),
    line: pos.line + 1,
    column: pos.character + 1,
    text: normalize(text),
    reason,
  });
}

function scanFile(file) {
  const source = fs.readFileSync(file, "utf8");
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);

  function checkText(node, text) {
    if (!CJK.test(text)) return;
    const normalized = normalize(text);
    if (!normalized) return;
    checked += 1;
    if (!hasTranslation(normalized)) report(file, sourceFile, node, normalized, "未登记词条");
  }

  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const skip = opening.attributes.properties.some(
        (prop) => prop.name && prop.name.getText(sourceFile) === "data-i18n-skip",
      );
      if (skip) return;
    }

    if (ts.isJsxText(node)) {
      checkText(node, node.text);
      return;
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkText(node, node.text);
      return;
    }

    if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
      const cjkPart = parts.find((part) => CJK.test(part));
      if (cjkPart) {
        report(file, sourceFile, node, cjkPart, "模板字符串含中文，请改用 t()/fmt()");
      }
      ts.forEachChild(node, visit);
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

const files = collectFiles(srcRoot);
for (const file of files) scanFile(file);

if (misses.length) {
  console.error(`i18n 未命中 ${misses.length} 条（共检查 ${checked} 条含中文文案）：`);
  for (const miss of misses) {
    console.error(`  ${miss.file}:${miss.line}:${miss.column}  ${miss.reason}：${miss.text}`);
  }
  process.exit(1);
}

console.log(`i18n 检查通过：${files.length} 个文件，${checked} 条含中文文案，未命中 0。`);
