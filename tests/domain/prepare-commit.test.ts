import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { prepareCommit, resolveConfig } from "@/lib";
import { prepareCommit as preview, type StagedReader } from "@/lib-browser";
import { generateCommitMessageBatched } from "@/domain/commit-message/batch";
import { reviewNewFiles } from "@/domain/file-review/reviewer";

vi.mock("@/domain/commit-message/batch", () => ({
  generateCommitMessageBatched: vi.fn(),
}));
vi.mock("@/domain/file-review/reviewer", () => ({ reviewNewFiles: vi.fn() }));

const config = resolveConfig({ apiKey: "test" });
const draft = { message: "feat: 新增应用配置", batchCount: 2 };
const passed = { shouldCommit: true, suspiciousFiles: [], reason: "通过" };
const repos: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const path of repos.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const repoPath = mkdtempSync(join(tmpdir(), "grc-preview-"));
  repos.push(repoPath);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoPath, encoding: "utf8" });
  const write = (name: string, content: string) =>
    writeFileSync(join(repoPath, name), content);
  git("init", "-q");
  return { repoPath, git, write };
}

describe("Node prepareCommit", () => {
  test("只读部分暂存的内容，审查与生成共用索引版本，工作区和索引保持原样", async () => {
    const { repoPath, git, write } = fixture();
    const path = "草稿 [1].md";
    write(path, "staged version\n");
    git("add", ".");
    write(path, "worktree version\n");
    write("untracked.txt", "private");
    const before = git("ls-files", "-s");
    vi.mocked(reviewNewFiles).mockResolvedValue(passed);
    vi.mocked(generateCommitMessageBatched).mockResolvedValue(draft);
    const result = await prepareCommit({ repoPath, config, review: true });
    expect(result).toMatchObject({
      status: "ready",
      ...draft,
      review: passed,
      files: [{ path, status: "added" }],
    });
    expect(result?.input.diff).toContain("+staged version");
    expect(result?.input.diff).not.toContain("worktree version");
    expect(reviewNewFiles).toHaveBeenCalledWith(
      [{ path, content: "staged version\n" }],
      config,
    );
    expect(generateCommitMessageBatched).toHaveBeenCalledWith(
      result?.input,
      config,
    );
    expect(git("ls-files", "-s")).toBe(before);
    expect(git("diff")).toContain("+worktree version");
    expect(git("rev-list", "--all")).toBe("");
  });

  test("只传目录即可本地起草，批量 JSON 与图片只列一次，项目配置仍有补丁", async () => {
    const { repoPath, git, write } = fixture();
    mkdirSync(join(repoPath, "Assets"));
    for (let i = 0; i < 20; i++)
      write(`Assets/${i}.json`, '{"payload":"large"}');
    write("Assets/icon.svg", "<svg/>");
    write("package.json", '{"version":"2.0.0"}');
    git("add", ".");
    const result = await prepareCommit({ repoPath });
    expect(result?.message).toBeTruthy();
    expect(result?.files).toHaveLength(22);
    expect(result?.input.diff.match(/新增 Assets\//g)).toHaveLength(20);
    expect(result?.input.diff).not.toMatch(/payload|icon.svg/);
    expect(result?.input.diff).toContain("2.0.0");
    expect(result?.input.imageChanges).toEqual([
      { path: "Assets/icon.svg", status: "added" },
    ]);
    expect(generateCommitMessageBatched).not.toHaveBeenCalled();
    expect(reviewNewFiles).not.toHaveBeenCalled();
  });

  test("未暂存时返回 null，错误目录单独报错", async () => {
    const { repoPath, write } = fixture();
    write("a.md", "untracked");
    expect(await prepareCommit({ repoPath, config })).toBeNull();
    expect(generateCommitMessageBatched).not.toHaveBeenCalled();
    await expect(
      prepareCommit({ repoPath: join(repoPath, "missing") }),
    ).rejects.toMatchObject({ code: "NOT_GIT_REPO" });
  });
});

function bridge() {
  const raw =
    ":100644 100644 1111111 2222222 M\0config.json\0:000000 100644 0000000 3333333 A\0a.md\0";
  return {
    readRaw: vi.fn(async () => raw),
    readNumstat: vi.fn(async () => "1\t1\tconfig.json\0" + "2\t0\ta.md\0"),
    readPatch: vi.fn(async () => "+patch"),
    readFile: vi.fn(async () => "index content"),
  } satisfies StagedReader;
}

describe("WebView prepareCommit", () => {
  const repoPath = "/project";
  test("指定修改文件送审，审查否决时返回可疑路径且不再请求生成", async () => {
    const reader = bridge();
    const review = {
      shouldCommit: false,
      suspiciousFiles: ["config.json"],
      reason: "含凭据",
    };
    vi.mocked(reviewNewFiles).mockResolvedValue(review);
    const result = await preview({
      repoPath,
      reader,
      config,
      review: ["config.json"],
    });
    expect(reader.readFile).toHaveBeenCalledExactlyOnceWith(
      repoPath,
      "config.json",
    );
    expect(result).toMatchObject({
      status: "needs_review",
      review,
      message: null,
      batchCount: 0,
    });
    expect(generateCommitMessageBatched).not.toHaveBeenCalled();
  });

  test("无密钥、无索引读取能力或错误路径都不能当作审查通过", async () => {
    const reader = bridge();
    await expect(
      preview({ repoPath, reader, review: true }),
    ).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    await expect(
      preview({ repoPath, reader, config, review: ["../other"] }),
    ).rejects.toMatchObject({ code: "GIT_FAILED" });
    await expect(
      preview({
        repoPath,
        reader: { ...reader, readFile: undefined },
        config,
        review: true,
      }),
    ).rejects.toMatchObject({ code: "GIT_FAILED" });
    expect(reader.readFile).not.toHaveBeenCalled();
    expect(generateCommitMessageBatched).not.toHaveBeenCalled();
  });

  test("只给宿主传需要的字面路径，保留重命名两端，省略整批 JSON 与图片补丁", async () => {
    const reader = bridge();
    const resources = Array.from({ length: 20 }, (_, i) => `res/${i}.json`);
    reader.readRaw.mockResolvedValue(
      resources.map((path) => `:100644 100644 111 222 M\0${path}\0`).join("") +
        ":100644 100644 111 111 R100\0old.ts\0[*].ts\0:000000 100644 000 333 A\0icon.png\0",
    );
    reader.readNumstat.mockResolvedValue(
      resources.map((path) => `1\t1\t${path}\0`).join("") +
        "0\t0\t\0old.ts\0[*].ts\0-\t-\ticon.png\0",
    );
    const result = await preview({ repoPath, reader });
    expect(reader.readPatch).toHaveBeenCalledExactlyOnceWith(repoPath, [
      "old.ts",
      "[*].ts",
    ]);
    expect(reader.readFile).not.toHaveBeenCalled();
    expect(result?.input.diff).toContain("修改 res/0.json");
    expect(result?.input.imageChanges).toEqual([
      { path: "icon.png", status: "added" },
    ]);
  });

  test("仅有图片时跳过补丁读取，仍然生成", async () => {
    const reader = bridge();
    reader.readRaw.mockResolvedValue(":000000 100644 000 333 A\0icon.png\0");
    reader.readNumstat.mockResolvedValue("-\t-\ticon.png\0");
    vi.mocked(generateCommitMessageBatched).mockResolvedValue(draft);
    const result = await preview({ repoPath, reader, config });
    expect(reader.readPatch).not.toHaveBeenCalled();
    expect(result?.input.diff).toBe("");
    expect(generateCommitMessageBatched).toHaveBeenCalledWith(
      { diff: "", imageChanges: [{ path: "icon.png", status: "added" }] },
      config,
    );
  });

  test("清单不完整、IPC 失败或同路径重新暂存时停止发送", async () => {
    const reader = bridge();
    const request = { repoPath, reader, config };
    reader.readNumstat.mockResolvedValueOnce("1\t1\tconfig.json\0");
    await expect(preview(request)).rejects.toMatchObject({
      code: "GIT_FAILED",
    });
    reader.readPatch.mockRejectedValueOnce(new Error("读取失败"));
    await expect(preview(request)).rejects.toMatchObject({
      code: "GIT_FAILED",
      message: "读取失败",
    });
    const raw = await reader.readRaw();
    reader.readRaw
      .mockResolvedValueOnce(raw)
      .mockResolvedValueOnce(raw.replace("2222222", "4444444"));
    await expect(preview(request)).rejects.toMatchObject({
      code: "GIT_FAILED",
    });
    expect(generateCommitMessageBatched).not.toHaveBeenCalled();
  });
});
