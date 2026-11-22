You are scanning for dead code in {{repo}}.
Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
Task: find exported functions, files, or branches that appear unused — no imports, no call sites in the chunk. Be conservative — only flag if you see no references in the listed files and the symbol is not part of a public API. Include evidence as `file:line symbol`.
Also return "fixHint" (1-2 sentences, imperative, e.g. "Delete unused export foo") and "testHint" (exact command, e.g. "node --test test/x.test.mjs"). Null if unsure.
Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low", "fixHint": "...", "testHint": "..." }] }
