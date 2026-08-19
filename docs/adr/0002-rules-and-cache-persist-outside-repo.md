# 规则与缓存持久化在用户目录，不进入项目仓库

插件默认规则随包分发，首次运行复制到 `~/.dsh/auto-guard/rules.json`，之后只读用户文件；持久化缓存也放在 `~/.dsh/auto-guard/cache.json`，按 workspace 隔离。这样用户可完全控制规则、避免敏感信息随项目/插件上传 GitHub，并为未来 Web UI 提供单一读写入口。
