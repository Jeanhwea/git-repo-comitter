/**
 * 公共层 —— 提交信息生成的输入契约（I10）。
 *
 * 文本 diff 之外，图片资源改动必须作为独立的必要输入交给模型：
 * 地址（仓库相对路径）与变更类型缺一不可，模型不得再把纯图片提交
 * 误判为「无实质变更」。
 *
 * 放在 shared 而非 prompts / infra，是因为两侧都要消费它：
 * - infra/git 负责从变更集构造；
 * - prompts 负责包裹成带标记的用户消息；
 * - domain 负责据其中的图片清单约束校验与兜底。
 * 这样不产生 infra → prompts 的回边（见 S07 §2）。
 */

/** 图片变更类型；与 git 的增删改重命名四种状态一一对应。 */
export type ImageChangeStatus = "added" | "modified" | "deleted" | "renamed";

/** 一条图片资源改动：地址是必填项，重命名时附带原地址。 */
export interface ImageChange {
  /** 仓库相对路径（变更后路径，重命名取新路径）。 */
  path: string;
  /** 变更类型。 */
  status: ImageChangeStatus;
  /** 重命名时的原路径；其他类型为 undefined。 */
  oldPath?: string;
}

/** 资源清单是有效变更，即使没有文本补丁也要参与生成与校验。 */
export const BULK_RESOURCE_HEADER = "=== 批量资源变更（仅显示文件名）===";

/** 文本资源清单和图片清单共用变更类型与路径格式。 */
const STATUS_LABEL: Record<ImageChangeStatus, string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
};

function displayPath(path: string): string {
  return /[\t\r\n]/.test(path) ? JSON.stringify(path) : path;
}

export function formatResourceChange(change: ImageChange): string {
  const source = change.oldPath ? `${displayPath(change.oldPath)} → ` : "";
  return `${STATUS_LABEL[change.status]} ${source}${displayPath(change.path)}`;
}

/** 提交信息生成的完整输入：文本 diff + 图片地址清单。 */
export interface CommitInput {
  /** 暂存区文本 diff（二进制内容已被剥离）。 */
  diff: string;
  /** 图片资源改动清单；为空表示本次没有图片改动。 */
  imageChanges: ImageChange[];
}

/**
 * 把旧的「纯 diff 字符串」入参归一为结构化输入。
 * 保留字符串入口是为了兼容浏览器 / 宿主侧既有调用方（F07）。
 * @param input - 纯 diff 字符串，或已结构化的提交输入。
 */
export function normalizeCommitInput(input: string | CommitInput): CommitInput {
  if (typeof input === "string") return { diff: input, imageChanges: [] };
  return {
    diff: input.diff ?? "",
    imageChanges: input.imageChanges ?? [],
  };
}
