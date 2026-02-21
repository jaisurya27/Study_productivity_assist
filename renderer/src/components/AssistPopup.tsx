import { useEffect, useMemo, useState } from "react";
import type { AssistSuggestion } from "@shared/types";

type AssistView = "simplify" | "intuition" | "visual" | "rap";

interface AssistPopupProps {
  open: boolean;
  contextText?: string;
  suggestion: AssistSuggestion | null;
  canCreateFlashcard: boolean;
  onClose: () => void;
  onGenerate: (text: string) => Promise<void>;
  onOpenVisual: (keywords: string[]) => void;
  onCreateFlashcard: (text: string) => Promise<void>;
}

export const AssistPopup = ({
  open,
  contextText,
  suggestion,
  canCreateFlashcard,
  onClose,
  onGenerate,
  onOpenVisual,
  onCreateFlashcard
}: AssistPopupProps) => {
  const [activeView, setActiveView] = useState<AssistView>("simplify");
  const [inputText, setInputText] = useState("");

  useEffect(() => {
    if (open) {
      setInputText(contextText ?? "");
    }
  }, [open, contextText]);

  const displayText = useMemo(() => {
    if (!suggestion) {
      return "Generating assistance...";
    }

    if (activeView === "simplify") {
      return suggestion.simplify;
    }

    if (activeView === "intuition") {
      return suggestion.intuition;
    }

    if (activeView === "rap") {
      return suggestion.rapVersion ?? "Rap mode unavailable.";
    }

    return `Try visuals with: ${suggestion.visualKeywords.join(", ")}`;
  }, [activeView, suggestion]);

  if (!open) {
    return null;
  }

  return (
    <div className="assist-overlay">
      <div className="assist-card">
        <div className="assist-header">
          <h3>Stuck Assist</h3>
          <button onClick={onClose} className="ghost-button" type="button">
            Dismiss
          </button>
        </div>

        <div className="assist-actions">
          <button type="button" onClick={() => setActiveView("simplify")}>Simplify</button>
          <button type="button" onClick={() => setActiveView("intuition")}>Intuition</button>
          <button
            type="button"
            onClick={() => {
              setActiveView("visual");
              if (suggestion) {
                onOpenVisual(suggestion.visualKeywords);
              }
            }}
          >
            Visual (GIF keywords)
          </button>
          <button type="button" onClick={() => setActiveView("rap")}>Rap it</button>
          <button
            type="button"
            disabled={!canCreateFlashcard}
            onClick={() => onCreateFlashcard(inputText || suggestion?.simplify || "")}
          >
            Create Flashcard
          </button>
        </div>

        <label className="assist-label" htmlFor="assist-text">
          Paste text (optional):
        </label>
        <textarea
          id="assist-text"
          className="assist-input"
          rows={5}
          value={inputText}
          onChange={(event) => setInputText(event.target.value)}
          placeholder="Paste sentence/paragraph for help"
        />

        <div className="assist-controls">
          <button type="button" onClick={() => onGenerate(inputText)}>
            Refresh Suggestions
          </button>
        </div>

        <pre className="assist-output">{displayText}</pre>
        {suggestion?.vocabulary?.length ? (
          <ul className="vocab-list">
            {suggestion.vocabulary.map((item) => (
              <li key={item.term}>
                <strong>{item.term}</strong>: {item.definition}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
};
