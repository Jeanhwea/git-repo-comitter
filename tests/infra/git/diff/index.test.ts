/**
 * 暂存生成输入的回归测试（I10）。
 *
 * 纯图片改动没有文本 hunk，但 diff 层必须同时给出图片地址清单，
 * 让上游把它作为必要输入交给 AI，而不是只留一段说明性二进制清单。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";

import { getStagedCommitInput, getStagedDiff } from "@/infra/git/diff";
import { setGitExecutor, type GitExecOptions } from "@/infra/git/executor";

type Responder = (args: string[], opts?: GitExecOptions) => string;

function useGit(responders: {
  raw?: Responder;
  numstat?: Responder;
  textDiff?: Responder;
}): void {
  setGitExecutor({
    exec: vi.fn((args: string[], opts?: GitExecOptions) => {
      const [command, subcommand] = args;
      if (
        command === "diff" &&
        subcommand === "--cached" &&
        args.includes("--raw")
      ) {
        return responders.raw?.(args, opts) ?? "";
      }
      if (
        command === "diff" &&
        subcommand === "--cached" &&
        args.includes("--numstat")
      ) {
        return responders.numstat?.(args, opts) ?? "";
      }
      if (command === "diff" && subcommand === "--cached") {
        return responders.textDiff?.(args, opts) ?? "";
      }
      return "";
    }),
  });
}

function rawEntry(
  oldMode: string,
  newMode: string,
  code: string,
  paths: string[],
): string {
  return `:${oldMode} ${newMode} 0000000 1111111 ${code}\0${paths.join("\0")}\0`;
}

function numstatEntry(add: string, del: string, paths: string[]): string {
  if (paths.length === 1) return `${add}\t${del}\t${paths[0]}\0`;
  return `${add}\t${del}\t\0${paths.join("\0")}\0`;
}

beforeEach(() => useGit({}));

describe("getStagedCommitInput", () => {
  test("纯图片改动也产出图片地址清单", () => {
    useGit({
      raw: () =>
        rawEntry("100644", "100644", "M", ["public/images/banner.png"]) +
        rawEntry("100644", "100644", "M", ["public/images/logo.svg"]),
      numstat: () =>
        numstatEntry("-", "-", ["public/images/banner.png"]) +
        numstatEntry("12", "3", ["public/images/logo.svg"]),
    });

    const input = getStagedCommitInput();
    expect(input.diff).toContain("=== 二进制文件变更（仅显示文件名）===");
    expect(input.diff).toContain("public/images/banner.png");
    expect(input.imageChanges).toEqual([
      { path: "public/images/banner.png", status: "modified" },
      { path: "public/images/logo.svg", status: "modified" },
    ]);
  });

  test("新增 / 删除 / 重命名图片的变更类型与地址准确", () => {
    useGit({
      raw: () =>
        rawEntry("000000", "100644", "A", ["docs/screenshots/intro.png"]) +
        rawEntry("100644", "000000", "D", ["public/images/old-banner.png"]) +
        rawEntry("100644", "100644", "R091", [
          "public/images/old-logo.png",
          "public/images/new-logo.png",
        ]),
      numstat: () =>
        numstatEntry("-", "-", ["docs/screenshots/intro.png"]) +
        numstatEntry("0", "5", ["public/images/old-banner.png"]) +
        numstatEntry("2", "1", [
          "public/images/old-logo.png",
          "public/images/new-logo.png",
        ]),
    });

    expect(getStagedCommitInput().imageChanges).toEqual([
      { path: "docs/screenshots/intro.png", status: "added" },
      { path: "public/images/old-banner.png", status: "deleted" },
      {
        path: "public/images/new-logo.png",
        status: "renamed",
        oldPath: "public/images/old-logo.png",
      },
    ]);
  });

  test("子模块状态的图片路径按修改表述，不丢失清单项", () => {
    // 防御映射：gitlink 实际不会带图片扩展名，但一旦发生也不得吞掉清单项。
    useGit({
      raw: () => rawEntry("160000", "160000", "M", ["vendor/theme.png"]),
      numstat: () => numstatEntry("1", "1", ["vendor/theme.png"]),
    });

    expect(getStagedCommitInput().imageChanges).toEqual([
      { path: "vendor/theme.png", status: "modified" },
    ]);
  });

  test("图片与文本混合时 diff 与清单同时保留", () => {
    useGit({
      raw: () =>
        rawEntry("100644", "100644", "M", ["src/app.ts"]) +
        rawEntry("100644", "100644", "M", ["public/images/banner.png"]),
      numstat: () =>
        numstatEntry("4", "1", ["src/app.ts"]) +
        numstatEntry("-", "-", ["public/images/banner.png"]),
      textDiff: () => "diff --git a/src/app.ts b/src/app.ts\n+const a = 1;",
    });

    const input = getStagedCommitInput();
    expect(input.diff).toContain("src/app.ts");
    expect(input.diff).toContain("=== 二进制文件变更（仅显示文件名）===");
    expect(input.imageChanges).toEqual([
      { path: "public/images/banner.png", status: "modified" },
    ]);
  });

  test("空变更集产出空 diff 与空图片清单，getStagedDiff 口径不变", () => {
    useGit({ raw: () => "", numstat: () => "" });
    expect(getStagedCommitInput()).toEqual({ diff: "", imageChanges: [] });
    expect(getStagedDiff()).toBe("");
  });
});
