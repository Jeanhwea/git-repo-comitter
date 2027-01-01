import type { AppConfig } from "@/config/types";
import type { FileChange } from "@/infra/git/changes";
import { readStagedInput, type StagedReader } from "@/infra/git/staged-reader";
import type { CommitInput } from "@/shared/commit-input";
import { GrcError } from "@/shared/errors";

import { generateCommitMessageBatched } from "./commit-message/batch";
import { generateFallbackMessage } from "./commit-message/fallback";
import { reviewNewFiles, type ReviewResult } from "./file-review/reviewer";

export interface PrepareCommitRequest {
  repoPath: string;
  /** 省略配置或密钥时在本地按变更清单起草。 */
  config?: AppConfig;
  /** true 审查新增和重命名文件，路径数组仅审查指定文件。 */
  review?: boolean | readonly string[];
}

export interface BrowserPrepareCommitRequest extends PrepareCommitRequest {
  reader: StagedReader;
}

interface StagedPreview {
  /** 起草依据，可在提交前与同一仓库最新的 readRaw 输出比较。 */
  basis: string;
  files: FileChange[];
  input: CommitInput;
}

export type PreparedCommit = StagedPreview &
  (
    | {
        status: "ready";
        message: string;
        batchCount: number;
        review: ReviewResult | null;
      }
    | {
        status: "needs_review";
        message: null;
        batchCount: 0;
        review: ReviewResult;
      }
  );

/**
 * 只读起草。审查有疑点时留给宿主裁决，不再把整个补丁送去生成消息。
 * @param request - 宿主读取器、仓库目录、可选模型配置与审查范围。
 * @returns 暂存区为空时返回 null。
 */
export async function prepareCommit(
  request: BrowserPrepareCommitRequest,
): Promise<PreparedCommit | null> {
  const { repoPath, config, review = false, reader } = request;
  if (!repoPath?.trim() || !reader) {
    throw new GrcError("请提供仓库路径和暂存区读取器。", "GIT_FAILED");
  }
  const wantsReview = typeof review === "boolean" ? review : review.length > 0;
  if (wantsReview && !config?.apiKey?.trim()) {
    throw new GrcError("文件审查需要配置模型和 API Key。", "CONFIG_MISSING");
  }
  const staged = await readStagedInput(reader, repoPath, review);
  if (!staged) return null;
  const { basis, changes, input, contents } = staged;
  const preview = { basis, files: changes.files, input };
  const result =
    contents.length && config ? await reviewNewFiles(contents, config) : null;
  if (result && !result.shouldCommit) {
    return {
      ...preview,
      status: "needs_review",
      review: result,
      message: null,
      batchCount: 0,
    };
  }
  const draft = config?.apiKey?.trim()
    ? await generateCommitMessageBatched(input, config)
    : { message: generateFallbackMessage(changes), batchCount: 0 };
  return { ...preview, status: "ready", review: result, ...draft };
}
