/**
 * 分批生成链路的图片清单下传回归测试（I10）。
 *
 * 图片地址清单是必要输入，必须贯穿「分批草稿 → 合并」整条链路：
 * 任何一个批次丢失清单，纯图片批次都可能被模型判为「无实质变更」，
 * 合并阶段丢失清单则最终消息无法定位到具体图片。
 * 这里 mock LLM 调用层，直接断言每个请求的 user 消息都携带 image_changes 段。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { AppConfig } from "@/config/types";

const state = vi.hoisted(() => ({
  /** 逐批草稿调用（callWithRateLimitRetry）捕获的 user 消息。 */
  partialUsers: [] as string[],
  /** 合并 / 单批调用（callWithValidation）捕获的 user 消息。 */
  validatedUsers: [] as string[],
}));

vi.mock("@/infra/llm/retry", () => ({
  callWithRateLimitRetry: vi.fn(
    async (
      _config: unknown,
      messages: Array<{ role: string; content: string }>,
    ) => {
      const user = messages.find((m) => m.role === "user");
      state.partialUsers.push(user?.content ?? "");
      return "feat(images): 更新 banner.png 等图片";
    },
  ),
  // 保留真实校验逻辑：最终消息必须经过图片语义门禁，而不是被 mock 放行。
  callWithValidation: vi.fn(
    async (
      _config: unknown,
      messages: Array<{ role: string; content: string }>,
      options: {
        validate: (message: string) => { valid: boolean; reason?: string };
      },
    ) => {
      const user = messages.find((m) => m.role === "user");
      state.validatedUsers.push(user?.content ?? "");
      const candidate = "feat(images): 更新 public/images/banner.png 横幅图";
      const outcome = options.validate(candidate);
      if (!outcome.valid) throw new Error(outcome.reason);
      return candidate;
    },
  ),
}));

vi.mock("@/infra/llm/budget", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infra/llm/budget")>();
  return {
    ...actual,
    // 小预算强制走分批链路。
    effectiveLimit: () => 50,
  };
});

vi.mock("@/shared/time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/time")>();
  return { ...actual, sleep: vi.fn(async () => {}) };
});

import { generateCommitMessageBatched } from "@/domain/commit-message/batch";
import type { CommitInput } from "@/shared/commit-input";

function config(): AppConfig {
  return {
    apiKey: "sk-test",
    endpoint: "https://example.com/v1",
    llm: {
      model: "m",
      temperature: 0,
      maxInputTokens: 100,
      maxOutputTokens: 100,
    },
  };
}

/** 构造含 N 个小文件块的 diff，总量远超 mock 的 50 token 单批上限。 */
function bigDiff(fileCount: number): string {
  const blocks: string[] = [];
  for (let i = 0; i < fileCount; i++) {
    blocks.push(
      `diff --git a/src/module-${i}.ts b/src/module-${i}.ts\n` +
        `index 0000000..1111111 100644\n` +
        `--- a/src/module-${i}.ts\n` +
        `+++ b/src/module-${i}.ts\n` +
        `@@ -1 +1 @@\n` +
        `-export const v${i} = 0;\n` +
        `+export const v${i} = 1;`,
    );
  }
  return blocks.join("\n");
}

const IMAGE_CHANGES: CommitInput["imageChanges"] = [
  { path: "public/images/banner.png", status: "modified" },
];

beforeEach(() => {
  state.partialUsers.length = 0;
  state.validatedUsers.length = 0;
});

describe("图片清单随分批链路下传（I10）", () => {
  test("批量图片路径本身就超出预算时停止请求，交由原有规则降级", async () => {
    const imageChanges = Array.from({ length: 30 }, (_, i) => ({
      path: `public/images/${i}.png`,
      status: "modified" as const,
    }));
    await expect(
      generateCommitMessageBatched({ diff: "", imageChanges }, config()),
    ).rejects.toMatchObject({ code: "LLM_FAILED" });
    expect(state.partialUsers).toHaveLength(0);
    expect(state.validatedUsers).toHaveLength(0);
  });

  test("超预算分批时每个批次草稿都携带 image_changes 段", async () => {
    const result = await generateCommitMessageBatched(
      { diff: bigDiff(10), imageChanges: IMAGE_CHANGES },
      config(),
    );

    expect(result.batchCount).toBeGreaterThan(1);
    expect(state.partialUsers.length).toBe(result.batchCount);
    for (const user of state.partialUsers) {
      expect(user).toContain("<image_changes>");
      expect(user).toContain("修改 public/images/banner.png");
    }
  });

  test("合并阶段同样携带 image_changes，且最终消息过图片语义门禁", async () => {
    await generateCommitMessageBatched(
      { diff: bigDiff(10), imageChanges: IMAGE_CHANGES },
      config(),
    );

    expect(state.validatedUsers).toHaveLength(1);
    expect(state.validatedUsers[0]).toContain("<image_changes>");
    expect(state.validatedUsers[0]).toContain("public/images/banner.png");
  });

  test("单批路径的 user 消息同样携带 image_changes 段", async () => {
    const result = await generateCommitMessageBatched(
      { diff: "diff --git a/x.ts b/x.ts\n+1", imageChanges: IMAGE_CHANGES },
      config(),
    );

    expect(result.batchCount).toBe(1);
    expect(state.partialUsers).toHaveLength(0);
    expect(state.validatedUsers).toHaveLength(1);
    expect(state.validatedUsers[0]).toContain("<image_changes>");
    expect(state.validatedUsers[0]).toContain("修改 public/images/banner.png");
  });

  test("纯字符串入参不产生 image_changes 段，保持旧调用方口径", async () => {
    await generateCommitMessageBatched(
      "diff --git a/x.ts b/x.ts\n+1",
      config(),
    );

    expect(state.validatedUsers).toHaveLength(1);
    expect(state.validatedUsers[0]).not.toContain("<image_changes>");
  });
});
