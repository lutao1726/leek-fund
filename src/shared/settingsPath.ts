import * as path from 'path';

/**
 * 计算设置导出/导入文件的默认路径：优先第一个工作区目录，否则回退到用户下载目录。
 * 纯函数（不依赖 vscode / os），便于单测；调用方传入 workspaceFolders 与 homeDir。
 */
export function resolveSettingsPath(
  filename: string,
  workspaceFolders: ReadonlyArray<{ uri: { fsPath: string } }> | undefined,
  homeDir: string
): string {
  if (workspaceFolders && workspaceFolders.length > 0) {
    return path.join(workspaceFolders[0].uri.fsPath, filename);
  }
  return path.join(homeDir, 'Downloads', filename);
}
