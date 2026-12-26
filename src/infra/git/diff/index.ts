/**
 * 文件 diff 模块的统一出口。
 *
 * 对外暴露 getStagedDiff（可直接喂给 LLM 的暂存区 diff）与
 * getStagedCommitInput（diff + 图片地址清单，I10）：文本组装委托 build 层，
 * 分块与折叠委托 split 层，二进制与图片清单取自 changes 模块的变更集，
 * 保证 diff 与 change 同源。
 */
import type { CommitInput } from "@/shared/commit-input";

import { getStagedChangeSet } from "../changes";

import { buildStagedDiff } from "./build";
import { toResourceChange } from "./resources";

export * from "./split";
export { buildStagedDiff };

/**
 * 字符串入口没有独立图片段，二进制和批量资源的路径均须保留。
 * @param cwd - 目标仓库路径，缺省为 process.cwd()
 */
export function getStagedDiff(cwd?: string): string {
  return buildStagedDiff(getStagedChangeSet(cwd), cwd);
}

/**
 * 取得完整的生成输入：文本 diff + 图片资源变更清单（必要输入，I10）。
 *
 * 批量图片只在 image_changes 段列出，避免重复发送完整路径。
 * @param cwd - 目标仓库路径，缺省为 process.cwd()
 */
export function getStagedCommitInput(cwd?: string): CommitInput {
  const changeSet = getStagedChangeSet(cwd);
  return {
    diff: buildStagedDiff(changeSet, cwd, true),
    imageChanges: changeSet.imageFiles.map(toResourceChange),
  };
}
