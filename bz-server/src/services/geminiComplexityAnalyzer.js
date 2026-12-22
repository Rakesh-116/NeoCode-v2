import config from "../config/index.js";

class GroqComplexityAnalyzer {
  constructor() {
    this.apiKey = null;
    this.model = null;
    this.baseUrl = null;
  }

  initialize(apiKey) {
    if (!apiKey) {
      throw new Error("Groq API key is required");
    }

    this.apiKey = apiKey;
    this.model = config.AI.GROQ.MODEL;
    this.baseUrl = config.AI.GROQ.BASE_URL;
  }

  getSystemPrompt() {
    return `You are a time complexity analyzer.

Return ONLY the Big O notation for the given code.
No explanations, no markdown, no extra text.

Examples:
- O(1)
- O(log n)
- O(n)
- O(n log n)
- O(n^2)
- O(2^n)

Analyze the following code and return ONLY the time complexity:`;
  }

  async analyzeComplexity(code, language) {
    if (!this.apiKey) {
      throw new Error("Groq model not initialized. Call initialize() first.");
    }

    const prompt = `${this.getSystemPrompt()}

Language: ${language}
Code:
\`\`\`${language.toLowerCase()}
${code}
\`\`\``;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.AI.REQUEST_TIMEOUT);

      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            {
              role: "user",
              content: prompt,
            },
          ],
          temperature: config.AI.GROQ.TEMPERATURE,
          max_tokens: 32,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        let errorMessage = response.statusText;
        try {
          const error = await response.json();
          errorMessage = error.error?.message || errorMessage;
        } catch {
          // Keep status text fallback.
        }
        throw new Error(`Groq API error: ${errorMessage}`);
      }

      const data = await response.json();
      const text = data.choices?.[0]?.message?.content?.trim();

      if (!text) {
        throw new Error("Groq returned empty response");
      }

      const complexity = this.extractComplexity(text);
      if (!complexity) {
        throw new Error("Invalid complexity format received from AI");
      }

      return {
        success: true,
        complexity,
        language,
      };
    } catch (error) {
      if (error.name === "AbortError") {
        return {
          success: false,
          error: "Groq request timed out. Please try again.",
          language,
        };
      }

      return {
        success: false,
        error: error.message || "Failed to analyze complexity",
        language,
      };
    }
  }

  extractComplexity(text) {
    const match = text.match(/O\([^)]+\)/);
    if (match) {
      return match[0].replace(/\^2/g, "^2");
    }

    const cleaned = text.trim().match(/^O\([^)]+\)$/);
    return cleaned ? cleaned[0] : null;
  }
}

export default GroqComplexityAnalyzer;
