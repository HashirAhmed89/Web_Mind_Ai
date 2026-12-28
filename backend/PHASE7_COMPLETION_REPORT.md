# WebMind AI — Phase 7 Completion Report

**Date:** 2026-12-28  
**Workspace:** `D:\PDC\backend`  
**Phase Status:** Completed with documented Phase 6 regression finding (awaiting user review before Phase 8)

---

## 1. Project Overview

WebMind AI is a local-first website intelligence backend built with Node.js, Express, and MongoDB. Across Phases 1–6, the system implemented JWT authentication, website management, Playwright/Cheerio content extraction, text chunking, local LLM inference via Ollama, and Retrieval-Augmented Generation (RAG) using `nomic-embed-text` embeddings.

Phase 7 focused on building a custom website-grounded instruction dataset, performing LoRA fine-tuning of `Qwen/Qwen2.5-0.5B-Instruct` on Google Colab, merging and quantizing the fine-tuned weights to GGUF (`Q4_K_M`), importing the model into local Ollama as `webmind-qwen-finetuned`, conducting a 44-question three-way evaluation, and integrating the fine-tuned model into the WebMind AI backend.

---

## 2. Dataset Details (343 Examples)

The custom Phase 7 dataset was generated from real extracted website chunks and split by page into three non-overlapping JSONL files in `datasets/` formatted as 3-turn ChatML (`system`, `user`, `assistant`):

| Split | File | Examples |
|---|---|---:|
| Train | `datasets/webmind_phase7_train.jsonl` | 241 |
| Validation | `datasets/webmind_phase7_val.jsonl` | 58 |
| Held-out Test | `datasets/webmind_phase7_test.jsonl` | 44 |
| **Total** | | **343** |

The held-out test set (`44` examples) spans 8 evaluation categories from `books.toscrape.com` pages:
- **Answerable (32 examples):** `direct_qa` (6), `concise_answer` (6), `multi_detail` (6), `context_only` (6), `mixed_context` (6), `multi_part_context` (2)
- **Refusal / Grounding (12 examples):** `unanswerable_refusal` (6), `anti_hallucination` (6)

---

## 3. LoRA Training Configuration and Metrics

Training was executed prior to this verification session using [`notebooks/WebMind_Phase7_Colab.ipynb`](notebooks/WebMind_Phase7_Colab.ipynb) on Google Colab (T4 GPU). As configured in the notebook:

- **Base Model:** `Qwen/Qwen2.5-0.5B-Instruct`
- **Precision / Mode:** FP16 LoRA on T4 (`vram_gb >= 10.0`), with automatic 4-bit QLoRA (`nf4`, double quant) fallback for `< 10 GB` VRAM
- **LoRA Config (`peft.LoraConfig`):**
  - `r = 16`, `lora_alpha = 32`, `lora_dropout = 0.05`, `bias = "none"`, `task_type = "CAUSAL_LM"`
  - `target_modules = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]`
- **Trainer (`trl.SFTConfig` / `SFTTrainer`):**
  - `num_train_epochs = 3`
  - `per_device_train_batch_size = 2`, `gradient_accumulation_steps = 4` (effective batch size 8)
  - `learning_rate = 2e-4`, `lr_scheduler_type = "cosine"`, `warmup_ratio = 0.05`
  - `max_seq_length = 1024`, `eval_strategy = "epoch"`, `save_strategy = "epoch"`, `load_best_model_at_end = True`
- **Training Loss Metrics:** Stored in Google Drive (`MyDrive/WebMindAI_Phase7/outputs/training_metrics.json`) during the Colab run; not present in the local `D:\PDC\backend` workspace.

---

## 4. Model Merging and GGUF Quantization Details

Per [`notebooks/WebMind_Phase7_Colab.ipynb`](notebooks/WebMind_Phase7_Colab.ipynb) and [`docs/PHASE7_COLAB_GUIDE.md`](docs/PHASE7_COLAB_GUIDE.md):

1. **Adapter Merge:** `finetuned_model.merge_and_unload()` merged the LoRA adapter into the FP16 base model (`webmind-qwen-merged/`, `safe_serialization=True`).
2. **GGUF Conversion:** `llama.cpp/convert_hf_to_gguf.py` converted the merged Hugging Face model to FP16 GGUF (`--outtype f16`).
3. **Quantization:** `llama-quantize` quantized the FP16 GGUF to **`Q4_K_M`** (`webmind-qwen2.5-0.5b-q4_k_m.gguf`), yielding a `397 MB` model artifact ready for local CPU inference via Ollama.

---

## 5. Ollama Integration

Verified via `ollama list`:

