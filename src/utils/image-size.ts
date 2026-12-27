/** Real pixel size of an image under /public, read at build time (Open Graph width/height of a cover). */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

/** `/images/news/x.png` → its size; undefined for a file that is not in /public (another site, a generated card). */
export async function publicImageSize(publicPath: string): Promise<{ width: number; height: number } | undefined> {
  if (!publicPath.startsWith('/')) return undefined;
  const file = path.join(process.cwd(), 'public', decodeURI(publicPath.split(/[?#]/)[0]));
  if (!fs.existsSync(file)) return undefined;
  const { width, height } = await sharp(file).metadata();
  return width && height ? { width, height } : undefined;
}
