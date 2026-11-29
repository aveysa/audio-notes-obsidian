import esbuild from 'esbuild';
import builtinModules from 'builtin-modules';

const production = process.argv[2] === 'production';

const context = await esbuild.context({
  entryPoints: ['main.ts'],
  bundle: true,
  external: ['obsidian', 'electron', ...builtinModules],
  format: 'cjs',
  charset: 'utf8', 
  target: 'es2018',
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js'
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
