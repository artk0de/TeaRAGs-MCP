import json,glob,os,re,subprocess
from concurrent.futures import ThreadPoolExecutor
P=os.environ['TEA_RAGS_CHECKOUT']; W=os.environ.get('RECIPES_TREE',P); B=W+'/.claude-plugin/.benchmarks/recipes/2026-12-27-on-review'
q=[]
for f in sorted(glob.glob(W+'/recipes/*/*.evals.json')):
    d=json.load(open(f))
    for c in d['cases']:
        files=sorted(set(re.findall(r"^((?:src|tests|plugins|harness|\.claude-plugin)/\S+)",c['prompt'],re.M)))
        q.append(dict(set='short',id=d['recipe']+'#'+c['id'],need=d['recipe'],applies=c['id']!='R3',files=[dict(relativePath=x,mode='create' if x+' (new file)' in c['prompt'] else 'edit') for x in files],text=c['prompt']))
for i in range(1,11):
    n=f'{i:02}'; t=open(f'{B}/cases/{n}.patch').read(); k=json.load(open(f'{B}/key/{n}.json'))
    fs=[]
    for part in re.split(r'^(?=diff --git )',t,flags=re.M):
        m=re.match(r'diff --git a/(\S+) b/(\S+)',part)
        if m: fs.append(dict(relativePath=m[2],mode='create' if '\nnew file mode' in part else 'edit'))
    q.append(dict(set='mr',id=n,need=k['rule'],applies=True,files=fs,text=t))
def desc(x):
    p="Describe this diff for a code reviewer. One line per distinct change, at most 12 lines, each line starts with `the diff adds`, `the diff changes`, `the diff removes` or similar and names what kind of code it is, in general words. No judgement, no other text.\n\n```diff\n"+x['text']+"\n```"
    env={k:v for k,v in os.environ.items() if not k.startswith(("CLAUDE","AI_AGENT"))}
    r=json.loads(subprocess.run(["claude","-p",p,"--model","sonnet","--setting-sources","project","--strict-mcp-config","--tools","","--output-format","json"],cwd="/private/tmp",env=env,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=300).stdout)
    x['lines']=[re.sub(r'^[-*\d. ]+','',l).strip() for l in r['result'].splitlines() if 'diff' in l]; x['cost']=r.get('total_cost_usd') or 0; return x
with ThreadPoolExecutor(8) as ex: q=list(ex.map(desc,q))
# size of the list on real merges
m=subprocess.run(['git','log','--merges','--format=%H','-60','main'],cwd=P,capture_output=True,text=True).stdout.split(); merges=[]
for h in m:
    o=[l.split('\t') for l in subprocess.run(['git','diff','--name-status','--no-renames',h+'^1',h],cwd=P,capture_output=True,text=True).stdout.splitlines()]
    merges.append([dict(relativePath=a[1],mode='create' if a[0]=='A' else 'edit') for a in o if a[0]!='D'])
json.dump(dict(queries=q,merges=[x for x in merges if x]),open('data.json','w'),ensure_ascii=False,indent=1)
print(len(q),'describe cost',round(sum(x['cost'] for x in q),3),[len(x['files']) for x in q if x['set']=='mr'],len(merges))
