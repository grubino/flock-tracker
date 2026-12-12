#!/usr/bin/env python
"""Merge a LoRA adapter into its base model, convert to GGUF, and upload to Hugging Face.

Typical use in a Kaggle notebook cell (after storing a write-access token as a Kaggle Secret named HF_TOKEN):

    import os
    from kaggle_secrets import UserSecretsClient
    os.environ["HF_TOKEN"] = UserSecretsClient().get_secret("HF_TOKEN")
    !python export_guess_agent_to_hf.py --adapter /kaggle/working/guess-agent-lora --repo guess-agent-0.6b

Typical use on your own machine:

    export HF_TOKEN=hf_...            # token with *write* access
    python export_guess_agent_to_hf.py --adapter ./guess-agent-lora --repo guess-agent-0.6b

Steps: (1) merge adapter into the base model in fp32 and sanity-check the result, saving fp16 safetensors;
(2) convert to GGUF (f16 and q8_0 by default) with llama.cpp's convert_hf_to_gguf.py, run inside its own
virtualenv because llama.cpp pins different transformers/torch versions than training does;
(3) upload the GGUF files and a model card to a Hugging Face model repo (private unless --public).
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path


def run(cmd, **kwargs):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kwargs)


# --------------------------------------------------------------------------- tokenizer files
TOKENIZER_PATTERNS = ["tokenizer*", "vocab.json", "merges.txt", "special_tokens_map.json",
                      "added_tokens.json", "chat_template*", "*.jinja"]


def restore_original_tokenizer(base: str, out: Path) -> None:
    """Copy the base model's own tokenizer files into `out`, replacing anything saved there.

    Re-saving the tokenizer with transformers 5.x writes `extra_special_tokens` as a list, which the older
    transformers that llama.cpp's converter pins cannot read ("'list' object has no attribute 'keys'").
    The original files from the base repo are in the format llama.cpp is tested against.
    """
    import fnmatch
    import shutil
    import tempfile

    # remove whatever tokenizer files a previous save left behind (a stale chat_template.jinja would win)
    for f in out.iterdir():
        if any(fnmatch.fnmatch(f.name, pat) for pat in TOKENIZER_PATTERNS):
            f.unlink()

    if Path(base).is_dir():
        src = Path(base)
    else:
        from huggingface_hub import snapshot_download
        src = Path(snapshot_download(base, allow_patterns=TOKENIZER_PATTERNS,
                                     local_dir=tempfile.mkdtemp(prefix="base-tok-")))
    copied = []
    for f in sorted(src.iterdir()):
        if f.is_file() and any(fnmatch.fnmatch(f.name, pat) for pat in TOKENIZER_PATTERNS):
            shutil.copy(f, out / f.name)
            copied.append(f.name)
    if "tokenizer.json" not in copied and "vocab.json" not in copied:
        sys.exit(f"No tokenizer files found for base model {base}")
    print("original tokenizer files copied:", ", ".join(copied))


# --------------------------------------------------------------------------- 1. merge
def merge_adapter(adapter: str, base: str, out: Path) -> None:
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tok = AutoTokenizer.from_pretrained(base)
    try:
        model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float32)
    except TypeError:  # older transformers
        model = AutoModelForCausalLM.from_pretrained(base, torch_dtype=torch.float32)
    model.eval()
    peft_model = PeftModel.from_pretrained(model, adapter)
    peft_model.eval()

    # Sanity-check input: a short chat-formatted prompt
    text = tok.apply_chat_template(
        [{"role": "user", "content": "Guess a number between 1 and 20."}],
        tokenize=False, add_generation_prompt=True,
    )
    inputs = tok(text, return_tensors="pt")
    with torch.no_grad():
        with peft_model.disable_adapter():
            base_logits = peft_model(**inputs).logits
        adapted_logits = peft_model(**inputs).logits

    merged = peft_model.merge_and_unload()
    merged.eval()
    with torch.no_grad():
        merged_logits = merged(**inputs).logits

    adapter_effect = (adapted_logits - base_logits).abs().max().item()
    merge_error = (adapted_logits - merged_logits).abs().max().item()
    print(f"adapter effect (max |adapted - base| logits): {adapter_effect:.4f}  <- should be clearly > 0")
    print(f"merge error    (max |adapted - merged| logits): {merge_error:.6f}  <- should be ~0")
    if adapter_effect < 1e-6:
        sys.exit("The adapter changed nothing - wrong adapter path, or an empty adapter?")
    if merge_error > 1e-2:
        sys.exit("Merged model does not match the adapter model - aborting before conversion.")

    out.mkdir(parents=True, exist_ok=True)
    merged.to(torch.float16).save_pretrained(out, safe_serialization=True)
    restore_original_tokenizer(base, out)
    print("merged model saved to", out)


# --------------------------------------------------------------------------- 2. GGUF
def convert_to_gguf(merged: Path, workdir: Path, name: str, types, llama_cpp, use_venv: bool):
    if llama_cpp is None:
        llama_cpp = workdir / "llama.cpp"
        if not llama_cpp.exists():
            run(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp", llama_cpp])
    llama_cpp = Path(llama_cpp)
    converter = llama_cpp / "convert_hf_to_gguf.py"
    if not converter.exists():
        sys.exit(f"{converter} not found - is --llama-cpp a llama.cpp checkout?")

    python = sys.executable
    if use_venv:
        venv = workdir / "gguf-venv"
        if not venv.exists():
            run([sys.executable, "-m", "venv", venv])
        python = venv / "bin" / "python"
        run([python, "-m", "pip", "install", "-q", "-r",
             llama_cpp / "requirements" / "requirements-convert_hf_to_gguf.txt"])

    outputs = []
    for t in types:
        out = workdir / f"{name}-{t}.gguf"
        run([python, converter, merged, "--outfile", out, "--outtype", t])
        outputs.append(out)
    return outputs


# --------------------------------------------------------------------------- 3. upload
MODEL_CARD = """---
license: apache-2.0
base_model: {base}
tags:
  - gguf
  - grpo
  - tool-use
  - toy-experiment
