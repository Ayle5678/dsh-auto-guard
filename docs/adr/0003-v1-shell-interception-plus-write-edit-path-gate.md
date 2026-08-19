# v1 只做 shell 拦截 + write/edit 路径门禁

v1 只在 bash/pwsh 工具上做完整分层裁决；write/edit 不审查内容，只做敏感路径门禁。原因：Auto Guard 本质是 full access 的安全网，write/edit 内容风险通常来自用户明确指示，而路径风险更值得拦截；同时避免 v1 复杂度过高。