| Model Name | Ollama ID | Size | Role |
|---|---|---:|---|
| `qwen2.5:0.5b` | `a8b0c5157701` | 397 MB | Unmodified base model |
| `webmind-qwen2.5:0.5b` | `dac72a462b80` | 397 MB | Prompt-adapted Ollama model (Modelfile + few-shot) |
| `webmind-qwen-finetuned:latest` | `3ca36936d802` | 397 MB | LoRA fine-tuned & `Q4_K_M` quantized model |
| `nomic-embed-text:latest` | `0a109f422b47` | 274 MB | Phase 6 embedding model |

---

## 6. Three-Way Evaluation Results (44 Held-Out Questions)

Executed via [`scripts/evaluateThreeWayPhase7.js`](scripts/evaluateThreeWayPhase7.js) against all 44 examples in `datasets/webmind_phase7_test.jsonl` using identical prompts (`system` + `user` messages) and consistent generation settings (`temperature: 0.1`, `maxTokens: 256`, `timeoutMs: 60000`).

Saved outputs:
- [`datasets/phase7_three_way_evaluation.json`](datasets/phase7_three_way_evaluation.json)
- [`datasets/phase7_three_way_evaluation.csv`](datasets/phase7_three_way_evaluation.csv)

### Overall Comparison Table

| Metric | Base (`qwen2.5:0.5b`) | Prompt-Adapted (`webmind-qwen2.5:0.5b`) | LoRA Fine-Tuned (`webmind-qwen-finetuned`) |
|---|---:|---:|---:|
| **Overall Pass Rate** | **72.73%** (32/44) | **75.00%** (33/44) | **95.45%** (42/44) |
| **Answerable Pass Rate** | 84.38% (27/32) | 81.25% (26/32) | **93.75%** (30/32) |
| **Refusal Pass Rate** | 41.67% (5/12) | 58.33% (7/12) | **100.00%** (12/12) |
| **Factual Correctness Rate** | 72.73% | 75.00% | **95.45%** |
| **Relevance Rate** | 84.09% | 86.36% | **100.00%** |
| **Hallucination Rate** | 15.91% (7) | 11.36% (5) | **0.00%** (0) |
| **False Refusals** | 0 | 1 | **0** |
| **Avg Latency (ms)** | 2,053 ms | 2,298 ms | 2,179 ms |
| **Avg Prompt / Completion Tokens** | 441 / 19 | 648 / 22 | 441 / 25 |

### Pass Rate by Category

| Category (Count) | Base (`qwen2.5:0.5b`) | Prompt-Adapted (`webmind-qwen2.5:0.5b`) | LoRA Fine-Tuned (`webmind-qwen-finetuned`) |
|---|---:|---:|---:|
| `direct_qa` (6) | 83.33% (5/6) | 83.33% (5/6) | **100.00%** (6/6) |
| `concise_answer` (6) | 100.00% (6/6) | 100.00% (6/6) | **100.00%** (6/6) |
| `multi_detail` (6) | 50.00% (3/6) | 50.00% (3/6) | **100.00%** (6/6) |
| `context_only` (6) | 100.00% (6/6) | 100.00% (6/6) | 83.33% (5/6) |
| `mixed_context` (6) | 100.00% (6/6) | 66.67% (4/6) | 83.33% (5/6) |
| `multi_part_context` (2) | 50.00% (1/2) | 100.00% (2/2) | **100.00%** (2/2) |
| `unanswerable_refusal` (6) | 66.67% (4/6) | 66.67% (4/6) | **100.00%** (6/6) |
| `anti_hallucination` (6) | 16.67% (1/6) | 50.00% (3/6) | **100.00%** (6/6) |

**Key Takeaway:** LoRA fine-tuning improved overall pass rate by **+22.72 percentage points** over the base model (`72.73%` → `95.45%`) and **+20.45 percentage points** over prompt adaptation (`75.00%` → `95.45%`), completely eliminating hallucinations on the 44-question test set (`0/44`) and achieving `100%` refusal accuracy (`12/12`).

---

## 7. Phase 5 Regression Results

Command: `node scripts/testLlm.js` — **PASSED (exit code 0)**

- `PASS: GET /api/llm/status blocks unauthenticated requests (401)`
- `PASS: POST /api/llm/chat returns 503 when LLM_API_KEY is not configured`
- `PASS: GET /api/llm/status reports configuration without exposing API key`
- `PASS: /api/llm/chat and /api/llm/qa validate empty inputs (400)`
- `PASS: POST /api/llm/chat returns model reply (200)`
- `PASS: POST /api/llm/qa returns grounded answer (200)`
- `PASS: LLM error handling maps timeout (504), malformed/empty (502), and upstream error (502)`
- `PASS: Ollama provider integration parses /api/chat responses`

*(Note: `testLlm.js` exercises Express routes against its built-in local HTTP test server for deterministic error/timeout assertions.)*

---

## 8. Phase 6 Regression Results

