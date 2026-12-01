import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export async function pathInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
// Include names and contents; never follow links in a backup or installed tree.
export async function treeVersion(path: string): Promise<string> {
  const hash = createHash('sha256');
  async function visit(current: string, relative: string) {
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error('Backup links are not supported');
    if (info.isDirectory()) {
      hash.update(JSON.stringify(['directory', relative]));
      for (const name of (await readdir(current)).sort())
        await visit(join(current, name), relative + '/' + name);
    } else if (info.isFile()) {
      hash.update(JSON.stringify(['file', relative, info.size]));
      hash.update(await readFile(current));
    } else throw new Error('Unsupported backup entry');
  }
  await visit(path, '');
  return hash.digest('hex');
}
