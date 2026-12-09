const esbuild = require('esbuild');
const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const options = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: !production,
  minify: production,
};
(async () => {
  if (watch) { const ctx = await esbuild.context(options); await ctx.watch(); console.log('watching...'); }
  else { await esbuild.build(options); console.log('built'); }
})().catch((e) => { console.error(e); process.exit(1); });
