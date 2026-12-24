# Phase 5: Pretrained LLM Selection & Architecture

## 1. Model Comparison (Llama vs. Qwen vs. Gemma)

| Criteria | Llama 3.2 (3B / 8B Instruct) | Qwen 2.5 (3B / 7B Instruct) | Gemma 2 (2B / 9B Instruct) |
|---|---|---|---|
| **Parameter Sizes** | 1B, 3B, 8B | 1.5B, 3B, 7B | 2B, 9B |
| **4-bit Quantized VRAM/RAM** | ~2.2 GB (3B) / ~5.5 GB (8B) | ~2.0 GB (3B) / ~4.8 GB (7B) | ~1.8 GB (2B) / ~6.2 GB (9B) |
| **QA & Instruction Quality** | Strong general chat & reasoning | Excellent structured QA, grounding, and low hallucination | Good concise answers; 2B is weaker on complex context |
| **Inference Speed** | Fast at 3B; moderate at 8B | Very fast at 3B; strong throughput | Fast at 2B; slower at 9B |
| **Fine-Tuning Support** | LoRA / QLoRA (PEFT, TRL, Unsloth) | LoRA / QLoRA (PEFT, TRL, Unsloth) | LoRA / QLoRA (PEFT, TRL, Unsloth) |
| **Access / Licensing** | Requires Meta license approval on Hugging Face | Open Apache 2.0 (3B), no gating | Requires Google license acceptance on Hugging Face |

## 2. Selected Model

**Selected Model:** **Qwen 2.5 3B Instruct** (`Qwen/Qwen2.5-3B-Instruct` / `qwen2.5:3b` in Ollama)

**Reasons for Selection:**
1. **Strong Grounded QA:** Qwen 2.5 Instruct models excel at following strict system prompts (answering only from provided website context and refusing when context is insufficient).
2. **Compact & Fast:** At 3B parameters (~2 GB quantized), it runs quickly on hosted inference APIs and is lightweight enough for local CPU/GPU or Colab QLoRA fine-tuning in Phase 7.
3. **Zero Gating Friction:** Apache 2.0 licensed, making both inference and Phase 7 LoRA/QLoRA fine-tuning straightforward.

## 3. Hosting Decision: Hybrid Inference Architecture

- **System Check:** No NVIDIA GPU (`nvidia-smi` unavailable) and no local Ollama installation were detected on the development machine.
- **Decision:** Use an **OpenAI-compatible Inference Service** (`LLM_PROVIDER=openai_compatible`, e.g., Hugging Face Inference Router, Groq, or OpenRouter) as the primary default for fast, zero-hardware-overhead responses, while also supporting **local Ollama** (`LLM_PROVIDER=ollama`) via environment configuration without changing application code.
