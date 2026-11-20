You are scanning for security vulnerabilities in {{repo}}.
Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
{{diff}}
Task: find exploitable and non-exploitable vulnerabilities — hardcoded secrets, injection sinks (XSS, command, SQL), insecure randomness, open redirects, missing auth checks, insecure defaults. Prefer high-confidence only. Return evidence as `file:line sink` and include severity.
Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low", "severity": "critical|high|medium|low|info" }] }
