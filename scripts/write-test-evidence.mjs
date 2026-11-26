import {execFileSync} from 'node:child_process';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..'),destination=process.argv[3]??path.join(root,'test-artifacts/reports/source-manifest.json');
const command=process.argv[2];
if(!['capture','verify'].includes(command))throw new Error('Expected capture or verify');
const deleted=new Set(execFileSync('git',['ls-files','--deleted','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean));
const paths=[...new Set(execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean))]
  .filter(name=>!deleted.has(name)&&/^(src\/|tests\/|scripts\/|package(?:-lock)?\.json$|global\.json$|PeerDrop\.slnx$|Directory\.(?:Build|Packages)\.(?:props|targets)$|NuGet\.config$|\.editorconfig$|\.git(?:ignore|attributes)$|Dockerfile$|\.dockerignore$|compose(?:\.https)?\.yaml$)/i.test(name)&&!/(^|\/)(node_modules|obj|bin|dist)(\/|$)/.test(name)).sort();
const inputs=[];for(const name of paths){const bytes=await readFile(path.join(root,name));inputs.push({path:name,sha256:createHash('sha256').update(bytes).digest('hex')});}
const sourceTreeSha256=createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
if(command==='verify'){
  const previous=JSON.parse(await readFile(destination,'utf8'));if(previous.sourceTreeSha256!==sourceTreeSha256)throw new Error('Build/test inputs changed during the gate; results do not describe a stable source tree');
  previous.verifiedAt=new Date().toISOString();await writeFile(destination,JSON.stringify(previous,null,2)+'\n');
}else{
  await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,JSON.stringify({capturedAt:new Date().toISOString(),head:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),sourceTreeSha256,scope:'Build and test inputs; documentation, generated output and ignored toolchains are excluded',inputs},null,2)+'\n');
}
console.log(JSON.stringify({sourceTreeSha256,inputs:inputs.length,action:command}));
