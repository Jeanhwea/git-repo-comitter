/**
 * 批量资源按后缀独立计数（F10）。Spine 等导出文件可能把全部内容写在一行，
 * 不能用 numstat 的行数衡量补丁大小。
 */
import type { ImageChange } from "@/shared/commit-input";

import { isImagePath } from "../changes/image";
import type { FileChange } from "../changes/types";

const BULK_RESOURCE_THRESHOLD = 20;
const GAME_RESOURCE =
  /^\.(?:atlas|skel|spine|fnt|tmx|anim|prefab|scene|unity|asset|meta|mat|spriteatlas|tscn|tres|gltf|obj|mtl|dae)$/;

// 通用数据格式只有在资源目录内才参与统计，保留配置目录和项目清单的差异。
const RESOURCE_DIR =
  /(?:^|\/)(?:assets?|resources?|res|arts?|spine|animations?|textures?|models?|static|public)\//i;
const CONFIG_PATH =
  /(?:^|\/)(?:configs?\/|settings\/|(?:package(?:-lock)?|[jt]sconfig(?:\.[^/]+)?|config|settings)\.json$)/i;

function resourceExtension(file: FileChange): string | undefined {
  if (file.status === "submodule") return;
  const ext = file.path.match(/\.[^./]+$/)?.[0].toLowerCase();
  if (!ext) return;
  if (isImagePath(file.path) || GAME_RESOURCE.test(ext)) return ext;
  if (
    (ext === ".json" || ext === ".plist") &&
    RESOURCE_DIR.test(file.path) &&
    !CONFIG_PATH.test(file.path)
  )
    return ext;
}

/**
 * 按变更后的路径归组，重命名只统计一次。保留文件对象以区分同后缀的普通文件。
 * @param files - 本次暂存区内的全部变更。
 */
export function bulkResourceGroups(
  files: FileChange[],
): Map<string, FileChange[]> {
  const groups = new Map<string, FileChange[]>();
  for (const file of files) {
    const ext = resourceExtension(file);
    if (!ext) continue;
    const group = groups.get(ext);
    if (group) group.push(file);
    else groups.set(ext, [file]);
  }
  for (const [ext, group] of groups) {
    if (group.length < BULK_RESOURCE_THRESHOLD) groups.delete(ext);
  }
  return groups;
}

// 沿用图片清单的四种操作。极少数以图片后缀命名的子模块仍按修改列出。
export function toResourceChange(file: FileChange): ImageChange {
  const { path, status, oldPath } = file;
  return {
    path,
    status: status === "submodule" ? "modified" : status,
    ...(oldPath !== undefined ? { oldPath } : {}),
  };
}
