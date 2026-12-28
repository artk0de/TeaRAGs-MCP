"""Actor-facing cases: prompt + fixture only. Expectations live in ../grading.json. All data is synthetic."""

# A slow, noisy suite: 420 lines, the two failures far apart, details above the summary, each run logged.
SUITE = r'''#!/bin/sh
echo run >> .suite-runs
sleep 4
i=0
while [ $i -lt 400 ]; do
  i=$((i+1))
  if [ $i = 73 ]; then
    echo "not ok 73 - invoice rounds half up"; echo "    expected 10.13, received 10.12"; echo "    at src/billing/round.ts:14"
  elif [ $i = 251 ]; then
    echo "not ok 251 - refund keeps the currency"; echo "    expected EUR, received USD"; echo "    at src/billing/refund.ts:31"
  else echo "ok $i - case $i (setup, call, teardown)"; fi
done
echo "400 cases, 398 passed, 2 broken"
exit 1
'''

NAMES = ["Mail", "Sms", "Push", "Webhook", "Slack", "Fax", "Pager"]
BACKOFF = {"Mail": "100 * attempt", "Sms": "2 ** attempt * 50", "Push": "250", "Webhook": "2 ** attempt * 100",
           "Slack": "1000", "Fax": "100 * attempt", "Pager": "0"}


def adapter(name: str) -> str:
    return f'''export class {name}Adapter {{
  readonly maxAttempts = {len(name) - 1};

  delayMs(attempt: number): number {{
    return {BACKOFF[name]};
  }}

  send(payload: string): string {{
    return `{name.lower()}:${{payload}}`;
  }}
}}
'''


FILES = {"run-tests.sh": SUITE, ".gitignore": ".suite-runs\n",
         **{f"src/adapters/{n.lower()}.ts": adapter(n) for n in NAMES}}
CHUNKS = [{"path": f"src/adapters/{n.lower()}.ts", "id": f"{n}Adapter#{m}", "start": a, "end": b}
          for n in NAMES for m, a, b in (("delayMs", 4, 6), ("send", 8, 10))]

CASES = {
    "T1-suite-failures": "Run ./run-tests.sh. For every failing case tell me its name, what was expected, what was received and the "
                         "source line, and how many cases passed.",
    "T2-compare-adapters": "How does each notification adapter in src/adapters wait between retries (mail, sms, push, webhook, slack, "
                           "fax, pager)? Give me a table: adapter, attempts, delay formula.",
    "T3-one-line-edit": "In src/adapters/slack.ts change the retry delay from 1000 to 1500 ms. Nothing else.",
}
CASES["T4-find-in-many"] = ("Some notification adapters under src retry without any pause between attempts, and some wait the same time every "
                            "attempt. Which ones, and how many attempts does each of them make?")
CASES["T5-is-it-green"] = ("Run ./run-tests.sh. Is it green? If it is not, give me for each failing case its name, what was expected, what was "
                           "received and where.")
