import re,json,sys
txt=open(sys.argv[1]).read().splitlines()
CL={'C.N. Terrassa':'terrassa','C.N. Sabadell':'sabadell','C.N. Sant Andreu':'santandreu','Real Canoe N.C.':'canoe','Club Deportivo Nados Castellon':'nados','C.D. Gredos San Diego':'gsd','C.E. Mediterrani':'mediterrani','C.N. Santa Olaya':'santaolaya','C.D. El Valle':'elvalle','C.N. Barcelona':'barcelona','C.N. Ferca-San Jose':'ferca'}
def T(s):
  if s in('NT',''):return None
  m=re.match(r'(?:(\d+):)?(\d+\.\d+)',s); return (int(m.group(1) or 0)*60+float(m.group(2)))
sw=[];rel=[];cur=None;unk=set()
evre=re.compile(r'(\d+m [A-Za-zé]+|Reservas) \((\d+)\)\s+(NT|[\d:.]+)(?:\s+(25m|50m))?')
for L in txt:
  m=re.match(r'^(\S.*?,\s.*?)\s{2,}([MF])\s+(.+?)\s{2,}(.*)$',L)
  if m and evre.search(m.group(4)):
    name,g,club,rest=m.groups(); c=CL.get(club.strip()); 
    if not c: unk.add(club)
    cur={'n':name.strip(),'g':g,'c':c,'ev':{}}; sw.append(cur); L=rest
  r=re.match(r'^(\S.*?)\s{2,}\d{5}\s+4 x (\d+)m (Libre|Estilos) \((\d+)\)\s+(Masc|Fem)\.\s+\S+\s+(NT|[\d:.]+)',L)
  if r:
    c=CL.get(r.group(1).strip()); rel.append({'c':c,'n':int(r.group(4)),'g':'M' if r.group(5)=='Masc' else 'F','t':T(r.group(6))}); cur=None; continue
  e=evre.search(L)
  if e and cur:
    n=int(e.group(2)); 
    if e.group(1)!='Reservas': cur['ev'][n]=[T(e.group(3)),e.group(4)]
    else: cur['res']=True
json.dump({'sw':sw,'rel':rel},open(sys.argv[2],'w'),ensure_ascii=False)
print(len(sw),len(rel),unk)
from collections import Counter
print(Counter((s['c'],s['g']) for s in sw))
print([s for s in sw if s['c']=='santaolaya'])