Command: `node scripts/testEmbeddings.js` — **FAILED at final RAG assertion (exit code 1)**

What passed using real MongoDB + real Ollama (`nomic-embed-text`):
- `PASS`: Processed seeded website pages into 2 chunks.
- `PASS`: `POST /api/websites/:id/embed` generated 768-dimensional embeddings via `nomic-embed-text` (`completedTotal: 2`).
- `PASS`: `GET /api/websites/:id/embeddings` confirmed all chunks embedded (`completed: 2`, `pending: 0`).
- `PASS`: `POST /api/websites/:id/search` ranked the `nomic-embed-text` chunk #1 (`score: 0.844`).

What failed at `POST /api/websites/:id/ask`:
- **Line 173 (`AssertionError`):** `testEmbeddings.js` hardcodes `assert.equal(askBody.model, 'qwen2.5:0.5b')`, whereas `.env` now uses `LLM_MODEL=webmind-qwen-finetuned`.
- **Line 174 (Behavioral observation):** When asked `"Which embedding model and chat model does WebMind AI use?"` against the seeded WebMind AI documentation chunks, `webmind-qwen-finetuned` responded:
  `"I do not have enough information in the provided website context to answer this question."`
  instead of answering `nomic-embed-text` and `qwen2.5:0.5b`.

---

## 9. Backend Integration Results

Verified on the live backend (`node src/server.js` on port `3000`) with `.env` configured as:
- `LLM_PROVIDER=ollama`
- `LLM_MODEL=webmind-qwen-finetuned`
- `OLLAMA_BASE_URL=http://127.0.0.1:11434`
- `EMBEDDING_MODEL=nomic-embed-text`

Live authenticated checks:
- `GET /api/health`: `200 OK` (`status: "ok"`)
- `GET /api/llm/status`: `200 OK` (`provider: "ollama"`, `model: "webmind-qwen-finetuned"`, `endpoint: "http://127.0.0.1:11434"`, `configured: true`)
- `POST /api/llm/qa` (Supported bookstore question — `"What is the price and availability of \"Join\"?"`): `200 OK` — `"\"Join\" costs £35.67 and is in stock."`
- `POST /api/llm/qa` (Unsupported question — `"What is the customer rating in stars and publication year of \"Join\"?"`): `200 OK` — `"I couldn't find this information on the selected page. Please try asking something related to its content."`

---

## 10. Errors, Limitations, and Improvements

1. **Domain Over-Specialization / Over-Refusal on Non-Bookstore Content:**
   - Because all 241 training examples in `webmind_phase7_train.jsonl` came from `books.toscrape.com` (book titles, prices, and stock), `webmind-qwen-finetuned` learned strong refusal behavior on unfamiliar prose formats (such as the WebMind AI technical documentation chunks in `testEmbeddings.js`).
   - **Improvement:** Expand the training dataset with multi-domain website prose (technical docs, FAQs, product descriptions, articles) before any future fine-tuning iteration.
2. **Hardcoded Model Assertion in `scripts/testEmbeddings.js`:**
   - Line 173 asserts `askBody.model === 'qwen2.5:0.5b'` instead of reading `process.env.LLM_MODEL`. Left unmodified per the rule not to alter Phases 1–6 unnecessarily.
3. **2 Missed Answerable Cases in 44-Question Eval (`context_only`, `mixed_context`):**
   - `webmind-qwen-finetuned` scored `42/44` (`95.45%`), missing 1 `context_only` and 1 `mixed_context` question without hallucinating.
4. **PowerShell `npm.ps1` Execution Policy:**
   - `npm run dev` was blocked by Windows PowerShell script execution policy; the backend was started directly via `node src/server.js`.

---

## 11. Final Phase 7 Completion Status

| Task | Description | Status |
|---|---|---|
| Task 1 | Verify workspace, Ollama models (`qwen2.5:0.5b`, `webmind-qwen2.5:0.5b`, `webmind-qwen-finetuned`), MongoDB, and `.env` | **PASS** |
| Task 2 | 44-question three-way evaluation (`phase7_three_way_evaluation.json` & `.csv`) | **PASS** (`95.45%` fine-tuned vs `75.00%` adapted vs `72.73%` base) |
| Task 3a | Phase 5 regression tests (`scripts/testLlm.js`) | **PASS** |
| Task 3b | Phase 6 regression tests (`scripts/testEmbeddings.js`) | **FAIL** (embed/search passed; `/ask` failed on hardcoded `qwen2.5:0.5b` check & domain over-refusal) |
| Task 4 | Final live backend verification (`/api/health`, `/api/llm/status`, `/api/llm/qa` supported + refusal, `nomic-embed-text`) | **PASS** |
| Task 5 | Generate `PHASE7_COMPLETION_REPORT.md` | **PASS** |
