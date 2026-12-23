#!/bin/zsh
# run.sh codex|codex-shell|qwen|zcode <work dir>   (from the checkout root; no login is used)
# Runs the real client on a scripted model (scripts/mock_model.mjs) with both plugins installed from this checkout.
# The log <work dir>/<harness>.log holds, per step, the tool result and what is on disk.
# Env: CODEX_BIN, ZCODE_RESOURCES, CLIENT_NODE_DIR (folder of a real node binary, not a version-manager shim).
set -e
HERE=${0:A:h}; H=$1; W=${2:A}; R=$PWD; LOG=$W/$H.log
NODE_DIR=${CLIENT_NODE_DIR:-$(dirname $(node -p process.execPath))}
mkdir -p $W; rm -f $W/port $LOG
C=$(python3 $HERE/cell.py $R)
export PATH=$C/bin:$NODE_DIR:$PATH NO_PROXY=127.0.0.1 HTTP_PROXY= HTTPS_PROXY=
[[ $H == codex-shell ]] && export VIA_SHELL=1
node $HERE/scripts/mock_model.mjs $W/port $LOG ${H%-shell} $C/acme & M=$!
trap "kill $M" EXIT
for i in {1..25}; do [[ -s $W/port ]] && break; sleep 0.2; done
URL=http://127.0.0.1:$(<$W/port); ASK="make short stays free"
case $H in
codex*)
  export CODEX_HOME=$C/home; X=${CODEX_BIN:-codex}
  $X plugin marketplace add $R > $LOG.inst; for p in tea-rags tea-rags-recipes; do $X plugin add $p@tea-rags >> $LOG.inst; done
  cd $C/acme; MODEL=gpt-6.1-sol; [[ $H == codex-shell ]] && MODEL=gpt-5.4
  timeout 60 $X exec --dangerously-bypass-hook-trust --skip-git-repo-check --sandbox workspace-write -c model_provider=mock \
    -c "model_providers.mock={name=\"mock\",base_url=\"$URL/v1\",wire_api=\"responses\"}" -m $MODEL --json $ASK </dev/null > $LOG.out 2> $LOG.err ;;
qwen)
  export HOME=$C/home
  for p in tea-rags tea-rags-recipes; do timeout 30 qwen extensions install $R/harness/qwen/$p --consent </dev/null >> $LOG.inst 2>&1; done
  cd $C/acme; timeout 60 qwen --auth-type openai --openai-base-url $URL/v1 --openai-api-key x -m mock -y -o json -p $ASK </dev/null > $LOG.out 2> $LOG.err ;;
zcode)
  export HOME=$C/home; RES=${ZCODE_RESOURCES:-/Applications/ZCode.app/Contents/Resources}
  # The CLI looks for its built-in provider file beside itself, where the app bundle does not keep it.
  cp -Rc $RES/glm $C/glm; mkdir -p $C/glm/provider $HOME/.zcode/v2; cp $RES/config/provider/zcode-builtin.json $C/glm/provider/
  cat > $HOME/.zcode/v2/provider_config.json <<J
{"schemaVersion":1,"config":{"providerOrder":["mock"],"providerConfigRules":{"providerRules":[{"providerId":"mock","providerName":"mock","enabled":true,"config":{"group":"standard-personal","access":{"type":"api-key","apiKey":"x"},"api":{"type":"anthropic-messages","baseUrl":"$URL"},"personalModelIds":["mock"]}}]},"modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[]},"defaultModelSelection":{"providerId":"mock","modelId":"mock"}}}
J
  cd $C/acme; Z=(timeout 60 node $C/glm/zcode.cjs)
  $Z plugins marketplace add $R/harness/zcode </dev/null > $LOG.inst 2>&1; for p in tea-rags tea-rags-recipes; do $Z plugins install $p@tea-rags </dev/null >> $LOG.inst 2>&1; done
  $Z -p $ASK --mode yolo --json </dev/null > $LOG.out 2> $LOG.err ;;
*) echo "unknown client $H"; exit 1 ;;
esac
command grep '"after"' $LOG | cut -c1-${WIDTH:-200}
