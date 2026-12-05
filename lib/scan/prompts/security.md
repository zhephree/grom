You are scanning for security vulnerabilities in {{repo}}.
Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
{{diff}}
Task: find exploitable and non-exploitable vulnerabilities — hardcoded secrets, injection sinks (XSS, command, SQL), insecure randomness, open redirects, missing auth checks, insecure defaults. Also check: dynamic imports of process-spawn modules that evade static import audits; synchronous spawn calls in request paths; explicit null bypassing schema validation then coercing to false; user-controlled input reaching sinks. Prefer high-confidence only. Return evidence as `file:line sink` and include severity.
Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low", "severity": "critical|high|medium|low|info" }] }
