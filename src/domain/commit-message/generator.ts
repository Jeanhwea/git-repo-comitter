/**
 * 领域层 —— 单批提交信息生成。
 *
 * 职责：取提示词、组装消息、交给 LLM 校验重试。消息组装由 prompts.buildMessages 统一完成。
 */
import type { AppConfig } from "@/config/types";
import { callWithValidation } from "@/infra/llm/retry";
import {
  buildMessages,
  commitMessagePrompt,
  commitMessageRepairHint,
} from "@/prompts";
import { type CommitInput, normalizeCommitInput } from "@/shared/commit-input";

import { createImageAwareValidator } from "./image-guard";

export async function generateCommitMessage(
  input: string | CommitInput,
  config: AppConfig,
): Promise<string> {
  const commitInput = normalizeCommitInput(input);
  const messages = buildMessages(commitMessagePrompt, commitInput);
  return callWithValidation(config, messages, {
    label: "提交信息",
    validate: createImageAwareValidator(
      commitInput.imageChanges,
      commitInput.diff,
    ),
    repairHint: commitMessageRepairHint,
  });
}
