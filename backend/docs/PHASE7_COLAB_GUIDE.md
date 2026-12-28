# WebMind AI – Beginner Guide to Phase 7 Fine-Tuning on Google Colab (Free GPU)

This guide explains how to run **real LoRA fine-tuning** of `Qwen2.5-0.5B-Instruct` for free on Google Colab, save your trained adapter and GGUF model to Google Drive, and download it for Ollama.

---

## 1. Open Google Colab
1. Go to [https://colab.research.google.com](https://colab.research.google.com) and sign in with your Google account.

## 2. Upload `WebMind_Phase7_Colab.ipynb`
1. In Colab, click **File → Upload notebook**.
2. Select `D:\PDC\backend\notebooks\WebMind_Phase7_Colab.ipynb`.

## 3. Enable a Free GPU Runtime
1. Click **Runtime → Change runtime type** in the top menu.
2. Under **Hardware accelerator**, select **T4 GPU** (free tier) and click **Save**.

## 4. Connect Google Drive
1. Run **Cell 1** in the notebook.
2. Click **Connect to Google Drive** when prompted and approve access.
3. This creates the folder `MyDrive/WebMindAI_Phase7/datasets/` in your Google Drive.

## 5. Upload the Dataset Files
1. On your computer, run `node scripts/buildPhase7Dataset.js` inside `D:\PDC\backend` to generate:
   - `datasets\webmind_phase7_train.jsonl`
   - `datasets\webmind_phase7_val.jsonl`
   - `datasets\webmind_phase7_test.jsonl`
2. Open [https://drive.google.com](https://drive.google.com), go to `MyDrive/WebMindAI_Phase7/datasets/`, and upload all three `.jsonl` files there.

## 6. Run Notebook Cells in Order
1. Run each cell from top to bottom (click the **Play** button on each cell, waiting for each to finish before running the next).
2. **Do not skip** Cell 2 (GPU check) or Cell 4 (dataset validation).

## 7. Monitor Training
- During **Cell 8**, you will see training steps and **Training Loss** + **Validation Loss** printed after each epoch.
- A decreasing loss (for example, `1.8 -> 1.1 -> 0.8`) confirms the model weights are actively learning.

## 8. Verify Training Actually Happened
Check `MyDrive/WebMindAI_Phase7/outputs/` in Google Drive:
- `webmind-qwen-lora/adapter_config.json` and `adapter_model.safetensors` must exist.
- `training_metrics.json` must contain real `train_loss` and `eval_loss` numbers.
- `colab_test_eval.json` must contain real predictions on the held-out test questions.

## 9. Where the Final Files Are Saved
All outputs are saved inside `MyDrive/WebMindAI_Phase7/outputs/`:
- **LoRA Adapter:** `webmind-qwen-lora/`
- **Merged HF Model:** `webmind-qwen-merged/`
- **Ollama-ready GGUF:** `webmind-qwen2.5-0.5b-q4_k_m.gguf` (~397 MB)
- **Ollama Modelfile:** `Modelfile`

## 10. Download the Final GGUF File for Local Integration
1. In Google Drive, download `webmind-qwen2.5-0.5b-q4_k_m.gguf` (and `training_metrics.json` / `colab_test_eval.json`).
2. Save the GGUF file on your `D:` drive at:
   `D:\OllamaModels\custom\webmind-qwen2.5-0.5b-q4_k_m.gguf`
3. Let me know once it is downloaded so we can begin **Part B** (importing into Ollama, running the fair 3-way comparison, and integrating the best model).

---

## Colab Free Tier Limits & Troubleshooting
- **No GPU available:** Free T4 GPUs are shared and may occasionally be unavailable during peak hours. Wait 15–30 minutes and try again, or use **Kaggle Notebooks** (30 hours/week free T4/P100 GPU) with the same steps.
- **Idle timeout / disconnection:** Colab disconnects if left idle (~90 minutes) or after long runs. Because everything is saved to Google Drive (`outputs/`), your adapter and GGUF files remain safe even if the runtime resets.
