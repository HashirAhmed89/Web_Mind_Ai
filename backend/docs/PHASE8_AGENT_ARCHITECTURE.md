# Phase 8: Agentic AI Integration — Architecture & Design

## 1. Framework Selection (Task 1)

**Selected Framework:** `@langchain/langgraph` (`v1.8.2`, LangGraph.js)

**Why LangGraph.js fits WebMind AI:**
- **Lightweight:** Only 4 minimal dependencies (`@langchain/protocol`, `@standard-schema/spec`, `@langchain/langgraph-sdk`, `@langchain/langgraph-checkpoint`), compatible with Node.js `v22.21.0` CommonJS and laptop CPU/RAM constraints.
- **Native State & Graph Orchestration:** `StateGraph` and `Annotation.Root` provide typed shared state across all 7 agents with conditional routing.
- **Built-in Human-in-the-Loop:** `MemorySaver` + `interrupt()` + `Command({ resume })` support pausing workflows for human approval and resuming cleanly.
- **Zero Lock-in to Heavy Wrappers:** Integrates directly with WebMind AI's existing `extractionService`, `textProcessingService`, `embeddingService` (`nomic-embed-text`), and `llmService` (`webmind-qwen-finetuned` via Ollama).

---

## 2. Agent Responsibilities (Tasks 2–10)

| Agent | Node Name | Responsibility | Reused WebMind Service |
|---|---|---|---|
| **Website Agent** | `website_agent` | Validates website ownership, inspects DB state, sets idempotency skip flags (`skipExtraction`, `skipProcessing`, `skipEmbedding`), and coordinates workflow | `Website`, `ExtractedPage`, `TextChunk` models |
| **Human Approval Gate** | `human_approval` | Pauses execution via LangGraph `interrupt()` when `requireApproval` is enabled and resumes on user decision | LangGraph `interrupt` / `Command` |
| **Extraction Agent** | `extraction_agent` | Extracts website HTML/JS content into `ExtractedPage` records with retry handling (skipped if already extracted and not forced) | `extractionService.extractWebsiteContent` |
| **Processing Agent** | `processing_agent` | Normalizes, cleans, and chunks extracted pages into `TextChunk` records with retry handling (skipped if already processed and not forced) | `textProcessingService.processWebsiteContent` |
| **Embedding Agent** | `embedding_agent` | Generates and stores 768-dim `nomic-embed-text` vectors for pending chunks with retry handling (skipped if all chunks embedded) | `embeddingService.embedWebsiteChunks` |
| **Retrieval Agent** | `retrieval_agent` | Embeds the user question and retrieves top-K cosine-similar chunks (skipped if no question provided) | `embeddingService.searchSimilarChunks` |
| **Answer Agent** | `answer_agent` | Builds grounded QA messages and generates an answer via `webmind-qwen-finetuned` on Ollama | `llmService.buildWebsiteQaMessages`, `generateChatCompletion` |
| **Evaluation Agent** | `evaluation_agent` | Checks answer quality: non-empty check, refusal detection, keyword/factual overlap with retrieved context, and overall pass/fail | Deterministic + context-overlap evaluator |

---

## 3. Agent Communication & Workflow State (Tasks 11–16)

- **Agent-to-Agent Communication:** Structured message log (`messages` channel in `WorkflowState`) recording `{ from, to, type, summary, timestamp }` at every handoff.
- **Workflow State Management:** LangGraph `Annotation.Root` state + MongoDB `AgentWorkflowRun` persistence (`workflowId`, `stage`, `skipFlags`, `approval`, `errors`, `retryCounts`, `evaluationResult`).
- **Automated Sequence:**
  `START -> website_agent -> [human_approval?] -> extraction_agent -> processing_agent -> embedding_agent -> [retrieval_agent -> answer_agent?] -> evaluation_agent -> END`
- **Error Detection & Retries:** `runWithRetry` wraps service calls with configurable retries and logs all failures to `state.errors`. Critical errors short-circuit to `END` with `stage: 'failed'`.
- **Preventing Repeated Operations:** `website_agent` checks existing `pagesExtracted`, `chunksCount`, and `embeddingStatus: 'completed'` counts so completed stages are skipped automatically unless `force*` flags are set.
