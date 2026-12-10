// Validates manifest.yml with the schema bundled in the globally installed Forge CLI (no login needed).
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const cliRoot = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@forge', 'cli', 'package.json');
if (!fs.existsSync(cliRoot)) {
  console.log('Forge CLI not found at', cliRoot, '- run `forge lint` instead.');
  process.exit(0);
}
const require = createRequire(cliRoot);
const { validate, FullValidationProcessor } = require('@forge/manifest');
const result = await validate(process.cwd(), new FullValidationProcessor ? undefined : undefined).catch((e) => ({ thrown: String(e.stack || e) }));
console.log('success:', result.success, 'keys:', Object.keys(result).join(','));
for (const e of result.errors || []) console.log('ERROR', e.reference?.type || '', e.message);
for (const w of result.warnings || []) console.log('WARN ', w.message || JSON.stringify(w));
if (result.thrown) console.log(result.thrown);
