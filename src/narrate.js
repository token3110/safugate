// Optional LLM narration. Off by default: verdicts are deterministic and
// rule-based. If the user supplies their own LLM key (LLM_API_KEY), the
// agent adds a short plain-language summary of the SAME sourced numbers —
// the model is instructed never to invent figures, and narration failure
// never blocks a report.

export async function narrate(report) {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  const base = process.env.LLM_BASE_URL || "https://api.openai.com/v1";
  const model = process.env.LLM_MODEL || "gpt-4o-mini";
  const facts = {
    token: report.token,
    verdict: report.verdict,
    checks: report.checks.map((c) => ({
      check: c.label,
      status: c.status,
      evidence: c.evidence,
    })),
  };
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You summarize a token safety report in 2-3 sentences for a retail " +
              "Solana user. Use ONLY the numbers in the JSON. Never invent figures, " +
              "never give financial advice, never promise safety.",
          },
          { role: "user", content: JSON.stringify(facts) },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}
