#!/usr/bin/env python3
"""Replace the existing reconcile export with the tested implementation."""
from pathlib import Path
import sys
root=Path(sys.argv[1] if len(sys.argv)>1 else '.')
p=root/'lib.mjs'
if not p.exists(): raise SystemExit('lib.mjs fehlt; keine Datei verändert')
s=p.read_text()
marker='export function reconcile('
a=s.find(marker)
if a<0: raise SystemExit('reconcile() nicht gefunden; keine Datei verändert')
# Scanner counts braces while respecting strings, template strings, comments.
start=s.find('{',a)
if start<0: raise SystemExit('Funktionsrumpf nicht gefunden')
i=start; depth=0; quote=None; esc=False; line=False; block=False
while i<len(s):
 c=s[i]; nxt=s[i+1] if i+1<len(s) else ''
 if line:
  if c=='\n':line=False
 elif block:
  if c=='*' and nxt=='/':block=False;i+=1
 elif quote:
  if esc:esc=False
  elif c=='\\':esc=True
  elif c==quote:quote=None
 elif c=='/' and nxt=='/':line=True;i+=1
 elif c=='/' and nxt=='*':block=True;i+=1
 elif c in ('"',"'",'`'):quote=c
 elif c=='{':depth+=1
 elif c=='}':
  depth-=1
  if depth==0:break
 i+=1
if depth:raise SystemExit('Unvollständige Funktion; keine Datei verändert')
replacement=(Path(__file__).parent/'reconcile-fix.mjs').read_text().replace('export function reconcile(', 'export function reconcile(',1)
# Include helper functions at module top; replace old reconcile with new implementation.
backup=p.with_suffix('.mjs.before-reconcile')
if backup.exists():raise SystemExit('Sicherung existiert bereits; kein Überschreiben')
backup.write_text(s)
p.write_text(s[:a]+replacement+s[i+1:])
print('reconcile() integriert:',p,'Sicherung:',backup)
