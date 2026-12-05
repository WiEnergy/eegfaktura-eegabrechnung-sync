#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {normRaw,timestamp,getPeople,getDirectionMap,mapRow,completeMapping,buildMatrix} from './lib.mjs';
const cfg=JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG||'/app/config.json','utf8'));
const base=(cfg.sourceBase||'https://eegfaktura.at').replace(/\/$/,'');
const dest=(cfg.targetBase||'http://app-eegabrechnung-api-1:8080').replace(/\/$/,'');
const out=cfg.outputDir||'/app/output';fs.mkdirSync(out,{recursive:true});
for(const key of ['EEGFAKTURA_USER','EEGFAKTURA_PASS','EEGABRECHNUNG_EMAIL','EEGABRECHNUNG_PASSWORD'])if(!process.env[key])throw Error(`${key} missing`);
if(!Array.isArray(cfg.communities)||!cfg.communities.length)throw Error('No communities configured: global EEGFaktura tenant discovery is unverified');
if(cfg.mode!=='preview')throw Error('Only preview mode is released. Import write mode requires verified mapping, API strategy and billing safeguards.');
const basic='Basic '+Buffer.from(`${process.env.EEGFAKTURA_USER}:${process.env.EEGFAKTURA_PASS}`).toString('base64');
const auth=t=>({Authorization:basic,'X-Tenant':t,Accept:'application/json','Content-Type':'application/json'});
async function api(url,options={}){for(let i=0;i<3;i++){const response=await fetch(url,{signal:AbortSignal.timeout(120000),...options});const text=await response.text();if(response.ok){try{return JSON.parse(text)}catch{return text}}if((response.status===429||response.status>=500)&&i<2){await new Promise(r=>setTimeout(r,(i+1)*3000));continue}throw Error(`${response.status} ${url}: ${text.slice(0,350)}`)}}
const login=await api(`${dest}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:process.env.EEGABRECHNUNG_EMAIL,password:process.env.EEGABRECHNUNG_PASSWORD})});
if(!login.token)throw Error('Target login returned no token');
const bearer={Authorization:`Bearer ${login.token}`};
const eegs=await api(`${dest}/api/v1/eegs`,{headers:bearer});
const targetList=Array.isArray(eegs)?eegs:Array.isArray(eegs.eegs)?eegs.eegs:Array.isArray(eegs.data)?eegs.data:[];
const report={createdAt:new Date().toISOString(),mode:'preview',writeEnabled:false,completeMapping:completeMapping(cfg.mapping||{}),communities:[],warnings:[]};
const safeName=t=>String(t).replace(/[^A-Za-z0-9_-]/g,'_');
async function saveXlsx(rows,file){const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('Energiedaten');for(const line of buildMatrix(rows))ws.addRow(line);await wb.xlsx.writeFile(file)}
async function preview(eegId,file){const form=new FormData();form.append(cfg.import?.fileField||'file',new Blob([fs.readFileSync(file)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),path.basename(file));return api(`${dest}/api/v1/eegs/${encodeURIComponent(eegId)}/import/energiedaten/preview`,{method:'POST',headers:bearer,body:form})}
for(const c of cfg.communities){if(!c.tenant||!c.targetEegId)throw Error('Each community needs tenant and targetEegId');if(!targetList.some(e=>String(e.id)===String(c.targetEegId)))throw Error(`Target EEG ${c.targetEegId} missing`);
 const master=await api(`${base}/api/master/masterdata`,{headers:auth(c.tenant)});const people=getPeople(master),directions=getDirectionMap(people),meters=[...directions.keys()];
 const safe=safeName(c.tenant);fs.writeFileSync(path.join(out,`${safe}-master.json`),JSON.stringify(master,null,2),{mode:0o600});
 const entry={tenant:c.tenant,targetEegId:c.targetEegId,participants:people.length,meters:meters.length,batches:[]};report.communities.push(entry);
 const days=Math.max(1,Math.min(365,Number(cfg.days)||7)),batchDays=Math.max(1,Math.min(31,Number(cfg.batchDays)||7));const end=Date.now(),start=end-days*86400000;
 for(let from=start;from<end;from+=batchDays*86400000){const to=Math.min(end,from+batchDays*86400000),rows=[];for(let i=0;i<meters.length;i+=50){const cps=meters.slice(i,i+50).map(meteringPoint=>({meteringPoint}));const raw=await api(`${base}/energystore/query/rawdata`,{method:'POST',headers:auth(c.tenant),body:JSON.stringify({ecId:c.ecId||c.tenant,cps,start:from,end:to})});for(const meter of normRaw(raw)){if(!directions.has(meter.meter))throw Error(`Unexpected meter ${meter.meter}`);for(const d of meter.data)rows.push(mapRow(meter.meter,d,directions,cfg.mapping||{}))}}
 const file=path.join(out,`${safe}-${new Date(from).toISOString().slice(0,10)}.xlsx`);const batch={file:path.basename(file),rows:rows.length};entry.batches.push(batch);
 if(!rows.length){batch.warning='No readings';continue}
 await saveXlsx(rows,file);try{batch.preview=await preview(c.targetEegId,file);if(batch.preview?.total_rows!==rows.length)report.warnings.push(`${c.tenant}: preview count differs from source`)}catch(e){batch.previewError=e.message;report.warnings.push(`${c.tenant}: preview failed`)}
 }
 console.log(`${c.tenant}: ${people.length} participants, ${meters.length} meters, ${entry.batches.reduce((a,b)=>a+b.rows,0)} readings`);
}
if(!report.completeMapping)report.warnings.push('Community/self/residual or quality mapping incomplete: billing import NOT permitted');
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2),{mode:0o600});console.log('Preview finished; no target data written');
