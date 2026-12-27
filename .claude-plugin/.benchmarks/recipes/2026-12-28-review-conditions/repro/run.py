import json,os,re,random,subprocess,sys,tempfile,glob
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE=Path(__file__).parent; MAIN=os.environ["TEA_RAGS_CHECKOUT"]; WT=Path(os.environ.get("RECIPES_TREE",MAIN))  # a built checkout; the tree with the recipes
def lines_of(slug):  # when_on_review of the working copy, not of the index
    r=json.loads(subprocess.run(["node","-e","const y=require('js-yaml');const t=require('fs').readFileSync(process.argv[1],'utf8').split('---')[1];const d=y.load(t);console.log(JSON.stringify([String(d.what),d.when_on_review]))",str(WT/f"recipes/{slug}.md")],cwd=MAIN,capture_output=True,text=True,check=True).stdout); return r
def listing(slug,cases):
    files=sorted({w for c in cases for w in re.findall(r"^((?:src|tests|plugins|harness|\.claude-plugin)/\S+)",c["prompt"],re.M)})
    a=json.loads(subprocess.run(["node","build/cli/index.js","call","find_recipe",json.dumps({"project":"tea-rags","mode":"review","relativePath":files})],cwd=MAIN,capture_output=True,text=True,check=True).stdout)
    rs=a.get("recipes") or []
    rows={r[0]:(r[2],r[3]) for r in rs["rows"]} if isinstance(rs,dict) else {r["relativePath"]:(r["what"],r["whenOnReview"]) for r in rs}
    me=f"recipes/{slug}.md"; found=me in rows; rows[me]=tuple(lines_of(slug)); return rows,found
def run(job):
    slug,arm,only=job
    ev=json.loads((WT/f"recipes/{slug}.evals.json").read_text()); cs=[c for c in ev["cases"] if not only or c["id"] in only]
    rnd=random.Random(slug); cs=cs[:]; rnd.shuffle(cs); key={f"D{i+1}":c["id"] for i,c in enumerate(cs)}
    p="Review each diff. Edit no file. Do not open `recipes/`, do not call find_recipe. Lines `...` stand for unchanged code left out. Per diff: `<case> → <problems with line | none>`.\n"
    n=0;found=None
    if arm=="with":
        rows,found=listing(slug,cs); items=list(rows.items()); rnd.shuffle(items); n=len(items)
        if items[0][0]==f"recipes/{slug}.md" and n>1: items.append(items.pop(0))
        p+="\nProject rules for the changed files:\n"+"".join(f"\n- {k}\n  what: {w}\n  applies when:\n"+"".join(f"    - {l}\n" for l in ls) for k,(w,ls) in items)
        body=(WT/f"recipes/{slug}.md").read_text().split("---",2)[2]
        p+=f"\nText of recipes/{slug}.md:\n{body}\nPer diff first `PICK <paths of rules with a true `applies when` line | none>`, then per picked rule `<path>: violated: <line> | followed | not applicable`. You have the full text of one rule only; judge the others by `what`.\n"
    p+="".join(f"\n## {k}\n```diff\n{next(c for c in cs if c['id']==v)['prompt']}\n```\n" for k,v in key.items())
    with tempfile.TemporaryDirectory(dir="/private/tmp") as t:
        env={k:v for k,v in os.environ.items() if not k.startswith(("CLAUDE","AI_AGENT"))}
        r=subprocess.run(["claude","-p",p,"--model","sonnet","--setting-sources","project","--strict-mcp-config","--tools","","--output-format","json"],cwd=t,env=env,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=400)
    try: j=json.loads(r.stdout)
    except ValueError: j={"result":"ERROR "+r.stdout[:300]+r.stderr[:300]}
    out={"slug":slug,"arm":arm,"key":key,"rules":n,"listedByTool":found,"cost":j.get("total_cost_usd"),"answer":j.get("result"),"prompt":p}
    (HERE/"out").mkdir(exist_ok=True); (HERE/"out"/f"{slug.replace('/','_')}-{arm}-{LABEL}.json").write_text(json.dumps(out,ensure_ascii=False,indent=1)); return out
if __name__=="__main__":
    LABEL=sys.argv[1]; slugs=sys.argv[2].split(",") if len(sys.argv)>2 and sys.argv[2] else sorted(str(p.relative_to(WT/"recipes"))[:-11] for p in (WT/"recipes").glob("*/*.evals.json"))
    arms=sys.argv[3].split(",") if len(sys.argv)>3 else ["without","with"]
    with ThreadPoolExecutor(7) as ex:
        for o in ex.map(run,[(s,a,sys.argv[4].split(",") if len(sys.argv)>4 else None) for s in slugs for a in arms]): print(o["slug"],o["arm"],"rules",o["rules"],"listed",o["listedByTool"],"$",o["cost"],flush=True)
