// Impacchetta le librerie npm in file ESM autonomi dentro /vendor (eseguire: npm run vendor)
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../vendor');
import { readFile, writeFile } from 'node:fs/promises';

// Trystero chiude un collegamento dopo soli 5 s di stato "disconnected": su Wi-Fi/hotspot di
// telefono capitano spesso brevi vuoti che si risolvono da soli. Portiamo l'attesa a 30 s, così
// il collegamento si riprende invece di dover rifare tutta la "presentazione" tramite internet.
const patchTrystero = {
  name: 'patch-trystero',
  setup(b) {
    b.onLoad({ filter: /@trystero-p2p[\\/]core[\\/]dist[\\/]peer\.mjs$/ }, async (args) => {
      const src = await readFile(args.path, 'utf8');
      const out = src.replace('const disconnectedCloseDelayMs = 5e3;', 'const disconnectedCloseDelayMs = 30e3;');
      if (out === src) throw new Error('patch Trystero non applicata: controllare la versione');
      return { contents: out, loader: 'js' };
    });
  },
};

for (const name of ['media', 'aac', 'p2p', 'qr']) {
  await build({
    plugins: name === 'p2p' ? [patchTrystero] : [],
    entryPoints: [path.join(here, 'vendor-entries', `${name}.js`)],
    // l'encoder AAC (WASM, ~1 MB) è un file separato caricato solo se il browser non sa codificare AAC
    external: name === 'aac' ? ['mediabunny'] : [],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['safari16', 'chrome110'],
    minify: true,
    legalComments: 'eof',
    outfile: path.join(out, `${name}.js`),
    logLevel: 'warning',
  });
  if (name === 'aac') {
    const f = path.join(out, 'aac.js');
    await writeFile(f, (await readFile(f, 'utf8')).replace(/(from\s*|import\s*)["']mediabunny["']/g, '$1"./media.js"'));
  }
  console.log('✔ vendor/' + name + '.js');
}
