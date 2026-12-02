import { ExtensionContext, Uri, workspace } from 'vscode';
import { AuthorFollowupStore } from './authorFollowupStore';
export let authorFollowup: AuthorFollowupStore;
export async function initializeAuthorFollowup(context: ExtensionContext) {
  const file = Uri.joinPath(context.globalStorageUri, 'author-followup-v1.json');
  authorFollowup = new AuthorFollowupStore(async () => {
    const bytes = await workspace.fs.readFile(file); if (bytes.length > 32 * 1024 * 1024) throw new Error('后续验证文件过大');
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  }, async data => {
    await workspace.fs.createDirectory(context.globalStorageUri);
    const temp = Uri.joinPath(context.globalStorageUri, 'author-followup-v1.json.tmp');
    await workspace.fs.writeFile(temp, Buffer.from(JSON.stringify(data), 'utf8')); await workspace.fs.rename(temp, file, { overwrite: true });
  });
  await authorFollowup.initialize(); context.subscriptions.push(authorFollowup);
}
