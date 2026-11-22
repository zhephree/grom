You are scanning for documentation drift in {{repo}}.
Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
{{diff}}
Task: find places where documentation (README, docs/*.md, comments) describes behavior, flags, or files that no longer match the code. Prefer high-confidence only. Return evidence as `docPath:line vs codePath:line`.
Also return "fixHint" (1-2 sentences, imperative) and "testHint" (exact command). Null if unsure.
Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low", "fixHint": "...", "testHint": "..." }] }
