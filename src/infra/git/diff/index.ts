/**
 * 文件 diff 模块的统一出口。
 *
 * 对外暴露 getStagedDiff（可直接喂给 LLM 的暂存区 diff）与
 * getStagedCommitInput（diff + 图片地址清单，I10）：文本组装委托 build 层，
 * 分块与折叠委托 split 层，二进制与图片清单取自 changes 模块的变更集，
 * 保证 diff 与 change 同源。
 */
import type { CommitInput, ImageChange } from "@/shared/commit-input";

import { getStagedChangeSet } from "../changes";
import type { ChangeSet, FileChange } from "../changes/types";

import { buildStagedDiff } from "./build";

export * from "./split";
export { buildStagedDiff };

/**
 * 由变更集组装文本 diff：二进制内容被剥离，仅在末尾附文件名清单段。
 * @param changeSet - 暂存区变更集。
 * @param cwd - 目标仓库路径，缺省为 process.cwd()
 */
function diffFromChangeSet(changeSet: ChangeSet, cwd?: string): string {
  const { files, binaryFiles } = changeSet;
  if (files.length === 0) return "";
  const hasTextFiles = files.some((f) => !f.isBinary);
  return buildStagedDiff(
    binaryFiles.map((b) => b.path),
    hasTextFiles,
    cwd,
  );
}

/**
 * 把变更集里的图片项收敛为生成输入所需的地址 + 变更类型。
 * @param file - 变更集中的图片文件项。
 */
function toImageChange(file: FileChange): ImageChange {
  if (file.status === "renamed" && file.oldPath !== undefined) {
    return { path: file.path, status: "renamed", oldPath: file.oldPath };
  }
  if (file.status === "added") return { path: file.path, status: "added" };
  if (file.status === "deleted") return { path: file.path, status: "deleted" };
  // modified / submodule 都按「修改」表述：图片不会是 gitlink，避免丢失清单项。
  return { path: file.path, status: "modified" };
}

/**
 * 取得可直接喂给 LLM 的暂存区 diff：
 * 排除二进制内容、追加二进制文件名清单段。文本组装委托给 build 层，
 * 二进制清单来自 changes 模块的变更集，保证 diff 与 change 同源。
 * @param cwd - 目标仓库路径，缺省为 process.cwd()
 */
export function getStagedDiff(cwd?: string): string {
  return diffFromChangeSet(getStagedChangeSet(cwd), cwd);
}

/**
 * 取得完整的生成输入：文本 diff + 图片资源变更清单（必要输入，I10）。
 *
 * 图片地址仍会随二进制清单出现在 diff 文本中（兼容 getStagedDiff 的老口径），
 * 但此处额外给出结构化清单，由提示词包裹层写成独立的 image_changes 标记段，
 * 避免地址只作为说明文字被模型忽略。
 * @param cwd - 目标仓库路径，缺省为 process.cwd()
 */
export function getStagedCommitInput(cwd?: string): CommitInput {
  const changeSet = getStagedChangeSet(cwd);
  return {
    diff: diffFromChangeSet(changeSet, cwd),
    imageChanges: changeSet.imageFiles.map(toImageChange),
  };
}
