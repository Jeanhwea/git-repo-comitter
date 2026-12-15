/**
 * 图片资源识别（I10）。
 *
 * 以扩展名为判据，不额外要求 isBinary：png / jpg 等是二进制，svg 本质是
 * 文本却常作为图片资源使用（见 I10 Q3），若叠加二进制标记会漏掉 svg。
 * 识别出的图片进入独立的「图片地址清单」，即使没有文本 hunk 也必须交给模型。
 */

/** 纳入图片清单的扩展名（小写，已含 svg）。 */
const IMAGE_EXTENSION_SET = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "avif",
]);

/**
 * 判断仓库相对路径是否指向图片资源。
 * @param path - 仓库相对路径。
 */
export function isImagePath(path: string): boolean {
  const dotIndex = path.lastIndexOf(".");
  if (dotIndex < 0) return false;
  return IMAGE_EXTENSION_SET.has(path.slice(dotIndex + 1).toLowerCase());
}
