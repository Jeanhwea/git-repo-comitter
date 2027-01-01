/**
 * 库入口 —— 浏览器端公共 API（F07）。
 *
 * 与 src/lib.ts 同源，但只导出纯函数侧 API：生成 + 校验 + 配置 + 横切，
 * 不暴露任何依赖 Node 内置模块的 git 读写能力（getStagedDiff / gitCommit）。
 *
 * 约束：本文件的 import 图不允许出现任何 Node 内置模块（fs / os / path / child_process）。
 * 纯核（prompts、校验、生成、分批、预算、重试）已就绪且零污染，
 * 宿主可传入现成 diff，也可提供异步只读接口，交给 grc 筛选资源并组装输入。
 *
 * 消费方通过子路径导入：从 "git-repo-comitter/browser" 取所需符号。
 */
// —— 与 Node 入口共享的公共契约（单一来源，见 src/api/public.ts）——
export {
  generateCommitMessage,
  generateCommitMessageBatched,
  getProgressSink,
  GrcError,
  loadDefaultConfig,
  resolveConfig,
  setLogLevel,
  setLogSink,
  setProgressSink,
  validateCommitMessage,
  type AppConfig,
  type BatchResult,
  type CommitInput,
  type GrcErrorCode,
  type ImageChange,
  type LLMConfig,
  type LogLevel,
  type LogRecord,
  type LogSink,
  type ProgressSink,
  type UserConfig,
  type ValidationResult,
} from "@/api/public";

export {
  prepareCommit,
  type BrowserPrepareCommitRequest as PrepareCommitRequest,
  type PreparedCommit,
} from "@/domain/prepare-commit";
export type { ReviewResult } from "@/domain/file-review/reviewer";
export type { FileChange } from "@/infra/git/changes";
export type { StagedReader } from "@/infra/git/staged-reader";
