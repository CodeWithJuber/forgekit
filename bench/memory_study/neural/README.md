# Rebuilding the pretrained vector cache

The frozen English sentence encoder is the INT8 ONNX export of all-MiniLM-L6-v2. The cache stores normalized 384-dimensional vectors for query and passage strings. Encoding each string independently, at batch size one, prevents dynamic quantization from depending on neighboring examples. Retrieval uses the same encoder for queries and passages. No examples or relevance labels are used to fit this model during the experiment.

Run these commands from the repository root using Python 3.11 or 3.12. Provide the JSON array of unique strings from the study's text export. The two cache filenames below are examples.

```sh
python3 -m venv .venv-memory
.venv-memory/bin/pip install -r bench/memory_study/neural/requirements.txt
.venv-memory/bin/python bench/memory_study/neural/encode.py \
  --input texts.json --output vectors.jsonl --model-dir .cache/memory-minilm --fetch
```

The first run can download the two model assets. Later runs check their digests and can run offline. Input order determines JSONL row order. Each key is the lowercase SHA-256 digest of the original string's UTF-8 bytes. The sentence embedding uses WordPiece, right truncation to 256 tokens including special tokens, attention-mask mean pooling of the final hidden state, and float32 L2 normalization. This 256-token encoder limit is independent of the reader's evidence budget. The runtime requests single-threaded sequential deterministic CPU execution. Floating-point instruction sets and runtime builds may still differ across machines.

| Local file | Path in the pinned revision | SHA-256 |
| --- | --- | --- |
| model.onnx | onnx/model_quantized.onnx | afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1 |
| tokenizer.json | tokenizer.json | da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0 |

The upstream Git LFS object ID matches the model digest. The tokenizer's upstream Git blob is `c17ed520ed8438736732a54957a69306b8822215`. The encoder independently verifies both files by SHA-256 before every run. Model weights remain outside the repository. [Pinned Xenova export](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9) · [Original model card and pooling specification](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)

Each completed cache also writes `<output>.meta.json` containing SHA-256 hashes of the input JSON, cache and model assets, string count, immutable model revision, platform, machine, runtime versions and CPU settings. For an existing cache from this encoder, passing `--metadata-only` verifies the input key of each row, vector shape, finiteness and norm before writing the sidecar with provenance `validated-existing-cache`. This checks consistency only. Independent re-encoding is needed to verify how an existing cache's numerical values were generated.
