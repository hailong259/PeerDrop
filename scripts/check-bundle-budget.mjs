import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_MAIN_BUNDLE_BYTES = 350 * 1024;
const assetsDir = path.resolve(import.meta.dirname, '..', 'src', 'web', 'dist', 'assets');

const entries = await fs.readdir(assetsDir, { withFileTypes: true });
const mainBundles = entries.filter(
  entry => entry.isFile() && /^index-.*\.js$/i.test(entry.name)
);

if (mainBundles.length === 0) {
  console.error(`No main index bundle found in ${assetsDir}`);
  process.exit(1);
}

for (const bundle of mainBundles) {
  const fullPath = path.join(assetsDir, bundle.name);
  const stat = await fs.stat(fullPath);
  const kb = (stat.size / 1024).toFixed(2);
  console.log(`Bundle budget check: ${bundle.name} = ${kb} KB (limit 350.00 KB)`);
  if (stat.size > MAX_MAIN_BUNDLE_BYTES) {
    console.error(
      `Bundle ${bundle.name} (${stat.size} bytes) exceeds 350 KB limit (${MAX_MAIN_BUNDLE_BYTES} bytes).`
    );
    process.exit(1);
  }
}
