import { readFileSync, readdirSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const {version} = JSON.parse(readFileSync('tauri.conf.json'));
const tag = 'v' + version;
assert.equal(process.env.RELEASE_TAG, tag);
assert.match(process.env.RELEASE_COMMIT, /^[0-9a-f]{40}$/);
const files = readdirSync('artifacts',{recursive:true}).filter(f=>statSync(join('artifacts',f)).isFile());
const base = 'https://github.com/Xiao-Yang6666/TernDock/releases/download/' + tag + '/';
const out = 'published';
mkdirSync(out);
const manifest = { version, notes:'TernDock ' + version, pub_date:new Date().toISOString(), platforms:{} };
const select = suffix=>{
  const matches=files.filter(f=>f.endsWith(suffix));
  assert.equal(matches.length,1,'Expected exactly one ' + suffix + ', found ' + matches);
  return join('artifacts',matches[0]);
};
function bundle(suffix,name,platforms=[]) {
  const file=select(suffix);
  const asset = 'TernDock-' + version + '-' + name;
  assert.ok(statSync(file).size > 1000000,'Invalid bundle: '+asset);
  copyFileSync(file,join(out,asset));
  if (!platforms.length) return;
  const signature=readFileSync(file+'.sig','utf8').trim();
  assert.match(Buffer.from(signature,'base64').toString(),/^untrusted comment:/);
  writeFileSync(join(out,asset+'.sig'), signature+'\n');
  for(const platform of platforms) manifest.platforms[platform]={signature,url:base+asset};
}
bundle('-setup.exe','windows-x64-setup.exe',['windows-x86_64']);
bundle('.dmg','macos-universal.dmg');
bundle('.app.tar.gz','macos-universal.app.tar.gz',['darwin-aarch64','darwin-x86_64']);
bundle('.AppImage','linux-x64.AppImage',['linux-x86_64']);
bundle('.deb','linux-amd64.deb');
writeFileSync(join(out,'latest.json'),JSON.stringify(manifest,null,2)+'\n');
writeFileSync(join(out,'SOURCE.txt'),tag+' '+process.env.RELEASE_COMMIT+'\n');
const hashes = readdirSync(out).sort().map(file=>createHash('sha256').update(readFileSync(join(out,file))).digest('hex')+'  '+file);
writeFileSync(join(out,'SHA256SUMS'),hashes.join('\n')+'\n');
console.log(hashes.join('\n'));
