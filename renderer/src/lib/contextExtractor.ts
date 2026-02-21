export interface ContextExtractor {
  name: string;
  extract(canvas: HTMLCanvasElement): Promise<string | undefined>;
}

export class HeuristicContextExtractor implements ContextExtractor {
  name = "heuristic";

  async extract(): Promise<string | undefined> {
    return undefined;
  }
}

export class OptionalTesseractExtractor implements ContextExtractor {
  name = "tesseract-placeholder";

  async extract(): Promise<string | undefined> {
    // OCR intentionally pluggable. Add real OCR provider here later.
    return undefined;
  }
}

export const createContextExtractor = (): ContextExtractor => {
  return new HeuristicContextExtractor();
};
