"""Create a content-addressed MiniLM vector cache for ForgeKit's retrieval study."""

import argparse
import hashlib
import json
import os
import platform
import shutil
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import onnxruntime as ort
import tokenizers
from tokenizers import Tokenizer


REVISION = "751bff37182d3f1213fa05d7196b954e230abad9"
MODEL_URL = f"https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/{REVISION}"
ASSETS = {
    "model.onnx": (
        "onnx/model_quantized.onnx",
        "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
    ),
    "tokenizer.json": (
        "tokenizer.json",
        "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    ),
}


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify(path, expected):
    actual = file_digest(path)
    if actual != expected:
        raise ValueError(f"SHA-256 mismatch for {path}. Expected {expected}, found {actual}")


def prepare_assets(directory, fetch):
    directory.mkdir(parents=True, exist_ok=True)
    for name, (remote, digest) in ASSETS.items():
        path = directory / name
        if path.exists():
            verify(path, digest)
            continue
        if not fetch:
            raise FileNotFoundError(f"{path} is missing. Supply --fetch or install the pinned asset.")
        with tempfile.TemporaryDirectory(dir=directory) as scratch:
            temporary = Path(scratch) / name
            with urllib.request.urlopen(f"{MODEL_URL}/{remote}", timeout=120) as response:
                with temporary.open("wb") as output:
                    shutil.copyfileobj(response, output)
            verify(temporary, digest)
            os.replace(temporary, path)


def encoder(directory):
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.no_padding()
    tokenizer.enable_truncation(max_length=256, direction="right")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.use_deterministic_compute = True
    session = ort.InferenceSession(
        str(directory / "model.onnx"), sess_options=options, providers=["CPUExecutionProvider"]
    )
    if {spec.name for spec in session.get_inputs()} != {"input_ids", "attention_mask", "token_type_ids"}:
        raise ValueError("Unexpected input schema for the pinned encoder")

    def embed(text):
        tokens = tokenizer.encode(text, add_special_tokens=True)
        ids = np.asarray([tokens.ids], dtype=np.int64)
        mask = np.asarray([tokens.attention_mask], dtype=np.int64)
        types = np.asarray([tokens.type_ids], dtype=np.int64)
        if not 2 <= ids.shape[1] <= 256 or not mask.any():
            raise ValueError("Unexpected encoded sequence length or empty mask")
        hidden, = session.run(
            ["last_hidden_state"], {"input_ids": ids, "attention_mask": mask, "token_type_ids": types}
        )
        if hidden.shape != (*ids.shape, 384):
            raise ValueError(f"Unexpected token embedding shape {hidden.shape}")
        weights = mask[0, :, None].astype(np.float32)
        mean = (hidden[0] * weights).sum(axis=0) / weights.sum()
        norm = np.linalg.norm(mean)
        if not np.isfinite(norm) or norm <= 0:
            raise ValueError("Nonfinite or zero embedding")
        vector = mean / norm
        if not np.isfinite(vector).all() or abs(float(np.linalg.norm(vector)) - 1.0) > 1e-5:
            raise ValueError("Embedding normalization failed")
        return vector.tolist()

    return embed


def write_metadata(input_path, output_path, model_dir, texts, existing=False):
    # Metadata-only mode supports attaching provenance to a completed cache made
    # by the same encoder. Verify every input key and vector before generating it.
    if existing:
        with output_path.open(encoding="utf-8") as stream:
            for text in texts:
                row = json.loads(next(stream, "null"))
                key = hashlib.sha256(text.encode("utf-8")).hexdigest()
                if not isinstance(row, dict) or row.get("key") != key:
                    raise ValueError("Cached rows do not match the input texts in order")
                vector = np.asarray(row.get("vector"), dtype=np.float64)
                if (vector.shape != (384,) or not np.isfinite(vector).all()
                        or abs(np.linalg.norm(vector) - 1.0) > 1e-5):
                    raise ValueError(f"Invalid cached embedding for {key}")
            if stream.readline():
                raise ValueError("Extra rows in vector cache")
    assets = {name: file_digest(model_dir / name) for name in ASSETS}
    if assets != {name: digest for name, (_, digest) in ASSETS.items()}:
        raise ValueError("Model assets changed while processing")
    metadata = {
        "revision": REVISION,
        "assets": assets,
        "sha256": file_digest(output_path),
        "inputSha256": file_digest(input_path),
        "count": len(texts),
        "environment": {
            "python": platform.python_version(),
            "numpy": np.__version__,
            "onnxruntime": ort.__version__,
            "tokenizers": tokenizers.__version__,
            "platform": platform.platform(),
            "machine": platform.machine(),
        },
        "cpu": {"intraOpThreads": 1, "interOpThreads": 1, "executionMode": "sequential"},
        "batchSize": 1,
        "maxTokens": 256,
        "provenance": "validated-existing-cache" if existing else "created-with-encoder",
    }
    sidecar = Path(str(output_path) + ".meta.json")
    with tempfile.TemporaryDirectory(dir=output_path.parent) as scratch:
        temporary = Path(scratch) / "metadata.json"
        temporary.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, sidecar)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="JSON array of unique strings")
    parser.add_argument("--output", required=True, type=Path, help="JSONL vector cache")
    parser.add_argument("--model-dir", required=True, type=Path)
    parser.add_argument("--fetch", action="store_true", help="download missing pinned model assets")
    parser.add_argument("--metadata-only", action="store_true",
                        help="verify existing vector rows and write their metadata without encoding")
    args = parser.parse_args()
    with args.input.open(encoding="utf-8") as stream:
        texts = json.load(stream)
    if not isinstance(texts, list) or not all(isinstance(text, str) for text in texts):
        raise ValueError("The input must be a JSON array of strings")
    if len(set(texts)) != len(texts):
        raise ValueError("Each input string must be unique")
    prepare_assets(args.model_dir, args.fetch)
    if args.metadata_only:
        write_metadata(args.input, args.output, args.model_dir, texts, existing=True)
        return
    embed = encoder(args.model_dir)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as scratch:
        temporary = Path(scratch) / "vectors.jsonl"
        with temporary.open("w", encoding="utf-8", newline="\n") as stream:
            for text in texts:
                key = hashlib.sha256(text.encode("utf-8")).hexdigest()
                record = {"key": key, "vector": embed(text)}
                stream.write(json.dumps(record, separators=(",", ":"), allow_nan=False) + "\n")
        os.replace(temporary, args.output)
    write_metadata(args.input, args.output, args.model_dir, texts)


if __name__ == "__main__":
    main()
