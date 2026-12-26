/**
 * 领域层 —— 分批生成流水线编排。
 *
 * 职责只有编排：判断是否超预算、切块折叠、逐批生成、合并草稿。
 * token 预算计算已下沉到 infra/llm/budget（I06 的 P5），
 * 消息组装统一走 prompts.buildMessages，不再自行拼 system/user。
 *
 * I10：图片地址清单随整条链路下传——每个批次与合并阶段都携带同一份清单，
 * 保证纯图片批次不会被判为无实质变更，最终消息也能定位到具体图片。
 */
import type { AppConfig } from "@/config/types";
import {
  collapseOversizedBlocks,
  groupIntoBatches,
  parseDiffBlocks,
} from "@/infra/git/diff";
import { effectiveLimit, fitDraftsWithinBudget } from "@/infra/llm/budget";
import { callWithRateLimitRetry, callWithValidation } from "@/infra/llm/retry";
import {
  buildMessages,
  commitMessagePrompt,
  commitMessageRepairHint,
  imageChangeLines,
  mergeCommitPrompt,
  partialCommitPrompt,
  wrapDraft,
  wrapPartialDiff,
} from "@/prompts";
import { type CommitInput, normalizeCommitInput } from "@/shared/commit-input";
import { GrcError } from "@/shared/errors";
import { createLogger } from "@/shared/logger";
import { emitProgress } from "@/shared/progress";
import { formatElapsed, sleep } from "@/shared/time";
import { estimateTokens } from "@/shared/tokens";

import { generateCommitMessage } from "./generator";
import { createImageAwareValidator } from "./image-guard";

const log = createLogger("batch");

/** 相邻批次之间的最小间隔，降低连续请求触发 429 的概率（I07 步骤 6）。 */
const BATCH_MIN_INTERVAL_MS = 200;

export interface BatchResult {
  message: string;
  batchCount: number;
}

/**
 * 为其中一个批次生成草稿，后续由合并阶段汇总成一条提交信息。
 * @param input - 该批次的 diff 文本与图片地址清单。
 * @param config - 完整配置，用于估算 token 预算与调用 LLM。
 */
async function generateDraft(
  input: CommitInput,
  config: AppConfig,
): Promise<string> {
  const messages = buildMessages(partialCommitPrompt, input);
  log.trace(
    `生成批次草稿，输入约 ${estimateTokens(wrapPartialDiff(input))} tokens`,
  );
  const t0 = performance.now();
  // 草稿与最终消息共用同一条限流退避链，避免 429 绕过保护直接冒泡。
  const content = await callWithRateLimitRetry(
    config,
    messages,
    undefined,
    "批次草稿",
  );
  if (!content) {
    throw new GrcError("LLM 在处理分批 diff 时返回了空内容。", "LLM_FAILED");
  }
  log.trace(
    `批次草稿生成完成，输出 ${content.length} 字符（耗时 ${formatElapsed(performance.now() - t0)}）`,
  );
  return content;
}

export async function generateCommitMessageBatched(
  input: string | CommitInput,
  config: AppConfig,
): Promise<BatchResult> {
  const commitInput = normalizeCommitInput(input);
  const { diff, imageChanges } = commitInput;
  // 每批和合并请求都带图片清单。固定标记由 framing 额度覆盖，路径长度单独扣减。
  const imageTokens = estimateTokens(imageChangeLines(imageChanges));
  const limit =
    effectiveLimit(config, commitMessagePrompt.system) - imageTokens;
  if (limit <= 0 && imageTokens > 0) {
    throw new GrcError(
      "图片文件名清单已超出单次请求的输入预算。",
      "LLM_FAILED",
    );
  }
  const diffTokens = estimateTokens(diff);
  log.debug(`开始生成：diff 约 ${diffTokens} tokens，单批上限 ${limit} tokens`);

  if (diffTokens <= limit) {
    log.debug("diff 未超出单批上限，直接生成");
    const message = await generateCommitMessage(commitInput, config);
    return { message, batchCount: 1 };
  }

  const blocks = collapseOversizedBlocks(parseDiffBlocks(diff), limit);
  const collapsedDiff = blocks.map((b) => b.content).join("\n");
  const collapsedTokens = estimateTokens(collapsedDiff);
  if (collapsedTokens <= limit) {
    log.debug(`合并大块后约 ${collapsedTokens} tokens，单批可容纳`);
    const message = await generateCommitMessage(
      { diff: collapsedDiff, imageChanges },
      config,
    );
    return { message, batchCount: 1 };
  }

  const batches = groupIntoBatches(blocks, limit);
  log.debug(`拆分为 ${batches.length} 个批次（按 token 上限切分）`);

  emitProgress(
    `  变更内容较大（约 ${diffTokens} tokens），将分为 ${batches.length} 批次处理...`,
  );

  const drafts: string[] = [];
  for (const [batchIndex, batch] of batches.entries()) {
    if (batchIndex > 0) await sleep(BATCH_MIN_INTERVAL_MS);
    emitProgress(`  正在处理第 ${batchIndex + 1}/${batches.length} 批次...`);
    const draft = await generateDraft(
      { diff: batch.content, imageChanges },
      config,
    );
    drafts.push(draft);
  }

  emitProgress(`  正在合并 ${batches.length} 个批次的提交信息...`);
  const fitted = fitDraftsWithinBudget(
    drafts.map((draft, index) => wrapDraft(index + 1, draft)),
    effectiveLimit(config, mergeCommitPrompt.system) - imageTokens,
  );
  // 保留首尾草稿，中间省略；index 仍取原始批次号，便于模型对应上下文。
  const kept = [...fitted.head, ...fitted.tail];
  const omitted = fitted.omitted;

  if (kept.length === 0) {
    throw new GrcError(
      `合并信息的内存不足：LLM 上下文容量 (${config.llm.maxInputTokens} tokens) 不足以容纳任何一条草稿，` +
        `请增大 maxInputTokens 或选择更大上下文的模型。`,
      "LLM_FAILED",
    );
  }

  const messages = buildMessages(mergeCommitPrompt, {
    drafts: kept,
    omittedDrafts: omitted,
    imageChanges,
  });
  const message = await callWithValidation(config, messages, {
    label: "合并信息",
    validate: createImageAwareValidator(imageChanges, diff),
    repairHint: commitMessageRepairHint,
  });
  return { message, batchCount: batches.length };
}
