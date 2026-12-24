"""Extract the brief's HTML from a session transcript and write Markdown (same rules as its Copy button, plus chart data)."""
import json,sys,re
from html.parser import HTMLParser
src,html_out,md_out=sys.argv[1:4]
h=None
for l in open(src):
    if 'untrusted-document-7879f3d92215><!DOCTYPE' not in l: continue
    d=json.loads(l)
    def walk(x):
        global h
        if isinstance(x,str):
            m=re.search(r'<untrusted-document-7879f3d92215>(<!DOCTYPE html>.*?</html>)',x,re.S)
            if m and not h: h=m.group(1)
        elif isinstance(x,dict): [walk(v) for v in x.values()]
        elif isinstance(x,list): [walk(v) for v in x]
    walk(d)
    if h: break
open(html_out,'w').write(h+'\n')
class P(HTMLParser):
    def __init__(s): super().__init__(); s.out=[];s.buf=None;s.skip=0;s.pre=False;s.lists=[];s.cells=None;s.href=None;s.head=False;s.main=False
    def start(s): s.buf=''
    def handle_starttag(s,t,a):
        a=dict(a)
        if t=='main': s.main=True
        if not s.main: return
        if t in('nav','button','script'): s.skip+=1
        if s.skip: return
        if t in('h1','h2','h3','p'): s.start()
        elif t=='pre': s.start(); s.pre=True
        elif t in('ol','ul'): s.lists.append([t,0])
        elif t=='li': s.lists[-1][1]+=1; s.start()
        elif t=='thead': s.head=True
        elif t=='tr': s.cells=[]
        elif t in('td','th'): s.start()
        elif t=='code' and not s.pre and s.buf is not None: s.buf+='`'
        elif t=='b' and s.buf is not None: s.buf+='**'
        elif t=='a': s.href=a.get('href')
        elif t=='div' and a.get('id') in('bars','loop'): s.out.append('[[%s]]'%a['id'])
    def handle_endtag(s,t):
        if t=='main': s.main=False
        if t in('nav','button','script') and s.skip: s.skip-=1; return
        if s.skip or not s.main: return
        c=lambda:re.sub(r'\s+',' ',s.buf or '').strip()
        if t in('h1','h2','h3'): s.out.append('\n'+'#'*int(t[1])+' '+c()+'\n'); s.buf=None
        elif t=='p':
            if c(): s.out.append(c()+'\n')
            s.buf=None
        elif t=='pre': s.out.append('```\n'+s.buf+'\n```\n'); s.buf=None; s.pre=False
        elif t=='li': k,n=s.lists[-1]; s.out.append((f'{n}. ' if k=='ol' else '- ')+c()); s.buf=None
        elif t in('ol','ul'): s.lists.pop(); s.out.append('')
        elif t in('td','th'): s.cells.append(c()); s.buf=None
        elif t=='tr':
            s.out.append('| '+' | '.join(s.cells)+' |')
            if s.head: s.out.append('|'+' --- |'*len(s.cells))
        elif t=='thead': s.head=False
        elif t=='table': s.out.append('')
        elif t=='code' and not s.pre and s.buf is not None: s.buf+='`'
        elif t=='b' and s.buf is not None: s.buf+='**'
        elif t=='a':
            if s.href and s.href.startswith('http') and s.buf is not None: s.buf+=f' ({s.href})'
            s.href=None
    def handle_data(s,d):
        if s.buf is not None and not s.skip: s.buf+=d
p=P(); p.feed(h); md='\n'.join(p.out)
m=dict(re.findall(r'\["([\w ]+)",([\d.]+)',h.split('const m=')[1].split(';')[0]))
md=md.replace('[[bars]]','\n'.join(f'- {k}: {v}' for k,v in sorted(m.items(),key=lambda x:-float(x[1])))+'\n')
md=md.replace('[[loop]]','- JHarness today: 1.9\n- CPU limit: 30\n- QuickJS, native: 125\n- QuickJS in Go: 532\n- Bun: to be measured\n')
open(md_out,'w').write(re.sub(r'\n{3,}','\n\n',md).strip()+'\n')
