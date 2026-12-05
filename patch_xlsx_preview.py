#!/usr/bin/env python3
"""Patch existing sync.mjs in place, with backup; dry-run preview layout only."""
from pathlib import Path
import sys
p=Path(sys.argv[1] if len(sys.argv)>1 else 'sync.mjs')
s=p.read_text()
start=s.index('async function workbook(')
end=s.index('async function upload(',start)
replacement=r'''async function workbook(rows,file){
  // EDA wide layout recognized by eegabrechnung's ParseEnergieDaten.
  // PREVIEW ONLY: community, self, residual and QOV mappings are not verified.
  const wb=new ExcelJS.Workbook();
  const ws=wb.addWorksheet('Energiedaten');
  const meters=[...new Set(rows.map(r=>r.meter))].sort();
  const types=new Map();
  for(const r of rows){
    if(!r.direction || !['GENERATION','CONSUMPTION'].includes(r.direction))
      throw Error(`Energierichtung fehlt oder ist unbekannt: ${r.meter}`);
    if(types.has(r.meter) && types.get(r.meter)!==r.direction)
      throw Error(`Widerspruechliche Richtung: ${r.meter}`);
    types.set(r.meter,r.direction);
  }
  ws.addRow(['meteringPoint',...meters]);
  ws.addRow(['meterCode',...meters.map(m=>types.get(m)==='GENERATION'
    ?'Gesamte gemeinschaftliche Erzeugung':'Gesamtverbrauch')]);
  ws.addRow(['direction',...meters.map(m=>types.get(m))]);
  const byTs=new Map();
  for(const r of rows){
    let values=byTs.get(r.ts);
    if(!values){values=new Map();byTs.set(r.ts,values)}
    if(values.has(r.meter))throw Error(`Doppelter Wert ${r.meter} ${r.ts}`);
    values.set(r.meter,r.value);
  }
  for(const ts of [...byTs.keys()].sort()){
    // The Go parser uses time.Parse without timezone. This writes UTC wall time.
    const label=ts.replace('T',' ').replace(/\.\d{3}Z$/,'');
    const values=byTs.get(ts);
    ws.addRow([label,...meters.map(m=>values.has(m)?values.get(m):null)]);
  }
  await wb.xlsx.writeFile(file);
}
'''
s=s[:start]+replacement+s[end:]
# Extract direction from masterdata. Do not silently guess unknown direction.
anchor="const safe=c.tenant.replace(/[^A-Za-z0-9_-]/g,'_');"
if anchor not in s: raise SystemExit('Expected safe tenant anchor not found; file unchanged')
s=s.replace(anchor,"const directions=new Map(people.flatMap(p=>(p.meters||[]).filter(m=>m.meteringPoint).map(m=>[String(m.meteringPoint).toUpperCase(),String(m.direction||'').toUpperCase()])));"+anchor,1)
old="rows.push({meter:meter.meter,ts:iso(d.ts),value:v,quality:cfg.quality||''})"
new="rows.push({meter:meter.meter,direction:directions.get(meter.meter),ts:iso(d.ts),value:v,quality:cfg.quality||''})"
if old not in s: raise SystemExit('Expected rows.push anchor not found; file unchanged')
s=s.replace(old,new,1)
# Prevent writes even if user mistakenly enables config.
s=s.replace("const write=cfg.allowWrites===true&&process.env.SYNC_WRITE_CONFIRM==='YES';","const write=false; // Preview-only patch; writing intentionally disabled")
if 'const write=false;' not in s: raise SystemExit('Write guard not found; file unchanged')
backup=p.with_suffix('.mjs.before-preview-patch')
if backup.exists(): raise SystemExit(f'Backup exists: {backup}; refusing to overwrite')
backup.write_text(p.read_text())
p.write_text(s)
print('Patched:',p,'Backup:',backup)
