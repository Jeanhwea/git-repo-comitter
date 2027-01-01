import { literalPathspec } from "@/infra/git/diff/build";
import { execGit } from "@/infra/git/executor";
import { isGitRepo } from "@/infra/git/repo";
import type { StagedReader } from "@/infra/git/staged-reader";
import { GrcError } from "@/shared/errors";

const DIFF = [
  "diff",
  "--cached",
  "--find-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
];

// 读取失败必须向调用方报错，不能将失败的 Git 命令解释成暂存区为空。
export const nodeStagedReader: StagedReader = {
  async readRaw(cwd) {
    if (!isGitRepo(cwd))
      throw new GrcError("指定目录不是 Git 仓库。", "NOT_GIT_REPO");
    return execGit([...DIFF, "--raw", "--no-abbrev", "-z", "--"], { cwd });
  },
  async readNumstat(cwd) {
    return execGit([...DIFF, "--numstat", "-z", "--"], { cwd });
  },
  async readPatch(cwd, paths) {
    return execGit([...DIFF, "--", ...paths.map(literalPathspec)], { cwd });
  },
  async readFile(cwd, path) {
    return execGit(["cat-file", "blob", `:0:${path}`], { cwd });
  },
};
