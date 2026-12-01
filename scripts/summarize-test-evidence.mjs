import {readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
// This file is installed into scripts/ before the final source capture.
const reports=path.join(root,'test-artifacts/reports');
const json=async name=>JSON.parse(await readFile(path.join(reports,name),'utf8'));
const manifest=await json('source-manifest.json');if(!manifest.verifiedAt)throw new Error('Source inputs were not verified stable');
const counter=()=>({passed:0,failed:0,skipped:0,total:0});
const add=(counts,status)=>{counts.total++;counts[status==='passed'?'passed':status==='skipped'?'skipped':'failed']++;};
const classLayers=new Map();
for(const name of await readdir(path.join(root,'tests/PeerDrop.Server.Tests'))){
  if(!name.endsWith('.cs'))continue;const source=await readFile(path.join(root,'tests/PeerDrop.Server.Tests',name),'utf8');
  for(const match of source.matchAll(/\[Trait\(\s*"Layer"\s*,\s*"(Unit|Integration|Harness)"\s*\)\][\s\S]*?public sealed (?:partial )?class (\w+)/g))classLayers.set(match[2],match[1]);
}
const server={Unit:counter(),Integration:counter(),Harness:counter()},trx=await readFile(path.join(reports,'server-All.trx'),'utf8');
for(const row of trx.matchAll(/<UnitTestResult\b[^>]+>/g)){
  const fields=Object.fromEntries([...row[0].matchAll(/(\w+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
  const className=/^PeerDrop\.Server\.Tests\.(\w+)\./.exec(fields.testName)?.[1],layer=classLayers.get(className);if(!layer)throw new Error('Server result lacks a known Layer owner');
  add(server[layer],fields.outcome==='Passed'?'passed':fields.outcome==='NotExecuted'?'skipped':'failed');
}
const unit=await json('browser-unit.json');const browserUnit={passed:unit.numPassedTests,failed:unit.numFailedTests,skipped:unit.numPendingTests,total:unit.numTotalTests};
if(![browserUnit.passed,browserUnit.failed,browserUnit.skipped,browserUnit.total].every(Number.isInteger))throw new Error('Unit report counts are missing');
const profiles={},measurements=[];
const specs=suites=>suites.flatMap(s=>[...(s.specs??[]),...specs(s.suites??[])]);
for(const name of ['test-harness.json','test-integration.json','test-e2e.json','test-compat.json']){
  const report=await json(name);
  for(const spec of specs(report.suites))for(const test of spec.tests){
    const profile=profiles[test.projectName]??={...counter(),versions:[],source:name};
    if(test.results.length!==1)throw new Error('Acceptance disallows hidden retries');add(profile,test.results[0].status);
    for(const attachment of test.results[0].attachments??[]){
      if(!attachment.body||attachment.contentType!=='application/json')continue;
      const value=JSON.parse(Buffer.from(attachment.body,'base64').toString());
      if(attachment.name==='runtime-profile'&&value.version&&!profile.versions.includes(value.version))profile.versions.push(value.version);
      if(['native-export','export-profile','transfer-metrics','mvp-zero-byte-export','mvp-resume-export','mvp-offline-export'].includes(attachment.name))measurements.push({profile:test.projectName,name:attachment.name,value});
    }
  }
}
for(const name of ['chromium','chromium-mobile','webkit','webkit-mobile'])if(profiles[name]?.versions.length!==1)throw new Error('Missing or inconsistent runtime browser version: '+name);
const counts=[...Object.values(server),browserUnit,...Object.values(profiles)];
if(counts.some(c=>!c.total||c.failed||c.skipped||c.passed!==c.total))throw new Error('Acceptance requires passing nonempty suites with no skipped tests');
const summary={completedAt:new Date().toISOString(),sourceTreeSha256:manifest.sourceTreeSha256,head:manifest.head,startedAt:manifest.capturedAt,verifiedAt:manifest.verifiedAt,server,browserUnit,profiles,totalChecks:counts.reduce((n,c)=>n+c.total,0),measurements};
await writeFile(path.join(reports,'acceptance-summary.json'),JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify({totalChecks:summary.totalChecks,sourceTreeSha256:summary.sourceTreeSha256,failed:0,skipped:0}));
