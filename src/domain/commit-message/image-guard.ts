/**
 * 领域层 —— 图片和批量资源改动的提交消息门禁（I10 / F10）。
 *
 * 纯图片提交的 diff 没有文本 hunk，模型容易命中提示词里的「无实质变更」兜底。
 * 格式校验器只判断 Conventional Commits 结构，无法识别这种语义误判：
 * 「chore: 无实质变更」本身是合规标题，会一路走到 git commit。
 *
 * 本模块在格式校验之上叠加图片语义门禁：只要变更集含图片，就拒绝兜底文案，
 * 并要求消息至少出现一张图片的地址（或文件名），从而保证提交能定位到具体资源。
 * 失败原因随 callWithValidation 的修复提示回传，让模型据此重生成。
 */
import { BULK_RESOURCE_HEADER, type ImageChange } from "@/shared/commit-input";
import type { ValidationOutcome } from "@/shared/validation";

import { validateCommitMessage } from "./checker";

/** 提示词与兜底规则共用的「无实质变更」文案。 */
const NO_SUBSTANTIAL_CHANGE_PATTERN = /^chore\s*[:：]\s*无实质变更$/u;

/**
 * 判断一条消息是否为「无实质变更」兜底文案。
 * @param message - 完整提交消息，只取标题行判定。
 */
export function isNoSubstantialChange(message: string): boolean {
  const header = message.trim().split("\n")[0]?.trim() ?? "";
  return NO_SUBSTANTIAL_CHANGE_PATTERN.test(header);
}

/**
 * 判断消息是否至少定位到一张图片：完整仓库相对路径或文件名均可。
 * @param message - 完整提交消息。
 * @param imageChanges - 图片变更清单。
 */
function referencesImage(
  message: string,
  imageChanges: ImageChange[],
): boolean {
  return imageChanges.some((change) => {
    // 重命名时新旧路径都算可定位：模型按「oldPath → newPath」描述时，
    // 只写旧文件名同样是在指认这张图片，不应误拒重试。
    const paths = change.oldPath
      ? [change.path, change.oldPath]
      : [change.path];
    return paths.some((path) => {
      const fileName = path.split("/").pop() ?? path;
      return message.includes(path) || message.includes(fileName);
    });
  });
}

/**
 * 构造带图片语义门禁的提交消息校验器。
 * @param imageChanges - 本次变更的图片清单。
 * @param diff - 检查独立的资源清单，避免纯文本资源提交被判为无实质变更。
 */
export function createImageAwareValidator(
  imageChanges: ImageChange[],
  diff = "",
): (message: string) => ValidationOutcome<string> {
  return (message: string): ValidationOutcome<string> => {
    const outcome = validateCommitMessage(message);
    if (!outcome.valid) return outcome;
    if (imageChanges.length === 0) {
      if (
        isNoSubstantialChange(message) &&
        (diff.startsWith(BULK_RESOURCE_HEADER) ||
          diff.includes(`\n${BULK_RESOURCE_HEADER}`))
      ) {
        return {
          valid: false,
          reason:
            "[F10] 批量资源清单属于有效变更，请根据路径和操作归纳，禁止输出「无实质变更」",
        };
      }
      return outcome;
    }

    if (isNoSubstantialChange(message)) {
      return {
        valid: false,
        reason:
          "[I10] 本次变更含图片资源，禁止输出「无实质变更」；必须依据 image_changes 段的仓库相对路径与变更类型生成能定位到具体图片的提交信息",
      };
    }
    if (!referencesImage(message, imageChanges)) {
      return {
        valid: false,
        reason:
          "[I10] 本次变更含图片资源，提交信息必须至少出现一张图片的地址或文件名，禁止用「更新资源文件」这类无法定位的表述",
      };
    }
    return outcome;
  };
}
