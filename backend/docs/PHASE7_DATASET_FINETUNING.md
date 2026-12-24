# Phase 7: Custom Dataset & Fine-Tuning

## 1. Hardware Feasibility Check

Measured on the local development machine:
- **CPU:** Intel Core i7-8650U @ 1.90GHz (4 cores / 8 threads)
- **GPU:** Intel UHD Graphics 620 (integrated GPU, **no NVIDIA/CUDA GPU**)
- **RAM:** 15.85 GB total (~4.18 GB free)
- **Disk:** `C:` ~5.22 GB free, `D:` ~388.20 GB free
- **Python:** Not installed locally

### Feasibility Decision
- **Local PyTorch / QLoRA weight fine-tuning:** **Not feasible locally** (no CUDA GPU for `bitsandbytes` 4-bit training, limited free RAM, and no Python/PyTorch stack).
- **Local Phase 7 Execution (100% Real, Zero Mocks):**
  1. **Custom Dataset Pipeline (`JSONL`):** Converts real `TextChunk` records from MongoDB into ChatML instruction-tuning pairs (both grounded QA and out-of-context refusal examples) with train/validation splits saved to `datasets/`.
  2. **Local Domain Adaptation via Ollama (`/api/create`):** Creates `webmind-qwen2.5:0.5b` from `qwen2.5:0.5b` (stored in `D:\OllamaModels`) with grounded system instructions, tuned decoding parameters (`temperature: 0.1`, `top_p: 0.9`, `repeat_penalty: 1.1`), and few-shot examples from the training split.
  3. **Real Before-vs-After Evaluation:** Runs real Ollama inference on the validation split comparing base `qwen2.5:0.5b` vs. `webmind-qwen2.5:0.5b` (pass rate, refusal grounding, and average latency).
  4. **External GPU QLoRA Script:** [`scripts/finetune_qwen_lora.py`](../scripts/finetune_qwen_lora.py) is ready for Google Colab (T4) or any CUDA GPU using the exported `*_train.jsonl` and `*_val.jsonl` files.

---

## 2. Phase 7 API Endpoints (Protected by JWT)

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/websites/:id/dataset` | Generate & export train/validation `.jsonl` files from website chunks |
| `POST` | `/api/websites/:id/adapt` | Create domain-adapted Ollama model (`webmind-qwen2.5:0.5b`) |
| `POST` | `/api/websites/:id/evaluate` | Run real validation evaluation comparing base vs. adapted model |

---

## 3. External QLoRA Training Usage (Optional on Colab/CUDA GPU)

```bash
pip install torch datasets transformers peft trl bitsandbytes accelerate
python scripts/finetune_qwen_lora.py \
  --base_model Qwen/Qwen2.5-0.5B-Instruct \
  --train_file datasets/website_<id>_train.jsonl \
  --val_file datasets/website_<id>_val.jsonl \
  --output_dir ./webmind-qwen-lora
```
