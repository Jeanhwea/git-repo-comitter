/**
 * 图片语义门禁回归测试（I10）。
 *
 * 「chore: 无实质变更」本身符合 Conventional Commits 结构，格式校验器拦不住，
 * 因此纯图片改动会带着这句文案进入 git commit。这里锁定：
 * 只要变更集含图片，兜底文案与无法定位图片的消息都必须被拒绝。
 */
import { describe, expect, test } from "vitest";

import {
  createImageAwareValidator,
  isNoSubstantialChange,
} from "@/domain/commit-message/image-guard";
import type { ImageChange } from "@/shared/commit-input";

const LOCATABLE =
  "feat(images): 更新首页横幅与站点标识\n\n- 修改 public/images/banner.png 首页横幅图";

describe("图片语义门禁", () => {
  test("仅有批量资源清单时拒绝无实质变更，普通代码字符串不触发", () => {
    const header = "=== 批量资源变更（仅显示文件名）===";
    const list = `${header}\n  - 修改 Assets/hero.json`;
    const validate = createImageAwareValidator([], list);
    expect(validate("chore: 无实质变更").valid).toBe(false);
    expect(validate("chore: 更新 hero.json 等角色资源").valid).toBe(true);
    const code = createImageAwareValidator([], `+const h = "${header}"`);
    expect(code("chore: 无实质变更").valid).toBe(true);
  });

  test("无图片改动时退化为纯格式校验", () => {
    const validate = createImageAwareValidator([]);
    expect(validate(LOCATABLE).valid).toBe(true);
    expect(validate("这不是合规的标题").valid).toBe(false);
  });

  test.each<ImageChange["status"]>(["added", "modified", "deleted", "renamed"])(
    "%s 图片改动都会拒绝无实质变更兜底",
    (status) => {
      const validate = createImageAwareValidator([
        { path: "public/images/banner.png", status },
      ]);
      const outcome = validate("chore: 无实质变更");
      expect(outcome.valid).toBe(false);
      expect(outcome.reason).toContain("[I10]");
    },
  );

  test("格式合规但无法定位图片的消息被拒绝", () => {
    const validate = createImageAwareValidator([
      { path: "public/images/banner.png", status: "modified" },
    ]);
    const outcome = validate("chore(assets): 更新资源文件");
    expect(outcome.valid).toBe(false);
    expect(outcome.reason).toContain("至少出现一张图片");
  });

  test("只写文件名也能定位到图片，校验通过", () => {
    const validate = createImageAwareValidator([
      { path: "public/images/banner.png", status: "modified" },
    ]);
    expect(validate("fix(images): 替换 banner.png").valid).toBe(true);
  });

  test("重命名图片只写旧文件名也算定位成功", () => {
    const validate = createImageAwareValidator([
      {
        path: "public/images/new-logo.png",
        status: "renamed",
        oldPath: "public/images/old-logo.png",
      },
    ]);
    expect(
      validate("refactor(images): 将 old-logo.png 更名为 new-logo.png").valid,
    ).toBe(true);
    // 新旧名称都不出现的重命名消息仍然被拒绝。
    expect(validate("refactor(images): 重命名站点标识").valid).toBe(false);
  });

  test("多图混合时任一地址被点出即通过", () => {
    const validate = createImageAwareValidator([
      { path: "public/images/banner.png", status: "modified" },
      { path: "docs/screenshots/intro.png", status: "added" },
    ]);
    expect(validate(LOCATABLE).valid).toBe(true);
  });

  test("兜底文案识别容忍首尾空白与全角冒号", () => {
    expect(isNoSubstantialChange("chore: 无实质变更")).toBe(true);
    expect(isNoSubstantialChange("  chore：无实质变更  ")).toBe(true);
    expect(isNoSubstantialChange(LOCATABLE)).toBe(false);
  });
});
