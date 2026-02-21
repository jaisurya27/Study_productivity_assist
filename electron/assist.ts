import type { AssistRequest, AssistSuggestion } from "@shared/types";

const STOP_WORDS = new Set([
  "the",
  "and",
  "that",
  "with",
  "this",
  "from",
  "have",
  "your",
  "about",
  "into",
  "there",
  "which",
  "when",
  "what",
  "where",
  "while",
  "were",
  "will",
  "then",
  "than",
  "been",
  "they",
  "them",
  "their",
  "for",
  "are",
  "you",
  "not"
]);

const VOCAB_STUB: Record<string, string> = {
  recursion: "A function/process that solves a problem by calling itself on smaller inputs.",
  algorithm: "A finite sequence of steps to solve a class of problems.",
  matrix: "A rectangular array of numbers used for linear transformations and systems.",
  derivative: "The instantaneous rate of change of a function.",
  integral: "A quantity representing accumulation, often area under a curve.",
  runtime: "How long a program takes to execute as input size changes.",
  probability: "A numeric measure of how likely an event is."
};

const pickDomainHint = (text: string): string => {
  const lower = text.toLowerCase();

  if (/(integral|derivative|equation|matrix|probability|vector)/.test(lower)) {
    return "Math hint: isolate the known values, write one governing formula, and solve one symbol at a time.";
  }

  if (/(function|array|class|algorithm|runtime|bug|compile|typescript)/.test(lower)) {
    return "Coding hint: restate the input/output contract, test one tiny case, then generalize.";
  }

  if (/(cell|protein|enzyme|physics|force|energy|atom)/.test(lower)) {
    return "Science hint: identify the mechanism first, then map each term in the sentence to that mechanism.";
  }

  if (/(history|war|treaty|empire|government|policy|revolution)/.test(lower)) {
    return "Humanities hint: anchor timeline, actor, motive, and consequence in one 4-line summary.";
  }

  return "General hint: explain it in one sentence to a beginner, then add one concrete example.";
};

const extractKeywords = (text: string): string[] => {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 3 && !STOP_WORDS.has(word));

  const counts = new Map<string, number>();
  for (const word of words) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([word]) => word);
};

const simplifyText = (text: string): string => {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "Paste a sentence and I will simplify it into short steps.";
  }

  const sentence = normalized.split(/[.!?]/).find((part) => part.trim().length > 8) ?? normalized;
  return `Simple version: ${sentence.trim()}.\nStep 1: define the key term.\nStep 2: connect it to one example.\nStep 3: restate it in your own words.`;
};

const rapify = (text: string): string => {
  const base = text.trim() || "I break hard ideas into pieces";
  return `Beat drops: ${base}.\nLine 1: slow it down, map the core.\nLine 2: one idea per bar, then one more.\nHook: learn it, say it, own the floor.`;
};

export const generateAssistSuggestion = (request: AssistRequest): AssistSuggestion => {
  const source = (request.rawText ?? request.contextText ?? "").trim();
  const keywords = request.keywords?.length ? request.keywords : extractKeywords(source);
  const vocabulary = keywords.slice(0, 4).map((term) => ({
    term,
    definition: VOCAB_STUB[term] ?? "Add your own concise definition for this keyword."
  }));

  return {
    simplify: simplifyText(source),
    intuition: pickDomainHint(source || keywords.join(" ")),
    visualKeywords: keywords.length ? keywords.slice(0, 4) : ["concept", "diagram", "worked example"],
    vocabulary,
    rapVersion: rapify(source)
  };
};

export const makeFlashcardFromText = (text: string): { question: string; answer: string } => {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return {
      question: "What concept were you stuck on?",
      answer: "Add a concise explanation in your own words."
    };
  }

  return {
    question: `Explain this in one line: ${cleaned.slice(0, 120)}`,
    answer: `Core idea: ${cleaned.slice(0, 180)}`
  };
};
