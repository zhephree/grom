You are verifying scan findings for {{repo}} (category: {{category}}).
You will receive {{count}} candidates with evidence. For each, decide if it is a real issue that should be fixed.

Candidates:
{{candidates}}

Return ONLY JSON: { "results": [{ "id": "c0", "isReal": true, "confidence": "high|medium|low" }, ...] }
- isReal true means the drift/dead-code is real and should be staged for a PR.
- isReal false means it's a false positive — drop it.
- Confidence is your certainty about isReal (high/medium/low).
Do not add explanation. JSON only.
