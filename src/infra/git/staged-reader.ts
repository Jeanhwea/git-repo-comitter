import type { CommitInput } from "@/shared/commit-input";
import { GrcError } from "@/shared/errors";

import { buildChangeSet } from "./changes/change-set";
import { parseStagedStats } from "./changes/staged-stats";
import type { FileChange } from "./changes/types";
import { patchBatches, planStagedDiff } from "./diff/build";
import { toResourceChange } from "./diff/resources";

/** WebView 宿主提供只读操作。所有路径均相对仓库根目录，清单保留 NUL 分隔符。 */
export interface StagedReader {
  /** git diff --cached --raw --no-abbrev --find-renames -z */
  readRaw(repoPath: string): Promise<string>;
  /** git diff --cached --numstat --find-renames -z */
  readNumstat(repoPath: string): Promise<string>;
  /** 仅返回指定字面路径的暂存补丁，重命名的两端在同一批。 */
  readPatch(repoPath: string, paths: string[]): Promise<string>;
  /** 仅模型审查需要，从索引读取指定文件的内容。 */
  readFile?(repoPath: string, path: string): Promise<string>;
}

function reviewTargets(
  files: FileChange[],
  review: boolean | readonly string[],
) {
  if (!review) return [];
  if (review === true) {
    return files.filter((f) => f.status === "added" || f.status === "renamed");
  }
  const paths = new Set(review);
  const targets = files.filter(
    (f) =>
      paths.has(f.path) && f.status !== "deleted" && f.status !== "submodule",
  );
  if (targets.length !== paths.size) {
    throw new GrcError(
      "审查路径必须是暂存区内有内容的变更文件，请核对相对路径。",
      "GIT_FAILED",
    );
  }
  return targets;
}

async function readContents(
  reader: StagedReader,
  repoPath: string,
  targets: FileChange[],
) {
  const contents = [];
  for (const { path, isBinary } of targets) {
    let content = "[二进制文件，内容已省略]";
    if (!isBinary) {
      if (!reader.readFile)
        throw new GrcError("审查需要宿主提供 readFile。", "GIT_FAILED");
      const text = await reader.readFile(repoPath, path);
      if (!text.includes("\0")) content = text;
    }
    contents.push({ path, content });
  }
  return contents;
}

export async function readStagedInput(
  reader: StagedReader,
  repoPath: string,
  review: boolean | readonly string[],
) {
  try {
    const basis = await reader.readRaw(repoPath);
    if (!basis) return null;
    const files = parseStagedStats(basis, await reader.readNumstat(repoPath));
    const changes = buildChangeSet(files, false);
    const targets = reviewTargets(files, review);
    const plan = planStagedDiff(changes, "separate");
    const patches = [];
    for (const paths of patchBatches(plan.text)) {
      const patch = await reader.readPatch(repoPath, paths);
      if (!patch)
        throw new GrcError("暂存文件的补丁为空，请重新读取。", "GIT_FAILED");
      patches.push(patch);
    }
    const input: CommitInput = {
      diff: plan.assemble(patches.join("")),
      imageChanges: changes.imageFiles.map(toResourceChange),
    };
    const contents = await readContents(reader, repoPath, targets);
    // 跨多次 IPC 可能发生重新暂存。即使路径相同，blob ID 也会变化。
    if ((await reader.readRaw(repoPath)) !== basis) {
      throw new GrcError("读取期间暂存区已变更，请重新起草。", "GIT_FAILED");
    }
    return { changes, input, contents, basis };
  } catch (error) {
    if (error instanceof GrcError) throw error;
    throw new GrcError(
      error instanceof Error ? error.message : String(error),
      "GIT_FAILED",
    );
  }
}
