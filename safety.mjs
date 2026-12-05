import fs from 'node:fs';
import crypto from 'node:crypto';
export function validatePreview(preview,expected){
 if(!preview||typeof preview!=='object')throw Error('Preview missing');
 for(const key of ['total_rows','new_rows','identical_rows','conflict_rows','skipped_meters','skipped_transition'])if(!Number.isInteger(preview[key])||preview[key]<0)throw Error('Invalid preview field '+key);
 if(preview.total_rows!==expected)throw Error(`Preview count ${preview.total_rows} != source ${expected}`);
 if(preview.skipped_meters||preview.skipped_transition)throw Error('Preview skips rows; import blocked');
 if(preview.conflict_rows)throw Error('Existing readings conflict; import blocked');
 return true;
}
export function requireWriteGate(cfg,rows,preview){
 if(cfg.mode!=='import')throw Error('Import mode not enabled');
 if(process.env.SYNC_WRITE_CONFIRM!=='YES')throw Error('SYNC_WRITE_CONFIRM must be YES');
 if(cfg.write?.verifiedGoHandler!==true)throw Error('Go import handler not verified');
 if(cfg.write?.verifiedQualityMapping!==true)throw Error('Quality mapping not verified');
 if(cfg.write?.verifiedTimezone!==true)throw Error('Timezone/DST not verified');
 if(cfg.write?.verifiedGenerationMapping!==true)throw Error('Generation mapping not verified');
 if(cfg.write?.verifiedMemberReconciliation!==true)throw Error('Member reconciliation not verified');
 if(!cfg.write?.strategyField||!cfg.write?.strategyValue)throw Error('Exact multipart strategy fields required');
 if(rows.some(r=>!r.quality))throw Error('Unmapped quality in readings');
 if(rows.some(r=>r.direction==='GENERATION'&&r.residual===null))throw Error('Generation residual missing');
 validatePreview(preview,rows.length);
 return true;
}
export function fingerprint(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}
export function atomicJson(file,data){const temp=file+'.tmp';fs.writeFileSync(temp,JSON.stringify(data,null,2),{mode:0o600});fs.renameSync(temp,file)}
