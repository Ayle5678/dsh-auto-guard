# Auto Guard 预设采用 full access + LLM 门禁

DSH Guard 需要让用户避免“要么受限、要么裸奔 full access”的二选一。我们决定 Auto Guard 预设使用 `danger-full-access` + `ask`，由 LLM 裁决器作为主要审批者，只有 LLM 认为危险/不确定时才转人工。这样工作区外操作也能执行，同时保留安全网。
