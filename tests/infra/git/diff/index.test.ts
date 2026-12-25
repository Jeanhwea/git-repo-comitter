/**
 * 暂存生成输入的回归测试（I10）。
 *
 * 纯图片改动没有文本 hunk，但 diff 层必须同时给出图片地址清单，
 * 让上游把它作为必要输入交给 AI，而不是只留一段说明性二进制清单。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";

import { getStagedCommitInput, getStagedDiff } from "@/infra/git/diff";
import { setGitExecutor, type GitExecOptions } from "@/infra/git/executor";
import { wrapDiff } from "@/prompts";
import { setProgressSink } from "@/shared/progress";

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

describe("批量资源文件名清单（F10）", () => {
  const spine = Array.from(
    { length: 192 },
    (_, i) => `Resources/res/spine/${i}/guest.json`,
  );
  const images = Array.from({ length: 30 }, (_, i) => `Arts/${i}.png`);

  test("混合提交只请求源码和普通配置的补丁，图片地址只发送一次", () => {
    const resources = [...spine, "Arts/world-rigs.json", ...images];
    const text = [
      "Classes/ui/Court.cpp",
      "Arts/presenter.py",
      "package.json",
      "config/settings.json",
      "Assets/config/game.json",
    ];
    const patch =
      "diff --git a/Arts/presenter.py b/Arts/presenter.py\n+export()";
    const textDiff = vi.fn(() => patch);
    useGit({
      raw: () =>
        [...resources, ...text]
          .map((path) => rawEntry("100644", "100644", "M", [path]))
          .join(""),
      numstat: () =>
        images.map((path) => numstatEntry("-", "-", [path])).join(""),
      textDiff,
    });

    const progress: string[] = [];
    const previous = setProgressSink((line) => progress.push(line));
    try {
      const input = getStagedCommitInput("repo");
      expect(textDiff).toHaveBeenCalledExactlyOnceWith(
        ["diff", "--cached", "--", ...text.map((p) => `:(top,literal)${p}`)],
        expect.objectContaining({ cwd: "repo" }),
      );
      expect(input.diff).toContain(patch);
      expect(input.diff).toContain("=== 批量资源变更（仅显示文件名）===");
      expect(input.imageChanges).toHaveLength(30);
      const user = wrapDiff(input);
      for (const path of resources) {
        expect(user.split(`修改 ${path}\n`)).toHaveLength(2);
      }
      expect(input.diff).not.toContain(".png");
      expect(progress.join(" ")).toContain(".json × 193");
      expect(progress.join(" ")).toContain(".png × 30");
    } finally {
      setProgressSink(previous);
    }
  });

  test.each([19, 20])("按后缀独立计数，%i 个 SVG 忽略大小写", (count) => {
    const paths = Array.from(
      { length: count },
      (_, i) => `icons/${i}.${i % 2 ? "SVG" : "svg"}`,
    );
    const textDiff = vi.fn(() => "矢量图与图集补丁");
    useGit({
      raw: () =>
        [...paths, "one.atlas"]
          .map((path) => rawEntry("100644", "100644", "M", [path]))
          .join(""),
      textDiff,
    });

    const diff = getStagedDiff();
    if (count === 19) {
      expect(textDiff).toHaveBeenCalledWith(
        ["diff", "--cached"],
        expect.anything(),
      );
      expect(diff).toBe("矢量图与图集补丁");
    } else {
      expect(textDiff).toHaveBeenCalledWith(
        ["diff", "--cached", "--", ":(top,literal)one.atlas"],
        expect.anything(),
      );
      expect(diff).toContain("修改 icons/19.SVG");
    }
  });

  test("纯资源提交无需取补丁，清单保留增删改和重命名的两端", () => {
    const textDiff = vi.fn(() => "不应读取资源正文");
    useGit({
      raw: () =>
        rawEntry("000000", "100644", "A", ["Assets/new.JSON"]) +
        rawEntry("100644", "000000", "D", ["res/old.json"]) +
        rawEntry("100644", "100644", "R100", ["old.json", "Arts/新 名.json"]) +
        spine
          .slice(0, 17)
          .map((p) => rawEntry("100644", "100644", "M", [p]))
          .join(""),
      textDiff,
    });
    const { diff, imageChanges } = getStagedCommitInput();
    expect(textDiff).not.toHaveBeenCalled();
    expect(imageChanges).toEqual([]);
    expect(diff).toContain("新增 Assets/new.JSON");
    expect(diff).toContain("删除 res/old.json");
    expect(diff).toContain("重命名 old.json → Arts/新 名.json");
    expect(diff).toContain("修改 Resources/res/spine/16/guest.json");
    expect(getStagedDiff()).toBe(diff);
  });

  test("纯批量图片保留结构化清单，独立调用 getStagedDiff 也能看到文件名", () => {
    const textDiff = vi.fn(() => "");
    useGit({
      raw: () =>
        images.map((p) => rawEntry("100644", "100644", "M", [p])).join(""),
      numstat: () => images.map((p) => numstatEntry("-", "-", [p])).join(""),
      textDiff,
    });
    expect(getStagedCommitInput()).toEqual({
      diff: "",
      imageChanges: images.map((path) => ({ status: "modified", path })),
    });
    expect(getStagedDiff()).toContain("修改 Arts/0.png");
    expect(textDiff).not.toHaveBeenCalled();
  });

  test("补丁为空时不回退到全量 diff，普通重命名的两端按字面路径读取", () => {
    const textDiff = vi.fn(() => "");
    useGit({
      raw: () =>
        spine.map((p) => rawEntry("100644", "100644", "M", [p])).join("") +
        rawEntry("100644", "100644", "R100", ["src/[1].ts", "src/中文 名.ts"]),
      textDiff,
    });
    expect(getStagedDiff()).toContain("修改 Resources/res/spine/0/guest.json");
    expect(textDiff).toHaveBeenCalledExactlyOnceWith(
      [
        "diff",
        "--cached",
        "--",
        ":(top,literal)src/[1].ts",
        ":(top,literal)src/中文 名.ts",
      ],
      expect.anything(),
    );
  });

  test("代码路径超过 Windows 命令长度时分组读取，保留每个源码补丁", () => {
    const paths = Array.from(
      { length: 1000 },
      (_, i) => `Assets/scripts/long-directory-${i}/file.ts`,
    );
    const calls: string[][] = [];
    useGit({
      raw: () =>
        [...spine, ...paths]
          .map((p) => rawEntry("100644", "100644", "M", [p]))
          .join(""),
      textDiff: (args) => {
        calls.push(args);
        return `+code-${calls.length}\n`;
      },
    });
    const diff = getStagedDiff();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.flatMap((args) => args.slice(3))).toEqual(
      paths.map((p) => `:(top,literal)${p}`),
    );
    for (const [index, args] of calls.entries()) {
      expect(args.join(" ").length).toBeLessThan(32767);
      expect(diff).toContain(`+code-${index + 1}\n`);
    }
  });
});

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
