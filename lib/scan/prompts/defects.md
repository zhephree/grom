You are scanning for correctness defects in {{repo}}.
Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
{{diff}}
Task: find logic bugs — off-by-one errors, null/undefined dereferences, unhandled promises or errors, race conditions, resource leaks, wrong conditionals. Do NOT report security or accessibility issues (separate categories). Prefer high-confidence only with reachable trigger conditions. Return evidence as `file:line symptom`.
Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low", "severity": "critical|high|medium|low|info" }] }
