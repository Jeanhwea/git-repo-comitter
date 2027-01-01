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

export function literalPathspec(path: string): string {
  return `:(top,literal)${path}`;
}

// 分批时预留 Git 字面路径前缀，宿主收到的仍是仓库相对路径。
export function patchBatches(files: FileChange[]): string[][] {
  const batches: string[][] = [];
  let paths: string[] = [];
  let length = 0;
  for (const { path, oldPath } of files) {
    const pair = oldPath ? [oldPath, path] : [path];
    const cost = pair.reduce(
      (sum, p) => sum + literalPathspec(p).length + 3,
      0,
    );
    if (paths.length && length + cost > PATHSPEC_CHAR_LIMIT) {
      batches.push(paths);
      paths = [];
      length = 0;
    }
    paths.push(...pair);
    length += cost;
  }
  if (paths.length) batches.push(paths);
  return batches;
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
  if (!changeSet.files.length) return "";
  const plan = planStagedDiff(changeSet, separateImages ? "bulk" : "inline");
  if (plan.text.length === changeSet.files.length) {
    return execGit(["diff", "--cached"], { allowFailure: true, cwd });
  }

  const patch = patchBatches(plan.text)
    .map((paths) =>
      execGit(["diff", "--cached", "--", ...paths.map(literalPathspec)], {
        cwd,
      }),
    )
    .join("");
  return plan.assemble(patch);
}

// 先决定要读哪些文件，避免宿主把整批资源补丁搬进 WebView。
// 原有字符串入口保留图片路径，prepareCommit 将所有图片单列。
export function planStagedDiff(
  changeSet: ChangeSet,
  images: "inline" | "bulk" | "separate",
) {
  const { files, binaryFiles } = changeSet;
  const groups = bulkResourceGroups(files);
  if (groups.size > 0) {
    const counts = [...groups].map(
      ([ext, group]) => `${ext} × ${group.length}`,
    );
    emitProgress(`  批量资源仅保留文件名和变更类型（${counts.join("，")}）`);
  }
  const bulk = new Set([...groups.values()].flat());
  const include = (f: FileChange) =>
    !bulk.has(f) && (images !== "separate" || !isImagePath(f.path));
  const text = files.filter((f) => !f.isBinary && include(f));
  const binaries = binaryFiles.filter(include);
  const resources = [...bulk].filter(
    (f) => images === "inline" || !isImagePath(f.path),
  );

  const sections: string[] = [];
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
  return {
    text,
    assemble: (patch: string) =>
      [patch, ...sections].filter(Boolean).join("\n\n"),
  };
}
