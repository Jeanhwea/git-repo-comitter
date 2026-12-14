/**
 * LLM 基础设施 —— 传输层退避重试（W6 从 retry.ts 拆出）。
 *
 * 429 / 5xx / 网络超时共用一套退避循环，与「校验失败 → 修复提示重试」
 * 是语义独立的两套机制（I07），拆分后各自可独立阅读与测试。
 */
import type OpenAI from "openai";

import type { AppConfig } from "@/config/types";
import { GrcError } from "@/shared/errors";
import { LLM_DEFAULT_RATE_LIMIT_RETRIES } from "@/shared/limits";
import { createLogger } from "@/shared/logger";
import { emitProgress } from "@/shared/progress";
import { sleep } from "@/shared/time";

import { chatCompletion } from "./transport/client";

const log = createLogger("llm");

/**
 * 传输层限流（429）/ 服务端错误（5xx）/ 超时 的最多退避重试次数，独立于格式校验重试。
 * 作为默认值；调用方可通过 config.rateLimitRetries 覆盖（I09）。
 */
export const MAX_RATE_LIMIT_RETRIES = LLM_DEFAULT_RATE_LIMIT_RETRIES;

const RATE_LIMIT_BASE_DELAY_MS = 1000;
const RATE_LIMIT_MAX_DELAY_MS = 8000;

/** 网络层瞬时故障：没有 HTTP status，但同样值得退避重试。 */
const NETWORK_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * 网络层异常的 message 兜底特征（I09）。
 *
 * OpenAI SDK 的错误类没有覆写 `name`，`APIConnectionTimeoutError` 的 `.name` 恒为
 * `"Error"`，且 `.status` / `.code` 均为 undefined——按类名匹配会漏判真实超时。
 * message 是 SDK 唯一稳定暴露的字段（如 `Request timed out.`），故在此兜底。
 */
const NETWORK_ERROR_MESSAGE =
  /(?:timed?\s*out|timeout|aborted|connection error|socket hang up)/i;

/**
 * 判定是否为可重试的网络层异常（无 HTTP status 的超时/连接错误）。
 * 依次看 `code`（底层 socket 错误）、`message`（SDK 超时文案）；
 * 不再按 `.name` 匹配类名——SDK 不写 name，该判断恒假（I09）。
 * @param err - 待分类的异常。
 */
function isNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && NETWORK_ERROR_MESSAGE.test(message);
}

/** 一次传输层异常的分类结论。 */
export interface TransportErrorInfo {
  /** 是否值得退避重试。 */
  retryable: boolean;
  /** 是否为 429 限流（语义上应等待后重试）。 */
  rateLimited: boolean;
  /** 从 Retry-After 解析出的冷却毫秒数（仅限流时可能有值）。 */
  retryAfterMs?: number;
}

/**
 * 分类一次传输层异常：判断是否需要退避重试以及冷却时长。
 * 仅做鸭子类型判断（status / headers），不依赖 openai 的具体类型，便于测试与抽库。
 * @param err - 待分类的传输层异常。
 * @returns 分类结论（是否可重试 / 是否限流 / 建议冷却毫秒）。
 */
export function classifyTransportError(err: unknown): TransportErrorInfo {
  const status = httpStatusOf(err);
  if (status === undefined) {
    return { retryable: isNetworkError(err), rateLimited: false };
  }
  // 429 限流：可重试，且语义上应等待后重试。
  if (status === 429) {
    return {
      retryable: true,
      rateLimited: true,
      retryAfterMs: retryAfterMsOf(err),
    };
  }
  // 5xx / 网关错误：可重试（瞬时服务端故障），但不走「限流」语义。
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { retryable: true, rateLimited: false };
  }
  return { retryable: false, rateLimited: false };
}

/**
 * 从异常对象中读取 HTTP 状态码（鸭子类型，兼容 openai 的 APIError）。
 * @param err - 待检查的错误对象。
 * @returns 状态码数字；无法识别时返回 undefined。
 */
