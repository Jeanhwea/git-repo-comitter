// 只生成声明的目录里没有运行时 JS，tsc-alias 的 resolveFullPaths 无法匹配。
// NodeNext 仍要求声明中的相对导入写出 .js，包括 import("./types")。
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

export default function declarationPaths({ orig, file }) {
  return orig.replace(/(["'])(\.\.?\/[^"']+)\1/, (match, quote, path) => {
    const base = resolve(dirname(file), path);
    if (existsSync(`${base}.d.ts`)) return `${quote}${path}.js${quote}`;
    if (existsSync(resolve(base, "index.d.ts"))) {
      return `${quote}${path}/index.js${quote}`;
    }
    return match;
  });
}
