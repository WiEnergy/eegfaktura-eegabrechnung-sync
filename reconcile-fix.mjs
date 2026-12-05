// Safe read-only member reconciliation for EEGFaktura -> eegabrechnung.
// Does not infer a match from names alone and never mutates records.
const normalizedKey = key => String(key).replace(/[^a-z0-9]/gi,'').toLowerCase();
const idKeys = new Set(['mitgliedsnummer','mitgliednummer','membernumber','memberno','membernr','participantnumber','number','externalid']);
const meterKeys = new Set(['meteringpoint','meteringpointid','meterid','meterpoint','zaehlpunkt','zaehlpunktnummer','zaehlpunktnr']);
const arrayKeys = new Set(['meters','meterpoints','meteringpoints','zaehlpunkte','meterpointslist']);
const str = value => value == null ? '' : String(value).trim().toUpperCase();
function fields(obj,keys){if(!obj||typeof obj!=='object')return [];return Object.entries(obj).filter(([k,v])=>keys.has(normalizedKey(k))&&v!=null&&typeof v!=='object').map(([,v])=>str(v)).filter(Boolean)}
function targetMeters(obj){const ids=new Set(fields(obj,meterKeys));for(const [k,v] of Object.entries(obj||{})){if(arrayKeys.has(normalizedKey(k))&&Array.isArray(v)){for(const x of v){if(typeof x==='string')ids.add(str(x));else for(const id of fields(x,meterKeys))ids.add(id)}}}return ids}
export function reconcile(people,targetResponse){
 const targets=Array.isArray(targetResponse)?targetResponse:Array.isArray(targetResponse?.members)?targetResponse.members:Array.isArray(targetResponse?.data)?targetResponse.data:[];
 const targetIndex=new Map(),meterIndex=new Map();
 targets.forEach((t,i)=>{for(const key of fields(t,idKeys)){const a=targetIndex.get(key)||[];a.push(i);targetIndex.set(key,a)}for(const meter of targetMeters(t)){const a=meterIndex.get(meter)||[];a.push(i);meterIndex.set(meter,a)}});
 const matches=[],unmatched=[],ambiguous=[];
 for(const p of people){const number=str(p.participantNumber);const sourceMeters=[...new Set((p.meters||[]).map(m=>str(m.meteringPoint)).filter(Boolean))];
  const byNumber=number?(targetIndex.get(number)||[]):[];
  const byMeter=[...new Set(sourceMeters.flatMap(m=>meterIndex.get(m)||[]))];
  let candidates=byNumber.length?byNumber:byMeter;
  // Conflicting identities are never auto-matched.
  if(byNumber.length===1&&byMeter.length&&byMeter.some(i=>i!==byNumber[0]))candidates=[...new Set([...byNumber,...byMeter])];
  const row={memberNo:number,meterCount:sourceMeters.length};
  if(candidates.length===1){matches.push({...row,targetId:targets[candidates[0]]?.id??null,method:byNumber.length?'memberNumber':'meteringPoint'})}
  else if(candidates.length>1)ambiguous.push({...row,candidateCount:candidates.length});
  else unmatched.push(row);
 }
 return {sourceCount:people.length,targetCount:targets.length,matched:matches.length,ambiguousCount:ambiguous.length,unmatchedCount:unmatched.length,matches,ambiguous,unmatched,notice:'Read-only; unmatched does not mean missing. No create/update/delete.'};
}
