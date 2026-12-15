---
title: Building and importing your own embedding GGUF
sidebar_position: 3.5
---

# Building and importing your own embedding GGUF

Managed llama-server pools download a catalog model or an Ollama registry
reference. When the model you want is only published as Hugging Face weights,
you convert it to GGUF yourself and register the file with
`tea-rags llama-server models add`. This guide covers the conversion with
llama.cpp and the import into TeaRAGs.

TeaRAGs pins llama.cpp build `b12032`. The conversion script
`convert_hf_to_gguf.py` is not part of the release binaries: take it from the
source tree at the matching tag, so the GGUF metadata it writes is one that the
pinned `llama-server` understands.

## Before you convert

- **Same weights, same quantization.** Vectors in an existing index must come
  from the weights and quantization the index was built with. `f16` and `Q8_0`
  vectors differ. Changing the quantization means reindexing, and the model
  guard's canary detects a mismatch.
- **Supported architectures only.** An architecture that llama.cpp does not know
  fails at convert time. Do not patch the converter; pick another model or wait
  for upstream support.
- **Pooling.** An embedding model needs correct pooling metadata (`mean`, `cls`
  or `last`). The converter writes it for supported models; verify the result in
  the step below.

## 1. Prerequisites

```bash
git clone --branch b12032 --depth 1 https://github.com/ggml-org/llama.cpp
python3 -m venv .venv-llama
. .venv-llama/bin/activate
pip install -r llama.cpp/requirements.txt
```

The top-level `requirements.txt` includes the requirements files of the
conversion scripts. Python 3 and `git` are the only other tools you need.

## 2. Download the Hugging Face model

```bash
pip install -U "huggingface_hub[cli]"
huggingface-cli download <org/model> --local-dir ./hf-model
```

`git lfs clone` of the model repository works too. The directory must contain
the config, tokenizer and weight files.

## 3. Convert to GGUF

```bash
python llama.cpp/convert_hf_to_gguf.py ./hf-model \
  --outfile ./<name>-f16.gguf --outtype f16
```

`--outtype` accepts `f32`, `f16`, `bf16`, `q8_0`, `tq1_0`, `tq2_0` and `auto`
(default). `--use-temp-file` helps when the process is killed for lack of
memory.

## 4. Quantize (optional)

```bash
llama-quantize ./<name>-f16.gguf ./<name>-Q8_0.gguf Q8_0
```

Small embedding models usually stay at `f16` or `Q8_0`. `llama-quantize` is
built from the same source tree (see `docs/build.md` upstream). Whether the
release archive for your platform ships it depends on the build, so check
`ls <release dir>` before relying on it. For a plain `Q8_0` result you can also
convert with `--outtype q8_0` and skip this step.

## 5. Verify the GGUF

Run the file with embeddings on and the pooling the model needs:

```bash
llama-server -m ./<name>-f16.gguf --embedding --pooling <mean|cls|last> --port 9931
```

`--pooling` takes `none`, `mean`, `cls`, `last` or `rank`; without it the
model's own default from the GGUF metadata is used. Then check the vector
length:

```bash
curl -s http://127.0.0.1:9931/v1/embeddings \
  -H 'Content-Type: application/json' \
  -d '{"input": "hello world", "model": "x"}' \
  | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["data"][0]["embedding"]))'
```

The length must equal the model's embedding dimension. `/props` reports the
context size in `default_generation_settings.n_ctx`. Whether `/props` also
reports `n_embd` depends on the llama.cpp version: on `b12032` the embedding
size shows up under `meta.n_embd` in `/v1/models`, not in `/props`.

## 6. Import into TeaRAGs

```bash
tea-rags llama-server models add <reference> ./<name>-f16.gguf
tea-rags llama-server ensure --model <reference>
```

`<reference>` is the model reference the project uses as `EMBEDDING_MODEL`. The
identity is unchanged, so an existing index keeps working. Do not change
`EMBEDDING_MODEL`.

- By default the file is copied into `models/gguf/` in the data dir. `--link`
  hardlinks it instead.
- The GGUF header is validated; a file without a context length is rejected.
- The command prints `{ reference, path, sha256, bytes, window }`.
- A managed pool uses the local file before the catalog or the Ollama registry.
  For a catalog id with known dimensions, the served embedding size is checked
  after the pool starts.
- `tea-rags llama-server models list` shows the entry as `origin: "local"`.
  `models rm <reference>` removes it; it is refused while a pool serves the
  model or a project uses it.

See
[Model and autostart commands](./llama-server.md#model-and-autostart-commands)
for the rest of the `models` and `ensure` commands.

## Prompt for an AI coding agent

Fill in the inputs and give this to your agent:

```text
Build an embedding-model GGUF and import it into tea-rags.

Inputs:
- HF_MODEL: <org/model>
- QUANTIZATION: <f16 | Q8_0>
- EXPECTED_DIMENSION: <number>
- TEA_RAGS_REFERENCE: <the project's EMBEDDING_MODEL value>
- POOLING: <mean | cls | last>

Steps:
1. git clone --branch b12032 --depth 1 https://github.com/ggml-org/llama.cpp
2. Create a Python venv and run pip install -r llama.cpp/requirements.txt.
3. huggingface-cli download HF_MODEL --local-dir ./hf-model
4. python llama.cpp/convert_hf_to_gguf.py ./hf-model
   --outfile ./model-f16.gguf --outtype f16
5. If QUANTIZATION is Q8_0: llama-quantize ./model-f16.gguf ./model-Q8_0.gguf Q8_0
   (or convert with --outtype q8_0).
6. Start llama-server -m <gguf> --embedding --pooling POOLING --port 9931,
   POST to /v1/embeddings with curl and check that the vector length equals
   EXPECTED_DIMENSION. Stop the server.
7. tea-rags llama-server models add TEA_RAGS_REFERENCE <gguf>
8. tea-rags llama-server ensure --model TEA_RAGS_REFERENCE

Rules:
- If the conversion fails, stop and report the error. Do not patch the converter.
- Never change EMBEDDING_MODEL.
- Report the sha256 printed by models add and the measured vector length.
```
