/**
 * 用户消息的构造。与系统提示词保持同一套 XML 标记风格：
 * 把 diff、草稿这类不可信内容包进标记内，明确其「数据」身份，降低被模型当作指令执行的风险。
 *
 * I10：图片资源改动不再只混在 diff 的说明段里，而是单独写成 image_changes 标记段，
 * 作为必要输入交给模型；地址与变更类型都来自变更集，未做推测。
 */
import {
  type CommitInput,
  type ImageChange,
  normalizeCommitInput,
} from "@/shared/commit-input";

import { escapeXmlText } from "../escape";

/** 图片变更类型在标记段中的中文表述。 */
const STATUS_LABEL: Record<ImageChange["status"], string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
};

/** 图片清单段的引导语：声明必要输入身份与禁止兜底的硬约束。 */
const IMAGE_CHANGES_NOTICE =
  "以下图片资源变更是生成提交信息的必要输入：必须逐条依据这些仓库相对路径与变更类型生成提交信息，禁止输出「无实质变更」。";

/**
 * 构造图片地址清单标记段；没有图片改动时返回空串，不污染 user 消息。
 * 每条路径都做 XML 转义，避免文件名中的尖括号被当成标记边界。
 * @param imageChanges - 图片变更清单（地址 + 变更类型）。
 */
export function wrapImageChanges(imageChanges: ImageChange[]): string {
  if (imageChanges.length === 0) return "";
  const lines = imageChanges.map((change) => {
    const source = change.oldPath ? `${change.oldPath} → ` : "";
    const entry = `${STATUS_LABEL[change.status]} ${source}${change.path}`;
    return `  - ${escapeXmlText(entry)}`;
  });
  return `<image_changes>\n${IMAGE_CHANGES_NOTICE}\n${lines.join("\n")}\n</image_changes>`;
}

/**
 * 把图片清单段拼到主块之后；没有图片改动时原样返回，不污染 user 消息。
 * @param block - 已包裹好的主内容块（diff / diff_part / drafts）。
 * @param imageChanges - 图片变更清单。
 */
function appendImageChanges(
  block: string,
  imageChanges: ImageChange[],
): string {
  const imageBlock = wrapImageChanges(imageChanges);
  return imageBlock ? `${block}\n\n${imageBlock}` : block;
}

/**
 * 包裹完整 diff，并附上图片地址清单（若存在）。
 * @param input - 完整 diff 文本，或含图片清单的结构化输入。
 */
export const wrapDiff = (input: string | CommitInput): string => {
  const { diff, imageChanges } = normalizeCommitInput(input);
  const diffBlock = `<diff>\n${escapeXmlText(diff)}\n</diff>`;
  return appendImageChanges(diffBlock, imageChanges);
};

/**
 * 包裹分批 diff，并附上图片地址清单（若存在）。
 * 图片清单随每个批次下传，避免分批后纯图片批次被判为无实质变更。
 * @param input - 单批 diff 文本，或含图片清单的结构化输入。
 */
export const wrapPartialDiff = (input: string | CommitInput): string => {
  const { diff, imageChanges } = normalizeCommitInput(input);
  const diffBlock = `<diff_part>\n${escapeXmlText(diff)}\n</diff_part>`;
  return appendImageChanges(diffBlock, imageChanges);
};

/**
 * 包裹单条草稿，index 从 1 开始。
 * @param index - 草稿序号，从 1 开始，写入 index 属性供模型引用。
 * @param draft - 该批次的草稿正文。
 */
export const wrapDraft = (index: number, draft: string): string =>
  `<draft index="${index}">\n${escapeXmlText(draft)}\n</draft>`;

export interface MergeDraftsInput {
  drafts: string[];
  omittedDrafts: number;
  /** 图片地址清单，随合并阶段下传，保证最终消息能定位到图片。 */
  imageChanges?: ImageChange[];
}

/**
 * 包裹待合并的草稿，并附上图片地址清单（若存在）。
 * @param input - 草稿列表、省略批次数与可选的图片清单。
 */
export const wrapDraftsForMerge = (input: MergeDraftsInput): string => {
  const { drafts, omittedDrafts, imageChanges = [] } = input;
  return appendImageChanges(wrapDraftList(drafts, omittedDrafts), imageChanges);
};

/**
 * 原有的草稿列表构造逻辑，保持输出格式不变。
 * @param drafts - 已包裹好的草稿文本列表。
 * @param omittedDrafts - 因预算不足被丢弃的草稿条数。
 */
function wrapDraftList(drafts: string[], omittedDrafts: number): string {
  const draftBlock = `<drafts>\n${drafts.join("\n\n")}\n</drafts>`;
  const notice =
    omittedDrafts > 0
      ? `\n\n<notice>另有 ${omittedDrafts} 个批次的草稿因长度限制已省略</notice>`
      : "";
  return `${draftBlock}${notice}`;
}