---

# {name}

`{base}` fine-tuned with LoRA + GRPO (TRL `environment_factory`) to play a number-guessing game
(secret integer 1-{max_number}, {max_guesses} guesses, one tool: `guess(number)`), then merged and converted to GGUF.
This is a learning exercise, not a general-purpose model.

Files: {files}

## Running with llama.cpp

```bash
llama-server -m {example_file} --jinja --reasoning off
```

`--jinja` makes llama-server use the tool-calling chat template embedded in the GGUF. The model was trained with
Qwen3's thinking mode turned off, so keep it off at inference.
"""


def upload(repo, files, merged, push_merged, private, base, name, max_number, max_guesses):
    from huggingface_hub import HfApi

    token = os.environ.get("HF_TOKEN")
    if not token:
        sys.exit("Set HF_TOKEN (a Hugging Face token with write access) before uploading.")
    api = HfApi(token=token)
    repo_id = repo if "/" in repo else f"{api.whoami()['name']}/{repo}"

    api.create_repo(repo_id, private=private, exist_ok=True)
    card = MODEL_CARD.format(base=base, name=name, files=", ".join(f.name for f in files),
                             example_file=files[-1].name, max_number=max_number, max_guesses=max_guesses)
    api.upload_file(path_or_fileobj=card.encode(), path_in_repo="README.md", repo_id=repo_id)
    for f in files:
        print("uploading", f.name, flush=True)
        api.upload_file(path_or_fileobj=str(f), path_in_repo=f.name, repo_id=repo_id)
    print("GGUF repo: https://huggingface.co/" + repo_id)

    if push_merged:
        merged_id = repo_id + "-merged"
        api.create_repo(merged_id, private=private, exist_ok=True)
        api.upload_folder(folder_path=str(merged), repo_id=merged_id)
        print("merged HF-format repo: https://huggingface.co/" + merged_id)


# --------------------------------------------------------------------------- main
def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--adapter", default="guess-agent-lora", help="folder with the saved LoRA adapter")
    p.add_argument("--base", default="Qwen/Qwen3-0.6B", help="base model the adapter was trained on")
    p.add_argument("--name", default="guess-agent-0.6b", help="base name for output files")
    p.add_argument("--repo", help="HF repo name or user/name (default: --name under your account)")
    p.add_argument("--types", nargs="+", default=["f16", "q8_0"], help="GGUF types: f32 f16 bf16 q8_0")
    p.add_argument("--workdir", default="export", help="where merged model and GGUF files are written")
    p.add_argument("--llama-cpp", help="path to an existing llama.cpp checkout (otherwise cloned into --workdir)")
    p.add_argument("--no-venv", action="store_true", help="run the converter in this Python env instead of a fresh venv")
    p.add_argument("--public", action="store_true", help="make the HF repo public (default: private)")
    p.add_argument("--push-merged", action="store_true", help="also upload the merged HF-format model to <repo>-merged")
    p.add_argument("--skip-gguf", action="store_true", help="stop after merging")
    p.add_argument("--skip-upload", action="store_true", help="do not upload to Hugging Face")
    p.add_argument("--max-number", type=int, default=20, help="only used for the model card text")
    p.add_argument("--max-guesses", type=int, default=6, help="only used for the model card text")
    a = p.parse_args()

    workdir = Path(a.workdir).resolve()
    workdir.mkdir(parents=True, exist_ok=True)
    merged = workdir / "merged-fp16"

    merge_adapter(a.adapter, a.base, merged)
    if a.skip_gguf:
        return
    files = convert_to_gguf(merged, workdir, a.name, a.types, a.llama_cpp, use_venv=not a.no_venv)
    print("GGUF files:", *[f"{f} ({f.stat().st_size / 1e6:.0f} MB)" for f in files], sep="\n  ")
    if a.skip_upload:
        return
    upload(a.repo or a.name, files, merged, a.push_merged, not a.public, a.base, a.name,
           a.max_number, a.max_guesses)


if __name__ == "__main__":
    main()