function httpStatusOf(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const s = (err as { status?: unknown }).status;
    return typeof s === "number" ? s : undefined;
  }
  return undefined;
}

/**
 * 从异常头部解析 Retry-After（秒），并封顶到最大冷却时长。
 * @param err - 携带 headers 的错误对象。
 * @returns 冷却毫秒数；无 Retry-After 或解析失败时返回 undefined。
 */
function retryAfterMsOf(err: unknown): number | undefined {
  const headers = (err as { headers?: unknown })?.headers;
  if (!headers) return undefined;
  let raw: unknown;
  if (headers && typeof (headers as { get?: unknown }).get === "function") {
    raw = (headers as { get(h: string): unknown }).get("retry-after");
  } else if (headers && typeof headers === "object") {
    raw = (headers as Record<string, unknown>)["retry-after"];
  } else {
    return undefined;
  }
  if (raw == null) return undefined;
  const secs = Number(raw);
  if (Number.isNaN(secs)) return undefined;
  // 封顶，避免服务端给出过长冷却导致 CLI 长时间挂起。
  return Math.min(secs, RATE_LIMIT_MAX_DELAY_MS / 1000) * 1000;
}

/**
 * 计算第 attempt 次限流重试的指数退避时长（带封顶）。
 * @param attempt - 当前限流重试次数（从 1 开始）。
 * @returns 退避毫秒数。
 */
function backoffMs(attempt: number): number {
  return Math.min(
    RATE_LIMIT_BASE_DELAY_MS * 2 ** (attempt - 1),
    RATE_LIMIT_MAX_DELAY_MS,
  );
}

/**
 * 带限流退避的传输层调用：命中 429/5xx/网络超时时按 Retry-After / 指数退避重试，
 * 重试耗尽后：429 抛 RATE_LIMITED，网络类抛 LLM_FAILED，其余原样上抛。
 * @param config - 应用配置。
 * @param messages - 发送给模型的消息列表。
 * @param temperatureOverride - 覆盖的采样温度；缺省回落到配置值。
 * @param label - 当前生成内容的标签（用于错误与日志）。
 * @returns 模型返回的文本内容。
 */
export async function callWithRateLimitRetry(
  config: AppConfig,
  messages: OpenAI.ChatCompletionMessageParam[],
  temperatureOverride: number | undefined,
  label: string,
): Promise<string> {
  const maxRetries = config.rateLimitRetries ?? MAX_RATE_LIMIT_RETRIES;
  let rateLimitAttempt = 0;
  for (;;) {
    try {
      return await chatCompletion(config, messages, temperatureOverride);
    } catch (err) {
      const klass = classifyTransportError(err);
      if (!klass.retryable || rateLimitAttempt >= maxRetries) {
        if (klass.rateLimited) {
          throw new GrcError(
            `请求过于频繁（${label}），请稍后重试或降低批量规模。`,
            "RATE_LIMITED",
          );
        }
        if (klass.retryable) {
          throw new GrcError(
            `LLM 网络请求失败（${label}），已退避重试 ${rateLimitAttempt} 次：` +
              `${err instanceof Error ? err.message : String(err)}。` +
              `若为大文件超时，可增大 timeoutMs 或拆分提交后重试。`,
            "LLM_FAILED",
          );
        }
        // 不可重试错误（如 4xx 参数错误）也统一包装，禁止 SDK 原始异常逃逸成「意外错误」（I09 G2）。
        throw new GrcError(
          `LLM 请求失败（${label}）：${err instanceof Error ? err.message : String(err)}`,
          "LLM_FAILED",
        );
      }
      rateLimitAttempt++;
      const delayMs = klass.retryAfterMs ?? backoffMs(rateLimitAttempt);
      log.debug(
        `限流退避重试（第 ${rateLimitAttempt}/${maxRetries} 次），冷却 ${delayMs}ms`,
      );
      emitProgress(
        `  等待限流冷却 ${(delayMs / 1000).toFixed(0)} 秒（第 ${rateLimitAttempt}/${maxRetries} 次）...\n`,
      );
      await sleep(delayMs);
    }
  }
}
