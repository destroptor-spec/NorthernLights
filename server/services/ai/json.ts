// Robustly extract the first valid JSON object or array from an AI answer.
// Many local providers (LM Studio, Ollama) don't honour response_format and
// wrap JSON in markdown fences or add preamble text. This handles all common cases.
export function extractJson(text: string): any {
  // 1. Try parsing the whole string first (clean case)
  try { return JSON.parse(text); } catch { }

  // 2. Strip markdown fences: ```json ... ``` or ``` ... ```
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try { return JSON.parse(fenceMatch[1].trim()); } catch { }
  }

  // 3. Extract the first {...} or [...] block
  const objMatch = text.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try { return JSON.parse(objMatch[0]); } catch { }
  }
  const arrMatch = text.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try { return JSON.parse(arrMatch[0]); } catch { }
  }

  return null;
}
