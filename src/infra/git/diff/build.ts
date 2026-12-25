/**
 * 文件 diff 模块 —— 文本组装层。
 *
 * 先从暂存统计中选出需要补丁的文件，再将差异与资源清单组装成生成输入。
 */
import {
  BULK_RESOURCE_HEADER,
  formatResourceChange,
} from "@/shared/commit-input";
import { emitProgress } from "@/shared/progress";

import { isImagePath } from "../changes/image";
import type { ChangeSet, FileChange } from "../changes/types";
import { execGit } from "../executor";

import { bulkResourceGroups, toResourceChange } from "./resources";

/** 为 Windows 命令行中的可执行文件路径、全局参数和引号预留空间。 */
const PATHSPEC_CHAR_LIMIT = 24_000;

/**
 * 正向选择需要展开的文件，避免为大量资源拼接排除参数或意外回退到全量补丁。
 * @param files - 需要获取补丁的文件，重命名的两端必须放在同一条命令里。
 * @param cwd - 目标仓库路径。
 */
function readSelectedDiff(files: FileChange[], cwd?: string): string {
  const patches: string[] = [];
  let paths: string[] = [];
  let length = 0;

  const flush = () => {
    if (paths.length === 0) return;
    patches.push(execGit(["diff", "--cached", "--", ...paths], { cwd }));
    paths = [];
    length = 0;
  };
  for (const { path, oldPath } of files) {
    const specs = (oldPath ? [oldPath, path] : [path]).map(
      (p) => `:(top,literal)${p}`,
    );
    const cost = specs.reduce((sum, spec) => sum + spec.length + 3, 0);
    if (length + cost > PATHSPEC_CHAR_LIMIT) flush();
    paths.push(...specs);
    length += cost;
  }
  flush();
  return patches.join("");
}

/**
 * @param changeSet - 暂存区变更集。
 * @param cwd - 目标仓库路径。
 * @param separateImages - 生成请求已有独立的图片段时，批量图片只在该段列出。
 */
export function buildStagedDiff(
  changeSet: ChangeSet,
  cwd?: string,
  separateImages = false,
): string {
  const { files, binaryFiles } = changeSet;
  if (files.length === 0) return "";
  const groups = bulkResourceGroups(files);
  if (groups.size === 0 && binaryFiles.length === 0) {
    return execGit(["diff", "--cached"], { allowFailure: true, cwd });
  }

  if (groups.size > 0) {
    const counts = [...groups].map(
      ([ext, group]) => `${ext} × ${group.length}`,
    );
    emitProgress(`  批量资源仅保留文件名和变更类型（${counts.join("，")}）`);
  }
  const bulk = new Set([...groups.values()].flat());
  const text = files.filter((f) => !f.isBinary && !bulk.has(f));
  const binaries = binaryFiles.filter((f) => !bulk.has(f));
  const resources = [...bulk].filter(
    (f) => !separateImages || !isImagePath(f.path),
  );

  const sections = [readSelectedDiff(text, cwd)];
  if (binaries.length) {
    const names = binaries.map((f) => `  - ${f.path}`).join("\n");
    sections.push(`=== 二进制文件变更（仅显示文件名）===\n${names}\n`);
  }
  if (resources.length) {
    const names = resources
      .map((f) => `  - ${formatResourceChange(toResourceChange(f))}`)
      .join("\n");
    sections.push(`${BULK_RESOURCE_HEADER}\n${names}\n`);
  }
  return sections.filter(Boolean).join("\n\n");
}
